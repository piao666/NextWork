import { afterEach, expect, test, vi } from 'vitest';

import {
  readOutputLimitPromptResolutions,
  writeOutputLimitPromptResolution,
} from './outputLimitPromptPreference';

/**
 * 「上下文写满」卡片已处理记录的存续行为。
 *
 * 这组用例守的是 2026-10-12 那次修复的命门：卡片是纯派生态，处理痕迹不落盘就会
 * 「切走再点回来又复活」。所以存的是**按会话分表、按 messageId 计次**的记录 ——
 * 这两条都要钉住，写错任何一条，要么卡片在别的会话里被误吞，要么同一会话再撞满
 * 窗口时永远不提示。
 */

const createStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string): string | null => map.get(key) ?? null,
    setItem: (key: string, value: string): void => { map.set(key, value); },
    removeItem: (key: string): void => { map.delete(key); },
    clear: (): void => { map.clear(); },
    key: (index: number): string | null => [...map.keys()][index] ?? null,
    get length(): number { return map.size; },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

test('写进去再读出来：按会话分表，互不串味', () => {
  vi.stubGlobal('window', { localStorage: createStorage() });

  writeOutputLimitPromptResolution('s1', {
    messageId: 'e1',
    suppressedMessageIds: ['e1', 'e0'],
  });
  writeOutputLimitPromptResolution('s2', {
    messageId: 'e9',
    suppressedMessageIds: [],
  });

  expect(readOutputLimitPromptResolutions('s1')).toEqual([
    { messageId: 'e1', suppressedMessageIds: ['e1', 'e0'] },
  ]);
  expect(readOutputLimitPromptResolutions('s2')).toEqual([
    { messageId: 'e9', suppressedMessageIds: [] },
  ]);
  // 没记过的会话读出来是空 —— 不能因为表里有别的会话就误吞它的卡片。
  expect(readOutputLimitPromptResolutions('s3')).toEqual([]);
});

test('同一条 messageId 重复写只保留一份（连点 / 两条出路都走一遍）', () => {
  vi.stubGlobal('window', { localStorage: createStorage() });

  writeOutputLimitPromptResolution('s1', { messageId: 'e1', suppressedMessageIds: ['e1'] });
  writeOutputLimitPromptResolution('s1', { messageId: 'e1', suppressedMessageIds: ['e1'] });

  expect(readOutputLimitPromptResolutions('s1')).toHaveLength(1);
});

test('会话再次撞满窗口会落新 messageId —— 新的那条必须重新具备提示资格', () => {
  vi.stubGlobal('window', { localStorage: createStorage() });

  writeOutputLimitPromptResolution('s1', { messageId: 'e1', suppressedMessageIds: [] });
  writeOutputLimitPromptResolution('s1', { messageId: 'e2', suppressedMessageIds: [] });

  expect(readOutputLimitPromptResolutions('s1').map(entry => entry.messageId)).toEqual(['e1', 'e2']);
});

test('suppressedMessageIds 去重且丢掉空串', () => {
  vi.stubGlobal('window', { localStorage: createStorage() });

  writeOutputLimitPromptResolution('s1', {
    messageId: 'e1',
    suppressedMessageIds: ['a', 'a', '', 'b'],
  });

  expect(readOutputLimitPromptResolutions('s1')[0]?.suppressedMessageIds).toEqual(['a', 'b']);
});

test('结构损坏一律当空表（脏数据不能把整张表吞掉，也不能被写回去）', () => {
  const storage = createStorage();
  storage.setItem('cowork.outputLimitPrompt.resolvedBySession', '[1,2,3]');
  vi.stubGlobal('window', { localStorage: storage });

  expect(readOutputLimitPromptResolutions('s1')).toEqual([]);
});

test('localStorage 不可用时不抛异常，只当没记', () => {
  vi.stubGlobal('window', {
    get localStorage(): never { throw new Error('denied'); },
  });

  expect(() => writeOutputLimitPromptResolution('s1', { messageId: 'e1', suppressedMessageIds: [] }))
    .not.toThrow();
  expect(readOutputLimitPromptResolutions('s1')).toEqual([]);
});