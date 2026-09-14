import { gunzipSync } from 'node:zlib';

// Volcengine (Doubao) sauc bigmodel binary WebSocket protocol helpers.
// Protocol reference: openspeech.bytedance.com/api/v3/sauc/bigmodel —
// 4-byte header (version | header size, message type | flags, serialization |
// compression, reserved), optional 4-byte big-endian sequence (negative for
// the last packet), 4-byte big-endian payload size, then the payload.

export const MSG_TYPE = {
  CLIENT_FULL_REQUEST: 0b0001,
  CLIENT_AUDIO_ONLY_REQUEST: 0b0010,
  SERVER_FULL_RESPONSE: 0b1001,
  SERVER_ERROR_RESPONSE: 0b1111,
} as const;

export const MSG_FLAGS = {
  NO_SEQUENCE: 0b0000,
  POS_SEQUENCE: 0b0001,
  NEG_SEQUENCE: 0b0010,
} as const;

export const SERIALIZATION = {
  NONE: 0b0000,
  JSON: 0b0001,
} as const;

export const COMPRESSION = {
  NONE: 0b0000,
  GZIP: 0b0001,
} as const;

const PROTOCOL_HEADER_FIRST_BYTE = 0x11; // protocol version 1, header size 4 bytes

export interface VolcServerFrame {
  messageType: number;
  isLast: boolean;
  sequence: number | null;
}

export const buildVolcHeader = (
  messageType: number,
  messageFlags: number,
  serialization: number,
  compression: number,
): Uint8Array => {
  const header = new Uint8Array(4);
  header[0] = PROTOCOL_HEADER_FIRST_BYTE;
  header[1] = (messageType << 4) | messageFlags;
  header[2] = (serialization << 4) | compression;
  header[3] = 0x00;
  return header;
};

export const buildVolcFrame = (
  messageType: number,
  messageFlags: number,
  serialization: number,
  compression: number,
  sequence: number,
  payload: Uint8Array,
): Uint8Array => {
  const header = buildVolcHeader(messageType, messageFlags, serialization, compression);
  const frame = new Uint8Array(header.byteLength + 4 + 4 + payload.byteLength);
  frame.set(header, 0);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setInt32(4, sequence, false);
  view.setUint32(8, payload.byteLength, false);
  frame.set(payload, 12);
  return frame;
};

export const buildVolcFullRequestFrame = (sequence: number, payload: Record<string, unknown>): Uint8Array => (
  buildVolcFrame(
    MSG_TYPE.CLIENT_FULL_REQUEST,
    MSG_FLAGS.POS_SEQUENCE,
    SERIALIZATION.JSON,
    COMPRESSION.NONE,
    sequence,
    Buffer.from(JSON.stringify(payload), 'utf8'),
  )
);

export const buildVolcAudioOnlyFrame = (sequence: number, chunk: Uint8Array, isLast: boolean): Uint8Array => (
  buildVolcFrame(
    MSG_TYPE.CLIENT_AUDIO_ONLY_REQUEST,
    isLast ? MSG_FLAGS.NEG_SEQUENCE : MSG_FLAGS.POS_SEQUENCE,
    SERIALIZATION.NONE,
    COMPRESSION.NONE,
    isLast ? -sequence : sequence,
    chunk,
  )
);

export const parseVolcServerFrame = (bytes: Uint8Array): VolcServerFrame | null => {
  if (bytes.byteLength < 4) return null;
  const messageType = bytes[1] >> 4;
  const messageFlags = bytes[1] & 0x0f;
  const hasSequence = messageFlags !== MSG_FLAGS.NO_SEQUENCE;
  const payloadSizeOffset = hasSequence ? 8 : 4;
  if (bytes.byteLength < payloadSizeOffset + 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadSize = view.getUint32(payloadSizeOffset, false);
  if (payloadSizeOffset + 4 + payloadSize > bytes.byteLength) return null;
  return {
    messageType,
    isLast: (messageFlags & MSG_FLAGS.NEG_SEQUENCE) !== 0,
    sequence: hasSequence ? view.getInt32(4, false) : null,
  };
};

export const readVolcResponsePayload = (bytes: Uint8Array): { json: Record<string, unknown> | null; text: string } => {
  if (bytes.byteLength < 4) return { json: null, text: '' };
  const compression = bytes[2] & 0x0f;
  const messageFlags = bytes[1] & 0x0f;
  const hasSequence = messageFlags !== MSG_FLAGS.NO_SEQUENCE;
  const payloadSizeOffset = hasSequence ? 8 : 4;
  const payloadOffset = payloadSizeOffset + 4;
  if (bytes.byteLength < payloadOffset) return { json: null, text: '' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const payloadSize = view.getUint32(payloadSizeOffset, false);
  const payloadEnd = Math.min(payloadOffset + payloadSize, bytes.byteLength);
  const rawPayload = bytes.slice(payloadOffset, payloadEnd);
  let payload: Buffer = Buffer.from(rawPayload);
  if (compression === COMPRESSION.GZIP && rawPayload.byteLength > 0) {
    try {
      payload = gunzipSync(Buffer.from(rawPayload));
    } catch {
      payload = Buffer.from(rawPayload);
    }
  }
  const text = payload.toString('utf8').trim();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      json = null;
    }
  }
  return { json, text };
};

export const extractVolcResultText = (json: Record<string, unknown> | null): string | null => {
  if (!json) return null;
  const result = json.result;
  if (!result || typeof result !== 'object') return null;
  const text = (result as Record<string, unknown>).text;
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed || null;
};

export const extractVolcError = (json: Record<string, unknown> | null, text: string): { code?: number; message?: string } => {
  if (json) {
    const error = json.error;
    if (error && typeof error === 'object') {
      const record = error as Record<string, unknown>;
      const code = typeof record.code === 'number' ? record.code : undefined;
      const message = typeof record.message === 'string' ? record.message : undefined;
      if (code !== undefined || message !== undefined) return { code, message };
    }
    const code = typeof json.code === 'number' ? json.code : undefined;
    const message = typeof json.message === 'string' ? json.message : undefined;
    if (code !== undefined || message !== undefined) return { code, message };
  }
  return text ? { message: text } : {};
};
