import * as fs from 'node:fs';
import * as nodePath from 'node:path';

import { describe, expect, test } from 'vitest';

import {
  decideLegacyTurnTier,
  LEGACY_TIER_VIAS,
  legacyIsLongTaskShaped,
  legacyIsShortAnaphoraShaped,
  legacyMatchClassificationRules,
  type LegacyTierDecisionInput,
  legacyViaForChannel,
  resolveRoutingChainMode,
  ROUTING_CHAIN_ENV,
  ROUTING_CHAIN_MODES,
} from './directCoworkLegacyTier';

// ---------------------------------------------------------------------------
// era 快照对照（保真锚）：以下期望值全部来自 <repo>@5db339db 的时代语义，
// 若本模块被现行 rules 污染（import 现行源 / 词表对齐新版）会在这里破裂。
// ---------------------------------------------------------------------------

describe('resolveRoutingChainMode · 链路开关', () => {
  test('缺省/非法值 → swap（裁决⑪翻转 compare：新链生效 + 旧链影子记账）', () => {
    expect(resolveRoutingChainMode({})).toBe('swap');
    expect(resolveRoutingChainMode({ COWORK_ROUTING_CHAIN: 'bogus' })).toBe('swap');
  });

  test('四个合法值 + 大小写/空白容错', () => {
    expect(resolveRoutingChainMode({ COWORK_ROUTING_CHAIN: 'legacy' })).toBe('legacy');
    expect(resolveRoutingChainMode({ COWORK_ROUTING_CHAIN: 'next' })).toBe('next');
    expect(resolveRoutingChainMode({ COWORK_ROUTING_CHAIN: ' Compare ' })).toBe('compare');
    expect(resolveRoutingChainMode({ COWORK_ROUTING_CHAIN: ' SWAP ' })).toBe('swap');
  });

  test('覆盖全枚举：legacy/next/compare/swap', () => {
    expect([...ROUTING_CHAIN_MODES]).toEqual(['legacy', 'next', 'compare', 'swap']);
    expect(ROUTING_CHAIN_ENV).toBe('COWORK_ROUTING_CHAIN');
  });

  test('裁决⑪ 生效语义：COMPUTE 集含 swap（影子记账），LIVE 集不含 swap（新链生效）', async () => {
    const legacyModule = await import('./directCoworkLegacyTier');
    expect(legacyModule.LEGACY_COMPUTE_MODES.has('swap')).toBe(true);
    expect(legacyModule.LEGACY_LIVE_MODES.has('swap')).toBe(false);
    expect(legacyModule.LEGACY_LIVE_MODES.has('compare')).toBe(true);
  });
});

describe('legacyIsLongTaskShaped · era 宽词表（0928 版）', () => {
  test('长度≥12：动词或名词任一命中即升', () => {
    expect(legacyIsLongTaskShaped('请帮我把这份文件整理一下，谢谢')).toBe(true); // 名词
    expect(legacyIsLongTaskShaped('麻烦你分析一下最近这个季度的情况')).toBe(true); // 动词（≥12字）
  });

  test('短句（<12字）必须动词+名词共现', () => {
    expect(legacyIsLongTaskShaped('帮我生成一个ppt文件')).toBe(true);   // 09-21 实证 11 字
    expect(legacyIsLongTaskShaped('给我产出一个pdf文件')).toBe(true);  // 09-21 实证 11 字
    expect(legacyIsLongTaskShaped('这个ppt不错')).toBe(false);          // 只有名词，短句
    expect(legacyIsLongTaskShaped('分析一下')).toBe(false);            // 只有动词，短句
  });

  test('era 宽词表故意不否决轻短语（与 L3 严格四规则的差异锚）', () => {
    // 这正是 46 轮误升的形态：宽词表对「规划选题」这类词也命中。
    expect(legacyIsLongTaskShaped('请为这个栏目规划接下来 3 个连续选题，分别给出目标读者、发布时间与角度。')).toBe(true);
    expect(legacyIsLongTaskShaped('不修改文档。请在聊天里把"我们需要把任务安排得更加合理"缩写到 15 字以内；不要访问文件。')).toBe(true);
  });
});

describe('legacyMatchClassificationRules · era L1（伪造 inherited:strong）', () => {
  test('greeting → chitchat/simple', () => {
    expect(legacyMatchClassificationRules({ prompt: '你好', inheritedClassification: null, inheritedTier: null }))
      .toEqual({ ruleId: 'greeting', category: 'chitchat', complexity: 'simple', inherited: false });
  });

  test('anaphora 无分类可继承 + 上轮 strong → 伪造 inherited:strong/complex（era 语义锚）', () => {
    expect(legacyMatchClassificationRules({ prompt: '继续', inheritedClassification: null, inheritedTier: 'strong' }))
      .toEqual({ ruleId: 'short-anaphora-tier', category: 'inherited:strong', complexity: 'complex', inherited: true });
  });

  test('anaphora 有真实分类 → 照抄继承（无新鲜度门——era 没有这道门）', () => {
    expect(legacyMatchClassificationRules({
      prompt: '继续',
      inheritedClassification: { category: 'writing:draft', complexity: 'medium' },
      inheritedTier: 'default',
    })).toEqual({ ruleId: 'short-anaphora', category: 'writing:draft', complexity: 'medium', inherited: true });
  });
});

describe('legacyIsShortAnaphoraShaped · era 句式预门', () => {
  test('三条句式族命中 + 长度门', () => {
    expect(legacyIsShortAnaphoraShaped('继续')).toBe(true);
    expect(legacyIsShortAnaphoraShaped('那这个方案呢')).toBe(true);
    expect(legacyIsShortAnaphoraShaped('改成这个吧')).toBe(true);
    expect(legacyIsShortAnaphoraShaped('这句话很长很长很长很长很长很长很长很')).toBe(false); // >16
  });
});

describe('decideLegacyTurnTier · era 合并表达式', () => {
  const ctx = (patch: Partial<LegacyTierDecisionInput>) => decideLegacyTurnTier({
    prompt: '随便看看',
    l2Complexity: null,
    inheritedClassification: null,
    inheritedTier: null,
    channel: 'engine',
    ...patch,
  });

  test('L2 complex → strong / engine-route', () => {
    expect(ctx({ l2Complexity: 'complex' })).toMatchObject({ tier: 'strong', via: 'engine-route' });
  });

  test('L2 simple + 词表命中 → strong / long-task-shape（并集硬规则）', () => {
    // 09-26 台账实证形态：「帮我做一个ppt」分类器 simple，词表命中即升。
    expect(ctx({
      prompt: '帮我做一个ppt，关于新能源行业的研究综述',
      l2Complexity: 'simple',
    })).toMatchObject({ tier: 'strong', via: 'long-task-shape' });
  });

  test('L2 null + 词表命中 → strong / null-fallback', () => {
    expect(ctx({
      prompt: '帮我做一个ppt，关于新能源行业的研究综述',
      l2Complexity: null,
    })).toMatchObject({ tier: 'strong', via: 'null-fallback' });
  });

  test('L2 null + 继承 strong（引擎通道）：轻交互否决生效', () => {
    expect(ctx({
      prompt: '今天礼拜几',
      l2Complexity: null,
      inheritedTier: 'strong',
    })).toMatchObject({ tier: 'default', via: 'null-fallback' });
    expect(ctx({
      prompt: '按刚才的方式再来一份',
      l2Complexity: null,
      inheritedTier: 'strong',
    })).toMatchObject({ tier: 'strong', via: 'null-fallback' });
  });

  test('L2 null + 继承 strong（direct 通道）：era 无轻交互否决（一字之差锚）', () => {
    expect(ctx({
      prompt: '今天礼拜几',
      l2Complexity: null,
      inheritedTier: 'strong',
      channel: 'direct',
    })).toMatchObject({ tier: 'strong', via: 'null-fallback' });
  });

  test('era 无 60min 新鲜度门：继承不因过时丢弃（B1 前语义）', () => {
    // 这里没有 latestTs 入参 —— 与现行 resolveInheritedTierFloor 的差异锚：
    // era 版继承臂根本不看时间。
    expect(ctx({
      prompt: '按刚才的方式再来一份',
      l2Complexity: null,
      inheritedTier: 'strong',
    })).toMatchObject({ tier: 'strong' });
  });

  test('L1 伪造类别轮：anaphora-tier 把整轮带成 strong / engine-route', () => {
    expect(ctx({
      prompt: '继续',
      l2Complexity: null,
      inheritedTier: 'strong',
    })).toMatchObject({ tier: 'strong', via: 'engine-route', fabricatedCategory: true, ruleId: 'short-anaphora-tier' });
  });

  test('L1 anaphora 真实分类 complex → 沿 wantsStrongTier 走 engine-route（era 口径）', () => {
    expect(ctx({
      prompt: '继续',
      l2Complexity: null,
      inheritedClassification: { category: 'agent:multi_step_planning', complexity: 'complex' },
      inheritedTier: 'strong',
    })).toMatchObject({ tier: 'strong', via: 'engine-route', fabricatedCategory: false, ruleId: 'short-anaphora' });
  });

  test('无任何信号 → default（era undecided 念不出来）', () => {
    expect(ctx({ prompt: '这个墻的颜色挺好', l2Complexity: null })).toMatchObject({ tier: 'default' });
  });

  test('via 全枚举可表达', () => {
    for (const via of LEGACY_TIER_VIAS) expect(typeof via).toBe('string');
  });
});

describe('legacyViaForChannel · direct 折算', () => {
  test('engine-route → direct-route；其余原样', () => {
    expect(legacyViaForChannel('engine-route', 'direct')).toBe('direct-route');
    expect(legacyViaForChannel('null-fallback', 'direct')).toBe('null-fallback');
    expect(legacyViaForChannel('long-task-shape', 'engine')).toBe('long-task-shape');
  });
});

// ---------------------------------------------------------------------------
// T3 硬门槛：1103 台账 125 行保真回放（由 scripts/perf/cr-legacy-fidelity.cjs
// 经 env 注入台账路径后运行本块；直接 `vitest run` 时不跑）。
// ---------------------------------------------------------------------------

const FIDELITY_LEDGER = process.env.LEGACY_FIDELITY_LEDGER ?? '';
describe('legacy fidelity replay on ledger-20261103', () => {
  test('tier ≥98% / via ≥95%（硬门槛）', () => {
    if (!FIDELITY_LEDGER) return; // 未注入门账路径时静默跳过
    const lines = fs.readFileSync(FIDELITY_LEDGER, 'utf8').split('\n').filter(Boolean);
    const rows = lines.map(l => JSON.parse(l));

    const lastBySession = new Map<string, { tier: 'strong' | 'default' | null; result: { category: string; complexity: string } | null }>();
    let tierMatch = 0;
    let viaMatch = 0;
    const tierMismatches: Array<Record<string, string>> = [];
    const viaMismatches: Array<Record<string, string>> = [];

    for (const j of rows) {
      const msgs = (j.input && Array.isArray(j.input.recentUserMessages)) ? j.input.recentUserMessages : [];
      const prompt = (msgs[msgs.length - 1] ?? '').trim();
      const channel = (j.channel === 'direct' ? 'direct' : j.channel === 'cron' ? 'cron' : 'engine') as LegacyTierDecisionInput['channel'];
      const prev = lastBySession.get(j.sessionId) ?? null;

      const replay = decideLegacyTurnTier({
        prompt,
        l2Complexity: j.result ? j.result.complexity : null,
        inheritedClassification: prev?.result ?? null,
        inheritedTier: prev?.tier ?? null,
        channel,
      });

      const actualTier = j.tier === 'strong' ? 'strong' : 'default';
      const actualViaRaw = (j.upgradeTrail && j.upgradeTrail[0]) ? j.upgradeTrail[0].via : null;
      const replayVia = legacyViaForChannel(replay.via, channel);

      if (actualTier === replay.tier) {
        tierMatch += 1;
      } else {
        tierMismatches.push({
          ts: j.ts, channel: String(j.channel ?? ''), actualTier, replayTier: replay.tier,
          actualVia: String(actualViaRaw ?? '(none)'), replayVia, l2: String(j.result?.complexity ?? 'null'),
          prompt: prompt.slice(0, 80),
        });
      }
      // via 对账只在 strong 行上做（default 行 era 不产生 trail）。
      if (actualTier === 'strong') {
        if (actualViaRaw === replayVia) {
          viaMatch += 1;
        } else {
          viaMismatches.push({
            ts: j.ts, actualVia: String(actualViaRaw ?? '(none)'), replayVia,
            l2: String(j.result?.complexity ?? 'null'), prompt: prompt.slice(0, 80),
          });
        }
      }

      lastBySession.set(j.sessionId, {
        tier: (j.tier === 'strong' || j.tier === 'default') ? j.tier : null,
        result: j.result ? { category: j.result.category, complexity: j.result.complexity } : null,
      });
    }

    const result = {
      generatedAt: new Date().toISOString(),
      ledger: FIDELITY_LEDGER,
      totalRows: rows.length,
      tierMatch,
      viaMatch,
      viaRows: rows.filter(j => j.tier === 'strong').length,
      tierMismatches,
      viaMismatches,
    };
    if (process.env.LEGACY_FIDELITY_OUT) {
      fs.mkdirSync(nodePath.dirname(process.env.LEGACY_FIDELITY_OUT), { recursive: true });
      fs.writeFileSync(process.env.LEGACY_FIDELITY_OUT, JSON.stringify(result, null, 2));
    }
    expect(result.totalRows).toBeGreaterThan(0);
    expect(tierMatch / rows.length).toBeGreaterThanOrEqual(0.98);
    expect(viaMatch / rows.filter(j => j.tier === 'strong').length).toBeGreaterThanOrEqual(0.95);
  });
});
