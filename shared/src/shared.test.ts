import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  Sha256,
  decodeChunkFrame,
  encodeChunkFrame,
  extractHttpUrl,
  extractUrlsFromText,
  isSafeHttpUrl,
  isValidPin,
  normalizeRoomCode,
  sanitizeFilename,
  sha256Hex,
  tokenizeTextWithUrls,
} from './index.js';

describe('sanitizeFilename', () => {
  it('strips traversal sequences and illegal characters', () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('..\\..\\Windows\\System32\\cmd.exe')).toBe('cmd.exe');
    expect(sanitizeFilename('bad<file>:name|?.txt')).toBe('badfilename.txt');
    expect(sanitizeFilename('CON.txt')).toBe('_CON.txt');
    expect(sanitizeFilename('...')).toBe('shared-file');
    expect(sanitizeFilename('')).toBe('shared-file');
  });

  it('caps long names while keeping extension', () => {
    const longName = 'a'.repeat(250) + '.tar.gz';
    const result = sanitizeFilename(longName);
    expect(result.length).toBeLessThanOrEqual(200);
    expect(result.endsWith('.gz')).toBe(true);
  });
});

describe('URL validation', () => {
  it('accepts http and https URLs only', () => {
    expect(isSafeHttpUrl('https://example.com/path?q=1')).toBe(true);
    expect(isSafeHttpUrl('http://localhost:5173/?room=4829')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeHttpUrl('file:///etc/passwd')).toBe(false);
    expect(extractHttpUrl('  https://vuejs.org/guide  ')).toBe('https://vuejs.org/guide');
    expect(extractHttpUrl('hello https://vuejs.org')).toBeNull();
  });
});

describe('message link detection', () => {
  it('detects bare domains and www hosts without an explicit scheme', () => {
    const links = extractUrlsFromText('Check example.com and www.anthropic.com out');
    expect(links.map((l) => l.url)).toEqual([
      'https://example.com/',
      'https://www.anthropic.com/',
    ]);
  });

  it('detects multiple links in one message and keeps explicit http/https URLs', () => {
    const links = extractUrlsFromText(
      'join at http://localhost:5173/?room=4829 then read https://vuejs.org/guide',
    );
    expect(links.map((l) => l.url)).toEqual([
      'http://localhost:5173/?room=4829',
      'https://vuejs.org/guide',
    ]);
  });

  it('trims trailing punctuation, dedupes, and rejects unsafe or non-domain text', () => {
    expect(extractUrlsFromText('See vuejs.org. and vuejs.org again')).toEqual([
      { raw: 'vuejs.org', url: 'https://vuejs.org/', host: 'vuejs.org' },
    ]);
    expect(extractUrlsFromText('javascript:alert(1) data:text/html,x')).toEqual([]);
    expect(extractUrlsFromText('not a domain: foo.bar')).toEqual([]);
  });

  it('splits mixed text and links into ordered segments', () => {
    expect(tokenizeTextWithUrls('Hi docs.dev there')).toEqual([
      { type: 'text', text: 'Hi ' },
      { type: 'link', text: 'docs.dev', url: 'https://docs.dev/', host: 'docs.dev' },
      { type: 'text', text: ' there' },
    ]);
  });
});

describe('Room code & PIN validation', () => {
  it('normalizes room codes and validates PINs', () => {
    expect(normalizeRoomCode('48-29 ')).toBe('4829');
    expect(isValidPin('1234')).toBe(true);
    expect(isValidPin('123')).toBe(false);
    expect(isValidPin('123456789')).toBe(false);
    expect(isValidPin('aB_9')).toBe(true);
  });
});

describe('Sha256 incremental hash', () => {
  it('matches Node crypto SHA-256 across multi-chunk boundaries', () => {
    const data = new Uint8Array(100_000);
    for (let i = 0; i < data.length; i++) {
      data[i] = (i * 31 + 7) & 0xff;
    }

    const expected = createHash('sha256').update(data).digest('hex');
    expect(sha256Hex(data)).toBe(expected);

    const inc = new Sha256();
    let offset = 0;
    const sizes = [1, 7, 63, 64, 65, 1024, 32768];
    let sIdx = 0;
    while (offset < data.length) {
      const len = sizes[sIdx % sizes.length]!;
      inc.update(data.subarray(offset, Math.min(offset + len, data.length)));
      offset += len;
      sIdx++;
    }
    expect(inc.digestHex()).toBe(expected);
  });
});

describe('Binary chunk frame codec', () => {
  it('round-trips binary chunk frames faithfully', () => {
    const payload = new Uint8Array([1, 2, 3, 255, 0, 42]);
    const encoded = encodeChunkFrame({
      toPeerId: '*',
      fromPeerId: 'peer_abc',
      transferId: 'tx_12345',
      chunkIndex: 42,
      payload,
    });

    const decoded = decodeChunkFrame(encoded);
    expect(decoded).not.toBeNull();
    expect(decoded?.toPeerId).toBe('*');
    expect(decoded?.fromPeerId).toBe('peer_abc');
    expect(decoded?.transferId).toBe('tx_12345');
    expect(decoded?.chunkIndex).toBe(42);
    expect(Array.from(decoded!.payload)).toEqual([1, 2, 3, 255, 0, 42]);
  });

  it('rejects malformed frames', () => {
    expect(decodeChunkFrame(new Uint8Array([0, 1, 2]))).toBeNull();
  });
});
