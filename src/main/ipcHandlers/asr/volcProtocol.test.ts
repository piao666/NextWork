import { gzipSync } from 'node:zlib';

import { describe, expect, test } from 'vitest';

import {
  buildVolcAudioOnlyFrame,
  buildVolcFullRequestFrame,
  COMPRESSION,
  extractVolcError,
  extractVolcResultText,
  MSG_TYPE,
  parseVolcServerFrame,
  readVolcResponsePayload,
  SERIALIZATION,
} from './volcProtocol';

const int32be = (bytes: Uint8Array, offset: number): number => (
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(offset, false)
);

const uint32be = (bytes: Uint8Array, offset: number): number => (
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, false)
);

const buildServerFrame = (
  messageType: number,
  messageFlags: number,
  serialization: number,
  compression: number,
  payload: Uint8Array,
): Uint8Array => {
  const frame = new Uint8Array(4 + 4 + 4 + payload.byteLength);
  frame[0] = 0x11;
  frame[1] = (messageType << 4) | messageFlags;
  frame[2] = (serialization << 4) | compression;
  frame[3] = 0x00;
  new DataView(frame.buffer).setInt32(4, 1, false);
  new DataView(frame.buffer).setUint32(8, payload.byteLength, false);
  frame.set(payload, 12);
  return frame;
};

describe('buildVolcFullRequestFrame', () => {
  test('encodes header, sequence, size, and JSON payload', () => {
    const frame = buildVolcFullRequestFrame(1, { user: { uid: 'nextwork' } });

    expect(frame[0]).toBe(0x11);
    expect(frame[1]).toBe((MSG_TYPE.CLIENT_FULL_REQUEST << 4) | 0b0001);
    expect(frame[2]).toBe((SERIALIZATION.JSON << 4) | COMPRESSION.NONE);
    expect(int32be(frame, 4)).toBe(1);
    expect(uint32be(frame, 8)).toBe(frame.byteLength - 12);
    const payload = Buffer.from(frame.slice(12)).toString('utf8');
    expect(JSON.parse(payload)).toEqual({ user: { uid: 'nextwork' } });
  });
});

describe('buildVolcAudioOnlyFrame', () => {
  test('keeps a positive sequence for intermediate audio frames', () => {
    const pcm = new Uint8Array([1, 2, 3, 4]);
    const frame = buildVolcAudioOnlyFrame(5, pcm, false);

    expect(frame[1]).toBe((MSG_TYPE.CLIENT_AUDIO_ONLY_REQUEST << 4) | 0b0001);
    expect(frame[2]).toBe((SERIALIZATION.NONE << 4) | COMPRESSION.NONE);
    expect(int32be(frame, 4)).toBe(5);
    expect(uint32be(frame, 8)).toBe(4);
    expect(frame.slice(12)).toEqual(pcm);
  });

  test('negates the sequence and flags the final audio frame', () => {
    const frame = buildVolcAudioOnlyFrame(7, new Uint8Array(0), true);

    expect(frame[1]).toBe((MSG_TYPE.CLIENT_AUDIO_ONLY_REQUEST << 4) | 0b0010);
    expect(int32be(frame, 4)).toBe(-7);
    expect(uint32be(frame, 8)).toBe(0);
    expect(frame.byteLength).toBe(12);
  });
});

describe('parseVolcServerFrame', () => {
  test('parses a sequenced server response', () => {
    const frame = buildServerFrame(
      MSG_TYPE.SERVER_FULL_RESPONSE,
      0b0001,
      SERIALIZATION.JSON,
      COMPRESSION.NONE,
      Buffer.from('{}', 'utf8'),
    );
    const parsed = parseVolcServerFrame(frame);

    expect(parsed?.messageType).toBe(MSG_TYPE.SERVER_FULL_RESPONSE);
    expect(parsed?.sequence).toBe(1);
    expect(parsed?.isLast).toBe(false);
  });

  test('marks the negative-sequence frame as the last packet', () => {
    const frame = buildServerFrame(
      MSG_TYPE.SERVER_FULL_RESPONSE,
      0b0010,
      SERIALIZATION.JSON,
      COMPRESSION.NONE,
      Buffer.from('{}', 'utf8'),
    );
    const parsed = parseVolcServerFrame(frame);

    expect(parsed?.isLast).toBe(true);
    expect(parsed?.sequence).toBe(1);
  });

  test('returns null for truncated frames', () => {
    expect(parseVolcServerFrame(new Uint8Array(3))).toBeNull();
    expect(parseVolcServerFrame(new Uint8Array([0x11, 0x91, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff]))).toBeNull();
  });
});

describe('readVolcResponsePayload', () => {
  test('decodes an uncompressed JSON payload', () => {
    const frame = buildServerFrame(
      MSG_TYPE.SERVER_FULL_RESPONSE,
      0b0001,
      SERIALIZATION.JSON,
      COMPRESSION.NONE,
      Buffer.from(JSON.stringify({ result: { text: '你好' } }), 'utf8'),
    );
    const { json, text } = readVolcResponsePayload(frame);

    expect(json).toEqual({ result: { text: '你好' } });
    expect(text).toContain('你好');
  });

  test('decodes a gzip-compressed JSON payload', () => {
    const compressed = gzipSync(Buffer.from(JSON.stringify({ result: { text: '压缩结果' } }), 'utf8'));
    const frame = buildServerFrame(
      MSG_TYPE.SERVER_FULL_RESPONSE,
      0b0001,
      SERIALIZATION.JSON,
      COMPRESSION.GZIP,
      new Uint8Array(compressed),
    );
    const { json } = readVolcResponsePayload(frame);

    expect(json).toEqual({ result: { text: '压缩结果' } });
  });

  test('returns null json for non-JSON text payloads', () => {
    const frame = buildServerFrame(
      MSG_TYPE.SERVER_ERROR_RESPONSE,
      0b0001,
      SERIALIZATION.NONE,
      COMPRESSION.NONE,
      Buffer.from('upstream error', 'utf8'),
    );
    const { json, text } = readVolcResponsePayload(frame);

    expect(json).toBeNull();
    expect(text).toBe('upstream error');
  });
});

describe('extractVolcResultText', () => {
  test('reads the corrective result text', () => {
    expect(extractVolcResultText({ result: { text: ' 识别文本 ' } })).toBe('识别文本');
  });

  test('returns null for missing or empty text', () => {
    expect(extractVolcResultText(null)).toBeNull();
    expect(extractVolcResultText({})).toBeNull();
    expect(extractVolcResultText({ result: { text: '   ' } })).toBeNull();
    expect(extractVolcResultText({ result: { text: 42 } })).toBeNull();
  });
});

describe('extractVolcError', () => {
  test('reads nested error objects first', () => {
    expect(extractVolcError({ error: { code: 45000001, message: 'bad request' } }, '')).toEqual({
      code: 45000001,
      message: 'bad request',
    });
  });

  test('falls back to top-level code/message and raw text', () => {
    expect(extractVolcError({ code: 50203, message: 'balance insufficient' }, '')).toEqual({
      code: 50203,
      message: 'balance insufficient',
    });
    expect(extractVolcError(null, 'gateway closed')).toEqual({ message: 'gateway closed' });
    expect(extractVolcError(null, '')).toEqual({});
  });
});
