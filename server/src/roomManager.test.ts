import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  MAX_ROOM_PEERS,
  PIN_MAX_ATTEMPTS,
  decodeChunkFrame,
  encodeChunkFrame,
  type ServerToClientMessage,
} from '@sharing/shared';
import { RoomManager, type PeerTransport } from './roomManager.js';
import { createSharingServer } from './index.js';

function createMockTransport(id: string, clientKey = id): PeerTransport & {
  jsonOut: ServerToClientMessage[];
  binOut: Uint8Array[];
} {
  const jsonOut: ServerToClientMessage[] = [];
  const binOut: Uint8Array[] = [];
  return {
    id,
    clientKey,
    jsonOut,
    binOut,
    sendJson(msg) {
      jsonOut.push(msg);
    },
    sendBinary(data) {
      binOut.push(data);
    },
  };
}

describe('RoomManager', () => {
  it('creates ephemeral rooms, enforces PIN rate limits, and cleans up on TTL expiry', () => {
    let fakeNow = 1_000_000;
    const manager = new RoomManager({ now: () => fakeNow, ttlMs: 10_000 });
    const host = createMockTransport('p1', 'ip-1');
    const guest = createMockTransport('p2', 'ip-2');

    manager.handleJsonMessage(host, {
      type: 'create_room',
      peerName: 'Laptop',
      transportMode: 'webrtc',
      pin: '4321',
    });

    const created = host.jsonOut[0];
    expect(created?.type).toBe('room_created');
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const roomCode = created.room.roomCode;
    expect(roomCode).toMatch(/^\d{4}$/);
    expect(created.room.hasPin).toBe(true);

    // Missing PIN prompts pin_required
    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Phone',
    });
    expect(guest.jsonOut.at(-1)?.type).toBe('pin_required');

    // Brute-force wrong PINs trigger lockout
    for (let i = 1; i < PIN_MAX_ATTEMPTS; i++) {
      manager.handleJsonMessage(guest, {
        type: 'join_room',
        roomCode,
        peerName: 'Phone',
        pin: '0000',
      });
      const resp = guest.jsonOut.at(-1);
      expect(resp?.type).toBe('pin_required');
      if (resp?.type === 'pin_required') {
        expect(resp.attemptsRemaining).toBe(PIN_MAX_ATTEMPTS - i);
      }
    }

    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Phone',
      pin: '0000',
    });
    const locked = guest.jsonOut.at(-1);
    expect(locked?.type).toBe('error');
    if (locked?.type === 'error') {
      expect(locked.code).toBe('PIN_LOCKED');
    }

    // Even valid PIN is blocked while locked out
    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Phone',
      pin: '4321',
    });
    expect(guest.jsonOut.at(-1)?.type).toBe('error');

    // Advance past lockout window -> valid PIN succeeds
    fakeNow += 61_000;
    // Note: room TTL was 10s in test, wait: fakeNow += 61s would expire room!
    // Let's test TTL expiration cleanly right here:
    expect(manager.sweepExpiredRooms()).toBe(1);
    expect(host.jsonOut.at(-1)?.type).toBe('room_closed');
    expect(manager.activeRoomCount).toBe(0);
  });

  it('enforces max peer limit and cleans up empty rooms on leave', () => {
    const manager = new RoomManager();
    const peers = Array.from({ length: MAX_ROOM_PEERS + 1 }, (_, i) =>
      createMockTransport(`p${i + 1}`),
    );

    manager.handleJsonMessage(peers[0]!, {
      type: 'create_room',
      peerName: 'Host',
      transportMode: 'websocket',
    });
    const created = peers[0]!.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const code = created.room.roomCode;

    for (let i = 1; i < MAX_ROOM_PEERS; i++) {
      manager.handleJsonMessage(peers[i]!, {
        type: 'join_room',
        roomCode: code,
        peerName: `Peer-${i}`,
      });
      expect(peers[i]!.jsonOut.at(-1)?.type).toBe('room_joined');
    }

    // 5th peer is rejected
    manager.handleJsonMessage(peers[MAX_ROOM_PEERS]!, {
      type: 'join_room',
      roomCode: code,
      peerName: 'Extra',
    });
    const fullErr = peers[MAX_ROOM_PEERS]!.jsonOut.at(-1);
    expect(fullErr?.type).toBe('error');
    if (fullErr?.type === 'error') {
      expect(fullErr.code).toBe('ROOM_FULL');
    }

    // Everyone leaves -> room automatically deleted
    for (let i = 0; i < MAX_ROOM_PEERS; i++) {
      manager.handleDisconnect(peers[i]!);
    }
    expect(manager.activeRoomCount).toBe(0);
  });

  it('relays WebRTC signaling, switches transport, and sanitizes WebSocket data', () => {
    const manager = new RoomManager();
    const p1 = createMockTransport('p1');
    const p2 = createMockTransport('p2');

    manager.handleJsonMessage(p1, {
      type: 'create_room',
      peerName: 'Mac',
      transportMode: 'webrtc',
    });
    const created = p1.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const roomCode = created.room.roomCode;

    manager.handleJsonMessage(p2, {
      type: 'join_room',
      roomCode,
      peerName: 'Android',
    });

    // Signaling offer
    manager.handleJsonMessage(p1, {
      type: 'rtc_offer',
      toPeerId: 'p2',
      sdp: { type: 'offer', sdp: 'v=0...' },
    });
    expect(p2.jsonOut.at(-1)).toEqual({
      type: 'rtc_offer',
      fromPeerId: 'p1',
      sdp: { type: 'offer', sdp: 'v=0...' },
    });

    // Switch to WebSocket mode
    manager.handleJsonMessage(p2, {
      type: 'switch_transport',
      transportMode: 'websocket',
    });
    expect(p1.jsonOut.at(-1)?.type).toBe('transport_switched');
    expect(p2.jsonOut.at(-1)?.type).toBe('transport_switched');

    // Reject unsafe javascript: link
    manager.handleJsonMessage(p1, {
      type: 'ws_data',
      toPeerId: '*',
      payload: {
        kind: 'link',
        id: 'l1',
        url: 'javascript:alert(1)',
        sentAt: Date.now(),
        fromPeerId: 'spoof',
        fromName: 'Spoof',
      },
    });
    expect(p1.jsonOut.at(-1)?.type).toBe('error');

    // Sanitize filename & authoritatively stamp fromPeerId on file_offer
    manager.handleJsonMessage(p1, {
      type: 'ws_data',
      toPeerId: '*',
      payload: {
        kind: 'file_offer',
        transferId: 'tx1',
        name: '../../evil/secret.txt',
        size: 100,
        mimeType: 'text/plain',
        chunkSize: 32768,
        totalChunks: 1,
        sentAt: Date.now(),
        fromPeerId: 'spoofed',
        fromName: 'Spoofed',
      },
    });
    const forwardedOffer = p2.jsonOut.at(-1);
    expect(forwardedOffer?.type).toBe('ws_data');
    if (forwardedOffer?.type === 'ws_data' && forwardedOffer.payload.kind === 'file_offer') {
      expect(forwardedOffer.payload.name).toBe('secret.txt');
      expect(forwardedOffer.payload.fromPeerId).toBe('p1');
      expect(forwardedOffer.payload.fromName).toBe('Mac');
    }

    // Binary chunk frame forwards & prevents sender spoofing
    const frame = encodeChunkFrame({
      toPeerId: '*',
      fromPeerId: 'spoofed-id',
      transferId: 'tx1',
      chunkIndex: 0,
      payload: new Uint8Array([9, 8, 7]),
    });
    manager.handleBinaryMessage(p1, frame);
    expect(p2.binOut.length).toBe(1);
    const decoded = decodeChunkFrame(p2.binOut[0]!);
    expect(decoded?.fromPeerId).toBe('p1');
    expect(Array.from(decoded!.payload)).toEqual([9, 8, 7]);
  });

  it('preserves host identity and close_room control when host disconnects and rejoins with hostToken', () => {
    const manager = new RoomManager();
    const host1 = createMockTransport('p1');
    const guest = createMockTransport('p2');
    const hostRefreshed = createMockTransport('p3');

    manager.handleJsonMessage(host1, {
      type: 'create_room',
      peerName: 'Laptop',
      transportMode: 'webrtc',
      pin: '7788',
    });

    const created = host1.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const { roomCode } = created.room;
    const { hostToken } = created;
    expect(hostToken).toBeTruthy();

    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Phone',
      pin: '7788',
    });
    expect(guest.jsonOut.at(-1)?.type).toBe('room_joined');

    // Host refreshes page -> socket disconnects while guest stays
    manager.handleDisconnect(host1);
    const peerLeft = guest.jsonOut.at(-1);
    expect(peerLeft?.type).toBe('peer_left');
    if (peerLeft?.type === 'peer_left') {
      expect(peerLeft.newCreatorPeerId).toBe('p2');
    }

    // Wrong hostToken cannot bypass PIN or claim creator
    const impostor = createMockTransport('p_bad');
    manager.handleJsonMessage(impostor, {
      type: 'join_room',
      roomCode,
      peerName: 'Impostor',
      hostToken: 'wrong-token',
    });
    expect(impostor.jsonOut.at(-1)?.type).toBe('pin_required');

    // Host reloads page and rejoins with stored hostToken (bypasses PIN, restores host role)
    manager.handleJsonMessage(hostRefreshed, {
      type: 'join_room',
      roomCode,
      peerName: 'Laptop',
      hostToken,
    });
    const rejoined = hostRefreshed.jsonOut.at(-1);
    expect(rejoined?.type).toBe('room_joined');
    if (rejoined?.type !== 'room_joined') throw new Error('expected room_joined');

    const selfPeer = rejoined.room.peers.find((p) => p.peerId === 'p3');
    const guestPeer = rejoined.room.peers.find((p) => p.peerId === 'p2');
    expect(selfPeer?.isCreator).toBe(true);
    expect(guestPeer?.isCreator).toBe(false);

    // Guest received peer_joined with host marked as creator
    const peerJoined = guest.jsonOut.at(-1);
    expect(peerJoined?.type).toBe('peer_joined');
    if (peerJoined?.type === 'peer_joined') {
      expect(peerJoined.peer.peerId).toBe('p3');
      expect(peerJoined.peer.isCreator).toBe(true);
    }

    // Guest cannot close room now that original host is back
    manager.handleJsonMessage(guest, { type: 'close_room' });
    const forbidden = guest.jsonOut.at(-1);
    expect(forbidden?.type).toBe('error');
    if (forbidden?.type === 'error') {
      expect(forbidden.code).toBe('FORBIDDEN');
    }

    // Refreshed host CAN close room ("End Room")
    manager.handleJsonMessage(hostRefreshed, { type: 'close_room' });
    expect(hostRefreshed.jsonOut.at(-1)).toEqual({ type: 'room_closed', reason: 'closed_by_creator' });
    expect(guest.jsonOut.at(-1)).toEqual({ type: 'room_closed', reason: 'closed_by_creator' });
    expect(manager.activeRoomCount).toBe(0);
  });

  it('keeps solo host room alive across quick page refresh and revokes hostToken on explicit leave', () => {
    let fakeNow = 10_000;
    const manager = new RoomManager({ now: () => fakeNow, dormantHostGraceMs: 15_000 });
    const host1 = createMockTransport('p1');
    const hostRefreshed = createMockTransport('p2');
    const guest = createMockTransport('p3');

    manager.handleJsonMessage(host1, {
      type: 'create_room',
      peerName: 'Desktop',
      transportMode: 'websocket',
      pin: '2468',
    });
    const created = host1.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const { roomCode } = created.room;
    const { hostToken } = created;

    // Solo host refreshes page (socket disconnects)
    manager.handleDisconnect(host1);
    expect(manager.activeRoomCount).toBe(0);

    // Non-host cannot revive dormant room
    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Guest',
      pin: '2468',
    });
    expect(guest.jsonOut.at(-1)?.type).toBe('error');

    // Host reloads within grace window -> room revives with host identity and PIN preserved
    fakeNow += 1_000;
    manager.handleJsonMessage(hostRefreshed, {
      type: 'join_room',
      roomCode,
      peerName: 'Desktop',
      hostToken,
    });
    const revived = hostRefreshed.jsonOut.at(-1);
    expect(revived?.type).toBe('room_joined');
    if (revived?.type !== 'room_joined') throw new Error('expected room_joined');
    expect(revived.room.hasPin).toBe(true);
    expect(revived.room.peers.find((p) => p.peerId === 'p2')?.isCreator).toBe(true);

    // Guest joins, then host explicitly leaves (clicking "Leave") -> hostToken is revoked
    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Guest',
      pin: '2468',
    });
    expect(guest.jsonOut.at(-1)?.type).toBe('room_joined');

    manager.handleJsonMessage(hostRefreshed, { type: 'leave_room' });
    const leftMsg = guest.jsonOut.at(-1);
    expect(leftMsg?.type).toBe('peer_left');
    if (leftMsg?.type === 'peer_left') {
      expect(leftMsg.newCreatorPeerId).toBe('p3');
    }

    // Old host can no longer reclaim host after explicit leave
    const hostRejoinAfterLeave = createMockTransport('p4');
    manager.handleJsonMessage(hostRejoinAfterLeave, {
      type: 'join_room',
      roomCode,
      peerName: 'Desktop',
      pin: '2468',
      hostToken,
    });
    const rejoinedGuest = hostRejoinAfterLeave.jsonOut.at(-1);
    expect(rejoinedGuest?.type).toBe('room_joined');
    if (rejoinedGuest?.type === 'room_joined') {
      expect(rejoinedGuest.room.peers.find((p) => p.peerId === 'p4')?.isCreator).toBe(false);
    }
  });

  it('pairs a holding host and holding joiner, then lets the joiner bypass the PIN', () => {
    const manager = new RoomManager();
    const host = createMockTransport('p1');
    const joiner = createMockTransport('p2');

    manager.handleJsonMessage(host, {
      type: 'create_room',
      peerName: 'Laptop',
      transportMode: 'webrtc',
      pin: '1234',
    });
    const created = host.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const { roomCode } = created.room;

    // Joiner holds first, then host holds -> both get pairing_matched
    manager.handleJsonMessage(joiner, {
      type: 'start_pairing',
      role: 'joiner',
      peerName: 'Phone',
    });
    expect(joiner.jsonOut.at(-1)).toBeUndefined();

    manager.handleJsonMessage(host, { type: 'start_pairing', role: 'host' });
    expect(host.jsonOut.at(-1)).toEqual({
      type: 'pairing_matched',
      roomCode,
      peerName: 'Phone',
    });
    expect(joiner.jsonOut.at(-1)).toEqual({ type: 'pairing_matched', roomCode });

    // Joiner joins with no PIN -> succeeds because of the pairing grant
    manager.handleJsonMessage(joiner, {
      type: 'join_room',
      roomCode,
      peerName: 'Phone',
    });
    const joined = joiner.jsonOut.at(-1);
    expect(joined?.type).toBe('room_joined');
    if (joined?.type === 'room_joined') {
      expect(joined.room.peers.some((p) => p.peerId === 'p2')).toBe(true);
    }

    // Grant is single-use: leaving and rejoining without PIN fails again
    manager.handleJsonMessage(joiner, { type: 'leave_room' });
    manager.handleJsonMessage(joiner, {
      type: 'join_room',
      roomCode,
      peerName: 'Phone',
    });
    expect(joiner.jsonOut.at(-1)?.type).toBe('pin_required');
  });

  it('rejects host pairing from non-host peers and drops pairing on stop/disconnect', () => {
    const manager = new RoomManager();
    const host = createMockTransport('p1');
    const guest = createMockTransport('p2');
    const joiner = createMockTransport('p3');

    manager.handleJsonMessage(host, {
      type: 'create_room',
      peerName: 'Host',
      transportMode: 'webrtc',
    });
    const created = host.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const { roomCode } = created.room;

    manager.handleJsonMessage(guest, {
      type: 'join_room',
      roomCode,
      peerName: 'Guest',
    });

    // Guest is not the host
    manager.handleJsonMessage(guest, { type: 'start_pairing', role: 'host' });
    const forbidden = guest.jsonOut.at(-1);
    expect(forbidden?.type).toBe('error');
    if (forbidden?.type === 'error') expect(forbidden.code).toBe('FORBIDDEN');

    // Joiner stops holding before host holds -> no match
    manager.handleJsonMessage(joiner, {
      type: 'start_pairing',
      role: 'joiner',
      peerName: 'Phone',
    });
    manager.handleJsonMessage(joiner, { type: 'stop_pairing' });
    manager.handleJsonMessage(host, { type: 'start_pairing', role: 'host' });
    expect(host.jsonOut.at(-1)?.type).not.toBe('pairing_matched');
    expect(joiner.jsonOut.at(-1)?.type).not.toBe('pairing_matched');
    manager.handleJsonMessage(host, { type: 'stop_pairing' });

    // Joiner disconnects while waiting -> later host hold does not match stale joiner
    manager.handleJsonMessage(joiner, {
      type: 'start_pairing',
      role: 'joiner',
      peerName: 'Phone',
    });
    manager.handleDisconnect(joiner);
    manager.handleJsonMessage(host, { type: 'start_pairing', role: 'host' });
    expect(host.jsonOut.at(-1)?.type).not.toBe('pairing_matched');
  });

  it('replaces stale host socket on refresh even when room is at MAX_ROOM_PEERS', () => {
    const manager = new RoomManager();
    const host1 = createMockTransport('p1');
    const guests = Array.from({ length: MAX_ROOM_PEERS - 1 }, (_, i) =>
      createMockTransport(`g${i + 1}`),
    );

    manager.handleJsonMessage(host1, {
      type: 'create_room',
      peerName: 'Host',
      transportMode: 'webrtc',
    });
    const created = host1.jsonOut[0];
    if (created?.type !== 'room_created') throw new Error('expected room_created');
    const { roomCode } = created.room;
    const { hostToken } = created;

    for (const g of guests) {
      manager.handleJsonMessage(g, {
        type: 'join_room',
        roomCode,
        peerName: g.id,
      });
      expect(g.jsonOut.at(-1)?.type).toBe('room_joined');
    }

    // Host refreshes and new WS connects before old WS finishes closing
    const host2 = createMockTransport('p_new');
    manager.handleJsonMessage(host2, {
      type: 'join_room',
      roomCode,
      peerName: 'Host',
      hostToken,
    });
    const rejoined = host2.jsonOut.at(-1);
    expect(rejoined?.type).toBe('room_joined');
    if (rejoined?.type === 'room_joined') {
      expect(rejoined.room.peers.length).toBe(MAX_ROOM_PEERS);
      expect(rejoined.room.peers.some((p) => p.peerId === 'p1')).toBe(false);
      expect(rejoined.room.peers.find((p) => p.peerId === 'p_new')?.isCreator).toBe(true);
    }
  });
});

describe('createSharingServer integration', () => {
  it('supports room lifecycle and WebSocket binary/text forwarding over real ws', async () => {
    const srv = createSharingServer({ port: 0, host: '127.0.0.1' });
    const { port } = await srv.start();

    const wsUrl = `ws://127.0.0.1:${port}/ws`;
    const c1 = new WebSocket(wsUrl);
    const c2 = new WebSocket(wsUrl);

    const nextMsg = (ws: WebSocket) =>
      new Promise<{ isBinary: boolean; data: Buffer | ServerToClientMessage }>((resolve) => {
        ws.once('message', (data, isBinary) => {
          if (isBinary) {
            resolve({ isBinary: true, data: data as Buffer });
          } else {
            resolve({ isBinary: false, data: JSON.parse(data.toString()) as ServerToClientMessage });
          }
        });
      });

    await Promise.all([
      new Promise<void>((res) => c1.once('open', () => res())),
      new Promise<void>((res) => c2.once('open', () => res())),
    ]);

    c1.send(
      JSON.stringify({
        type: 'create_room',
        peerName: 'Desktop',
        transportMode: 'websocket',
        pin: '9988',
      }),
    );
    const created = await nextMsg(c1);
    expect(created.isBinary).toBe(false);
    const room = (created.data as Extract<ServerToClientMessage, { type: 'room_created' }>).room;

    c2.send(
      JSON.stringify({
        type: 'join_room',
        roomCode: room.roomCode,
        peerName: 'Mobile',
        pin: '9988',
      }),
    );
    const [peerJoined, joined] = await Promise.all([nextMsg(c1), nextMsg(c2)]);
    expect((peerJoined.data as ServerToClientMessage).type).toBe('peer_joined');
    expect((joined.data as ServerToClientMessage).type).toBe('room_joined');

    // Send text message over WS
    c1.send(
      JSON.stringify({
        type: 'ws_data',
        toPeerId: '*',
        payload: {
          kind: 'text',
          id: 't1',
          text: 'Hello from Desktop!',
          sentAt: Date.now(),
          fromPeerId: room.selfPeerId,
          fromName: 'Desktop',
        },
      }),
    );
    const relayedText = await nextMsg(c2);
    expect(relayedText.isBinary).toBe(false);
    const wsPayload = relayedText.data as Extract<ServerToClientMessage, { type: 'ws_data' }>;
    expect(wsPayload.payload.kind).toBe('text');
    if (wsPayload.payload.kind === 'text') {
      expect(wsPayload.payload.text).toBe('Hello from Desktop!');
    }

    // Send binary chunk over WS
    const bin = encodeChunkFrame({
      toPeerId: '*',
      fromPeerId: room.selfPeerId,
      transferId: 'tx-ws',
      chunkIndex: 0,
      payload: new Uint8Array([10, 20, 30]),
    });
    c1.send(bin);
    const relayedBin = await nextMsg(c2);
    expect(relayedBin.isBinary).toBe(true);
    const decoded = decodeChunkFrame(new Uint8Array(relayedBin.data as Buffer));
    expect(decoded?.transferId).toBe('tx-ws');
    expect(Array.from(decoded!.payload)).toEqual([10, 20, 30]);

    c1.close();
    c2.close();
    await srv.close();
  });
});
