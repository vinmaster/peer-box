const MAGIC = 0x5a; // 'Z'
const VERSION = 0x01;
const FRAME_TYPE_CHUNK = 0x01;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface BinaryChunkFrame {
  toPeerId: string;
  fromPeerId: string;
  transferId: string;
  chunkIndex: number;
  payload: Uint8Array;
}

/**
 * Encodes a binary file chunk frame with routing & transfer metadata.
 * Layout:
 * [0]: magic (0x5A)
 * [1]: version (0x01)
 * [2]: frameType (0x01)
 * [3]: toPeerLen
 * [4]: fromPeerLen
 * [5]: transferIdLen
 * [6..9]: chunkIndex (uint32 BE)
 * [10..]: toPeerId + fromPeerId + transferId + payload
 */
export function encodeChunkFrame(frame: BinaryChunkFrame): Uint8Array {
  const toBytes = textEncoder.encode(frame.toPeerId);
  const fromBytes = textEncoder.encode(frame.fromPeerId);
  const transferBytes = textEncoder.encode(frame.transferId);

  if (toBytes.length > 255 || fromBytes.length > 255 || transferBytes.length > 255) {
    throw new Error('Binary frame header field exceeds 255 bytes');
  }

  const headerLen = 10 + toBytes.length + fromBytes.length + transferBytes.length;
  const out = new Uint8Array(headerLen + frame.payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  out[0] = MAGIC;
  out[1] = VERSION;
  out[2] = FRAME_TYPE_CHUNK;
  out[3] = toBytes.length;
  out[4] = fromBytes.length;
  out[5] = transferBytes.length;
  view.setUint32(6, frame.chunkIndex >>> 0, false);

  let offset = 10;
  out.set(toBytes, offset);
  offset += toBytes.length;
  out.set(fromBytes, offset);
  offset += fromBytes.length;
  out.set(transferBytes, offset);
  offset += transferBytes.length;
  out.set(frame.payload, offset);

  return out;
}

export function decodeChunkFrame(raw: Uint8Array): BinaryChunkFrame | null {
  if (raw.byteLength < 10) return null;
  if (raw[0] !== MAGIC || raw[1] !== VERSION || raw[2] !== FRAME_TYPE_CHUNK) {
    return null;
  }

  const toLen = raw[3]!;
  const fromLen = raw[4]!;
  const transferLen = raw[5]!;
  const headerLen = 10 + toLen + fromLen + transferLen;
  if (raw.byteLength < headerLen) return null;

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const chunkIndex = view.getUint32(6, false);

  let offset = 10;
  const toPeerId = textDecoder.decode(raw.subarray(offset, offset + toLen));
  offset += toLen;
  const fromPeerId = textDecoder.decode(raw.subarray(offset, offset + fromLen));
  offset += fromLen;
  const transferId = textDecoder.decode(raw.subarray(offset, offset + transferLen));
  offset += transferLen;

  const payload = raw.subarray(offset);

  return {
    toPeerId,
    fromPeerId,
    transferId,
    chunkIndex,
    payload,
  };
}
