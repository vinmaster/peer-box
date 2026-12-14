# peer-box

> Message and transfer files easily

Zero-install, ephemeral browser-based sharing application built with **Vue 3**, **Vite**, **TypeScript**, **Tailwind CSS**, and a **Node.js + `ws`** signaling/stream server.

## Features

- **Zero Persistent Server Storage:** Rooms, pairing state, and payloads live transiently in memory only (no disk writes, no database). Rooms expire automatically after inactivity (15 minutes) or when participants leave.
- **Dual Transport Modes (Switchable Live):**
  - **WebRTC (`RTCPeerConnection` + `RTCDataChannel`):** Direct peer-to-peer DTLS-encrypted exchange via STUN (no TURN relay).
  - **WebSocket (`ws://` / `wss://`):** Ephemeral in-memory frame forwarding when behind strict firewalls/symmetric NATs.
- **Fast Pairing:** Short 4-digit room codes, shareable invite URLs (`/?room=CODE`), scannable QR codes, and optional rate-limited PINs (4–8 chars).
- **Discord-Style Messaging:** Send free-form text where embedded links are auto-detected — including bare domains without `http(s)://` (e.g. `example.com`) — then shown as clickable inline links with one attachment card per link beneath the message. Multiple links per message are supported, and your own entries are tagged `(You)` in the live feed.
- **Low-Memory Streaming & Integrity:**
  - Incremental outbound `File.slice()` chunking (32 KB frames) with transport backpressure (`bufferedAmountLowThreshold` / `WS_HIGH_WATERMARK`).
  - Streaming O(1)-memory SHA-256 checksum computation & verification on completion.
  - 3-tier receiver storage pipeline: File System Access API (`showSaveFilePicker`), Origin Private File System (OPFS), and chunked Blob fallback.
- **Security Hardening:** Plain-text template rendering (no `v-html`), strict `http:`/`https:` URL filtering, filename traversal sanitization, PIN brute-force lockout, and sender identity verification.

## Quick Start

```bash
npm install
npm run dev
```

- Frontend (Vite): `http://localhost:5173` (accessible on LAN via `--host` for mobile QR pairing)
- Backend (Node.js + `ws`): `http://localhost:3001` (health check at `/api/health`, WebSocket at `/ws`)

## Production Build & Run

```bash
npm run build
npm start
```

Set `PORT`, `HOST`, and optional `TLS_KEY_PATH` / `TLS_CERT_PATH` environment variables to serve HTTPS/WSS directly or run behind a TLS-terminating reverse proxy.

## Tests & Typecheck

```bash
npm run typecheck
npm test
```
