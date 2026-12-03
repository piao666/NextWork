import { describe, expect, it } from 'vitest';

import {
  buildVideoDurationReportLines,
  readMp4DurationSeconds,
  readRequestedVideoDurationSeconds,
} from './mediaVideoDuration';

/** box 头：4 字节长度 + 4 字节类型。 */
const boxHeader = (type: string, size: number): Buffer => {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(size, 0);
  header.write(type, 4, 'latin1');
  return header;
};

/** 构造最小 mp4：ftyp + moov(mvhd)。timescale 与 duration 按 mvhd 版本写入。 */
const buildMp4 = (options: { version?: 0 | 1; timescale: number; duration: number }): Buffer => {
  const version = options.version ?? 0;
  const mvhdBody = Buffer.alloc(version === 1 ? 112 : 100);
  mvhdBody[0] = version;
  if (version === 1) {
    mvhdBody.writeUInt32BE(options.timescale, 20);
    mvhdBody.writeUInt32BE(Math.floor(options.duration / 0x100000000), 24);
    mvhdBody.writeUInt32BE(options.duration % 0x100000000, 28);
  } else {
    mvhdBody.writeUInt32BE(options.timescale, 12);
    mvhdBody.writeUInt32BE(options.duration, 16);
  }
  const mvhd = Buffer.concat([boxHeader('mvhd', 8 + mvhdBody.length), mvhdBody]);
  const moov = Buffer.concat([boxHeader('moov', 8 + mvhd.length), mvhd]);
  const ftyp = Buffer.concat([boxHeader('ftyp', 16), Buffer.alloc(8)]);
  return Buffer.concat([ftyp, moov]);
};

describe('readRequestedVideoDurationSeconds', () => {
  it('accepts the canonical durationSeconds argument', () => {
    expect(readRequestedVideoDurationSeconds({ durationSeconds: 4 })).toBe(4);
  });

  it('accepts the misspelled duration argument from the 2026-12-03 incident', () => {
    expect(readRequestedVideoDurationSeconds({ duration: 4 })).toBe(4);
  });

  it('accepts duration_seconds and numeric strings', () => {
    expect(readRequestedVideoDurationSeconds({ duration_seconds: 8 })).toBe(8);
    expect(readRequestedVideoDurationSeconds({ duration: '12' })).toBe(12);
  });

  it('prefers the canonical name over aliases', () => {
    expect(readRequestedVideoDurationSeconds({ durationSeconds: 6, duration: 10 })).toBe(6);
  });

  it('skips an invalid alias value and falls through to the next alias', () => {
    expect(readRequestedVideoDurationSeconds({ durationSeconds: -1, duration: 4 })).toBe(4);
  });

  it('returns undefined when no duration was requested', () => {
    expect(readRequestedVideoDurationSeconds({ action: 'generate' })).toBeUndefined();
    expect(readRequestedVideoDurationSeconds({ duration: -1 })).toBeUndefined();
    expect(readRequestedVideoDurationSeconds({ duration: 0 })).toBeUndefined();
    expect(readRequestedVideoDurationSeconds({ duration: 61 })).toBeUndefined();
    expect(readRequestedVideoDurationSeconds({ duration: 'abc' })).toBeUndefined();
    expect(readRequestedVideoDurationSeconds({ duration: null })).toBeUndefined();
  });
});

describe('readMp4DurationSeconds', () => {
  it('reads duration from a version 0 mvhd box', () => {
    const buffer = buildMp4({ timescale: 1000, duration: 5088 });
    expect(readMp4DurationSeconds(buffer)).toBeCloseTo(5.088, 3);
  });

  it('reads duration from a version 1 mvhd box', () => {
    const buffer = buildMp4({ version: 1, timescale: 90000, duration: 360000 });
    expect(readMp4DurationSeconds(buffer)).toBeCloseTo(4, 3);
  });

  it('returns undefined for non-mp4 or truncated data', () => {
    expect(readMp4DurationSeconds(Buffer.from('not a video'))).toBeUndefined();
    expect(readMp4DurationSeconds(Buffer.alloc(0))).toBeUndefined();
    expect(readMp4DurationSeconds(buildMp4({ timescale: 1000, duration: 4000 }).subarray(0, 24))).toBeUndefined();
  });
});

describe('buildVideoDurationReportLines', () => {
  it('tells the model to report the actual duration when it differs from the request (2026-12-03 incident)', () => {
    const lines = buildVideoDurationReportLines({ actualSeconds: 5.088, requestedSeconds: 4 });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Actual duration: 5.1s');
    expect(lines[0]).toContain('does NOT match');
    expect(lines[1]).toContain('Do NOT claim the video is 4s');
  });

  it('reports a match when the actual duration is within tolerance', () => {
    const lines = buildVideoDurationReportLines({ actualSeconds: 4.2, requestedSeconds: 4 });
    expect(lines).toEqual(['Actual duration: 4.2s (matches the requested 4s).']);
  });

  it('only reports the actual duration when none was requested', () => {
    expect(buildVideoDurationReportLines({ actualSeconds: 5.088, requestedSeconds: undefined }))
      .toEqual(['Actual duration: 5.1s.']);
  });

  it('returns no lines instead of inventing a duration', () => {
    expect(buildVideoDurationReportLines({ actualSeconds: undefined, requestedSeconds: 4 })).toEqual([]);
    expect(buildVideoDurationReportLines({ actualSeconds: 0, requestedSeconds: 4 })).toEqual([]);
    expect(buildVideoDurationReportLines({ actualSeconds: Number.NaN, requestedSeconds: undefined })).toEqual([]);
  });
});
