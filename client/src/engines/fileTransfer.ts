import {
  DEFAULT_CHUNK_SIZE,
  Sha256,
  WS_HIGH_WATERMARK,
  WS_LOW_WATERMARK,
  encodeChunkFrame,
  type TransportMode,
} from '@sharing/shared';

export interface OutboundProgress {
  bytesSent: number;
  totalBytes: number;
  chunksSent: number;
  totalChunks: number;
  speedBps: number;
}

export interface OutboundChunkSink {
  mode: TransportMode;
  sendFrame(frameBytes: Uint8Array, signal: AbortSignal): Promise<void>;
}

export function createWebSocketChunkSink(ws: WebSocket): OutboundChunkSink {
  return {
    mode: 'websocket',
    async sendFrame(frameBytes: Uint8Array, signal: AbortSignal) {
      if (signal.aborted) {
        throw new DOMException('Transfer aborted', 'AbortError');
      }
      if (ws.readyState !== WebSocket.OPEN) {
        throw new Error('WebSocket is not open');
      }

      // Backpressure pause when socket queue exceeds high watermark
      if (ws.bufferedAmount > WS_HIGH_WATERMARK) {
        await new Promise<void>((resolve, reject) => {
          const check = () => {
            if (signal.aborted) {
              reject(new DOMException('Transfer aborted', 'AbortError'));
              return;
            }
            if (ws.readyState !== WebSocket.OPEN) {
              reject(new Error('WebSocket closed during transfer'));
              return;
            }
            if (ws.bufferedAmount <= WS_LOW_WATERMARK) {
              resolve();
              return;
            }
            setTimeout(check, 12);
          };
          setTimeout(check, 12);
        });
      }

      ws.send(frameBytes);
    },
  };
}

/**
 * Streams a File incrementally via File.slice() without keeping it in RAM,
 * computes incremental SHA-256, encodes binary chunk frames, and respects transport backpressure.
 */
export async function streamFileInChunks(options: {
  file: File;
  transferId: string;
  fromPeerId: string;
  toPeerId: string;
  chunkSize?: number;
  sink: OutboundChunkSink;
  signal: AbortSignal;
  onProgress: (progress: OutboundProgress) => void;
}): Promise<{ sha256: string; totalBytes: number; totalChunks: number }> {
  const {
    file,
    transferId,
    fromPeerId,
    toPeerId,
    chunkSize = DEFAULT_CHUNK_SIZE,
    sink,
    signal,
    onProgress,
  } = options;

  const totalBytes = file.size;
  const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
  const hasher = new Sha256();
  const startedAt = performance.now();

  let offset = 0;
  let chunkIndex = 0;
  let lastReportAt = 0;

  // Handle 0-byte empty file cleanly
  if (totalBytes === 0) {
    const frame = encodeChunkFrame({
      toPeerId,
      fromPeerId,
      transferId,
      chunkIndex: 0,
      payload: new Uint8Array(0),
    });
    await sink.sendFrame(frame, signal);
    onProgress({
      bytesSent: 0,
      totalBytes: 0,
      chunksSent: 1,
      totalChunks: 1,
      speedBps: 0,
    });
    return {
      sha256: hasher.digestHex(),
      totalBytes: 0,
      totalChunks: 1,
    };
  }

  while (offset < totalBytes) {
    if (signal.aborted) {
      throw new DOMException('Transfer cancelled', 'AbortError');
    }

    const end = Math.min(offset + chunkSize, totalBytes);
    const slice = file.slice(offset, end);
    const buffer = await slice.arrayBuffer();
    const chunkBytes = new Uint8Array(buffer);

    hasher.update(chunkBytes);

    const frame = encodeChunkFrame({
      toPeerId,
      fromPeerId,
      transferId,
      chunkIndex,
      payload: chunkBytes,
    });

    await sink.sendFrame(frame, signal);

    offset = end;
    chunkIndex++;

    const now = performance.now();
    if (now - lastReportAt >= 80 || offset === totalBytes) {
      lastReportAt = now;
      const elapsedSec = Math.max((now - startedAt) / 1000, 0.05);
      onProgress({
        bytesSent: offset,
        totalBytes,
        chunksSent: chunkIndex,
        totalChunks,
        speedBps: offset / elapsedSec,
      });
    }
  }

  return {
    sha256: hasher.digestHex(),
    totalBytes,
    totalChunks,
  };
}
