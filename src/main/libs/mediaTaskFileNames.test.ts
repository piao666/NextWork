import { describe, expect, test } from 'vitest';

import {
  clearMediaTaskFileNamesForSession,
  getMediaTaskFileNameKey,
  readMediaTaskFileName,
  rememberMediaTaskFileName,
  withMediaTaskRequestedFileName,
  type MediaTaskFileNameRegistry,
} from './mediaTaskFileNames';

// 2026-11-28 诊断包 da8db5be：模型调 nextclaw_video_generate 时传了
// filename: "blue-kitten-meow.mp4"，落盘却是 generated-video-20261128-164959-1.mp4。
// 视频是异步任务，真正落盘在终态轮询，那里的 asset 是重新构造的，filename 早丢了。
// 模型看到名字不对就自己 cp 了一份友好名的副本，会话里出现两张视频卡。

const SESSION = 'da8db5be-6526-4a96-8712-e91cbe632669';
const TASK_ID = 'task_Na4qoUN358WYuYm5ctKeDVrggkBdKIY6';
const FRIENDLY_NAME = 'blue-kitten-meow.mp4';

interface VideoAsset {
  type: 'video';
  url: string;
  outputIndex: number;
  mimeType: string;
  filename?: string;
}

const directNewapiAsset = (): VideoAsset => ({
  type: 'video',
  url: `https://gateway.example/v1/videos/${TASK_ID}/content`,
  outputIndex: 0,
  mimeType: 'video/mp4',
});

const newRegistry = (): MediaTaskFileNameRegistry => new Map<string, string>();

describe('mediaTaskFileNames — registry', () => {
  test('key 是 sessionId:taskId', () => {
    expect(getMediaTaskFileNameKey(SESSION, TASK_ID)).toBe(`${SESSION}:${TASK_ID}`);
  });

  test('记下之后能按同一 sessionId + taskId 取回', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    expect(readMediaTaskFileName(registry, SESSION, TASK_ID)).toBe(FRIENDLY_NAME);
  });

  test('filename 首尾空白会被裁掉', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, `  ${FRIENDLY_NAME}  `);
    expect(readMediaTaskFileName(registry, SESSION, TASK_ID)).toBe(FRIENDLY_NAME);
  });

  test.each([
    ['filename 缺失', undefined],
    ['filename 是空串', ''],
    ['filename 全是空白', '   '],
    ['filename 不是字符串', 42],
  ])('不记：%s', (_label, fileName) => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, fileName);
    expect(registry.size).toBe(0);
    expect(readMediaTaskFileName(registry, SESSION, TASK_ID)).toBeUndefined();
  });

  test.each([
    ['sessionId 是 null', null],
    ['sessionId 是 undefined', undefined],
    ['sessionId 是空串', ''],
  ])('不记：%s', (_label, sessionId) => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, sessionId, TASK_ID, FRIENDLY_NAME);
    expect(registry.size).toBe(0);
  });

  test.each([
    ['taskId 是空串', ''],
    ['taskId 是 undefined', undefined],
    ['taskId 是数字', 12345],
  ])('不记：%s', (_label, taskId) => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, taskId, FRIENDLY_NAME);
    expect(registry.size).toBe(0);
  });

  test('同一任务重复登记以后写的为准', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, 'first.mp4');
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, 'second.mp4');
    expect(readMediaTaskFileName(registry, SESSION, TASK_ID)).toBe('second.mp4');
    expect(registry.size).toBe(1);
  });

  test('不同会话的同一个 taskId 互不串扰', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, 'session-a', TASK_ID, 'a.mp4');
    rememberMediaTaskFileName(registry, 'session-b', TASK_ID, 'b.mp4');
    expect(readMediaTaskFileName(registry, 'session-a', TASK_ID)).toBe('a.mp4');
    expect(readMediaTaskFileName(registry, 'session-b', TASK_ID)).toBe('b.mp4');
  });

  test('同一会话的不同 taskId 互不串扰', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, 'task-1', 'one.mp4');
    rememberMediaTaskFileName(registry, SESSION, 'task-2', 'two.mp4');
    expect(readMediaTaskFileName(registry, SESSION, 'task-1')).toBe('one.mp4');
    expect(readMediaTaskFileName(registry, SESSION, 'task-2')).toBe('two.mp4');
  });
});

describe('mediaTaskFileNames — clearMediaTaskFileNamesForSession', () => {
  test('只清本会话的，别的会话留着', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, 'task-1', 'one.mp4');
    rememberMediaTaskFileName(registry, SESSION, 'task-2', 'two.mp4');
    rememberMediaTaskFileName(registry, 'other-session', 'task-3', 'three.mp4');
    clearMediaTaskFileNamesForSession(registry, SESSION);
    expect(registry.size).toBe(1);
    expect(readMediaTaskFileName(registry, SESSION, 'task-1')).toBeUndefined();
    expect(readMediaTaskFileName(registry, SESSION, 'task-2')).toBeUndefined();
    expect(readMediaTaskFileName(registry, 'other-session', 'task-3')).toBe('three.mp4');
  });

  test('sessionId 是另一个的前缀时不会误清（靠 ":" 分隔，不是裸 startsWith）', () => {
    const registry = newRegistry();
    const short = 'abc';
    const long = 'abcdef';
    rememberMediaTaskFileName(registry, short, TASK_ID, 'short.mp4');
    rememberMediaTaskFileName(registry, long, TASK_ID, 'long.mp4');
    clearMediaTaskFileNamesForSession(registry, short);
    expect(readMediaTaskFileName(registry, short, TASK_ID)).toBeUndefined();
    expect(readMediaTaskFileName(registry, long, TASK_ID)).toBe('long.mp4');
  });

  test('空表 / 空 sessionId 不报错', () => {
    const registry = newRegistry();
    expect(() => clearMediaTaskFileNamesForSession(registry, SESSION)).not.toThrow();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    expect(() => clearMediaTaskFileNamesForSession(registry, '')).not.toThrow();
    expect(registry.size).toBe(1);
  });
});

describe('mediaTaskFileNames — withMediaTaskRequestedFileName', () => {
  test('现场复现：直连资产没有 filename，套上模型请求的名字', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const result = withMediaTaskRequestedFileName(registry, [directNewapiAsset()], SESSION, TASK_ID);
    expect(result[0]).toEqual({ ...directNewapiAsset(), filename: FRIENDLY_NAME });
  });

  test('任务没登记文件名：原数组原样返回（继续走 generated-video-<时间戳> 兜底名）', () => {
    const registry = newRegistry();
    const assets = [directNewapiAsset()];
    const result = withMediaTaskRequestedFileName(registry, assets, SESSION, 'task-never-registered');
    expect(result).toBe(assets);
    expect(result[0].filename).toBeUndefined();
  });

  test('sessionId 拿不到（null）时不动，不会把名字套错会话', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const assets = [directNewapiAsset()];
    expect(withMediaTaskRequestedFileName(registry, assets, null, TASK_ID)).toBe(assets);
    expect(withMediaTaskRequestedFileName(registry, assets, undefined, TASK_ID)).toBe(assets);
  });

  test('taskId 对不上（比如模型回传了别的 id）时不动', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const assets = [directNewapiAsset()];
    expect(withMediaTaskRequestedFileName(registry, assets, SESSION, 'task-other')).toBe(assets);
  });

  test('asset 自带非空 filename 时不覆盖，且原数组原样返回', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const assets: VideoAsset[] = [{ ...directNewapiAsset(), filename: 'server-side-name.mp4' }];
    const result = withMediaTaskRequestedFileName(registry, assets, SESSION, TASK_ID);
    expect(result).toBe(assets);
    expect(result[0].filename).toBe('server-side-name.mp4');
  });

  test('自带的是空白 filename：当作没有，套上请求名', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const assets: VideoAsset[] = [{ ...directNewapiAsset(), filename: '   ' }];
    const result = withMediaTaskRequestedFileName(registry, assets, SESSION, TASK_ID);
    expect(result[0].filename).toBe(FRIENDLY_NAME);
  });

  test('多路产物里有的带名有的没带：只给没带的补', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const named: VideoAsset = { ...directNewapiAsset(), outputIndex: 0, filename: 'already-named.mp4' };
    const unnamed: VideoAsset = { ...directNewapiAsset(), outputIndex: 1 };
    const result = withMediaTaskRequestedFileName(registry, [named, unnamed], SESSION, TASK_ID);
    expect(result.map(asset => asset.filename)).toEqual(['already-named.mp4', FRIENDLY_NAME]);
  });

  test('不修改传入的数组和对象（落盘失败时原始 assets 会原样外发）', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const original = directNewapiAsset();
    const assets = [original];
    const result = withMediaTaskRequestedFileName(registry, assets, SESSION, TASK_ID);
    expect(result).not.toBe(assets);
    expect(result[0]).not.toBe(original);
    expect(assets).toEqual([directNewapiAsset()]);
    expect(original).toEqual(directNewapiAsset());
    expect('filename' in original).toBe(false);
  });

  test('空数组安全', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    expect(withMediaTaskRequestedFileName(registry, [], SESSION, TASK_ID)).toEqual([]);
  });

  test('保留 asset 上的其它字段（直连资产的 requestHeaders 要原样带到下载那一步）', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const withHeaders = {
      ...directNewapiAsset(),
      requestHeaders: { Authorization: 'Bearer secret-key' },
    };
    const result = withMediaTaskRequestedFileName(registry, [withHeaders], SESSION, TASK_ID);
    expect(result[0]).toEqual({ ...withHeaders, filename: FRIENDLY_NAME });
    expect(result[0].requestHeaders).toEqual({ Authorization: 'Bearer secret-key' });
  });

  test('返回类型保留入参的原始形状（server 分支的资产字面量没有 filename 键）', () => {
    const registry = newRegistry();
    rememberMediaTaskFileName(registry, SESSION, TASK_ID, FRIENDLY_NAME);
    const literal = [{ type: 'video' as const, url: 'https://x/y.mp4', outputIndex: 0, mimeType: 'video/mp4' }];
    const result = withMediaTaskRequestedFileName(registry, literal, SESSION, TASK_ID);
    // 这条断言能编过，就说明 T 没被弱类型检测退化成 { filename?: string }
    const typeCheck: { type: 'video'; url: string; outputIndex: number; mimeType: string }[] = result;
    expect(typeCheck[0].filename).toBe(FRIENDLY_NAME);
  });
});
