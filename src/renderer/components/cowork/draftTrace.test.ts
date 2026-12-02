import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { traceDraftChange } from './draftTrace';

type FromRendererCall = [level: string, tag: string, message: string];

/**
 * draftTrace 读的是 `window.electron?.log?.fromRenderer`。同目录的测试都跑在默认的
 * Node 环境里（没有 window），这里不引入 jsdom，直接在全局对象上模拟一个
 * `window`，测完删掉。
 */
const globalScope = globalThis as unknown as { window?: { electron?: unknown } };

const installWindow = (fromRenderer?: (...args: FromRendererCall) => void): FromRendererCall[] => {
  const calls: FromRendererCall[] = [];
  globalScope.window = {
    electron: fromRenderer === undefined
      ? undefined
      : { log: { fromRenderer: (...args: FromRendererCall) => fromRenderer(...args) } },
  };
  if (fromRenderer) {
    globalScope.window.electron = {
      log: {
        fromRenderer: (...args: FromRendererCall) => {
          calls.push(args);
        },
      },
    };
  }
  return calls;
};

describe('draftTrace', () => {
  beforeEach(() => {
    delete globalScope.window;
  });

  afterEach(() => {
    delete globalScope.window;
  });

  test('走 log:fromRenderer 落盘，tag 固定 DraftTrace（诊断包里可 grep）', () => {
    const calls = installWindow(() => undefined);
    traceDraftChange('restore-from-store', 'sess-1', '旧内容', '新内容', { sessionId: 'sess-1' });

    expect(calls).toHaveLength(1);
    const [level, tag, message] = calls[0];
    expect(level).toBe('info');
    expect(tag).toBe('DraftTrace');
    expect(message).toContain('restore-from-store');
    expect(message).toContain('key=sess-1');
    expect(message).toContain('sessionId="sess-1"');
  });

  test('长内容只记长度和开头几个字符，不把整段草稿落盘', () => {
    const calls = installWindow(() => undefined);
    const longDraft = `这是一段用户还没发出去的很长很长的草稿内容${'补'.repeat(300)}结尾是秘密`;
    traceDraftChange('focus-input-clear', 'sess-1', longDraft, '');

    const message = calls[0][2];
    expect(message).toContain(`len=${longDraft.length}`);
    expect(message).not.toContain('结尾是秘密');
    expect(message).not.toContain('补补补');
  });

  test('空串与 null 必须可区分：「存过空」不等于「没存过」', () => {
    const calls = installWindow(() => undefined);
    traceDraftChange('draft-debounced-save', 'sess-1', null, '');
    traceDraftChange('draft-debounced-save', 'sess-1', '', '有字了');

    expect(calls[0][2]).toContain('before=null');
    expect(calls[0][2]).toContain('after=""(len=0)');
    expect(calls[1][2]).toContain('before=""(len=0)');
    expect(calls[1][2]).toContain('after="有字了"(len=3)');
  });

  test('日志通道抛异常时静默，绝不影响输入框本身', () => {
    installWindow(() => {
      throw new Error('IPC 已断开');
    });

    expect(() => traceDraftChange('submit-optimistic-clear', 'sess-1', '内容', '')).not.toThrow();
  });

  test('window.electron 整个不存在时也静默', () => {
    installWindow();

    expect(() => traceDraftChange('steer-clear', 'sess-1', '内容', '')).not.toThrow();
  });

  test('window 本身不存在时也静默', () => {
    delete globalScope.window;

    expect(() => traceDraftChange('focus-input-clear', 'sess-1', '内容', '')).not.toThrow();
  });
});
