import type { TransportMode } from './constants.js';

export interface PeerInfo {
  peerId: string;
  name: string;
  isCreator: boolean;
  joinedAt: number;
}

export interface RoomStatePayload {
  roomCode: string;
  hasPin: boolean;
  transportMode: TransportMode;
  expiresAt: number;
  ttlMs: number;
  selfPeerId: string;
  peers: PeerInfo[];
}

export interface RtcSessionDescriptionPayload {
  type: 'offer' | 'answer';
  sdp: string;
}

export interface RtcIceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

// Structured peer-to-peer / relayed data messages
export type PeerDataMessage =
  | {
      kind: 'text';
      id: string;
      text: string;
      sentAt: number;
      fromPeerId: string;
      fromName: string;
    }
  | {
      kind: 'link';
      id: string;
      url: string;
      sentAt: number;
      fromPeerId: string;
      fromName: string;
    }
  | {
      kind: 'file_offer';
      transferId: string;
      name: string;
      size: number;
      mimeType: string;
      chunkSize: number;
      totalChunks: number;
      sentAt: number;
      fromPeerId: string;
      fromName: string;
    }
  | {
      kind: 'file_accept';
      transferId: string;
      fromPeerId: string;
    }
  | {
      kind: 'file_reject';
      transferId: string;
      fromPeerId: string;
      reason?: string;
    }
  | {
      kind: 'file_complete';
      transferId: string;
      sha256: string;
      totalBytes: number;
      totalChunks: number;
      fromPeerId: string;
    }
  | {
      kind: 'file_verified';
      transferId: string;
      ok: boolean;
      actualSha256?: string;
      error?: string;
      fromPeerId: string;
    }
  | {
      kind: 'file_cancel';
      transferId: string;
      fromPeerId: string;
      reason?: string;
    };

// Client -> Server signaling & WebSocket transport messages
export type ClientToServerMessage =
  | {
      type: 'create_room';
      peerName: string;
      transportMode: TransportMode;
      pin?: string;
    }
  | {
      type: 'join_room';
      roomCode: string;
      peerName: string;
      pin?: string;
      hostToken?: string;
    }
  | {
      type: 'leave_room';
    }
  | {
      type: 'close_room';
    }
  | {
      type: 'switch_transport';
      transportMode: TransportMode;
    }
  | {
      type: 'start_pairing';
      role: 'host' | 'joiner';
      peerName?: string;
    }
  | {
      type: 'stop_pairing';
    }
  | {
      type: 'rtc_offer';
      toPeerId: string;
      sdp: RtcSessionDescriptionPayload;
    }
  | {
      type: 'rtc_answer';
      toPeerId: string;
      sdp: RtcSessionDescriptionPayload;
    }
  | {
      type: 'rtc_ice_candidate';
      toPeerId: string;
      candidate: RtcIceCandidatePayload;
    }
  | {
      type: 'ws_data';
      toPeerId: string; // '*' for broadcast to all other room peers, or specific peerId
      payload: PeerDataMessage;
    };

// Server -> Client signaling & WebSocket transport messages
export type ServerToClientMessage =
  | {
      type: 'room_created';
      room: RoomStatePayload;
      hostToken: string;
    }
  | {
      type: 'room_joined';
      room: RoomStatePayload;
    }
  | {
      type: 'pin_required';
      roomCode: string;
      reason?: 'missing' | 'invalid';
      attemptsRemaining?: number;
      retryAfterSec?: number;
    }
  | {
      type: 'peer_joined';
      peer: PeerInfo;
      expiresAt: number;
    }
  | {
      type: 'peer_left';
      peerId: string;
      expiresAt: number;
      newCreatorPeerId?: string;
    }
  | {
      type: 'transport_switched';
      transportMode: TransportMode;
      byPeerId: string;
      expiresAt: number;
    }
  | {
      type: 'room_closed';
      reason: 'closed_by_creator' | 'expired' | 'empty';
    }
  | {
      type: 'pairing_matched';
      roomCode: string;
      peerName?: string;
    }
  | {
      type: 'rtc_offer';
      fromPeerId: string;
      sdp: RtcSessionDescriptionPayload;
    }
  | {
      type: 'rtc_answer';
      fromPeerId: string;
      sdp: RtcSessionDescriptionPayload;
    }
  | {
      type: 'rtc_ice_candidate';
      fromPeerId: string;
      candidate: RtcIceCandidatePayload;
    }
  | {
      type: 'ws_data';
      fromPeerId: string;
      payload: PeerDataMessage;
    }
  | {
      type: 'error';
      code:
        | 'ROOM_NOT_FOUND'
        | 'ROOM_FULL'
        | 'PIN_LOCKED'
        | 'INVALID_MESSAGE'
        | 'NOT_IN_ROOM'
        | 'FORBIDDEN'
        | 'PEER_NOT_FOUND'
        | 'MODE_MISMATCH';
      message: string;
      retryAfterSec?: number;
    };
