import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { AUTO_FAILOVER_CANDIDATE_CHAINS } from './coworkAutoFailover';
import {
  CATEGORY_DIMENSION,
  describeModelDimensionScore,
  DIMENSION_LABEL,
  getModelRoutingCatalog,
  isLatencyGated,
  MODEL_LATENCY_CEILING_MS,
  MODEL_TTFT_MS,
  type ModelRoutingCatalogEntry,
  resolveDimensionForCategory,
  resolveDimensionOrderedChain,
  resolveModelDimensionScore,
  SCORED_DIMENSIONS,
  setModelRoutingCatalogProvider,
} from './intentModelRouting';

/** 强档链的一份本地副本：断言里当「输入」用，避免测试直接依赖生产常量的顺序。 */
const STRONG_CHAIN = AUTO_FAILOVER_CANDIDATE_CHAINS.strong;
const DEFAULT_CHAIN = AUTO_FAILOVER_CANDIDATE_CHAINS.default;

/**
 * 合成评分目录夹具（2026-11-09 动态化）：字段形状与服务端 /modellist 行同形
 * （claudeSettings.ServerModelMetadata 子集），数值是**自洽的合成值**，不是榜单
 * 回填——测试锁的是行为（回落顺序、证据级分档、闸、保序），不是某模型某天
 * 的具体分数。真实数值由服务端 model_type_mapping 表维护，不归测试管。
 *
 * 覆盖的行为分支：
 * - measured（scoreCo/scoreMa/scoreAg 至少各有一个用例）；
 * - composite（deepseek-v4-pro-0813 无 scoreMa → 落 score；composite-only-model
 *   **只有** score，专门给「综合分不得越级压过实测分」的断言用）；
 * - 无任何分（doubao-seed-2-0-lite-260215）；
 * - 延迟闸数据在表但已被实测刷新放行（qwen3.7-max 1200 / qwen3.6-plus 698，
 *   2026-11-15 直连实测，均低于 3000 闸线——闸语义由 isLatencyGated 断言承保）；
 * - 目录外模型（断言里现造 id）。
 */
const CATALOG: readonly ModelRoutingCatalogEntry[] = [
  { modelId: 'glm-5.3', group: '3', score: 61.3, scoreCo: 60.5, scoreMa: 76.8 },
  { modelId: 'deepseek-v4-pro-0813', group: '2', score: 69.1, scoreCo: 62.0, scoreRe: 71.2 },
  { modelId: 'kimi-k2.6', group: '2', score: 70.9, scoreMa: 76.8 },
  { modelId: 'qwen3.7-max', group: '2', score: 67.6, scoreMa: 82.1 },
  // 排序闸行为断言的注入样板：scoreMa 88 最高，测试内注入 ttft 9999 被闸。
  { modelId: 'test-gated-model', group: '2', score: 67.0, scoreMa: 88.8 },
  { modelId: 'composite-only-model', group: '2', score: 99.9 },
  { modelId: 'qwen3.6-flash', group: '1', score: 54.3, scoreAg: 48.6 },
  { modelId: 'doubao-seed-2-0-lite-260215', group: '1' },
];

/** 数据面用例统一走这对钩子：注入夹具 / 恢复「未注入」态（全局 provider，
 * 不恢复会串到后面的 describe —— 恒等分支那批用例靠的就是目录缺场）。 */
const injectCatalog = (): void => setModelRoutingCatalogProvider(() => CATALOG);
const resetCatalog = (): void => setModelRoutingCatalogProvider(() => null);

beforeEach(resetCatalog);
afterEach(resetCatalog);
// 清理被闸样板的运行时注入（Readonly 是类型防军用，对象本体可写；测试契约：注入必清）。
afterEach(() => {
  delete (MODEL_TTFT_MS as Record<string, number>)['test-gated-model'];
});

describe('resolveDimensionForCategory · category → 榜单维度', () => {
  test.each([
    ['reasoning:math', 'math'],
    ['reasoning:analysis', 'reasoning'],
    ['code:generation', 'code'],
    ['code:debugging', 'code'],
    ['agent:multi_step_planning', 'agent'],
    ['qa:knowledge', 'knowledge'],
    ['translation', 'multilingual'],
    ['writing:draft', 'instruction'],
    ['summary:short', 'instruction'],
    ['chitchat', 'general'],
  ])('%s → %s（手册 §5.3 映射表）', (category, expected) => {
    expect(resolveDimensionForCategory(category)).toBe(expected);
  });

  test('未知 / 空 / 空白 category 一律回落 general（不排序，不是报错）', () => {
    expect(resolveDimensionForCategory('brand-new:category')).toBe('general');
    expect(resolveDimensionForCategory('')).toBe('general');
    expect(resolveDimensionForCategory('   ')).toBe('general');
    expect(resolveDimensionForCategory('  code:generation  ')).toBe('code');
  });

  test('每个枚举 category 都有映射，且没有映射到不存在的维度名', () => {
    const knownCategories = [
      'qa:knowledge', 'code:generation', 'code:debugging', 'agent:multi_step_planning',
      'writing:draft', 'summary:short', 'translation', 'reasoning:math',
      'reasoning:analysis', 'chitchat',
    ];
    for (const category of knownCategories) {
      expect(CATEGORY_DIMENSION[category]).toBeDefined();
    }
    for (const dimension of Object.values(CATEGORY_DIMENSION)) {
      expect(Object.keys(DIMENSION_LABEL)).toContain(dimension);
    }
  });
});

describe('评分目录注入 · getModelRoutingCatalog（2026-11-09 动态化）', () => {
  test('默认未注入 → null（模块保持零依赖，测试不配夹具时行为与生产「未登录」一致）', () => {
    expect(getModelRoutingCatalog()).toBeNull();
  });

  test('注入后返回目录快照；provider 返回 null 时目录缺场', () => {
    injectCatalog();
    expect(getModelRoutingCatalog()).toBe(CATALOG);
    resetCatalog();
    expect(getModelRoutingCatalog()).toBeNull();
  });
});

describe('resolveModelDimensionScore · 服务端维度分 → 综合分 两级回落', () => {
  test('未注入目录 → 一切解析返回 null（不兜底、不编造分数 —— 防腐化：谁把 0 分'
    + '或旧写死表兜底加回来，这条就红）', () => {
    expect(resolveModelDimensionScore('glm-5.3', 'code')).toBeNull();
    expect(resolveModelDimensionScore('deepseek-v4-pro-0813', 'code')).toBeNull();
  });

  test('维度分（measured）优先', () => {
    injectCatalog();
    expect(resolveModelDimensionScore('glm-5.3', 'code')).toEqual({ score: 60.5, source: 'measured' });
  });

  test('provider 前缀与首尾空白被归一化后再查目录', () => {
    injectCatalog();
    expect(resolveModelDimensionScore('lobsterai-server/glm-5.3', 'code'))
      .toEqual({ score: 60.5, source: 'measured' });
    expect(resolveModelDimensionScore('  glm-5.3  ', 'math'))
      .toEqual({ score: 76.8, source: 'measured' });
  });

  test('该维度无维度分 → 回落综合分（composite）', () => {
    injectCatalog();
    // deepseek-v4-pro-0813 没有 scoreMa，回落 score=69.1。
    expect(resolveModelDimensionScore('deepseek-v4-pro-0813', 'math'))
      .toEqual({ score: 69.1, source: 'composite' });
  });

  test('目录里没有条目 / 字段缺失 / general → null', () => {
    injectCatalog();
    expect(resolveModelDimensionScore('completely-unknown-model', 'code')).toBeNull();
    // doubao-lite 目录里**有**条目，但一个评分字段都没给 → null，不是 0 分。
    expect(resolveModelDimensionScore('doubao-seed-2-0-lite-260215', 'code')).toBeNull();
    expect(resolveModelDimensionScore('glm-5.3', 'general')).toBeNull();
  });
});

describe('isLatencyGated · 维度 head 的延迟闸（本地 TTFT 数据，动态化后刻意保留）', () => {
  test('延期闸判定核：2026-11-15 直连实测刷新后两个 qwen 均过闸', () => {
    expect(MODEL_LATENCY_CEILING_MS).toBe(3000);
    // 旧值 8990/4460（0911 token proxy）已废止——直连实测 1200/698 低于闸线。
    expect(isLatencyGated('qwen3.7-max')).toBe(false);      // 直连实测 1200ms
    expect(isLatencyGated('qwen3.6-plus')).toBe(false);     // 直连实测 698ms
  });

  test('快模型与无延迟数据的模型都不闸（缺数据不该被惩罚）', () => {
    expect(isLatencyGated('kimi-k2.6')).toBe(false);
    expect(isLatencyGated('deepseek-v4-flash-0731')).toBe(false);
    expect(isLatencyGated('glm-5.3')).toBe(false);
    expect(isLatencyGated('never-measured-model')).toBe(false);
  });
});

describe('resolveDimensionOrderedChain · 档内按维度重排', () => {
  test('缺省 / null / general 一律恒等返回原数组（缺省恒等的证明）', () => {
    expect(resolveDimensionOrderedChain(STRONG_CHAIN)).toBe(STRONG_CHAIN);
    expect(resolveDimensionOrderedChain(STRONG_CHAIN, null)).toBe(STRONG_CHAIN);
    expect(resolveDimensionOrderedChain(STRONG_CHAIN, undefined)).toBe(STRONG_CHAIN);
    expect(resolveDimensionOrderedChain(STRONG_CHAIN, 'general')).toBe(STRONG_CHAIN);
  });

  test('返回新数组，绝不原地修改传入的链（视觉路由按位置取值的护栏）', () => {
    const input = [...STRONG_CHAIN];
    const ordered = resolveDimensionOrderedChain(input, 'code');
    expect(ordered).not.toBe(input);
    expect(input).toEqual([...STRONG_CHAIN]);
    expect(AUTO_FAILOVER_CANDIDATE_CHAINS.strong).toEqual([...STRONG_CHAIN]);
    expect(ordered).toHaveLength(input.length);
  });

  test('未注入目录 → 全员无数据，重排退化为链序（与「分类器没出结果」同一恒等语义）', () => {
    const chain = ['model-c', 'model-a', 'model-b'];
    expect(resolveDimensionOrderedChain(chain, 'math')).toEqual(chain);
  });

  test('数学维度：维度分降序、同分保链序、慢模型被闸到队尾、无数据殿后', () => {
    injectCatalog();
    // 直连实测刷新后表内无真实被闸模型——注入临时样板复现「最高分被闸」形态。
    (MODEL_TTFT_MS as Record<string, number>)['test-gated-model'] = 9999;
    const chain = [
      'kimi-k2.6',                       // scoreMa 76.8（measured，链内位次 0）
      'glm-5.3',                         // scoreMa 76.8（measured，同分保序在 kimi 后）
      'doubao-seed-2-0-lite-260215',     // 无任何分（evidence 2）
      'deepseek-v4-pro-0813',            // 无 scoreMa → composite 69.1（evidence 1）
      'test-gated-model',                // scoreMa 88.8 最高，注入 ttft 9999 被闸
    ];
    const ordered = resolveDimensionOrderedChain(chain, 'math');
    // 同分 76.8：kimi（原链位 0）在 glm-5.3（位 1）前 —— 稳定排序保链内原序。
    expect(ordered.slice(0, 2)).toEqual(['kimi-k2.6', 'glm-5.3']);
    // composite（69.1）排在两个 measured 之后、无数据者之前。
    expect(ordered[2]).toBe('deepseek-v4-pro-0813');
    expect(ordered[3]).toBe('doubao-seed-2-0-lite-260215');
    // ⚠️ 闸的语义是「不能当 head、整体排到未闸者之后」，**不是**「绝对末位」：
    // 被闸者彼此之间仍按证据级/能力分排。这里只有一个被闸者 → 末位。
    expect(ordered[ordered.length - 1]).toBe('test-gated-model');
    // 链成员不丢失。
    expect(new Set(ordered)).toEqual(new Set(chain));
  });

  test('证据级分档：综合分 99.9 不得越级压过该维度的实测分（两套量纲不混排）', () => {
    injectCatalog();
    const chain = ['composite-only-model', 'deepseek-v4-pro-0813', 'glm-5.3'];
    const ordered = resolveDimensionOrderedChain(chain, 'code');
    // composite-only-model 只有 score=99.9（composite），deepseek/glm 有 scoreCo
    // 实测分（62.0 / 60.5）—— 证据级 0 排在级 1 之前，数值 99.9 压不过证据。
    expect(ordered.slice(0, 2)).toEqual(['deepseek-v4-pro-0813', 'glm-5.3']);
    expect(ordered[ordered.length - 1]).toBe('composite-only-model');
  });

  test('default 链同样可重排，且链成员不丢失', () => {
    injectCatalog();
    const ordered = resolveDimensionOrderedChain(DEFAULT_CHAIN, 'agent');
    expect(ordered).toHaveLength(DEFAULT_CHAIN.length);
    expect(new Set(ordered)).toEqual(new Set(DEFAULT_CHAIN));
    // qwen3.6-flash 是 default 链里唯一有 scoreAg 实测分的成员（48.6）→ head。
    expect(ordered[0]).toBe('qwen3.6-flash');
  });

  test('纯函数：可重复调用得到同一结果（不依赖网络/文件）', () => {
    injectCatalog();
    const first = resolveDimensionOrderedChain(STRONG_CHAIN, 'multimodal');
    const second = resolveDimensionOrderedChain(STRONG_CHAIN, 'multimodal');
    expect(second).toEqual(first);
  });
});

describe('describeModelDimensionScore · 日志可读性', () => {
  test('按来源标注（实测 / 综合 / 无数据），被闸的模型额外标延迟', () => {
    injectCatalog();
    expect(describeModelDimensionScore('glm-5.3', 'code')).toBe('glm-5.3 编程=60.5(实测)');
    expect(describeModelDimensionScore('deepseek-v4-pro-0813', 'math'))
      .toBe('deepseek-v4-pro-0813 数学=69.1(综合)');
    // 2026-11-15 直连实测刷新（8990→1200）：qwen3.7-max 过闸，不再附带延迟闸标注。
    expect(describeModelDimensionScore('qwen3.7-max', 'math'))
      .toBe('qwen3.7-max 数学=82.1(实测)');
    expect(describeModelDimensionScore('nobody', 'math')).toBe('nobody 数学=无数据');
    // 目录里有条目但无分 → 无数据（不是 0 分）。
    expect(describeModelDimensionScore('doubao-seed-2-0-lite-260215', 'code'))
      .toBe('doubao-seed-2-0-lite-260215 编程=无数据');
  });

  test('未注入目录 → 一律无数据（动态化前的「无快照」形态）', () => {
    expect(describeModelDimensionScore('glm-5.3', 'code')).toBe('glm-5.3 编程=无数据');
  });
});

describe('防腐化断言 · 动态化之后的口径（2026-11-09）', () => {
  /**
   * 旧版（写死表年代）的「数据缺口」断言（链成员 vs 本地打分表漂移检测）已随
   * 三张写死表一起删除：动态化后链与分数同源于服务端目录，两者不可能漂移。
   * 接替它们的防腐化口径：
   * 1. 缺分 = null（上面 resolveModelDimensionScore 的用例）——绝不当 0 分、
   *    绝不兜底编造；
   * 2. 两套量纲不混排（上面证据级分档的用例）；
   * 3. 本地 MODEL_TTFT_MS 仍然被引用（延迟闸数据刻意保留，删表会静默放行慢
   *    模型当 head）。
   */
  test('延迟闸数据没被误删：缺表项 ≠ 慢（缺数据不闸）', () => {
    // 2026-11-15 直连实测刷新后表内无被闸样板；qwen 两个的过闸断言归
    // isLatencyGated 组单一来源（上一组），此处只剩「删表放行」护栏：
    // 有人误删某模型表项 → 该模型静默过闸——此断言钉住「缺数据 ≠ 被闸」语义。
    expect(isLatencyGated('nobody-model')).toBe(false);
    expect(MODEL_LATENCY_CEILING_MS).toBe(3000);
  });

  test('SCORED_DIMENSIONS 仍是 8 个真实维度（category 映射表的完整性依赖它）', () => {
    expect(SCORED_DIMENSIONS).toHaveLength(8);
    expect(SCORED_DIMENSIONS).not.toContain('general');
  });
});
