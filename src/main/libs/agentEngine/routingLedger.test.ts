import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * routingLedger contract (docs/复杂度路由/分类台账设计.md):
 * - append is silent on every failure (bad path / unwritable dir): routing
 *   never notices a ledger problem (worst case = "no record");
 * - daily slice file, 5MB rotation, keep the newest 10 slices;
 * - readRecentRoutingLedgerBySession scans newest-first and tolerates torn
 *   or unknown lines; unknown sessions return [];
 * - classifyNullReason derives timeout vs thinking-tail from the record's
 *   own numbers.
 */
import {
  appendRoutingLedgerEntry,
  capUpgradeTrail,
  classifyNullReason,
  closeRoutingLedger,
  initRoutingLedger,
  readLastClassificationBySession,
  readRecentRoutingLedgerBySession,
  resetRoutingLedgerForTest,
  type RoutingLedgerEntry,
} from './routingLedger';

function makeEntry(overrides: Partial<RoutingLedgerEntry> = {}): RoutingLedgerEntry {
  return {
    ts: '2026-09-13T15:30:00+08:00',
    sessionId: 's-test',
    channel: 'engine',
    enginePhase: 'running',
    input: { recentUserMessages: ['历史提问', '当前请求'] },
    result: { category: 'code:debugging', complexity: 'complex' },
    nullReason: null,
    model: 'deepseek-v4-flash-0731',
    tookMs: 2081,
    tier: 'strong',
    pinned: true,
    ...overrides,
  };
}

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'routing-ledger-test-'));
  resetRoutingLedgerForTest();
  initRoutingLedger(path.join(tmpRoot, 'userData'));
});

afterEach(() => {
  resetRoutingLedgerForTest();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('appendRoutingLedgerEntry', () => {
  test('成功写入一行合法 JSONL', () => {
    const ok = appendRoutingLedgerEntry(makeEntry());
    expect(ok).toBe(true);
    const dir = path.join(tmpRoot, 'userData', 'routing-ledger');
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^ledger-\d{8}\.jsonl$/);
    const lines = fs.readFileSync(path.join(dir, files[0]), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual(makeEntry());
  });

  test('未初始化时静默 no-op（返回 false，不抛）', () => {
    resetRoutingLedgerForTest();
    expect(appendRoutingLedgerEntry(makeEntry())).toBe(false);
  });

  test('写失败静默（目录被占用为文件）', () => {
    const dir = path.join(tmpRoot, 'userData', 'routing-ledger');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.writeFileSync(dir, 'not a dir'); // 占位文件堵住 mkdir
    expect(appendRoutingLedgerEntry(makeEntry())).toBe(false);
  });

  test('条目含换行/引号的主诉原文仍是单行合法 JSON', () => {
    appendRoutingLedgerEntry(makeEntry({
      input: { recentUserMessages: ['帮我看看这段\n报错："Unexpected token"'] },
    }));
    const dir = path.join(tmpRoot, 'userData', 'routing-ledger');
    const [file] = fs.readdirSync(dir);
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0]) as RoutingLedgerEntry).input.recentUserMessages[0])
      .toContain('Unexpected token');
  });

  test('滚动修剪：只保留最新 10 个分片', () => {
    const dir = path.join(tmpRoot, 'userData', 'routing-ledger');
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 13; i += 1) {
      fs.writeFileSync(path.join(dir, `ledger-${20250101 + i}.jsonl`), '{}\n');
    }
    appendRoutingLedgerEntry(makeEntry()); // 触发 prune
    const files = fs.readdirSync(dir).sort();
    expect(files.length).toBeLessThanOrEqual(10);
    // 最新（今天的）分片必须在
    expect(files[files.length - 1]).toMatch(/^ledger-\d{8}\.jsonl$/);
  });
});

describe('readRecentRoutingLedgerBySession', () => {
  test('返回该会话最近一条（多会话混排时不串）', () => {
    appendRoutingLedgerEntry(makeEntry({ sessionId: 'other-session', result: null, nullReason: 'timeout' }));
    appendRoutingLedgerEntry(makeEntry({ sessionId: 's-test', tookMs: 111 }));
    appendRoutingLedgerEntry(makeEntry({ sessionId: 's-test', tookMs: 222 }));
    const recent = readRecentRoutingLedgerBySession('s-test');
    expect(recent).toHaveLength(1);
    expect(recent[0].tookMs).toBe(222); // 最新在后
  });

  test('limit>1 时按新到旧返回多条', () => {
    appendRoutingLedgerEntry(makeEntry({ tookMs: 1 }));
    appendRoutingLedgerEntry(makeEntry({ tookMs: 2 }));
    appendRoutingLedgerEntry(makeEntry({ tookMs: 3 }));
    const recent = readRecentRoutingLedgerBySession('s-test', 2);
    expect(recent.map(e => e.tookMs)).toEqual([3, 2]);
  });

  test('未知会话返回空数组', () => {
    appendRoutingLedgerEntry(makeEntry());
    expect(readRecentRoutingLedgerBySession('no-such-session')).toEqual([]);
  });

  test('撕裂行（半条 JSON）被跳过不炸', () => {
    const dir = path.join(tmpRoot, 'userData', 'routing-ledger');
    appendRoutingLedgerEntry(makeEntry({ tookMs: 1 }));
    closeRoutingLedger();
    const [file] = fs.readdirSync(dir);
    fs.appendFileSync(path.join(dir, file), '{"ts": "torn...'); // 模拟写中断
    const recent = readRecentRoutingLedgerBySession('s-test');
    expect(recent).toHaveLength(1);
    expect(recent[0].tookMs).toBe(1);
  });
});

describe('classifyNullReason', () => {
  test('有结果 → null', () => {
    expect(classifyNullReason({ category: 'chitchat', complexity: 'simple' }, 100, 2500)).toBeNull();
  });

  test('超时（took ≥ 窗口）→ timeout', () => {
    expect(classifyNullReason(null, 2512, 2500)).toBe('timeout');
  });

  test('窗口内仍 null → thinking-tail', () => {
    expect(classifyNullReason(null, 1200, 2500)).toBe('thinking-tail');
  });
});

describe('readLastClassificationBySession', () => {
  test('跳过更新的 null 记录，取最近一条非 null（继承语义）', () => {
    // 序列：greeting 成功 → 恢复期 ping 超时 null → 继承必须拿到 greeting 的判定
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-inherit',
      result: { category: 'chitchat', complexity: 'simple' },
      ruleId: 'greeting',
      tookMs: 0,
    }));
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-inherit',
      result: null,
      nullReason: 'timeout',
      tookMs: 2511,
    }));
    expect(readLastClassificationBySession('s-inherit')).toEqual({
      category: 'chitchat',
      complexity: 'simple',
    });
  });

  test('全部 null → 返回 null（无可继承，落模型）', () => {
    appendRoutingLedgerEntry(makeEntry({ sessionId: 's-allnull', result: null, nullReason: 'timeout' }));
    expect(readLastClassificationBySession('s-allnull')).toBeNull();
  });

  test('无记录 → null', () => {
    expect(readLastClassificationBySession('no-such')).toBeNull();
  });
});

describe('capUpgradeTrail', () => {
  test('截到 5 条', () => {
    const trail = Array.from({ length: 8 }, (_, i) => ({
      ts: `t${i}`, from: 'a', to: 'b', via: 'engine-route' as const,
    }));
    expect(capUpgradeTrail(trail)).toHaveLength(5);
  });
});
