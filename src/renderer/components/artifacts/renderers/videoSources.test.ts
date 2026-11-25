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
      'localfile://local/D%3A/%E8%A7%86%E9%A2%91%E6%96%87%E4%BB%B6/%E7%A4%BA%E4%BE%8B%20100%25.mp4?v=123',
      'https://cdn.example.com/video.mp4',
    ]);
    expect(sources.some(source => source.startsWith('file://'))).toBe(false);
  });

  test('local source URL is parseable by a strict WHATWG parser (non-empty host)', () => {
    // 回归 2026-11-23：localfile 是 standard scheme，空 host 的
    // `localfile:///C:/x` 在渲染进程里报 Invalid URL，<video> 完全加载不出来。
    const [localUrl] = buildVideoSources('C:\\Users\\a b\\clip.mp4', undefined, '', 1);
    const parsed = new URL(localUrl);
    expect(parsed.host).toBe('local');
    expect(parsed.pathname).toBe('/C%3A/Users/a%20b/clip.mp4');
  });

  test('posix paths also carry the placeholder host', () => {
    const [localUrl] = buildVideoSources('/Users/a/clip.mp4', undefined, '', 2);
    const parsed = new URL(localUrl);
    expect(parsed.host).toBe('local');
    expect(parsed.pathname).toBe('/Users/a/clip.mp4');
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
