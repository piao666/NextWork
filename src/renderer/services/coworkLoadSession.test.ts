import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { store } from '../store';
import { setCurrentSession, setMessageWindow } from '../store/slices/coworkSlice';
import {
  type CoworkMessage,
  type CoworkSession,
  CoworkSessionStatusValue,
} from '../types/cowork';
import { coworkService } from './cowork';

const makeMessages = (count: number): CoworkMessage[] => Array.from(
  { length: count },
  (_, index) => ({
    id: `message-${index}`,
    type: index % 2 === 0 ? 'user' : 'assistant',
    content: `message ${index}`,
    timestamp: index,
  }),
);

const makeSession = (
  messages: CoworkMessage[],
  messagesOffset: number,
  totalMessages: number,
): CoworkSession => ({
  id: 'session-1',
  title: 'Session 1',
  claudeSessionId: null,
  scheduledTaskId: null,
  status: CoworkSessionStatusValue.Completed,
  pinned: false,
  pinOrder: null,
  cwd: '/tmp',
  systemPrompt: '',
  modelOverride: '',
  executionMode: 'local',
  activeSkillIds: [],
  agentId: 'main',
  messages,
  messagesOffset,
  totalMessages,
  createdAt: 1,
  updatedAt: 1,
});

beforeEach(() => {
  coworkService.clearSession();
});

afterEach(() => {
  coworkService.clearSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('coworkService.loadSession', () => {
  test('preserves history already loaded before the default 30-message window', async () => {
    const allMessages = makeMessages(39);
    const defaultPageSession = makeSession(allMessages.slice(9), 9, 39);
    store.dispatch(setCurrentSession(makeSession(allMessages, 0, 39)));

    const getSession = vi.fn(async () => ({ success: true, session: defaultPageSession }));
    const getSessionMessages = vi.fn(async () => ({
      success: true,
      messages: allMessages,
      offset: 0,
      total: 39,
    }));
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession,
          getSessionMessages,
          remoteManaged: vi.fn(async () => ({ remoteManaged: false })),
        },
      },
    });

    const result = await coworkService.loadSession('session-1', {
      preserveLoadedRange: true,
    });

    expect(getSessionMessages).toHaveBeenCalledWith({
      sessionId: 'session-1',
      offset: 0,
      limit: 39,
    });
    expect(result?.messages).toHaveLength(39);
    expect(result?.messagesOffset).toBe(0);
    expect(store.getState().cowork.currentSession?.messages).toHaveLength(39);
    expect(store.getState().cowork.currentSession?.messagesOffset).toBe(0);
  });

  test('does not request another message page when no earlier history was loaded', async () => {
    const allMessages = makeMessages(39);
    const defaultPageSession = makeSession(allMessages.slice(9), 9, 39);
    store.dispatch(setCurrentSession(defaultPageSession));

    const getSessionMessages = vi.fn();
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi.fn(async () => ({ success: true, session: defaultPageSession })),
          getSessionMessages,
          remoteManaged: vi.fn(async () => ({ remoteManaged: false })),
        },
      },
    });

    await coworkService.loadSession('session-1', { preserveLoadedRange: true });

    expect(getSessionMessages).not.toHaveBeenCalled();
  });

  test('keeps the existing history view when preserving the loaded page fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const allMessages = makeMessages(39);
    const fullyLoadedSession = makeSession(allMessages, 0, 39);
    const defaultPageSession = makeSession(allMessages.slice(9), 9, 39);
    store.dispatch(setCurrentSession(fullyLoadedSession));

    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi.fn(async () => ({ success: true, session: defaultPageSession })),
          getSessionMessages: vi.fn(async () => {
            throw new Error('message page unavailable');
          }),
          remoteManaged: vi.fn(async () => ({ remoteManaged: false })),
        },
      },
    });

    const result = await coworkService.loadSession('session-1', {
      preserveLoadedRange: true,
    });

    expect(result).toStrictEqual(fullyLoadedSession);
    expect(store.getState().cowork.currentSession?.messages).toHaveLength(39);
    expect(store.getState().cowork.currentSession?.messagesOffset).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('keeping the existing view'),
      expect.any(Error),
    );
  });

  test('does not overwrite history that advances while a preserved page is loading', async () => {
    const allMessages = makeMessages(39);
    const messagesWithLiveUpdate = makeMessages(40);
    const defaultPageSession = makeSession(allMessages.slice(9), 9, 39);
    store.dispatch(setCurrentSession(makeSession(allMessages, 0, 39)));

    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession: vi.fn(async () => ({ success: true, session: defaultPageSession })),
          getSessionMessages: vi.fn(async () => {
            store.dispatch(setMessageWindow({
              sessionId: 'session-1',
              messages: messagesWithLiveUpdate,
              messagesOffset: 0,
              totalMessages: 40,
            }));
            return {
              success: true,
              messages: allMessages,
              offset: 0,
              total: 39,
            };
          }),
          remoteManaged: vi.fn(async () => ({ remoteManaged: false })),
        },
      },
    });

    const result = await coworkService.loadSession('session-1', {
      preserveLoadedRange: true,
    });

    expect(result?.messages).toHaveLength(40);
    expect(result?.totalMessages).toBe(40);
    expect(store.getState().cowork.currentSession?.messages).toHaveLength(40);
  });
});

describe('coworkService.loadSessionDebounced', () => {
  const withId = (session: CoworkSession, id: string): CoworkSession => ({ ...session, id });

  // 单例服务会残留上一次的 leading 触发时间；每个用例把假时钟拨到更靠后的
  // 单调时间点，保证「距上次触发 > 窗口」的 leading 前置条件成立。
  let fakeEpoch = 1_000_000;
  const startFakeClock = () => {
    fakeEpoch += 100_000;
    vi.useFakeTimers();
    vi.setSystemTime(fakeEpoch);
  };

  const stubSessionBridge = (sessionsByCall: CoworkSession[]) => {
    let callIndex = 0;
    const getSession = vi.fn(async (_sessionId: string) => {
      const session = sessionsByCall[Math.min(callIndex, sessionsByCall.length - 1)];
      callIndex += 1;
      return { success: true, session };
    });
    vi.stubGlobal('window', {
      electron: {
        cowork: {
          getSession,
          remoteManaged: vi.fn(async () => ({ remoteManaged: false })),
        },
      },
    });
    return getSession;
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  test('first click fires immediately (leading edge, no added latency)', async () => {
    startFakeClock();
    const session = makeSession(makeMessages(2), 0, 2);
    const getSession = stubSessionBridge([session]);

    const pending = coworkService.loadSessionDebounced('session-1');
    // leading：同步立即发出 IPC，不等窗口。
    expect(getSession).toHaveBeenCalledTimes(1);

    const result = await pending;
    expect(result).toBe(session);
    // 窗口内没有后续点击：空转 trailing 不应再发请求。
    await vi.runAllTimersAsync();
    expect(getSession).toHaveBeenCalledTimes(1);
  });

  test('rapid clicks within the window coalesce into the last session', async () => {
    startFakeClock();
    const base = makeSession(makeMessages(2), 0, 2);
    const sessionA = withId(base, 'session-A');
    const sessionC = withId(base, 'session-C');
    const getSession = stubSessionBridge([sessionA, sessionC]);

    const pA = coworkService.loadSessionDebounced('session-A'); // leading → A
    const pB = coworkService.loadSessionDebounced('session-B'); // 合并
    const pC = coworkService.loadSessionDebounced('session-C'); // 合并，只剩最后一次

    await vi.advanceTimersByTimeAsync(300); // trailing 窗口到期，执行 C

    expect(getSession).toHaveBeenCalledTimes(2); // A（leading）+ C（trailing），B 永不发出
    expect(getSession.mock.calls.map((call) => call[0])).toEqual(['session-A', 'session-C']);
    expect(await pA).toBe(sessionA); // leading 调用拿自己的真实结果（A 确实加载过）
    expect(await pB).toBe(sessionC); // 被合并的调用方拿到最终结果
    expect(await pC).toBe(sessionC);
    expect(store.getState().cowork.currentSession?.id).toBe('session-C');
  });

  test('a click after the window fires immediately again (leading edge repeats)', async () => {
    startFakeClock();
    const base = makeSession(makeMessages(2), 0, 2);
    const sessionA = withId(base, 'session-A');
    const sessionB = withId(base, 'session-B');
    const getSession = stubSessionBridge([sessionA, sessionB]);

    const pA = coworkService.loadSessionDebounced('session-A');
    await pA;
    await vi.advanceTimersByTimeAsync(300); // 空转 trailing 到期，不刷新冷却

    const pB = coworkService.loadSessionDebounced('session-B');
    expect(getSession).toHaveBeenCalledTimes(2); // 立即 leading，不被并入 trailing
    expect(await pB).toBe(sessionB);
    await vi.runAllTimersAsync();
    expect(getSession).toHaveBeenCalledTimes(2);
  });
});
