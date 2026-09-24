import { describe, expect, test } from 'vitest';

import { buildVideoSources } from './videoSources';

describe('buildVideoSources', () => {
  test('uses the safe local protocol before the HTTPS fallback', () => {
    const sources = buildVideoSources(
      'D:\\视频文件\\示例 100%.mp4',
      'https://cdn.example.com/video.mp4',
      '',
      123,
    );

    expect(sources).toEqual([
      'localfile:///D%3A/%E8%A7%86%E9%A2%91%E6%96%87%E4%BB%B6/%E7%A4%BA%E4%BE%8B%20100%25.mp4?v=123',
      'https://cdn.example.com/video.mp4',
    ]);
    expect(sources.some(source => source.startsWith('file://'))).toBe(false);
  });

  test('deduplicates matching HTTPS remote and content URLs', () => {
    expect(buildVideoSources(
      undefined,
      'https://cdn.example.com/video.mp4',
      ' https://cdn.example.com/video.mp4 ',
      123,
    )).toEqual(['https://cdn.example.com/video.mp4']);
  });

  test('does not treat insecure or non-URL content as a video source', () => {
    expect(buildVideoSources(undefined, 'http://example.com/video.mp4', 'processing', 123))
      .toEqual([]);
  });
});
