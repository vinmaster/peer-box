import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  ROOM_SWEEP_INTERVAL_MS,
  type ClientToServerMessage,
  type ServerToClientMessage,
} from '@sharing/shared';
import { RoomManager, type PeerTransport } from './roomManager.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CLIENT_DIST = resolve(__dirname, '../../client/dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface SharingServerOptions {
  port?: number;
  host?: string;
  staticDir?: string;
  ttlMs?: number;
  tlsKeyPath?: string;
  tlsCertPath?: string;
}

interface TrackedWebSocket extends WebSocket {
  isAlive?: boolean;
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function serveStatic(req: IncomingMessage, res: ServerResponse, staticDir: string): void {
  const urlPath = (req.url ?? '/').split('?')[0] ?? '/';
  const safePath = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let targetPath = join(staticDir, safePath === '/' ? 'index.html' : safePath);

  if (!targetPath.startsWith(staticDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!existsSync(targetPath) || statSync(targetPath).isDirectory()) {
    targetPath = join(staticDir, 'index.html');
  }

  if (!existsSync(targetPath)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }

  const ext = extname(targetPath);
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  res.end(readFileSync(targetPath));
}

export function createSharingServer(options: SharingServerOptions = {}) {
  const port = options.port ?? Number(process.env.PORT ?? 3001);
  const host = options.host ?? process.env.HOST ?? '0.0.0.0';
  const staticDir = options.staticDir ?? DEFAULT_CLIENT_DIST;
  const roomManager = new RoomManager({ ttlMs: options.ttlMs });
  const startedAt = Date.now();

  const requestHandler = (req: IncomingMessage, res: ServerResponse) => {
    setSecurityHeaders(res);
    const reqPath = (req.url ?? '/').split('?')[0];

    if (reqPath === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: true,
          activeRooms: roomManager.activeRoomCount,
          activePeers: roomManager.activePeerCount,
          uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        }),
      );
      return;
    }

    if (existsSync(staticDir)) {
      serveStatic(req, res, staticDir);
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        service: 'zero-relay-sharing-signaling',
        wsPath: '/ws',
        healthPath: '/api/health',
      }),
    );
  };

  const tlsKeyPath = options.tlsKeyPath ?? process.env.TLS_KEY_PATH;
  const tlsCertPath = options.tlsCertPath ?? process.env.TLS_CERT_PATH;

  const httpServer =
    tlsKeyPath && tlsCertPath
      ? createHttpsServer(
          {
            key: readFileSync(tlsKeyPath),
            cert: readFileSync(tlsCertPath),
          },
          requestHandler,
        )
      : createHttpServer(requestHandler);

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: 256 * 1024, // 256 KB max frame (chunks are 32 KB)
  });

  wss.on('connection', (socket: TrackedWebSocket, req: IncomingMessage) => {
    socket.isAlive = true;
    const peerId = `p_${randomBytes(6).toString('hex')}`;
    const forwardedFor = req.headers['x-forwarded-for'];
    const rawIp =
      typeof forwardedFor === 'string'
        ? forwardedFor.split(',')[0]?.trim()
        : req.socket.remoteAddress;
    const clientKey = rawIp || peerId;

    const transport: PeerTransport = {
      id: peerId,
      clientKey,
      sendJson(msg: ServerToClientMessage) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify(msg));
        }
      },
      sendBinary(data: Uint8Array) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(data, { binary: true });
        }
      },
    };

    socket.on('pong', () => {
      socket.isAlive = true;
    });

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        const bytes =
          data instanceof Buffer
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : new Uint8Array(data as ArrayBuffer);
        roomManager.handleBinaryMessage(transport, bytes);
        return;
      }

      try {
        const text = typeof data === 'string' ? data : data.toString('utf8');
        const parsed = JSON.parse(text) as ClientToServerMessage;
        roomManager.handleJsonMessage(transport, parsed);
      } catch {
        transport.sendJson({
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Invalid JSON payload.',
        });
      }
    });

    socket.on('close', () => {
      roomManager.handleDisconnect(transport);
    });

    socket.on('error', () => {
      roomManager.handleDisconnect(transport);
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      const tracked = client as TrackedWebSocket;
      if (tracked.isAlive === false) {
        tracked.terminate();
        continue;
      }
      tracked.isAlive = false;
      tracked.ping();
    }
  }, 25_000);

  const sweepTimer = setInterval(() => {
    roomManager.sweepExpiredRooms();
  }, ROOM_SWEEP_INTERVAL_MS);

  async function start(): Promise<{ port: number; host: string }> {
    return new Promise((resolveStart, rejectStart) => {
      httpServer.once('error', rejectStart);
      httpServer.listen(port, host, () => {
        httpServer.off('error', rejectStart);
        const addr = httpServer.address();
        const actualPort = typeof addr === 'object' && addr ? addr.port : port;
        resolveStart({ port: actualPort, host });
      });
    });
  }

  async function close(): Promise<void> {
    clearInterval(heartbeatTimer);
    clearInterval(sweepTimer);
    for (const client of wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolveClose) => wss.close(() => resolveClose()));
    await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
  }

  return {
    httpServer,
    wss,
    roomManager,
    start,
    close,
  };
}

// Start server automatically when executed directly
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const app = createSharingServer();
  app.start().then(({ port, host }) => {
    console.log(`[sharing-server] listening on http://${host}:${port} (ws: /ws)`);
  });

  const shutdown = () => {
    app.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
