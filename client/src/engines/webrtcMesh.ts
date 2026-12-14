import {
  DEFAULT_ICE_SERVERS,
  WEBRTC_HIGH_WATERMARK,
  WEBRTC_LOW_WATERMARK,
  type PeerDataMessage,
  type RtcIceCandidatePayload,
  type RtcSessionDescriptionPayload,
} from '@sharing/shared';

export type PeerRtcState = 'connecting' | 'connected' | 'disconnected' | 'failed';

export interface WebRtcMeshCallbacks {
  sendSignaling: (
    toPeerId: string,
    msg:
      | { type: 'rtc_offer'; sdp: RtcSessionDescriptionPayload }
      | { type: 'rtc_answer'; sdp: RtcSessionDescriptionPayload }
      | { type: 'rtc_ice_candidate'; candidate: RtcIceCandidatePayload },
  ) => void;
  onPeerStateChange: (peerId: string, state: PeerRtcState, diagnostic?: string) => void;
  onJsonMessage: (fromPeerId: string, payload: PeerDataMessage) => void;
  onBinaryMessage: (fromPeerId: string, data: Uint8Array) => void;
}

interface PeerSlot {
  peerId: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingIce: RTCIceCandidateInit[];
  state: PeerRtcState;
  connectTimer: ReturnType<typeof setTimeout> | null;
}

export class WebRtcMesh {
  private readonly slots = new Map<string, PeerSlot>();
  private selfPeerId = '';
  private active = false;

  constructor(private readonly callbacks: WebRtcMeshCallbacks) {}

  setIdentity(selfPeerId: string): void {
    this.selfPeerId = selfPeerId;
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.closeAll();
    }
  }

  connectToPeer(remotePeerId: string): void {
    if (!this.active || !this.selfPeerId || remotePeerId === this.selfPeerId) return;
    if (this.slots.has(remotePeerId)) return;

    const polite = this.selfPeerId < remotePeerId;
    const pc = new RTCPeerConnection({
      iceServers: DEFAULT_ICE_SERVERS.map((s) => ({ ...s })),
    });

    const slot: PeerSlot = {
      peerId: remotePeerId,
      pc,
      dc: null,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      pendingIce: [],
      state: 'connecting',
      connectTimer: null,
    };

    // Timeout if STUN/ICE cannot connect (e.g., symmetric NAT without TURN)
    slot.connectTimer = setTimeout(() => {
      if (slot.state === 'connecting') {
        this.updateState(
          slot,
          'failed',
          'Direct P2P timed out (likely strict NAT/firewall). Switch to WebSocket mode or retry.',
        );
      }
    }, 18_000);

    this.slots.set(remotePeerId, slot);
    this.updateState(slot, 'connecting');

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        this.callbacks.sendSignaling(remotePeerId, {
          type: 'rtc_ice_candidate',
          candidate: {
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
            usernameFragment: event.candidate.usernameFragment,
          },
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState;
      if (iceState === 'failed') {
        this.updateState(
          slot,
          'failed',
          'ICE direct connection failed (strict firewall or symmetric NAT).',
        );
      } else if (iceState === 'disconnected') {
        this.updateState(slot, 'disconnected', 'Peer connection interrupted.');
      } else if (iceState === 'closed') {
        this.updateState(slot, 'disconnected');
      } else if (iceState === 'connected' || iceState === 'completed') {
        if (slot.dc?.readyState === 'open') {
          this.updateState(slot, 'connected');
        }
      }
    };

    pc.onnegotiationneeded = async () => {
      try {
        slot.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.callbacks.sendSignaling(remotePeerId, {
            type: 'rtc_offer',
            sdp: {
              type: pc.localDescription.type as 'offer' | 'answer',
              sdp: pc.localDescription.sdp,
            },
          });
        }
      } catch (err) {
        console.warn('[webrtc] negotiation error', err);
      } finally {
        slot.makingOffer = false;
      }
    };

    pc.ondatachannel = (event) => {
      this.attachDataChannel(slot, event.channel);
    };

    // Deterministic data channel creation by impolite peer avoids duplicate channels
    if (!polite) {
      const dc = pc.createDataChannel('beamdrop-data', { ordered: true });
      this.attachDataChannel(slot, dc);
    }
  }

  disconnectPeer(remotePeerId: string): void {
    const slot = this.slots.get(remotePeerId);
    if (!slot) return;
    if (slot.connectTimer) clearTimeout(slot.connectTimer);
    try {
      slot.dc?.close();
    } catch {
      // ignore
    }
    try {
      slot.pc.close();
    } catch {
      // ignore
    }
    this.slots.delete(remotePeerId);
  }

  closeAll(): void {
    for (const peerId of Array.from(this.slots.keys())) {
      this.disconnectPeer(peerId);
    }
  }

  retryPeer(remotePeerId: string): void {
    this.disconnectPeer(remotePeerId);
    this.connectToPeer(remotePeerId);
  }

  async handleOffer(fromPeerId: string, sdp: RtcSessionDescriptionPayload): Promise<void> {
    if (!this.active) return;
    if (!this.slots.has(fromPeerId)) {
      this.connectToPeer(fromPeerId);
    }
    const slot = this.slots.get(fromPeerId);
    if (!slot) return;

    const offerCollision = slot.makingOffer || slot.pc.signalingState !== 'stable';
    slot.ignoreOffer = !slot.polite && offerCollision;
    if (slot.ignoreOffer) return;

    try {
      await slot.pc.setRemoteDescription(sdp);
      await this.flushPendingIce(slot);
      await slot.pc.setLocalDescription();
      if (slot.pc.localDescription) {
        this.callbacks.sendSignaling(fromPeerId, {
          type: 'rtc_answer',
          sdp: {
            type: slot.pc.localDescription.type as 'offer' | 'answer',
            sdp: slot.pc.localDescription.sdp,
          },
        });
      }
    } catch (err) {
      this.updateState(slot, 'failed', err instanceof Error ? err.message : 'Offer handling failed');
    }
  }

  async handleAnswer(fromPeerId: string, sdp: RtcSessionDescriptionPayload): Promise<void> {
    const slot = this.slots.get(fromPeerId);
    if (!slot) return;
    try {
      await slot.pc.setRemoteDescription(sdp);
      await this.flushPendingIce(slot);
    } catch (err) {
      this.updateState(slot, 'failed', err instanceof Error ? err.message : 'Answer handling failed');
    }
  }

  async handleIceCandidate(fromPeerId: string, candidate: RtcIceCandidatePayload): Promise<void> {
    const slot = this.slots.get(fromPeerId);
    if (!slot) return;
    try {
      if (slot.pc.remoteDescription) {
        await slot.pc.addIceCandidate(candidate);
      } else {
        slot.pendingIce.push(candidate);
      }
    } catch {
      if (!slot.ignoreOffer) {
        // Ignore stale ICE candidates during renegotiation
      }
    }
  }

  sendJson(toPeerId: string, payload: PeerDataMessage): boolean {
    if (toPeerId === '*') {
      let sentAny = false;
      for (const slot of this.slots.values()) {
        if (slot.dc?.readyState === 'open') {
          slot.dc.send(JSON.stringify(payload));
          sentAny = true;
        }
      }
      return sentAny;
    }

    const slot = this.slots.get(toPeerId);
    if (slot?.dc?.readyState === 'open') {
      slot.dc.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  getConnectedChannels(toPeerId: string): RTCDataChannel[] {
    if (toPeerId === '*') {
      const channels: RTCDataChannel[] = [];
      for (const slot of this.slots.values()) {
        if (slot.dc?.readyState === 'open') {
          channels.push(slot.dc);
        }
      }
      return channels;
    }
    const slot = this.slots.get(toPeerId);
    return slot?.dc?.readyState === 'open' ? [slot.dc] : [];
  }

  async waitForChannelsDrain(channels: RTCDataChannel[], signal: AbortSignal): Promise<void> {
    for (const dc of channels) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (dc.readyState !== 'open') continue;
      if (dc.bufferedAmount <= WEBRTC_HIGH_WATERMARK) continue;

      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          cleanup();
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const onLow = () => {
          cleanup();
          resolve();
        };
        const onClose = () => {
          cleanup();
          reject(new Error('DataChannel closed during backpressure wait'));
        };
        const cleanup = () => {
          signal.removeEventListener('abort', onAbort);
          dc.removeEventListener('bufferedamountlow', onLow);
          dc.removeEventListener('close', onClose);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        dc.addEventListener('bufferedamountlow', onLow, { once: true });
        dc.addEventListener('close', onClose, { once: true });
      });
    }
  }

  private async flushPendingIce(slot: PeerSlot): Promise<void> {
    while (slot.pendingIce.length > 0) {
      const candidate = slot.pendingIce.shift()!;
      await slot.pc.addIceCandidate(candidate);
    }
  }

  private attachDataChannel(slot: PeerSlot, dc: RTCDataChannel): void {
    slot.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = WEBRTC_LOW_WATERMARK;

    dc.onopen = () => {
      this.updateState(slot, 'connected');
    };

    dc.onclose = () => {
      if (slot.state === 'connected') {
        this.updateState(slot, 'disconnected', 'DataChannel closed.');
      }
    };

    dc.onerror = () => {
      this.updateState(slot, 'failed', 'RTCDataChannel transport error.');
    };

    dc.onmessage = (event) => {
      if (typeof event.data === 'string') {
        try {
          const parsed = JSON.parse(event.data) as PeerDataMessage;
          this.callbacks.onJsonMessage(slot.peerId, parsed);
        } catch {
          // ignore malformed peer control JSON
        }
      } else if (event.data instanceof ArrayBuffer) {
        this.callbacks.onBinaryMessage(slot.peerId, new Uint8Array(event.data));
      } else if (event.data instanceof Blob) {
        event.data.arrayBuffer().then((buf) => {
          this.callbacks.onBinaryMessage(slot.peerId, new Uint8Array(buf));
        });
      }
    };

    if (dc.readyState === 'open') {
      this.updateState(slot, 'connected');
    }
  }

  private updateState(slot: PeerSlot, state: PeerRtcState, diagnostic?: string): void {
    slot.state = state;
    if (state === 'connected' || state === 'failed') {
      if (slot.connectTimer) {
        clearTimeout(slot.connectTimer);
        slot.connectTimer = null;
      }
    }
    this.callbacks.onPeerStateChange(slot.peerId, state, diagnostic);
  }
}
