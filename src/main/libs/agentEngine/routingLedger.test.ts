import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { setModelRoutingCatalogProvider } from './intentModelRouting';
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
  L2_CHAIN_POLICY_VERSION,
  readLastRoutingVerdictBySession,
  readRecentRoutingLedgerBySession,
  resetRoutingLedgerForTest,
  resolveTierEffective,
  ROUTING_POLICY_VERSION,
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
  test('run_id round-trips and stays absent on legacy rows (T6 join key)', () => {
    appendRoutingLedgerEntry(makeEntry({ sessionId: 's-join', run_id: 'run-abc-123' }));
    appendRoutingLedgerEntry(makeEntry({ sessionId: 's-join', tookMs: 222, tier: 'default' }));
    const rows = readRecentRoutingLedgerBySession('s-join', 5);
    // 最新优先：rows[0] 是后写的无 run_id 行，rows[1] 是带 run_id 的那笔。
    expect(rows[0]?.run_id).toBeUndefined();
    expect(rows[1]?.run_id).toBe('run-abc-123');
    // 旧口径行没写 run_id：反序列化后必须是 undefined（不是 ''），join 才不会误配。
    expect(rows[0]?.run_id).not.toBe('');
  });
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

describe('readLastRoutingVerdictBySession', () => {
  test('跳过更新的 null 记录取最近非 null（分类继承语义），tier 取最新行', () => {
    // 序列：greeting 成功 → 恢复期 ping 超时 null → 继承必须拿到 greeting 的判定
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-inherit',
      result: { category: 'chitchat', complexity: 'simple' },
      ruleId: 'greeting',
      tier: 'default',
      tookMs: 0,
    }));
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-inherit',
      result: null,
      nullReason: 'timeout',
      tier: 'default',
      tookMs: 2511,
    }));
    expect(readLastRoutingVerdictBySession('s-inherit')).toEqual({
      classification: { category: 'chitchat', complexity: 'simple' },
      tier: 'default',
      latestTs: '2026-09-13T15:30:00+08:00',
      latestPrompt: '当前请求',
      classificationSource: 'previous-valid-classification',
    });
  });

  test('0916 档位继承：全 null 但最新行 nullFallback→strong → tier=strong 可继承', () => {
    // 0916 实测形态：null 超时 + 兜底闸升强档，之后「继续」没得继承落回 flash
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-tier-strong',
      result: null,
      nullReason: 'timeout',
      tier: 'strong',
      tookMs: 2504,
    }));
    expect(readLastRoutingVerdictBySession('s-tier-strong')).toEqual({
      classification: null,
      tier: 'strong',
      latestTs: '2026-09-13T15:30:00+08:00',
      latestPrompt: '当前请求',
      classificationSource: null,
    });
  });

  test('全部 null 且 default 档 → classification null / tier default（落模型）', () => {
    appendRoutingLedgerEntry(makeEntry({ sessionId: 's-allnull', result: null, nullReason: 'timeout', tier: 'default' }));
    expect(readLastRoutingVerdictBySession('s-allnull')).toEqual({
      classification: null,
      tier: 'default',
      latestTs: '2026-09-13T15:30:00+08:00',
      latestPrompt: '当前请求',
      classificationSource: null,
    });
  });

  test('无记录 → classification null / tier null', () => {
    expect(readLastRoutingVerdictBySession('no-such')).toEqual({
      classification: null,
      tier: null,
      latestTs: null,
      latestPrompt: null,
      classificationSource: null,
    });
  });

  test('B1：latestTs / latestPrompt 与 tier 取自同一最新行（错位时由调用方据此判断）', () => {
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-aligned',
      ts: '2026-09-13T10:00:00+08:00',
      input: { recentUserMessages: ['更早的提问', '帮我做一份季度报告'] },
      result: { category: 'writing:draft', complexity: 'simple' },
      tier: 'strong',
    }));
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-aligned',
      ts: '2026-09-13T11:00:00+08:00',
      input: { recentUserMessages: ['帮我做一份季度报告', '今天星期几'] },
      result: null,
      nullReason: 'timeout',
      tier: 'default',
    }));
    expect(readLastRoutingVerdictBySession('s-aligned')).toEqual({
      classification: { category: 'writing:draft', complexity: 'simple' },
      tier: 'default',
      latestTs: '2026-09-13T11:00:00+08:00',
      latestPrompt: '今天星期几',
      // B5 补口：非空分类来自更早的行（最新行是 null 超时）——跨轮来源可判，
      // 「继承最近一轮」与「跨话题误继承」从此可分。
      classificationSource: 'previous-valid-classification',
    });
  });

  test('B5 补口：最新一行就是非空分类 → classificationSource=latest-turn', () => {
    appendRoutingLedgerEntry(makeEntry({
      sessionId: 's-latest-turn',
      result: { category: 'writing:draft', complexity: 'complex' },
      tier: 'strong',
    }));
    const verdict = readLastRoutingVerdictBySession('s-latest-turn');
    expect(verdict.classificationSource).toBe('latest-turn');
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

describe('resolveTierEffective · B4/F5 实际执行档位', () => {
  test('强链成员 → strong；default 链成员 → default', () => {
    expect(resolveTierEffective('glm-5.3')).toBe('strong');
    expect(resolveTierEffective('deepseek-v4-pro-0813')).toBe('strong');
    expect(resolveTierEffective('qwen3.6-flash')).toBe('default');
    expect(resolveTierEffective('MiniMax-M2.5')).toBe('default');
  });

  test('网关前缀形态归一化后命中链籍', () => {
    expect(resolveTierEffective('lobsterai-server/glm-5.3')).toBe('strong');
  });

  test('链外引用（海外 / 未知 / 映射键）→ unknown，禁止猜档', () => {
    expect(resolveTierEffective('gpt-5.5')).toBe('unknown');
    expect(resolveTierEffective('some-unknown-model')).toBe('unknown');
    expect(resolveTierEffective('ic-model')).toBe('unknown');
    expect(resolveTierEffective('')).toBe('unknown');
    expect(resolveTierEffective(null)).toBe('unknown');
    expect(resolveTierEffective(undefined)).toBe('unknown');
  });

  test('medium 路由生效 → 即使模型在 strong 链也记 medium（不按名字误判）', () => {
    // glm-5.1 既在 group=2 主力池又恰好在 strong 链上：medium 轮选到它时，
    // 按名字反查会误记 strong（等于「申请 default 却升成 strong」），污染统计。
    expect(resolveTierEffective('glm-5.1', true)).toBe('medium');
    expect(resolveTierEffective('glm-5.1', false)).toBe('strong');
    // 反向护栏：medium 路由未生效时不得凭空产生 medium 档，链籍照旧。
    expect(resolveTierEffective('qwen3.5-plus', false)).toBe('default');
    expect(resolveTierEffective(null, false)).toBe('unknown');
  });

  test('2026-11-11 动态链口径：服务端 group 把模型排进 strong 时，链籍跟着目录走', () => {
    // 2026-11-12 dev 实测事故形态：qwen3.5-plus 按旧静态表在 default 链，
    // 但服务端目录 group='2' → 动态构链进 strong。升档成功轮按静态链反查会
    // 误记 tierEffective=default（upgradeApplied=true 却「没升成」）。
    setModelRoutingCatalogProvider(() => [
      { modelId: 'qwen3.5-plus', group: '2', score: 49.4 },
      { modelId: 'qwen3.6-flash', group: '1', score: 30 },
    ]);
    try {
      expect(resolveTierEffective('qwen3.5-plus')).toBe('strong');
      expect(resolveTierEffective('qwen3.6-flash')).toBe('default');
      // 静态链成员但目录里 group 排到 default 池 → 链籍以动态链为准。
      expect(resolveTierEffective('qwen3.7-max')).toBe('unknown');
    } finally {
      setModelRoutingCatalogProvider(() => null);
    }
  });
});

describe('B4/F5 台账新字段端到端：tierRequested / tierEffective / upgradeBlockedReason', () => {
  test('申请 strong 且升成 → blocked=null；tierEffective=strong', () => {
    const file = path.join(tmpRoot, 'userData', 'routing-ledger');
    appendRoutingLedgerEntry(makeEntry({
      tierRequested: 'strong',
      tierEffective: 'strong',
      upgradeApplied: true,
      upgradeBlockedReason: null,
    }));
    const lines = fs.readFileSync(path.join(file, fs.readdirSync(file)[0]), 'utf8').trim().split('\n');
    const row = JSON.parse(lines[lines.length - 1]);
    expect(row.tierRequested).toBe('strong');
    expect(row.tierEffective).toBe('strong');
    expect(row.upgradeBlockedReason).toBeNull();
  });

  test('申请 strong 被方向闸拦 → blocked=direction-gate；tierEffective=default', () => {
    const file = path.join(tmpRoot, 'userData', 'routing-ledger');
    appendRoutingLedgerEntry(makeEntry({
      tierRequested: 'strong',
      tierEffective: 'default',
      upgradeApplied: false,
      upgradeBlockedReason: 'direction-gate',
      l2Status: 'valid',
    }));
    const lines = fs.readFileSync(path.join(file, fs.readdirSync(file)[0]), 'utf8').trim().split('\n');
    const row = JSON.parse(lines[lines.length - 1]);
    expect(row.tierRequested).toBe('strong');
    expect(row.tierEffective).toBe('default');
    expect(row.upgradeBlockedReason).toBe('direction-gate');
  });

  test('六枚 blocked 枚举都能序列化；旧字段 tier 仍在（双写过渡）', () => {
    const reasons = [
      'manual-selection', 'disabled-route', 'direction-gate',
      'no-target', 'unavailable-model', 'vision-override', 'no-model-change',
    ] as const;
    const file = path.join(tmpRoot, 'userData', 'routing-ledger');
    for (const reason of reasons) {
      appendRoutingLedgerEntry(makeEntry({ upgradeBlockedReason: reason }));
    }
    const text = fs.readFileSync(path.join(file, fs.readdirSync(file)[0]), 'utf8').trim().split('\n');
    expect(text).toHaveLength(reasons.length);
    for (const line of text) {
      const row = JSON.parse(line);
      expect(reasons).toContain(row.upgradeBlockedReason as (typeof reasons)[number]);
      // 旧字段全保留：统计脚本按 routingPolicyVersion 分版本消费。
      expect(row.tier).toBe('strong');
      expect(typeof row.model).toBe('string');
    }
  });

  test('l2Status 八态全部可序列化', () => {
    const statuses = [
      'valid', 'null-result', 'rule-hit',
      'invalid-category', 'invalid-complexity',
      'timeout', 'transport-error', 'cancelled',
    ] as const;
    const file = path.join(tmpRoot, 'userData', 'routing-ledger');
    for (const l2Status of statuses) {
      appendRoutingLedgerEntry(makeEntry({ l2Status }));
    }
    const text = fs.readFileSync(path.join(file, fs.readdirSync(file)[0]), 'utf8').trim().split('\n');
    const written = text.map(line => JSON.parse(line).l2Status as (typeof statuses)[number]);
    expect([...written].sort()).toEqual([...statuses].sort());
  });
});

describe('B5 补口：effectiveModel / l1RuleId / l1HistorySource 台账字段', () => {
  const file = () => path.join(tmpRoot, 'userData', 'routing-ledger');
  const lastRow = () => {
    const lines = fs.readFileSync(path.join(file(), fs.readdirSync(file())[0]), 'utf8').trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  };

  test('effectiveModel 写入并序列化；null 也如实落（诚实空值）', () => {
    appendRoutingLedgerEntry(makeEntry({
      effectiveModel: 'qwen3.7-max',
      tierEffective: 'strong',
    }));
    expect(lastRow().effectiveModel).toBe('qwen3.7-max');
    appendRoutingLedgerEntry(makeEntry({ effectiveModel: null, tierEffective: 'unknown' }));
    expect(lastRow().effectiveModel).toBeNull();
  });

  test('l1RuleId 与历史 ruleId 并存、不改旧字段语义', () => {
    appendRoutingLedgerEntry(makeEntry({
      ruleId: 'greeting',
      l1RuleId: 'greeting',
      l1TierFloor: null,
      l1HistorySource: undefined,
    }));
    const row = lastRow();
    expect(row.ruleId).toBe('greeting');
    expect(row.l1RuleId).toBe('greeting');
    expect('l1HistorySource' in row).toBe(false); // 缺省不落键，历史行兼容
  });

  test('l1HistorySource 两枚枚举都可序列化', () => {
    for (const source of ['latest-turn', 'previous-valid-classification'] as const) {
      appendRoutingLedgerEntry(makeEntry({ l1HistorySource: source }));
      expect(lastRow().l1HistorySource).toBe(source);
    }
  });

  test('旧行（无这三字段）反序列化不加键——读取侧按缺省处理', () => {
    // 直接模拟一个历史行 JSON 反序列化进类型：字段可选，不报错。
    const legacyLine = JSON.stringify(makeEntry({}));
    const parsed = JSON.parse(legacyLine) as RoutingLedgerEntry;
    expect(parsed.effectiveModel).toBeUndefined();
    expect(parsed.l1RuleId).toBeUndefined();
    expect(parsed.l1HistorySource).toBeUndefined();
  });
});

describe('L2-chain（L2 实现层对照）：layaChain/race 对照字段', () => {
  const file = () => path.join(tmpRoot, 'userData', 'routing-ledger');
  const lastRow = () => {
    const lines = fs.readFileSync(path.join(file(), fs.readdirSync(file())[0]), 'utf8').trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  };

  test('常量：L2_CHAIN_POLICY_VERSION 与 ROUTING_POLICY_VERSION 并存不冲突', () => {
    expect(ROUTING_POLICY_VERSION).toBe('l1-l3-v3');
    expect(L2_CHAIN_POLICY_VERSION).toBe('l2-chain-v1');
  });

  test('layaChain=laya 全字段序列化（含 fallbackApplied、shadowRace）', () => {
    appendRoutingLedgerEntry(makeEntry({
      l2Chain: 'laya',
      layaComplexity: 'complex',
      layaLatencyMs: 380,
      layaFallbackApplied: true,
      layaFallbackComplexity: 'medium',
      shadowRaceComplexity: 'medium',
      shadowRaceLatencyMs: 2400,
      shadowRaceLegCount: 2,
      l2ChainDivergent: true,
      l2ChainDivergence: 'laya-stronger',
    }));
    const row = lastRow();
    expect(row.l2Chain).toBe('laya');
    expect(row.layaComplexity).toBe('complex');
    expect(row.layaLatencyMs).toBe(380);
    expect(row.layaFallbackApplied).toBe(true);
    expect(row.layaFallbackComplexity).toBe('medium');
    expect(row.shadowRaceComplexity).toBe('medium');
    expect(row.shadowRaceLatencyMs).toBe(2400);
    expect(row.shadowRaceLegCount).toBe(2);
    expect(row.l2ChainDivergent).toBe(true);
    expect(row.l2ChainDivergence).toBe('laya-stronger');
  });

  test('race arm：l2Chain=race + 影子字段缺省（本轮没跑 Laya）', () => {
    appendRoutingLedgerEntry(makeEntry({
      l2Chain: 'race',
    }));
    const row = lastRow();
    expect(row.l2Chain).toBe('race');
    expect(row.layaComplexity).toBeUndefined();
    expect(row.shadowRaceComplexity).toBeUndefined();
    expect(row.l2ChainDivergent).toBeUndefined();
  });

  test('laya 与 shadow race 同臂 → l2ChainDivergent=false、Divergence=null', () => {
    appendRoutingLedgerEntry(makeEntry({
      l2Chain: 'laya',
      layaComplexity: 'simple',
      shadowRaceComplexity: 'simple',
      l2ChainDivergent: false,
      l2ChainDivergence: null,
    }));
    const row = lastRow();
    expect(row.l2ChainDivergent).toBe(false);
    expect(row.l2ChainDivergence).toBeNull();
  });

  test('race-stronger 方向枚举可序列化', () => {
    appendRoutingLedgerEntry(makeEntry({
      l2Chain: 'laya',
      layaComplexity: 'medium',
      shadowRaceComplexity: 'complex',
      l2ChainDivergent: true,
      l2ChainDivergence: 'race-stronger',
    }));
    expect(lastRow().l2ChainDivergence).toBe('race-stronger');
  });

  test('影子未归（C3 有界等待超时）→ shadowRaceComplexity=null 如实序列化', () => {
    appendRoutingLedgerEntry(makeEntry({
      l2Chain: 'laya',
      layaComplexity: 'complex',
      shadowRaceComplexity: null,
      shadowRaceLatencyMs: null,
      shadowRaceLegCount: null,
      l2ChainDivergent: false,
      l2ChainDivergence: null,
    }));
    const row = lastRow();
    expect('shadowRaceComplexity' in row).toBe(true);
    expect(row.shadowRaceComplexity).toBeNull();
    expect(row.l2ChainDivergent).toBe(false);
  });

  test('旧行（无 L2-chain 字段）照常反序列化——缺省即「race arm / 未启用链路 B」', () => {
    const parsed = JSON.parse(JSON.stringify(makeEntry({}))) as RoutingLedgerEntry;
    expect(parsed.l2Chain).toBeUndefined();
    expect(parsed.layaComplexity).toBeUndefined();
    expect(parsed.layaFallbackApplied).toBeUndefined();
    expect(parsed.l2ChainDivergent).toBeUndefined();
    expect(parsed.l2ChainDivergence).toBeUndefined();
  });
});

describe('T3 旁路对比：compare 双判字段（legacyTier/nextTier/chainDivergent）', () => {
  const file = () => path.join(tmpRoot, 'userData', 'routing-ledger');
  const lastRow = () => {
    const lines = fs.readFileSync(path.join(file(), fs.readdirSync(file())[0]), 'utf8').trim().split('\n');
    return JSON.parse(lines[lines.length - 1]);
  };

  test('compare 轮：五字段全量落账，分歧行方向正确', () => {
    appendRoutingLedgerEntry(makeEntry({
      tier: 'strong',
      legacyTier: 'strong',
      nextTier: 'default',
      nextTierSource: 'l2_decision',
      chainDivergent: true,
      chainDivergence: 'legacy-only-strong',
    }));
    const row = lastRow();
    expect(row.legacyTier).toBe('strong');
    expect(row.nextTier).toBe('default');
    expect(row.nextTierSource).toBe('l2_decision');
    expect(row.chainDivergent).toBe(true);
    expect(row.chainDivergence).toBe('legacy-only-strong');
  });

  test('同侧轮：chainDivergent=false、chainDivergence=null 也如实序列化', () => {
    appendRoutingLedgerEntry(makeEntry({
      legacyTier: 'default',
      nextTier: 'default',
      nextTierSource: 'classifier_failed',
      chainDivergent: false,
      chainDivergence: null,
    }));
    const row = lastRow();
    expect(row.chainDivergent).toBe(false);
    expect(row.chainDivergence).toBeNull();
  });

  test('next-only-strong 方向枚举可序列化', () => {
    appendRoutingLedgerEntry(makeEntry({
      legacyTier: 'default',
      nextTier: 'strong',
      nextTierSource: 'l3_high_confidence',
      chainDivergent: true,
      chainDivergence: 'next-only-strong',
    }));
    expect(lastRow().chainDivergence).toBe('next-only-strong');
  });

  test('旧行（无 T3 字段）照常反序列化——缺省即「非 compare 轮」', () => {
    const parsed = JSON.parse(JSON.stringify(makeEntry({}))) as RoutingLedgerEntry;
    expect(parsed.legacyTier).toBeUndefined();
    expect(parsed.nextTier).toBeUndefined();
    expect(parsed.chainDivergent).toBeUndefined();
    expect(parsed.chainDivergence).toBeUndefined();
  });
});
