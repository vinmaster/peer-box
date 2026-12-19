import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import {
  MAX_ROOM_PEERS,
  MAX_TEXT_LENGTH,
  PIN_LOCKOUT_MS,
  PIN_MAX_ATTEMPTS,
  ROOM_CODE_LENGTH,
  ROOM_TTL_MS,
  decodeChunkFrame,
  encodeChunkFrame,
  extractHttpUrl,
  isValidPin,
  normalizeRoomCode,
  sanitizeFilename,
  sanitizePeerName,
  type ClientToServerMessage,
  type PeerDataMessage,
  type PeerInfo,
  type RoomStatePayload,
  type ServerToClientMessage,
  type TransportMode,
} from '@sharing/shared';

export interface PeerTransport {
  readonly id: string;
  readonly clientKey: string;
  sendJson(msg: ServerToClientMessage): void;
  sendBinary(data: Uint8Array): void;
}

interface RoomPeer extends PeerInfo {
  transport: PeerTransport;
}

interface PinAttemptState {
  failures: number;
  lockoutUntil: number;
}

const DEFAULT_DORMANT_HOST_GRACE_MS = 30_000;

interface Room {
  code: string;
  pinHash: Buffer | null;
  pinSalt: Buffer | null;
  hostTokenHash: Buffer | null;
  activeHostPeerId: string | null;
  transportMode: TransportMode;
  expiresAt: number;
  peers: Map<string, RoomPeer>;
  pinAttempts: Map<string, PinAttemptState>;
}

interface DormantRoom {
  room: Room;
  graceUntil: number;
}

function hashPin(pin: string, salt: Buffer): Buffer {
  return createHash('sha256').update(salt).update(pin).digest();
}

function hashSecret(secret: string): Buffer {
  return createHash('sha256').update(secret).digest();
}

function isMatchingHostToken(room: Room, hostToken?: string): boolean {
  if (!room.hostTokenHash || typeof hostToken !== 'string') return false;
  const trimmed = hostToken.trim();
  if (!trimmed) return false;
  return timingSafeEqual(hashSecret(trimmed), room.hostTokenHash);
}

function generateId(prefix: string): string {
  return `${prefix}_${randomBytes(8).toString('hex')}`;
}

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly dormantRooms = new Map<string, DormantRoom>();
  private readonly peerToRoom = new Map<string, string>();
  private readonly pairingHosts = new Map<string, PeerTransport>();
  private readonly pairingJoiners = new Map<string, { transport: PeerTransport; peerName: string }>();
  private readonly pairingGrants = new Map<string, string>();
  private readonly nowFn: () => number;
  private readonly ttlMs: number;
  private readonly dormantHostGraceMs: number;

  constructor(options?: { now?: () => number; ttlMs?: number; dormantHostGraceMs?: number }) {
    this.nowFn = options?.now ?? (() => Date.now());
    this.ttlMs = options?.ttlMs ?? ROOM_TTL_MS;
    this.dormantHostGraceMs = options?.dormantHostGraceMs ?? DEFAULT_DORMANT_HOST_GRACE_MS;
  }

  get activeRoomCount(): number {
    return this.rooms.size;
  }

  get activePeerCount(): number {
    return this.peerToRoom.size;
  }

  handleDisconnect(transport: PeerTransport): void {
    this.leaveRoom(transport, { allowDormant: true });
  }

  handleJsonMessage(transport: PeerTransport, msg: ClientToServerMessage): void {
    const now = this.nowFn();
    switch (msg.type) {
      case 'create_room':
        this.createRoom(transport, msg, now);
        break;
      case 'join_room':
        this.joinRoom(transport, msg, now);
        break;
      case 'leave_room':
        this.leaveRoom(transport, { allowDormant: false });
        break;
      case 'close_room':
        this.closeRoom(transport);
        break;
      case 'switch_transport':
        this.switchTransport(transport, msg.transportMode, now);
        break;
      case 'start_pairing':
        this.startPairing(transport, msg, now);
        break;
      case 'stop_pairing':
        this.stopPairing(transport.id);
        break;
      case 'rtc_offer':
        this.relaySignaling(transport, msg.toPeerId, {
          type: 'rtc_offer',
          fromPeerId: transport.id,
          sdp: msg.sdp,
        }, now);
        break;
      case 'rtc_answer':
        this.relaySignaling(transport, msg.toPeerId, {
          type: 'rtc_answer',
          fromPeerId: transport.id,
          sdp: msg.sdp,
        }, now);
        break;
      case 'rtc_ice_candidate':
        this.relaySignaling(transport, msg.toPeerId, {
          type: 'rtc_ice_candidate',
          fromPeerId: transport.id,
          candidate: msg.candidate,
        }, now);
        break;
      case 'ws_data':
        this.relayWsData(transport, msg.toPeerId, msg.payload, now);
        break;
      default:
        transport.sendJson({
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'Unsupported message type.',
        });
    }
  }

  handleBinaryMessage(transport: PeerTransport, raw: Uint8Array): void {
    const now = this.nowFn();
    const room = this.getPeerRoom(transport.id, now);
    if (!room) {
      transport.sendJson({
        type: 'error',
        code: 'NOT_IN_ROOM',
        message: 'You are not in an active room.',
      });
      return;
    }

    if (room.transportMode !== 'websocket') {
      return;
    }

    const decoded = decodeChunkFrame(raw);
    if (!decoded) {
      transport.sendJson({
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Malformed binary chunk frame.',
      });
      return;
    }

    room.expiresAt = now + this.ttlMs;

    // Ensure fromPeerId matches authenticated socket peerId so peers cannot spoof sender identity
    const outbound =
      decoded.fromPeerId === transport.id
        ? raw
        : encodeChunkFrame({
            ...decoded,
            fromPeerId: transport.id,
          });

    if (decoded.toPeerId === '*') {
      for (const peer of room.peers.values()) {
        if (peer.peerId !== transport.id) {
          peer.transport.sendBinary(outbound);
        }
      }
    } else {
      const target = room.peers.get(decoded.toPeerId);
      if (target && target.peerId !== transport.id) {
        target.transport.sendBinary(outbound);
      }
    }
  }

  sweepExpiredRooms(): number {
    const now = this.nowFn();
    let swept = 0;
    for (const [code, room] of this.rooms.entries()) {
      if (now >= room.expiresAt) {
        this.destroyRoom(code, 'expired');
        swept++;
      }
    }
    for (const [code, dormant] of this.dormantRooms.entries()) {
      if (now >= dormant.graceUntil || now >= dormant.room.expiresAt) {
        this.dormantRooms.delete(code);
      }
    }
    return swept;
  }

  private generateRoomCode(): string {
    const maxVal = 10 ** ROOM_CODE_LENGTH;
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = randomInt(0, maxVal).toString().padStart(ROOM_CODE_LENGTH, '0');
      if (!this.rooms.has(code) && !this.dormantRooms.has(code)) {
        return code;
      }
    }
    for (let i = 0; i < maxVal; i++) {
      const code = i.toString().padStart(ROOM_CODE_LENGTH, '0');
      if (!this.rooms.has(code) && !this.dormantRooms.has(code)) {
        return code;
      }
    }
    return generateId('RM').toUpperCase().slice(0, 8);
  }

  private createRoom(
    transport: PeerTransport,
    msg: Extract<ClientToServerMessage, { type: 'create_room' }>,
    now: number,
  ): void {
    // Leave any existing room first
    if (this.peerToRoom.has(transport.id)) {
      this.leaveRoom(transport, { allowDormant: false });
    }

    let pinHash: Buffer | null = null;
    let pinSalt: Buffer | null = null;
    if (msg.pin !== undefined && msg.pin.trim() !== '') {
      const trimmedPin = msg.pin.trim();
      if (!isValidPin(trimmedPin)) {
        transport.sendJson({
          type: 'error',
          code: 'INVALID_MESSAGE',
          message: 'PIN must be 4-8 alphanumeric characters.',
        });
        return;
      }
      pinSalt = randomBytes(16);
      pinHash = hashPin(trimmedPin, pinSalt);
    }

    const transportMode: TransportMode = msg.transportMode === 'websocket' ? 'websocket' : 'webrtc';
    const roomCode = this.generateRoomCode();
    const hostToken = randomBytes(24).toString('hex');
    const peer: RoomPeer = {
      peerId: transport.id,
      name: sanitizePeerName(msg.peerName),
      isCreator: true,
      joinedAt: now,
      transport,
    };

    const room: Room = {
      code: roomCode,
      pinHash,
      pinSalt,
      hostTokenHash: hashSecret(hostToken),
      activeHostPeerId: transport.id,
      transportMode,
      expiresAt: now + this.ttlMs,
      peers: new Map([[transport.id, peer]]),
      pinAttempts: new Map(),
    };

    this.rooms.set(roomCode, room);
    this.peerToRoom.set(transport.id, roomCode);

    transport.sendJson({
      type: 'room_created',
      room: this.serializeRoom(room, transport.id),
      hostToken,
    });
  }

  private startPairing(
    transport: PeerTransport,
    msg: Extract<ClientToServerMessage, { type: 'start_pairing' }>,
    now: number,
  ): void {
    this.stopPairing(transport.id);

    if (msg.role === 'host') {
      const room = this.getPeerRoom(transport.id, now);
      const self = room?.peers.get(transport.id);
      if (!room || !self) {
        transport.sendJson({
          type: 'error',
          code: 'NOT_IN_ROOM',
          message: 'You are not in an active room.',
        });
        return;
      }
      if (!self.isCreator) {
        transport.sendJson({
          type: 'error',
          code: 'FORBIDDEN',
          message: 'Only the room host can start pairing.',
        });
        return;
      }
      this.pairingHosts.set(transport.id, transport);
    } else if (msg.role === 'joiner') {
      this.pairingJoiners.set(transport.id, {
        transport,
        peerName: sanitizePeerName(msg.peerName),
      });
    } else {
      transport.sendJson({
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Invalid pairing role.',
      });
      return;
    }

    this.matchPairing(now);
  }

  private stopPairing(peerId: string): void {
    this.pairingHosts.delete(peerId);
    this.pairingJoiners.delete(peerId);
    this.pairingGrants.delete(peerId);
  }

  private matchPairing(now: number): void {
    for (const [hostId, hostTransport] of [...this.pairingHosts.entries()]) {
      if (this.pairingJoiners.size === 0) return;

      const room = this.getPeerRoom(hostId, now);
      const hostPeer = room?.peers.get(hostId);
      if (!room || !hostPeer?.isCreator) {
        this.pairingHosts.delete(hostId);
        continue;
      }

      if (room.peers.size >= MAX_ROOM_PEERS) {
        this.pairingHosts.delete(hostId);
        hostTransport.sendJson({
          type: 'error',
          code: 'ROOM_FULL',
          message: `Room is full (max ${MAX_ROOM_PEERS} devices).`,
        });
        continue;
      }

      const [joinerId, joiner] = [...this.pairingJoiners.entries()][0]!;
      this.pairingJoiners.delete(joinerId);
      this.pairingHosts.delete(hostId);
      this.pairingGrants.set(joinerId, room.code);

      hostTransport.sendJson({
        type: 'pairing_matched',
        roomCode: room.code,
        peerName: joiner.peerName,
      });
      joiner.transport.sendJson({
        type: 'pairing_matched',
        roomCode: room.code,
      });
    }
  }

  private joinRoom(
    transport: PeerTransport,
    msg: Extract<ClientToServerMessage, { type: 'join_room' }>,
    now: number,
  ): void {
    const roomCode = normalizeRoomCode(msg.roomCode);
    const hasPairingGrant = this.pairingGrants.get(transport.id) === roomCode;
    this.pairingGrants.delete(transport.id);
    let room = this.rooms.get(roomCode);
    if (!room) {
      const dormant = this.dormantRooms.get(roomCode);
      if (dormant) {
        if (now >= dormant.graceUntil || now >= dormant.room.expiresAt) {
          this.dormantRooms.delete(roomCode);
        } else if (isMatchingHostToken(dormant.room, msg.hostToken)) {
          this.dormantRooms.delete(roomCode);
          dormant.room.expiresAt = now + this.ttlMs;
          this.rooms.set(roomCode, dormant.room);
          room = dormant.room;
        }
      }
    }

    if (!room || now >= room.expiresAt) {
      if (room) {
        this.destroyRoom(roomCode, 'expired');
      }
      transport.sendJson({
        type: 'error',
        code: 'ROOM_NOT_FOUND',
        message: 'Room not found or has expired.',
      });
      return;
    }

    if (room.peers.has(transport.id)) {
      transport.sendJson({
        type: 'room_joined',
        room: this.serializeRoom(room, transport.id),
      });
      return;
    }

    const isHostReclaim = isMatchingHostToken(room, msg.hostToken);

    // If the host refreshed before the previous WebSocket closed, replace the stale host peer first
    if (isHostReclaim && room.activeHostPeerId && room.activeHostPeerId !== transport.id) {
      const staleHostId = room.activeHostPeerId;
      if (room.peers.has(staleHostId)) {
        room.peers.delete(staleHostId);
        this.peerToRoom.delete(staleHostId);
        for (const existing of room.peers.values()) {
          existing.transport.sendJson({
            type: 'peer_left',
            peerId: staleHostId,
            expiresAt: room.expiresAt,
          });
        }
      }
      room.activeHostPeerId = null;
    }

    if (room.peers.size >= MAX_ROOM_PEERS) {
      transport.sendJson({
        type: 'error',
        code: 'ROOM_FULL',
        message: `Room is full (max ${MAX_ROOM_PEERS} devices).`,
      });
      return;
    }

    if (!isHostReclaim && !hasPairingGrant && room.pinHash && room.pinSalt) {
      const attemptState = room.pinAttempts.get(transport.clientKey);
      if (attemptState && attemptState.lockoutUntil > now) {
        const retryAfterSec = Math.ceil((attemptState.lockoutUntil - now) / 1000);
        transport.sendJson({
          type: 'error',
          code: 'PIN_LOCKED',
          message: `Too many failed PIN attempts. Try again in ${retryAfterSec}s.`,
          retryAfterSec,
        });
        return;
      }

      const providedPin = msg.pin?.trim() ?? '';
      if (!providedPin) {
        transport.sendJson({
          type: 'pin_required',
          roomCode,
          reason: 'missing',
          attemptsRemaining: PIN_MAX_ATTEMPTS - (attemptState?.failures ?? 0),
        });
        return;
      }

      const candidateHash = hashPin(providedPin, room.pinSalt);
      const isMatch = timingSafeEqual(candidateHash, room.pinHash);
      if (!isMatch) {
        const prevFailures =
          attemptState && attemptState.lockoutUntil <= now ? attemptState.failures : 0;
        const failures = prevFailures + 1;
        if (failures >= PIN_MAX_ATTEMPTS) {
          room.pinAttempts.set(transport.clientKey, {
            failures: 0,
            lockoutUntil: now + PIN_LOCKOUT_MS,
          });
          const retryAfterSec = Math.ceil(PIN_LOCKOUT_MS / 1000);
          transport.sendJson({
            type: 'error',
            code: 'PIN_LOCKED',
            message: `Too many failed PIN attempts. Locked for ${retryAfterSec}s.`,
            retryAfterSec,
          });
        } else {
          room.pinAttempts.set(transport.clientKey, {
            failures,
            lockoutUntil: 0,
          });
          transport.sendJson({
            type: 'pin_required',
            roomCode,
            reason: 'invalid',
            attemptsRemaining: PIN_MAX_ATTEMPTS - failures,
          });
        }
        return;
      }

      room.pinAttempts.delete(transport.clientKey);
    }

    if (this.peerToRoom.has(transport.id)) {
      this.leaveRoom(transport, { allowDormant: false });
    }

    if (isHostReclaim) {
      for (const existing of room.peers.values()) {
        existing.isCreator = false;
      }
      room.activeHostPeerId = transport.id;
    }

    room.expiresAt = now + this.ttlMs;
    const peer: RoomPeer = {
      peerId: transport.id,
      name: sanitizePeerName(msg.peerName),
      isCreator: isHostReclaim,
      joinedAt: now,
      transport,
    };

    // Notify existing peers first
    const publicPeer: PeerInfo = {
      peerId: peer.peerId,
      name: peer.name,
      isCreator: peer.isCreator,
      joinedAt: peer.joinedAt,
    };
    for (const existing of room.peers.values()) {
      existing.transport.sendJson({
        type: 'peer_joined',
        peer: publicPeer,
        expiresAt: room.expiresAt,
      });
    }

    room.peers.set(transport.id, peer);
    this.peerToRoom.set(transport.id, roomCode);

    transport.sendJson({
      type: 'room_joined',
      room: this.serializeRoom(room, transport.id),
    });
  }

  private leaveRoom(transport: PeerTransport, options?: { allowDormant?: boolean }): void {
    this.stopPairing(transport.id);
    const roomCode = this.peerToRoom.get(transport.id);
    if (!roomCode) return;

    this.peerToRoom.delete(transport.id);
    const room = this.rooms.get(roomCode);
    if (!room) return;

    const leaving = room.peers.get(transport.id);
    room.peers.delete(transport.id);
    if (transport.id === room.activeHostPeerId) {
      room.activeHostPeerId = null;
    }
    if (!options?.allowDormant && leaving?.isCreator) {
      room.hostTokenHash = null;
    }

    if (room.peers.size === 0) {
      this.rooms.delete(roomCode);
      if (options?.allowDormant && leaving?.isCreator && room.hostTokenHash) {
        const now = this.nowFn();
        this.dormantRooms.set(roomCode, {
          room,
          graceUntil: now + this.dormantHostGraceMs,
        });
      }
      return;
    }

    // If creator left, promote longest-standing peer so someone can manage/close the room
    let newCreatorPeerId: string | undefined;
    if (leaving?.isCreator) {
      const nextCreator = room.peers.values().next().value;
      if (nextCreator) {
        nextCreator.isCreator = true;
        newCreatorPeerId = nextCreator.peerId;
      }
    }

    const now = this.nowFn();
    room.expiresAt = now + this.ttlMs;
    for (const peer of room.peers.values()) {
      peer.transport.sendJson({
        type: 'peer_left',
        peerId: transport.id,
        expiresAt: room.expiresAt,
        ...(newCreatorPeerId ? { newCreatorPeerId } : {}),
      });
    }
  }

  private closeRoom(transport: PeerTransport): void {
    const roomCode = this.peerToRoom.get(transport.id);
    if (!roomCode) {
      transport.sendJson({
        type: 'error',
        code: 'NOT_IN_ROOM',
        message: 'You are not in an active room.',
      });
      return;
    }
    const room = this.rooms.get(roomCode);
    if (!room) return;

    const peer = room.peers.get(transport.id);
    if (!peer?.isCreator) {
      transport.sendJson({
        type: 'error',
        code: 'FORBIDDEN',
        message: 'Only the room creator can close the room for everyone.',
      });
      return;
    }

    this.destroyRoom(roomCode, 'closed_by_creator');
  }

  private switchTransport(transport: PeerTransport, mode: TransportMode, now: number): void {
    if (mode !== 'webrtc' && mode !== 'websocket') {
      transport.sendJson({
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Invalid transport mode.',
      });
      return;
    }

    const room = this.getPeerRoom(transport.id, now);
    if (!room) {
      transport.sendJson({
        type: 'error',
        code: 'NOT_IN_ROOM',
        message: 'You are not in an active room.',
      });
      return;
    }

    room.transportMode = mode;
    room.expiresAt = now + this.ttlMs;

    for (const peer of room.peers.values()) {
      peer.transport.sendJson({
        type: 'transport_switched',
        transportMode: mode,
        byPeerId: transport.id,
        expiresAt: room.expiresAt,
      });
    }
  }

  private relaySignaling(
    transport: PeerTransport,
    toPeerId: string,
    outbound: ServerToClientMessage,
    now: number,
  ): void {
    const room = this.getPeerRoom(transport.id, now);
    if (!room) {
      transport.sendJson({
        type: 'error',
        code: 'NOT_IN_ROOM',
        message: 'You are not in an active room.',
      });
      return;
    }

    const target = room.peers.get(toPeerId);
    if (!target || target.peerId === transport.id) {
      transport.sendJson({
        type: 'error',
        code: 'PEER_NOT_FOUND',
        message: 'Target peer is no longer in the room.',
      });
      return;
    }

    room.expiresAt = now + this.ttlMs;
    target.transport.sendJson(outbound);
  }

  private relayWsData(
    transport: PeerTransport,
    toPeerId: string,
    payload: PeerDataMessage,
    now: number,
  ): void {
    const room = this.getPeerRoom(transport.id, now);
    if (!room) {
      transport.sendJson({
        type: 'error',
        code: 'NOT_IN_ROOM',
        message: 'You are not in an active room.',
      });
      return;
    }

    if (room.transportMode !== 'websocket') {
      transport.sendJson({
        type: 'error',
        code: 'MODE_MISMATCH',
        message: 'Room is currently in WebRTC mode.',
      });
      return;
    }

    const sender = room.peers.get(transport.id);
    if (!sender) return;

    const sanitizedPayload = this.sanitizePeerData(payload, sender);
    if (!sanitizedPayload) {
      transport.sendJson({
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'Invalid or unsafe payload.',
      });
      return;
    }

    room.expiresAt = now + this.ttlMs;

    const outbound: ServerToClientMessage = {
      type: 'ws_data',
      fromPeerId: sender.peerId,
      payload: sanitizedPayload,
    };

    if (toPeerId === '*') {
      for (const peer of room.peers.values()) {
        if (peer.peerId !== sender.peerId) {
          peer.transport.sendJson(outbound);
        }
      }
    } else {
      const target = room.peers.get(toPeerId);
      if (target && target.peerId !== sender.peerId) {
        target.transport.sendJson(outbound);
      }
    }
  }

  private sanitizePeerData(payload: PeerDataMessage, sender: RoomPeer): PeerDataMessage | null {
    if (!payload || typeof payload !== 'object' || typeof payload.kind !== 'string') {
      return null;
    }

    switch (payload.kind) {
      case 'text': {
        if (typeof payload.text !== 'string' || payload.text.length === 0 || payload.text.length > MAX_TEXT_LENGTH) {
          return null;
        }
        return {
          ...payload,
          fromPeerId: sender.peerId,
          fromName: sender.name,
        };
      }
      case 'link': {
        const safeUrl = typeof payload.url === 'string' ? extractHttpUrl(payload.url) : null;
        if (!safeUrl) return null;
        return {
          ...payload,
          url: safeUrl,
          fromPeerId: sender.peerId,
          fromName: sender.name,
        };
      }
      case 'file_offer': {
        if (typeof payload.name !== 'string' || typeof payload.size !== 'number' || payload.size < 0) {
          return null;
        }
        return {
          ...payload,
          name: sanitizeFilename(payload.name),
          fromPeerId: sender.peerId,
          fromName: sender.name,
        };
      }
      case 'file_accept':
      case 'file_reject':
      case 'file_complete':
      case 'file_verified':
      case 'file_cancel':
        return {
          ...payload,
          fromPeerId: sender.peerId,
        };
      default:
        return null;
    }
  }

  private getPeerRoom(peerId: string, now: number): Room | null {
    const roomCode = this.peerToRoom.get(peerId);
    if (!roomCode) return null;
    const room = this.rooms.get(roomCode);
    if (!room) {
      this.peerToRoom.delete(peerId);
      return null;
    }
    if (now >= room.expiresAt) {
      this.destroyRoom(roomCode, 'expired');
      return null;
    }
    return room;
  }

  private destroyRoom(roomCode: string, reason: 'closed_by_creator' | 'expired' | 'empty'): void {
    this.dormantRooms.delete(roomCode);
    const room = this.rooms.get(roomCode);
    if (!room) return;
    this.rooms.delete(roomCode);

    for (const peer of room.peers.values()) {
      this.peerToRoom.delete(peer.peerId);
      peer.transport.sendJson({
        type: 'room_closed',
        reason,
      });
    }
    room.peers.clear();
  }

  private serializeRoom(room: Room, selfPeerId: string): RoomStatePayload {
    const peers: PeerInfo[] = [];
    for (const peer of room.peers.values()) {
      peers.push({
        peerId: peer.peerId,
        name: peer.name,
        isCreator: peer.isCreator,
        joinedAt: peer.joinedAt,
      });
    }
    return {
      roomCode: room.code,
      hasPin: room.pinHash !== null,
      transportMode: room.transportMode,
      expiresAt: room.expiresAt,
      ttlMs: this.ttlMs,
      selfPeerId,
      peers,
    };
  }
}
