import { describe, expect, test } from 'vitest';

import { AUTO_FAILOVER_CANDIDATE_CHAINS } from './coworkAutoFailover';
import {
  CATEGORY_DIMENSION,
  describeModelDimensionScore,
  DIMENSION_LABEL,
  isLatencyGated,
  MODEL_LATENCY_CEILING_MS,
  resolveDimensionForCategory,
  resolveDimensionOrderedChain,
  resolveModelDimensionScore,
  SCORED_DIMENSIONS,
} from './intentModelRouting';

/** 强档链的一份本地副本：断言里当「输入」用，避免测试直接依赖生产常量的顺序。 */
const STRONG_CHAIN = AUTO_FAILOVER_CANDIDATE_CHAINS.strong;
const DEFAULT_CHAIN = AUTO_FAILOVER_CANDIDATE_CHAINS.default;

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

describe('resolveModelDimensionScore · 实测 → 估计 → 综合分 三级回落', () => {
  test('实测分优先', () => {
    expect(resolveModelDimensionScore('glm-5.2', 'code')).toEqual({ score: 61.0, source: 'measured' });
  });

  test('provider 前缀被归一化后再查表', () => {
    expect(resolveModelDimensionScore('lobsterai-server/glm-5.2', 'code'))
      .toEqual({ score: 61.0, source: 'measured' });
    expect(resolveModelDimensionScore('  glm-5.2  ', 'math'))
      .toEqual({ score: 80.7, source: 'measured' });
  });

  test('产品指定但榜单无条目的模型走估计分（glm-5.3 借同族 GLM-5.2）', () => {
    expect(resolveModelDimensionScore('glm-5.3', 'code')).toEqual({ score: 61.0, source: 'estimated' });
    expect(resolveModelDimensionScore('glm-5.3', 'math')).toEqual({ score: 80.7, source: 'estimated' });
  });

  test('该维度无实测也无估计 → 回落综合分', () => {
    // doubao-pro 在 benchlm 表里完全没有条目，只有 Vellum 综合分。
    expect(resolveModelDimensionScore('doubao-seed-2-0-pro-260215', 'code'))
      .toEqual({ score: 63.5, source: 'composite' });
    // glm-5.3 只在 5 个维度有估计分，多模态维度回落综合分。
    expect(resolveModelDimensionScore('glm-5.3', 'multimodal'))
      .toEqual({ score: 68.1, source: 'composite' });
  });

  test('三级全无 → null；general 不是真实维度，一律 null', () => {
    expect(resolveModelDimensionScore('completely-unknown-model', 'code')).toBeNull();
    expect(resolveModelDimensionScore('glm-5.2', 'general')).toBeNull();
  });
});

describe('isLatencyGated · 维度 head 的延迟闸', () => {
  test('实测慢模型被闸住', () => {
    expect(MODEL_LATENCY_CEILING_MS).toBe(3000);
    expect(isLatencyGated('qwen3.7-max')).toBe(true);      // 实测 ttft 8.99s
    expect(isLatencyGated('qwen3.6-plus')).toBe(true);     // 4.46s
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
    expect(new Set(ordered)).toEqual(new Set(input));
    expect(ordered).toHaveLength(input.length);
  });

  test('数学维度：glm-5.3 / g-5.5 / glm-5.2 三者并列 80.7（链序稳定），慢模型被闸到队尾', () => {
    const ordered = resolveDimensionOrderedChain(STRONG_CHAIN, 'math');
    // glm-5.3（估计 80.7，原链位次 #0）、g-5.5（11-10 入链估计 80.7，链位 #1，借同族 glm-5.2）
    // 与 glm-5.2（实测 80.7，链位 #2 组内最后）同分，稳定排序保链序。
    expect(ordered[0]).toBe('glm-5.3');
    expect(ordered[1]).toBe('g-5.5');
    expect(ordered[2]).toBe('glm-5.2');
    expect(ordered.slice(3, 5)).toEqual(['deepseek-v4-pro-0813', 'deepseek-v4-flash-0731']);
    // qwen3.7-max 数学分最高（82.1）但 ttft 8.99s，被延迟闸挡在维度 head 之外。
    // ⚠️ 闸的语义是「不能当 head、整体排到未闸者之后」，**不是**「绝对末位」：
    // 被闸者彼此之间仍按证据级/能力分排，所以数学分第二的 qwen3.6-plus
    // （62.4，ttft 4.46s 同样被闸）才是全链末位。
    expect(ordered[ordered.length - 2]).toBe('qwen3.7-max');
    expect(ordered[ordered.length - 1]).toBe('qwen3.6-plus');
  });

  test('编程维度：只有综合分的 doubao-pro 不得越级压过 glm-5.2 的实测分', () => {
    const ordered = resolveDimensionOrderedChain(STRONG_CHAIN, 'code');
    expect(ordered[0]).toBe('glm-5.3');   // 估计 61.0
    expect(ordered[1]).toBe('g-5.5');     // 11-10 入链估计 61.0（借 glm-5.2），链位次先于 glm-5.2
    expect(ordered[2]).toBe('glm-5.2');   // 实测 61.0
    // doubao-pro 综合分 63.5 数值更大，但它在编程维度没有任何评测数据 → 排在可信候选之后。
    const doubaoIndex = ordered.indexOf('doubao-seed-2-0-pro-260215');
    expect(doubaoIndex).toBeGreaterThan(ordered.indexOf('glm-5.1'));   // 实测 56.5
    expect(doubaoIndex).toBeGreaterThan(ordered.indexOf('deepseek-v4-pro-0813')); // 实测 52.0
  });

  test('推理维度：链头是实测 79.7 的 deepseek-v4-flash-0731（F4 反例的排序事实）', () => {
    const ordered = resolveDimensionOrderedChain(STRONG_CHAIN, 'reasoning');
    // 这条断言记录的是**排序结果**，不是「该升到 flash」：升档方向由 Phase 3 的
    // 方向闸把关（目标链内位次不得低于当前模型），否则会把 glm-5.3 降级成 flash。
    expect(ordered[0]).toBe('deepseek-v4-flash-0731');
    // 末两位同上一条：两个 qwen 都被闸，闸内按能力分排（75.1 > 60.1）。
    expect(ordered[ordered.length - 2]).toBe('qwen3.7-max');   // 75.1 但被闸
    expect(ordered[ordered.length - 1]).toBe('qwen3.6-plus');  // 60.1 且被闸
  });

  test('default 链同样可重排，且链成员不丢失', () => {
    const ordered = resolveDimensionOrderedChain(DEFAULT_CHAIN, 'agent');
    expect(ordered).toHaveLength(DEFAULT_CHAIN.length);
    expect(new Set(ordered)).toEqual(new Set(DEFAULT_CHAIN));
    expect(ordered[0]).toBe('qwen3.5-plus');   // 实测 AG 48.6，default 链内最高
  });

  test('无任何一行测试依赖真实网络/文件：纯函数，可重复调用得到同一结果', () => {
    const first = resolveDimensionOrderedChain(STRONG_CHAIN, 'multimodal');
    const second = resolveDimensionOrderedChain(STRONG_CHAIN, 'multimodal');
    expect(second).toEqual(first);
  });
});

describe('数据缺口断言 · 防止产品改链后打分表静默漂移', () => {
  /**
   * 这两条断言是本次改造的**唯一防腐化装置**：链是产品会改的（glm-5.3 就是
   * 2026-09-21 新加进去的），而打分表是人工维护的。链里出现一个两份榜单都没有
   * 条目的新模型时，这条测试会立刻失败，提醒补数据 —— 而不是让它静默地
   * 掉进「无数据 → 排最后」并且没人发现。
   */
  test.each([
    ['strong', STRONG_CHAIN],
    ['default', DEFAULT_CHAIN],
  ])('%s 链每个成员在全部 8 个维度上都能解析出分数（实测/估计/综合任一）', (_tier, chain) => {
    const missing: string[] = [];
    for (const model of chain) {
      for (const dimension of SCORED_DIMENSIONS) {
        if (!resolveModelDimensionScore(model, dimension)) {
          missing.push(`${model}/${dimension}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  test('每个链成员至少有一个维度是实测或估计分（纯综合分回落不算有维度证据）', () => {
    const noEvidence: string[] = [];
    for (const model of [...STRONG_CHAIN, ...DEFAULT_CHAIN]) {
      const hasEvidence = SCORED_DIMENSIONS.some(dimension => {
        const resolved = resolveModelDimensionScore(model, dimension);
        return resolved?.source === 'measured' || resolved?.source === 'estimated';
      });
      if (!hasEvidence) noEvidence.push(model);
    }
    // 现状：doubao 三条 + qwen3.6-flash 只有综合分。它们不算「缺数据」（上面
    // 那条已保证可排序），但这份清单必须被有意识地维护 —— 新入链的模型若落到
    // 这里，就该考虑补它的维度数据，而不是靠综合分兜着走。
    expect(noEvidence).toEqual([
      'doubao-seed-2-0-pro-260215',
      'qwen3.6-flash',
      'doubao-seed-2-0-lite-260215',
      'doubao-seed-2-0-mini-260215',
    ]);
  });
});

describe('describeModelDimensionScore · 日志可读性', () => {
  test('按来源标注，被闸的模型额外标延迟', () => {
    expect(describeModelDimensionScore('glm-5.2', 'code')).toBe('glm-5.2 编程=61(实测)');
    expect(describeModelDimensionScore('glm-5.3', 'math')).toBe('glm-5.3 数学=80.7(估计)');
    expect(describeModelDimensionScore('doubao-seed-2-0-pro-260215', 'code'))
      .toBe('doubao-seed-2-0-pro-260215 编程=63.5(综合)');
    expect(describeModelDimensionScore('qwen3.7-max', 'math'))
      .toBe('qwen3.7-max 数学=82.1(实测,延迟闸(8990ms))');
    expect(describeModelDimensionScore('nobody', 'math')).toBe('nobody 数学=无数据');
  });
});