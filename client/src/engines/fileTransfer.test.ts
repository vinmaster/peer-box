import { describe, expect, it } from 'vitest';
import { Sha256, decodeChunkFrame } from '@sharing/shared';
import { streamFileInChunks } from './fileTransfer.js';
import { createBlobWriter } from './receiverStorage.js';

describe('streamFileInChunks + receiver storage', () => {
  it('chunks outbound File, encodes frames, writes to receiver, and verifies SHA-256', async () => {
    const payload = new Uint8Array(95_000);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (i * 17 + 3) & 0xff;
    }

    const fakeFile = new File([payload], '../../evil/sample.bin', {
      type: 'application/octet-stream',
    });

    const writer = createBlobWriter(fakeFile.name, fakeFile.type);
    const rxHasher = new Sha256();
    let frameCount = 0;

    const ac = new AbortController();
    const sent = await streamFileInChunks({
      file: fakeFile,
      transferId: 'tx_test',
      fromPeerId: 'p1',
      toPeerId: 'p2',
      chunkSize: 16 * 1024,
      signal: ac.signal,
      sink: {
        mode: 'webrtc',
        async sendFrame(frameBytes) {
          frameCount++;
          const decoded = decodeChunkFrame(frameBytes);
          expect(decoded).not.toBeNull();
          rxHasher.update(decoded!.payload);
          await writer.writeChunk(decoded!.payload);
        },
      },
      onProgress: () => undefined,
    });

    expect(frameCount).toBe(Math.ceil(payload.length / (16 * 1024)));
    expect(sent.totalBytes).toBe(payload.length);

    // Note: createBlobWriter uses URL.createObjectURL only in browser; in Node we verify hash + size
    const rxDigest = rxHasher.digestHex();
    expect(rxDigest).toBe(sent.sha256);
    await writer.abort();
  });
});
