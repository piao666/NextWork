import { describe, expect, test } from 'vitest';

import { extractPcmFromWav } from './volcOneShot';

// 拼一个最小合法 RIFF/WAVE 容器：'RIFF' size 'WAVE' + 可选额外 chunk + 'data' size + pcm。
const makeWav = (pcm: Uint8Array, extraChunks: Array<{ id: string; data: Uint8Array }> = []): Uint8Array => {
  const chunks: Array<{ id: string; data: Uint8Array }> = [
    { id: 'fmt ', data: new Uint8Array(16) },
    ...extraChunks,
    { id: 'data', data: pcm },
  ];
  const bodyBytes = 4 + chunks.reduce((sum, chunk) => sum + 8 + chunk.data.byteLength + (chunk.data.byteLength % 2), 0);
  const bytes = new Uint8Array(8 + bodyBytes);
  const view = new DataView(bytes.buffer);

  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < 4; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, bodyBytes, true);
  writeAscii(8, 'WAVE');

  let offset = 12;
  for (const chunk of chunks) {
    writeAscii(offset, chunk.id);
    view.setUint32(offset + 4, chunk.data.byteLength, true);
    bytes.set(chunk.data, offset + 8);
    offset += 8 + chunk.data.byteLength + (chunk.data.byteLength % 2);
  }
  return bytes;
};

describe('extractPcmFromWav', () => {
  test('standard 44-byte header WAV yields the data chunk payload', () => {
    const pcm = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const wav = makeWav(pcm);
    expect(wav.byteLength).toBe(44 + 8); // 12 header + 8 fmt + 8+8 data
    expect(extractPcmFromWav(wav)).toEqual(pcm);
  });

  test('WAV with extra chunks before data still yields the right payload', () => {
    const pcm = new Uint8Array([9, 9, 9]);
    // 奇数长度 chunk 需要补一个 padding 字节对齐，data 必须仍能定位。
    const wav = makeWav(pcm, [{ id: 'LIST', data: new Uint8Array([0xab, 0xcd, 0xef]) }]);
    expect(extractPcmFromWav(wav)).toEqual(pcm);
  });

  test('non-WAV input returns null', () => {
    expect(extractPcmFromWav(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  test('WAV without a data chunk returns null', () => {
    const bytes = new Uint8Array(24);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 0x52494646, false); // 'RIFF'
    view.setUint32(8, 0x57415645, false); // 'WAVE'
    view.setUint32(12, 0x666d7420, false); // 'fmt '
    view.setUint32(16, 4, true);
    expect(extractPcmFromWav(bytes)).toBeNull();
  });

  test('empty data chunk returns null', () => {
    const wav = makeWav(new Uint8Array(0));
    expect(extractPcmFromWav(wav)).toBeNull();
  });
});
