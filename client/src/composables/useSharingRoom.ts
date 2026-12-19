import { computed, onBeforeUnmount, reactive, ref } from 'vue';
import {
  DEFAULT_CHUNK_SIZE,
  MAX_TEXT_LENGTH,
  Sha256,
  decodeChunkFrame,
  extractHttpUrl,
  extractUrlsFromText,
  normalizeRoomCode,
  sanitizeFilename,
  sanitizePeerName,
  type ClientToServerMessage,
  type DetectedLink,
  type PeerDataMessage,
  type PeerInfo,
  type RoomStatePayload,
  type ServerToClientMessage,
  type TransportMode,
} from '@sharing/shared';
import {
  createAutoIncomingWriter,
  createFileSystemAccessWriter,
  detectStorageCapabilities,
  type IncomingFileWriter,
  type StoragePipelineMode,
} from '../engines/receiverStorage';
import { createWebSocketChunkSink, streamFileInChunks, type OutboundChunkSink } from '../engines/fileTransfer';
import { WebRtcMesh, type PeerRtcState } from '../engines/webrtcMesh';
import { detectDeviceLabel } from '../utils/device';

export type ConnectionBadgeStatus =
  | 'idle'
  | 'waiting for peer'
  | 'PIN required'
  | 'connecting'
  | 'connected P2P'
  | 'connected WS'
  | 'disconnected'
  | 'failed';

export type FeedItem =
  | {
      id: string;
      kind: 'text';
      direction: 'sent' | 'received';
      fromPeerId: string;
      fromName: string;
      text: string;
      /** Safe http/https links detected anywhere inside `text` (supports bare domains too). */
      links: DetectedLink[];
      timestamp: number;
    }
  | {
      id: string;
      kind: 'file';
      transferId: string;
      direction: 'sent' | 'received';
      peerId: string;
      peerName: string;
      name: string;
      size: number;
      mimeType: string;
      chunkSize: number;
      totalChunks: number;
      bytesTransferred: number;
      speedBps: number;
      status:
        | 'waiting_accept'
        | 'transferring'
        | 'verifying'
        | 'completed'
        | 'cancelled'
        | 'rejected'
        | 'failed';
      integrity: 'pending' | 'verified' | 'mismatch';
      sha256?: string;
      error?: string;
      storageMode?: StoragePipelineMode;
      downloadUrl?: string;
      savedDirectly?: boolean;
      timestamp: number;
    };

interface OutboundPending {
  transferId: string;
  targetPeerId: string;
  file: File;
  abortController: AbortController;
}

interface InboundSession {
  transferId: string;
  fromPeerId: string;
  name: string;
  size: number;
  mimeType: string;
  expectedChunks: number;
  receivedChunks: number;
  bytesReceived: number;
  startedAt: number;
  lastProgressAt: number;
  hasher: Sha256;
  writer: IncomingFileWriter | null;
  writeChain: Promise<void>;
  cancelled: boolean;
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Math.random().toString(36).slice(2, 12)}`;
}

export function triggerBrowserDownload(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFilename(filename);
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

const HOST_SESSION_STORAGE_KEY = 'beamdrop_host_session';
const PEER_NAME_STORAGE_KEY = 'beamdrop_peer_name';

interface StoredHostSession {
  roomCode: string;
  hostToken: string;
}

function readStoredHostSession(): StoredHostSession | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(HOST_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredHostSession>;
    if (typeof parsed.roomCode === 'string' && typeof parsed.hostToken === 'string') {
      return { roomCode: parsed.roomCode, hostToken: parsed.hostToken };
    }
    return null;
  } catch {
    return null;
  }
}

function saveStoredHostSession(roomCode: string, hostToken: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(
      HOST_SESSION_STORAGE_KEY,
      JSON.stringify({ roomCode, hostToken } satisfies StoredHostSession),
    );
  } catch {
    // ignore storage errors
  }
}

function clearStoredHostSession(): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.removeItem(HOST_SESSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

function readStoredPeerName(): string | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PEER_NAME_STORAGE_KEY);
    return raw ? sanitizePeerName(raw) : null;
  } catch {
    return null;
  }
}

function saveStoredPeerName(name: string): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    sessionStorage.setItem(PEER_NAME_STORAGE_KEY, sanitizePeerName(name));
  } catch {
    // ignore storage errors
  }
}

export function useSharingRoom() {
  const storageCaps = detectStorageCapabilities();

  const peerName = ref(readStoredPeerName() ?? detectDeviceLabel());
  const room = ref<RoomStatePayload | null>(null);
  const wsConnected = ref(false);
  const wsConnecting = ref(false);
  const lastError = ref<string | null>(null);
  const diagnosticNote = ref<string | null>(null);
  const pairingActive = ref(false);
  let desiredPairingRole: 'host' | 'joiner' | null = null;

  // PIN prompt state when joining a protected room
  const pinPrompt = reactive<{
    required: boolean;
    roomCode: string;
    reason?: 'missing' | 'invalid';
    attemptsRemaining?: number;
    retryAfterSec?: number;
  }>({
    required: false,
    roomCode: '',
  });

  // Preferences
  const preferDirectDiskStream = ref(false);
  const autoDownloadOnComplete = ref(true);

  // Per-peer WebRTC states
  const rtcStates = reactive<Record<string, PeerRtcState>>({});
  const feed = ref<FeedItem[]>([]);

  // Countdown timer
  const nowTs = ref(Date.now());
  const ttlTimer = setInterval(() => {
    nowTs.value = Date.now();
  }, 1000);

  let ws: WebSocket | null = null;
  let wakeLockSentinel: { release: () => Promise<void> } | null = null;
  const outboundMap = new Map<string, OutboundPending>();
  const outboundFileCache = new Map<string, { file: File; targetPeerId: string }>();
  const inboundMap = new Map<string, InboundSession>();

  const rtcMesh = new WebRtcMesh({
    sendSignaling: (toPeerId, msg) => {
      sendServerJson({ ...msg, toPeerId } as ClientToServerMessage);
    },
    onPeerStateChange: (peerId, state, diagnostic) => {
      rtcStates[peerId] = state;
      if (state === 'failed' && diagnostic) {
        diagnosticNote.value = diagnostic;
      } else if (state === 'connected') {
        diagnosticNote.value = null;
      }
    },
    onJsonMessage: (fromPeerId, payload) => {
      handlePeerDataMessage(fromPeerId, payload);
    },
    onBinaryMessage: (_fromPeerId, data) => {
      handleIncomingBinaryChunk(data);
    },
  });

  const remotePeers = computed<PeerInfo[]>(() => {
    if (!room.value) return [];
    return room.value.peers.filter((p) => p.peerId !== room.value!.selfPeerId);
  });

  const remainingTtlSec = computed(() => {
    if (!room.value) return 0;
    return Math.max(0, Math.floor((room.value.expiresAt - nowTs.value) / 1000));
  });

  const hasActiveTransfers = computed(() =>
    feed.value.some(
      (item) =>
        item.kind === 'file' &&
        (item.status === 'transferring' || item.status === 'verifying'),
    ),
  );

  const connectionStatus = computed<ConnectionBadgeStatus>(() => {
    if (pinPrompt.required) return 'PIN required';
    if (!room.value) {
      return wsConnecting.value ? 'connecting' : 'idle';
    }
    if (!wsConnected.value) return 'disconnected';
    if (remotePeers.value.length === 0) return 'waiting for peer';

    if (room.value.transportMode === 'websocket') {
      return 'connected WS';
    }

    const states = remotePeers.value.map((p) => rtcStates[p.peerId] ?? 'connecting');
    if (states.some((s) => s === 'connected')) return 'connected P2P';
    if (states.every((s) => s === 'failed')) return 'failed';
    if (states.some((s) => s === 'disconnected') && !states.some((s) => s === 'connecting')) {
      return 'disconnected';
    }
    return 'connecting';
  });

  const shareUrl = computed(() => {
    if (!room.value || typeof window === 'undefined') return '';
    return `${window.location.origin}/?room=${room.value.roomCode}`;
  });

  const isCreator = computed(() => {
    if (!room.value) return false;
    return (
      room.value.peers.find((p) => p.peerId === room.value!.selfPeerId)?.isCreator ?? false
    );
  });

  function getWsUrl(): string {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}/ws`;
  }

  async function ensureSocket(): Promise<WebSocket> {
    if (ws && ws.readyState === WebSocket.OPEN) {
      return ws;
    }

    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }

    wsConnecting.value = true;
    lastError.value = null;

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(getWsUrl());
      socket.binaryType = 'arraybuffer';
      ws = socket;

      const onOpen = () => {
        wsConnecting.value = false;
        wsConnected.value = true;
        resolve(socket);
      };

      const onError = () => {
        wsConnecting.value = false;
        wsConnected.value = false;
        lastError.value = 'Unable to connect to signaling server.';
        reject(new Error('WebSocket connection failed'));
      };

      socket.addEventListener('open', onOpen, { once: true });
      socket.addEventListener('error', onError, { once: true });

      socket.addEventListener('close', () => {
        wsConnecting.value = false;
        wsConnected.value = false;
        if (room.value) {
          resetInFlightTransfers('Signaling connection closed.');
        }
      });

      socket.addEventListener('message', (event) => {
        if (event.data instanceof ArrayBuffer) {
          handleIncomingBinaryChunk(new Uint8Array(event.data));
          return;
        }
        if (typeof event.data === 'string') {
          try {
            const msg = JSON.parse(event.data) as ServerToClientMessage;
            handleServerMessage(msg);
          } catch {
            // ignore malformed JSON
          }
        }
      });
    });
  }

  function sendServerJson(msg: ClientToServerMessage): void {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  function handleServerMessage(msg: ServerToClientMessage): void {
    switch (msg.type) {
      case 'room_created':
      case 'room_joined': {
        if (msg.type === 'room_created') {
          saveStoredHostSession(msg.room.roomCode, msg.hostToken);
        } else {
          const stored = readStoredHostSession();
          const selfIsCreator =
            msg.room.peers.find((p) => p.peerId === msg.room.selfPeerId)?.isCreator ?? false;
          if (stored && (stored.roomCode !== msg.room.roomCode || !selfIsCreator)) {
            clearStoredHostSession();
          }
        }
        pinPrompt.required = false;
        pinPrompt.roomCode = '';
        lastError.value = null;
        diagnosticNote.value = null;
        room.value = msg.room;
        rtcMesh.setIdentity(msg.room.selfPeerId);
        rtcMesh.setActive(msg.room.transportMode === 'webrtc');

        if (msg.room.transportMode === 'webrtc') {
          for (const peer of msg.room.peers) {
            if (peer.peerId !== msg.room.selfPeerId) {
              rtcMesh.connectToPeer(peer.peerId);
            }
          }
        }
        syncUrlRoomParam(msg.room.roomCode);
        break;
      }

      case 'pin_required': {
        pinPrompt.required = true;
        pinPrompt.roomCode = msg.roomCode;
        pinPrompt.reason = msg.reason;
        pinPrompt.attemptsRemaining = msg.attemptsRemaining;
        pinPrompt.retryAfterSec = undefined;
        break;
      }

      case 'peer_joined': {
        if (!room.value) return;
        if (!room.value.peers.some((p) => p.peerId === msg.peer.peerId)) {
          const existingPeers = msg.peer.isCreator
            ? room.value.peers.map((p) => (p.isCreator ? { ...p, isCreator: false } : p))
            : room.value.peers;
          room.value = {
            ...room.value,
            expiresAt: msg.expiresAt,
            peers: [...existingPeers, msg.peer],
          };
        }
        if (room.value.transportMode === 'webrtc') {
          rtcMesh.connectToPeer(msg.peer.peerId);
        }
        break;
      }

      case 'peer_left': {
        if (!room.value) return;
        const leftId = msg.peerId;
        const remainingPeers = room.value.peers
          .filter((p) => p.peerId !== leftId)
          .map((p) =>
            msg.newCreatorPeerId
              ? { ...p, isCreator: p.peerId === msg.newCreatorPeerId }
              : p,
          );
        room.value = {
          ...room.value,
          expiresAt: msg.expiresAt,
          peers: remainingPeers,
        };
        delete rtcStates[leftId];
        rtcMesh.disconnectPeer(leftId);
        cancelTransfersWithPeer(leftId, 'Peer left the room.');
        break;
      }

      case 'transport_switched': {
        if (!room.value) return;
        resetInFlightTransfers(`Switched transport to ${msg.transportMode.toUpperCase()}.`);
        diagnosticNote.value = null;
        room.value = {
          ...room.value,
          transportMode: msg.transportMode,
          expiresAt: msg.expiresAt,
        };
        if (msg.transportMode === 'webrtc') {
          rtcMesh.setActive(true);
          for (const peer of remotePeers.value) {
            rtcMesh.connectToPeer(peer.peerId);
          }
        } else {
          rtcMesh.setActive(false);
          for (const key of Object.keys(rtcStates)) {
            delete rtcStates[key];
          }
        }
        break;
      }

      case 'pairing_matched': {
        pairingActive.value = false;
        desiredPairingRole = null;
        if (!room.value) {
          void joinRoom(msg.roomCode);
        }
        break;
      }

      case 'room_closed': {
        const reasonText =
          msg.reason === 'expired'
            ? 'Room expired due to inactivity.'
            : 'Room was closed by the host.';
        clearStoredHostSession();
        cleanupRoomSession();
        lastError.value = reasonText;
        break;
      }

      case 'rtc_offer':
        rtcMesh.handleOffer(msg.fromPeerId, msg.sdp);
        break;
      case 'rtc_answer':
        rtcMesh.handleAnswer(msg.fromPeerId, msg.sdp);
        break;
      case 'rtc_ice_candidate':
        rtcMesh.handleIceCandidate(msg.fromPeerId, msg.candidate);
        break;

      case 'ws_data':
        handlePeerDataMessage(msg.fromPeerId, msg.payload);
        break;

      case 'error':
        lastError.value = msg.message;
        if (msg.code === 'PIN_LOCKED') {
          pinPrompt.required = true;
          pinPrompt.retryAfterSec = msg.retryAfterSec;
        } else if (msg.code === 'ROOM_NOT_FOUND') {
          clearStoredHostSession();
          syncUrlRoomParam(null);
        }
        break;
    }
  }

  function syncUrlRoomParam(code: string | null): void {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (code) {
      url.searchParams.set('room', code);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  }

  async function createRoom(options: { transportMode: TransportMode; pin?: string }) {
    saveStoredPeerName(peerName.value);
    const socket = await ensureSocket();
    socket.send(
      JSON.stringify({
        type: 'create_room',
        peerName: sanitizePeerName(peerName.value),
        transportMode: options.transportMode,
        pin: options.pin?.trim() || undefined,
      } satisfies ClientToServerMessage),
    );
  }

  async function joinRoom(roomCodeInput: string, pin?: string) {
    const normalized = normalizeRoomCode(roomCodeInput);
    if (!normalized) {
      lastError.value = 'Enter a valid room code.';
      return;
    }
    saveStoredPeerName(peerName.value);
    const storedHost = readStoredHostSession();
    const hostToken = storedHost?.roomCode === normalized ? storedHost.hostToken : undefined;
    const socket = await ensureSocket();
    socket.send(
      JSON.stringify({
        type: 'join_room',
        roomCode: normalized,
        peerName: sanitizePeerName(peerName.value),
        pin: pin?.trim() || undefined,
        hostToken,
      } satisfies ClientToServerMessage),
    );
  }

  function leaveRoom(): void {
    sendServerJson({ type: 'leave_room' });
    pairingActive.value = false;
    desiredPairingRole = null;
    clearStoredHostSession();
    cleanupRoomSession();
  }

  function closeRoom(): void {
    sendServerJson({ type: 'close_room' });
    pairingActive.value = false;
    desiredPairingRole = null;
    clearStoredHostSession();
    cleanupRoomSession();
  }

  async function startPairing(role: 'host' | 'joiner'): Promise<void> {
    if (role === 'host' && (!room.value || !isCreator.value)) return;
    saveStoredPeerName(peerName.value);
    desiredPairingRole = role;
    let socket: WebSocket;
    try {
      socket = await ensureSocket();
    } catch {
      desiredPairingRole = null;
      return;
    }
    if (desiredPairingRole !== role || socket.readyState !== WebSocket.OPEN) return;
    pairingActive.value = true;
    socket.send(
      JSON.stringify({
        type: 'start_pairing',
        role,
        ...(role === 'joiner' ? { peerName: sanitizePeerName(peerName.value) } : {}),
      } satisfies ClientToServerMessage),
    );
  }

  function stopPairing(): void {
    desiredPairingRole = null;
    if (!pairingActive.value) return;
    pairingActive.value = false;
    sendServerJson({ type: 'stop_pairing' });
  }

  function switchTransport(mode: TransportMode): void {
    if (!room.value || room.value.transportMode === mode) return;
    sendServerJson({ type: 'switch_transport', transportMode: mode });
  }

  function retryWebRtc(peerId?: string): void {
    if (!room.value || room.value.transportMode !== 'webrtc') return;
    diagnosticNote.value = null;
    if (peerId) {
      rtcMesh.retryPeer(peerId);
    } else {
      for (const peer of remotePeers.value) {
        rtcMesh.retryPeer(peer.peerId);
      }
    }
  }

  function sendPeerJson(toPeerId: string, payload: PeerDataMessage): boolean {
    if (!room.value) return false;
    if (room.value.transportMode === 'webrtc') {
      return rtcMesh.sendJson(toPeerId, payload);
    }
    sendServerJson({
      type: 'ws_data',
      toPeerId,
      payload,
    });
    return wsConnected.value;
  }

  function sendTextOrLink(rawInput: string, targetPeerId = '*'): boolean {
    if (!room.value) return false;
    const trimmed = rawInput.trim();
    if (!trimmed) return false;
    if (rawInput.length > MAX_TEXT_LENGTH) {
      lastError.value = `Message exceeds ${Math.floor(MAX_TEXT_LENGTH / 1024)} KB limit.`;
      return false;
    }

    // Messages are always sent as plain text; any http/https links (explicit or bare
    // domains like `example.com`) are detected on both ends and rendered as attachments.
    const links = extractUrlsFromText(rawInput);
    const id = makeId('msg');
    const now = Date.now();
    const selfName = sanitizePeerName(peerName.value);

    const payload: PeerDataMessage = {
      kind: 'text',
      id,
      text: rawInput,
      sentAt: now,
      fromPeerId: room.value.selfPeerId,
      fromName: selfName,
    };
    const ok = sendPeerJson(targetPeerId, payload);
    if (ok) {
      feed.value.unshift({
        id,
        kind: 'text',
        direction: 'sent',
        fromPeerId: room.value.selfPeerId,
        fromName: selfName,
        text: rawInput,
        links,
        timestamp: now,
      });
    } else {
      lastError.value = 'No connected peers available to receive message.';
    }
    return ok;
  }

  function sendFiles(files: FileList | File[], targetPeerId = '*'): void {
    if (!room.value) return;
    const recipients =
      targetPeerId === '*'
        ? remotePeers.value
        : remotePeers.value.filter((p) => p.peerId === targetPeerId);

    if (recipients.length === 0) {
      lastError.value = 'Wait for at least one peer to join before sending files.';
      return;
    }

    const fileArr = Array.from(files);
    for (const file of fileArr) {
      for (const peer of recipients) {
        if (room.value.transportMode === 'webrtc' && rtcStates[peer.peerId] !== 'connected') {
          lastError.value = `Peer "${peer.name}" is not P2P connected yet. Switch to WebSocket or wait for P2P.`;
          continue;
        }
        queueSingleFileTransfer(file, peer);
      }
    }
  }

  function queueSingleFileTransfer(file: File, recipient: PeerInfo): void {
    if (!room.value) return;
    const transferId = makeId('tx');
    const safeName = sanitizeFilename(file.name);
    const totalChunks = Math.max(1, Math.ceil(file.size / DEFAULT_CHUNK_SIZE));
    const abortController = new AbortController();

    outboundMap.set(transferId, {
      transferId,
      targetPeerId: recipient.peerId,
      file,
      abortController,
    });
    outboundFileCache.set(transferId, { file, targetPeerId: recipient.peerId });

    const now = Date.now();
    feed.value.unshift({
      id: transferId,
      kind: 'file',
      transferId,
      direction: 'sent',
      peerId: recipient.peerId,
      peerName: recipient.name,
      name: safeName,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      chunkSize: DEFAULT_CHUNK_SIZE,
      totalChunks,
      bytesTransferred: 0,
      speedBps: 0,
      status: 'waiting_accept',
      integrity: 'pending',
      timestamp: now,
    });

    sendPeerJson(recipient.peerId, {
      kind: 'file_offer',
      transferId,
      name: safeName,
      size: file.size,
      mimeType: file.type || 'application/octet-stream',
      chunkSize: DEFAULT_CHUNK_SIZE,
      totalChunks,
      sentAt: now,
      fromPeerId: room.value.selfPeerId,
      fromName: sanitizePeerName(peerName.value),
    });
  }

  async function startOutboundStream(transferId: string): Promise<void> {
    if (!room.value) return;
    const pending = outboundMap.get(transferId);
    if (!pending) return;

    const item = findFileItem(transferId);
    if (item) {
      item.status = 'transferring';
    }
    await acquireWakeLock();

    const currentMode = room.value.transportMode;
    let sink: OutboundChunkSink;

    if (currentMode === 'webrtc') {
      const channels = rtcMesh.getConnectedChannels(pending.targetPeerId);
      const dc = channels[0];
      if (!dc) {
        if (item) {
          item.status = 'failed';
          item.error = 'WebRTC DataChannel is not open.';
        }
        outboundMap.delete(transferId);
        releaseWakeLockIfIdle();
        return;
      }
      sink = {
        mode: 'webrtc',
        async sendFrame(frameBytes, signal) {
          await rtcMesh.waitForChannelsDrain([dc], signal);
          if (dc.readyState !== 'open') {
            throw new Error('DataChannel closed mid-transfer');
          }
          dc.send(frameBytes as unknown as ArrayBufferView<ArrayBuffer>);
        },
      };
    } else {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        if (item) {
          item.status = 'failed';
          item.error = 'WebSocket is disconnected.';
        }
        outboundMap.delete(transferId);
        releaseWakeLockIfIdle();
        return;
      }
      sink = createWebSocketChunkSink(ws);
    }

    try {
      const result = await streamFileInChunks({
        file: pending.file,
        transferId,
        fromPeerId: room.value.selfPeerId,
        toPeerId: pending.targetPeerId,
        chunkSize: DEFAULT_CHUNK_SIZE,
        sink,
        signal: pending.abortController.signal,
        onProgress: (p) => {
          const current = findFileItem(transferId);
          if (current) {
            current.bytesTransferred = p.bytesSent;
            current.speedBps = p.speedBps;
          }
        },
      });

      const current = findFileItem(transferId);
      if (current) {
        current.status = 'verifying';
        current.bytesTransferred = result.totalBytes;
        current.sha256 = result.sha256;
      }

      sendPeerJson(pending.targetPeerId, {
        kind: 'file_complete',
        transferId,
        sha256: result.sha256,
        totalBytes: result.totalBytes,
        totalChunks: result.totalChunks,
        fromPeerId: room.value.selfPeerId,
      });
    } catch (err) {
      const current = findFileItem(transferId);
      if (current && current.status !== 'cancelled') {
        const isAbort = err instanceof DOMException && err.name === 'AbortError';
        current.status = isAbort ? 'cancelled' : 'failed';
        if (!isAbort) {
          current.error = err instanceof Error ? err.message : 'Transfer failed';
        }
      }
    } finally {
      outboundMap.delete(transferId);
      releaseWakeLockIfIdle();
    }
  }

  async function acceptIncomingFile(transferId: string, useDirectDiskPicker: boolean): Promise<void> {
    if (!room.value) return;
    const session = inboundMap.get(transferId);
    const item = findFileItem(transferId);
    if (!session || !item) return;

    try {
      const writer = useDirectDiskPicker
        ? await createFileSystemAccessWriter(session.name)
        : await createAutoIncomingWriter(transferId, session.name, session.mimeType);

      session.writer = writer;
      item.storageMode = writer.mode;
      item.status = 'transferring';
      await acquireWakeLock();

      sendPeerJson(session.fromPeerId, {
        kind: 'file_accept',
        transferId,
        fromPeerId: room.value.selfPeerId,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        // User cancelled save file picker; leave item awaiting_accept so they can pick OPFS or Decline
        return;
      }
      item.status = 'failed';
      item.error = err instanceof Error ? err.message : 'Unable to open storage writer.';
      sendPeerJson(session.fromPeerId, {
        kind: 'file_reject',
        transferId,
        fromPeerId: room.value.selfPeerId,
        reason: item.error,
      });
      inboundMap.delete(transferId);
    }
  }

  function rejectIncomingFile(transferId: string): void {
    if (!room.value) return;
    const session = inboundMap.get(transferId);
    const item = findFileItem(transferId);
    if (!session || !item) return;

    item.status = 'rejected';
    sendPeerJson(session.fromPeerId, {
      kind: 'file_reject',
      transferId,
      fromPeerId: room.value.selfPeerId,
      reason: 'Declined by receiver',
    });
    inboundMap.delete(transferId);
  }

  function cancelTransfer(transferId: string): void {
    if (!room.value) return;
    const item = findFileItem(transferId);
    if (!item) return;

    if (item.direction === 'sent') {
      const pending = outboundMap.get(transferId);
      item.status = 'cancelled';
      if (pending) {
        pending.abortController.abort();
        outboundMap.delete(transferId);
      }
      sendPeerJson(item.peerId, {
        kind: 'file_cancel',
        transferId,
        fromPeerId: room.value.selfPeerId,
        reason: 'Cancelled by sender',
      });
    } else {
      const session = inboundMap.get(transferId);
      item.status = 'cancelled';
      if (session) {
        session.cancelled = true;
        session.writer?.abort().catch(() => undefined);
        inboundMap.delete(transferId);
      }
      sendPeerJson(item.peerId, {
        kind: 'file_cancel',
        transferId,
        fromPeerId: room.value.selfPeerId,
        reason: 'Cancelled by receiver',
      });
    }
    releaseWakeLockIfIdle();
  }

  function retryTransfer(transferId: string): void {
    if (!room.value) return;
    const cached = outboundFileCache.get(transferId);
    if (!cached) return;
    const peer = room.value.peers.find((p) => p.peerId === cached.targetPeerId);
    if (!peer) {
      lastError.value = 'Target peer is no longer in the room.';
      return;
    }
    queueSingleFileTransfer(cached.file, peer);
  }

  function handlePeerDataMessage(fromPeerId: string, msg: PeerDataMessage): void {
    if (!room.value) return;
    const peer = room.value.peers.find((p) => p.peerId === fromPeerId);
    const displayName = peer?.name ?? 'Peer';

    switch (msg.kind) {
      case 'text': {
        feed.value.unshift({
          id: msg.id || makeId('msg'),
          kind: 'text',
          direction: 'received',
          fromPeerId,
          fromName: displayName,
          text: msg.text,
          links: extractUrlsFromText(msg.text),
          timestamp: msg.sentAt || Date.now(),
        });
        break;
      }

      case 'link': {
        // Backward compatibility: older peers may still send a discrete link message.
        // Fold it into the unified text item so it renders with a link attachment.
        const safeUrl = extractHttpUrl(msg.url);
        if (!safeUrl) return;
        let host = '';
        try {
          host = new URL(safeUrl).hostname;
        } catch {
          host = '';
        }
        feed.value.unshift({
          id: msg.id || makeId('msg'),
          kind: 'text',
          direction: 'received',
          fromPeerId,
          fromName: displayName,
          text: safeUrl,
          links: [{ raw: safeUrl, url: safeUrl, host }],
          timestamp: msg.sentAt || Date.now(),
        });
        break;
      }

      case 'file_offer': {
        const safeName = sanitizeFilename(msg.name);
        const session: InboundSession = {
          transferId: msg.transferId,
          fromPeerId,
          name: safeName,
          size: msg.size,
          mimeType: msg.mimeType || 'application/octet-stream',
          expectedChunks: msg.totalChunks,
          receivedChunks: 0,
          bytesReceived: 0,
          startedAt: performance.now(),
          lastProgressAt: 0,
          hasher: new Sha256(),
          writer: null,
          writeChain: Promise.resolve(),
          cancelled: false,
        };
        inboundMap.set(msg.transferId, session);

        feed.value.unshift({
          id: msg.transferId,
          kind: 'file',
          transferId: msg.transferId,
          direction: 'received',
          peerId: fromPeerId,
          peerName: displayName,
          name: safeName,
          size: msg.size,
          mimeType: session.mimeType,
          chunkSize: msg.chunkSize,
          totalChunks: msg.totalChunks,
          bytesTransferred: 0,
          speedBps: 0,
          status: 'waiting_accept',
          integrity: 'pending',
          timestamp: msg.sentAt || Date.now(),
        });

        // Auto-accept into OPFS or Blob unless user explicitly chose Save-Location prompt mode
        if (!(preferDirectDiskStream.value && storageCaps.supportsFileSystemAccess)) {
          void acceptIncomingFile(msg.transferId, false);
        }
        break;
      }

      case 'file_accept': {
        void startOutboundStream(msg.transferId);
        break;
      }

      case 'file_reject': {
        const item = findFileItem(msg.transferId);
        if (item) {
          item.status = 'rejected';
          item.error = msg.reason || 'Declined by receiver';
        }
        outboundMap.delete(msg.transferId);
        releaseWakeLockIfIdle();
        break;
      }

      case 'file_complete': {
        const session = inboundMap.get(msg.transferId);
        const item = findFileItem(msg.transferId);
        if (!session || !item || session.cancelled) return;

        item.status = 'verifying';
        session.writeChain = session.writeChain
          .then(async () => {
            if (session.cancelled || !session.writer) return;
            const actualSha = session.hasher.digestHex();
            const ok = actualSha === msg.sha256;
            const result = await session.writer.finalize();

            item.bytesTransferred = session.bytesReceived;
            item.sha256 = actualSha;
            item.integrity = ok ? 'verified' : 'mismatch';
            item.status = ok ? 'completed' : 'failed';
            item.savedDirectly = result.savedDirectly;
            item.downloadUrl = result.downloadUrl;
            if (!ok) {
              item.error = 'SHA-256 integrity verification failed.';
            }

            sendPeerJson(fromPeerId, {
              kind: 'file_verified',
              transferId: msg.transferId,
              ok,
              actualSha256: actualSha,
              error: ok ? undefined : 'Checksum mismatch',
              fromPeerId: room.value!.selfPeerId,
            });

            if (ok && autoDownloadOnComplete.value && result.downloadUrl && !result.savedDirectly) {
              triggerBrowserDownload(result.downloadUrl, item.name);
            }
          })
          .catch((err) => {
            item.status = 'failed';
            item.error = err instanceof Error ? err.message : 'Failed to finalize file';
          })
          .finally(() => {
            inboundMap.delete(msg.transferId);
            releaseWakeLockIfIdle();
          });
        break;
      }

      case 'file_verified': {
        const item = findFileItem(msg.transferId);
        if (item) {
          item.integrity = msg.ok ? 'verified' : 'mismatch';
          item.status = msg.ok ? 'completed' : 'failed';
          if (!msg.ok && msg.error) {
            item.error = msg.error;
          }
        }
        break;
      }

      case 'file_cancel': {
        const item = findFileItem(msg.transferId);
        if (item) {
          item.status = 'cancelled';
          item.error = msg.reason;
        }
        const pending = outboundMap.get(msg.transferId);
        if (pending) {
          pending.abortController.abort();
          outboundMap.delete(msg.transferId);
        }
        const session = inboundMap.get(msg.transferId);
        if (session) {
          session.cancelled = true;
          session.writer?.abort().catch(() => undefined);
          inboundMap.delete(msg.transferId);
        }
        releaseWakeLockIfIdle();
        break;
      }
    }
  }

  function handleIncomingBinaryChunk(raw: Uint8Array): void {
    const frame = decodeChunkFrame(raw);
    if (!frame) return;

    const session = inboundMap.get(frame.transferId);
    if (!session || session.cancelled || !session.writer) return;

    const chunkCopy = new Uint8Array(frame.payload);
    session.writeChain = session.writeChain
      .then(async () => {
        if (session.cancelled || !session.writer) return;
        session.hasher.update(chunkCopy);
        await session.writer.writeChunk(chunkCopy);

        session.receivedChunks++;
        session.bytesReceived += chunkCopy.byteLength;

        const now = performance.now();
        if (
          now - session.lastProgressAt >= 80 ||
          session.receivedChunks >= session.expectedChunks
        ) {
          session.lastProgressAt = now;
          const elapsedSec = Math.max((now - session.startedAt) / 1000, 0.05);
          const item = findFileItem(session.transferId);
          if (item) {
            item.bytesTransferred = session.bytesReceived;
            item.speedBps = session.bytesReceived / elapsedSec;
          }
        }
      })
      .catch((err) => {
        session.cancelled = true;
        const item = findFileItem(session.transferId);
        if (item) {
          item.status = 'failed';
          item.error = err instanceof Error ? err.message : 'Write failed';
        }
        inboundMap.delete(session.transferId);
        releaseWakeLockIfIdle();
      });
  }

  function findFileItem(transferId: string) {
    return feed.value.find(
      (item): item is Extract<FeedItem, { kind: 'file' }> =>
        item.kind === 'file' && item.transferId === transferId,
    );
  }

  function cancelTransfersWithPeer(peerId: string, reason: string): void {
    for (const item of feed.value) {
      if (
        item.kind === 'file' &&
        item.peerId === peerId &&
        (item.status === 'waiting_accept' ||
          item.status === 'transferring' ||
          item.status === 'verifying')
      ) {
        item.status = 'cancelled';
        item.error = reason;
      }
    }
    for (const [id, pending] of outboundMap.entries()) {
      if (pending.targetPeerId === peerId) {
        pending.abortController.abort();
        outboundMap.delete(id);
      }
    }
    for (const [id, session] of inboundMap.entries()) {
      if (session.fromPeerId === peerId) {
        session.cancelled = true;
        session.writer?.abort().catch(() => undefined);
        inboundMap.delete(id);
      }
    }
    releaseWakeLockIfIdle();
  }

  function resetInFlightTransfers(reason: string): void {
    for (const [id, pending] of outboundMap.entries()) {
      pending.abortController.abort();
      outboundMap.delete(id);
      const item = findFileItem(id);
      if (item && item.status !== 'completed') {
        item.status = 'cancelled';
        item.error = reason;
      }
    }
    for (const [id, session] of inboundMap.entries()) {
      session.cancelled = true;
      session.writer?.abort().catch(() => undefined);
      inboundMap.delete(id);
      const item = findFileItem(id);
      if (item && item.status !== 'completed') {
        item.status = 'cancelled';
        item.error = reason;
      }
    }
    releaseWakeLockIfIdle();
  }

  function cleanupRoomSession(clearUrlParam = true): void {
    resetInFlightTransfers('Left room.');
    rtcMesh.setActive(false);
    for (const key of Object.keys(rtcStates)) {
      delete rtcStates[key];
    }
    for (const item of feed.value) {
      if (item.kind === 'file' && item.downloadUrl) {
        URL.revokeObjectURL(item.downloadUrl);
      }
    }
    feed.value = [];
    outboundFileCache.clear();
    room.value = null;
    pinPrompt.required = false;
    pinPrompt.roomCode = '';
    diagnosticNote.value = null;
    if (clearUrlParam) {
      syncUrlRoomParam(null);
    }
  }

  async function acquireWakeLock(): Promise<void> {
    if (wakeLockSentinel) return;
    const nav = navigator as Navigator & {
      wakeLock?: { request(type: 'screen'): Promise<{ release: () => Promise<void> }> };
    };
    if (nav.wakeLock) {
      try {
        wakeLockSentinel = await nav.wakeLock.request('screen');
      } catch {
        // Ignore when battery saver or permission denies wake lock
      }
    }
  }

  function releaseWakeLockIfIdle(): void {
    if (!hasActiveTransfers.value && wakeLockSentinel) {
      wakeLockSentinel.release().catch(() => undefined);
      wakeLockSentinel = null;
    }
  }

  onBeforeUnmount(() => {
    clearInterval(ttlTimer);
    cleanupRoomSession(false);
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  });

  return {
    storageCaps,
    peerName,
    room,
    remotePeers,
    isCreator,
    wsConnected,
    wsConnecting,
    lastError,
    diagnosticNote,
    pinPrompt,
    preferDirectDiskStream,
    autoDownloadOnComplete,
    rtcStates,
    feed,
    remainingTtlSec,
    hasActiveTransfers,
    connectionStatus,
    shareUrl,
    createRoom,
    joinRoom,
    leaveRoom,
    closeRoom,
    switchTransport,
    pairingActive,
    startPairing,
    stopPairing,
    retryWebRtc,
    sendTextOrLink,
    sendFiles,
    acceptIncomingFile,
    rejectIncomingFile,
    cancelTransfer,
    retryTransfer,
  };
}
