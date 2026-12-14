export type TransportMode = 'webrtc' | 'websocket';

export const MAX_ROOM_PEERS = 4;
export const ROOM_TTL_MS = 15 * 60 * 1000; // 15 minutes inactivity TTL
export const ROOM_SWEEP_INTERVAL_MS = 30 * 1000;

export const ROOM_CODE_LENGTH = 4;
export const ROOM_CODE_ALPHABET = '0123456789';

export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 8;
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 60 * 1000;

export const DEFAULT_CHUNK_SIZE = 32 * 1024; // 32 KB: safe for WebRTC SCTP & WebSocket
export const WEBRTC_HIGH_WATERMARK = 1024 * 1024; // 1 MB
export const WEBRTC_LOW_WATERMARK = 256 * 1024; // 256 KB
export const WS_HIGH_WATERMARK = 1024 * 1024; // 1 MB
export const WS_LOW_WATERMARK = 256 * 1024; // 256 KB

export const MAX_TEXT_LENGTH = 64 * 1024;
export const MAX_PEER_NAME_LENGTH = 32;

export const DEFAULT_ICE_SERVERS: ReadonlyArray<{ urls: string | string[] }> = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];
