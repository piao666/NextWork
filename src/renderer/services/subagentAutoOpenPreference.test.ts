import { beforeEach, expect, test } from 'vitest';

import {
  markSubagentPanelDismissed,
  shouldAutoOpenSubagentPanel,
} from './subagentAutoOpenPreference';

const SESSION = 'session-aaaa';
const OTHER_SESSION = 'session-bbbb';

/** 判据要读 localStorage，而 vitest 跑在 node 环境（没有 window），这里补一个最小替身。 */
const store = new Map<string, string>();
(globalThis as unknown as { window: unknown }).window = {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  },
};

beforeEach(() => {
  store.clear();
});

const run = (id: string, createdAt: number, parentSessionId?: string) => ({
  id,
  createdAt,
  parentSessionId,
});

test('首次见到会话：写下基线，已存在的历史 run 不掀面板', () => {
  const now = Date.now();
  expect(shouldAutoOpenSubagentPanel(SESSION, [run('r1', now - 60_000, SESSION)])).toBe(false);
});

test('本会话新派发的 run 晚于基线时掀面板', () => {
  shouldAutoOpenSubagentPanel(SESSION, []); // 先落基线
  const future = Date.now() + 60_000;
  expect(shouldAutoOpenSubagentPanel(SESSION, [run('r1', future, SESSION)])).toBe(true);
});

test('别的会话的 run 再新也不算 —— 切会话那一帧的残留数据', () => {
  shouldAutoOpenSubagentPanel(SESSION, []); // 先落基线
  const future = Date.now() + 60_000;
  // 回归：旧会话的 run 混进来时，曾把本会话的面板掀成空窗。
  expect(shouldAutoOpenSubagentPanel(SESSION, [run('r1', future, OTHER_SESSION)])).toBe(false);
  // 本会话与别会话混在一起时也按归属挑，别的一律不算。
  expect(shouldAutoOpenSubagentPanel(SESSION, [
    run('r1', future, OTHER_SESSION),
    run('r2', future, SESSION),
  ])).toBe(true);
});

test('归属缺失的 run 不算数', () => {
  shouldAutoOpenSubagentPanel(SESSION, []);
  expect(shouldAutoOpenSubagentPanel(SESSION, [run('r1', Date.now() + 60_000)])).toBe(false);
});

test('用户亲手关掉面板后，此刻之前的 run 不再掀开', () => {
  const before = Date.now() - 60_000;
  shouldAutoOpenSubagentPanel(SESSION, []);
  markSubagentPanelDismissed(SESSION);
  expect(shouldAutoOpenSubagentPanel(SESSION, [run('r1', before, SESSION)])).toBe(false);
  // 关掉之后新派发的 run 仍然要弹。
  expect(shouldAutoOpenSubagentPanel(SESSION, [run('r2', Date.now() + 60_000, SESSION)])).toBe(true);
});

test('没有会话 id 或 id 为空时不掀面板', () => {
  expect(shouldAutoOpenSubagentPanel(undefined, [run('r1', Date.now() + 60_000, SESSION)])).toBe(false);
  expect(shouldAutoOpenSubagentPanel('   ', [run('r1', Date.now() + 60_000, SESSION)])).toBe(false);
});