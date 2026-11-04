import { describe, expect, test } from 'vitest';

import {
  buildBlindedArbitrationPrompt,
  buildDualPathTrace,
  decideProposalOrder,
  isLegalLayaResult,
  normalizeLayaChoice,
  parseArbitrationChoice,
  readDualPathConfig,
  resolveArbitration,
  selectDualPathSkill,
  shouldRunDualPathArbitration,
  toSkillFilter,
} from './dualPathAdvisory';

describe('readDualPathConfig — 双路实验开关', () => {
  test('默认关闭；observe + 仲裁开启', () => {
    const cfg = readDualPathConfig({} as NodeJS.ProcessEnv);
    expect(cfg).toMatchObject({ enabled: false, mode: 'observe', skipStage2: false, arbitration: true });
  });

  test('解析 execute_laya / skipStage2 / seed / model', () => {
    const cfg = readDualPathConfig({
      NEXTWORK_DUAL_PATH: '1',
      NEXTWORK_DUAL_PATH_MODE: 'execute_laya',
      NEXTWORK_DUAL_PATH_SKIP_STAGE2: '1',
      NEXTWORK_DUAL_PATH_SEED: '42',
      NEXTWORK_DUAL_PATH_MODEL: 'deepseek-v4.1-flash-1017',
    } as NodeJS.ProcessEnv);
    expect(cfg).toMatchObject({
      enabled: true, mode: 'execute_laya', skipStage2: true, seed: 42,
      model: 'deepseek-v4.1-flash-1017',
    });
  });
});

describe('decideProposalOrder — 可复现随机 A/B 顺序', () => {
  test('同 seed 结果稳定，不同 seed 可翻转', () => {
    const first = decideProposalOrder(1);
    expect(decideProposalOrder(1)).toBe(first);
    const orders = new Set(Array.from({ length: 32 }, (_, i) => decideProposalOrder(i + 1)));
    expect(orders.size).toBe(2);
  });
});

describe('buildBlindedArbitrationPrompt — 盲化与 Gold 隔离', () => {
  test('提示词只含匿名 A/B，不出现 Native/Laya/Stage2 来源标签', () => {
    const prompt = buildBlindedArbitrationPrompt({
      task: '把流程图画成可交互网页',
      candidates: [{ id: 'frontend-design', description: '可交互网页' }, { id: 'diagram-maker', description: '静态图' }],
      proposalA: 'frontend-design',
      proposalB: 'diagram-maker',
      browserToolAvailable: true,
    });
    expect(prompt.user).not.toMatch(/native|laya|stage\s*2/i);
    expect(prompt.system).not.toMatch(/native|laya/i);
    const user = JSON.parse(prompt.user);
    expect(user.proposal_a).toBe('frontend-design');
    expect(user.proposal_b).toBe('diagram-maker');
    expect(user.tools).toEqual({ browser: true });
    expect(prompt.user).not.toContain('gold');
  });
});

describe('parseArbitrationChoice — 严格三选一', () => {
  test('合法 CHOOSE_A / CHOOSE_B / ABSTAIN', () => {
    for (const choice of ['CHOOSE_A', 'CHOOSE_B', 'ABSTAIN']) {
      expect(parseArbitrationChoice(JSON.stringify({ choice }))).toEqual({ ok: true, choice });
    }
  });

  test('多字段 / 未知值 / 非 JSON → 拒绝', () => {
    expect(parseArbitrationChoice('{"choice":"CHOOSE_A","extra":1}')).toEqual({ ok: false, reason: 'malformed' });
    expect(parseArbitrationChoice('{"choice":"MAYBE"}')).toEqual({ ok: false, reason: 'unknown_choice' });
    expect(parseArbitrationChoice('not json')).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('resolveArbitration — 映射回来源并校验合法性', () => {
  const base = { nativeSkill: 'frontend-design', layaSkill: 'diagram-maker', candidates: ['frontend-design', 'diagram-maker'] };

  test('A_native 顺序：CHOOSE_A → native', () => {
    expect(resolveArbitration({ ...base, choice: 'CHOOSE_A', order: 'A_native' }))
      .toMatchObject({ selected: 'native', selectedSkill: 'frontend-design' });
  });

  test('A_laya 顺序：CHOOSE_A → laya', () => {
    expect(resolveArbitration({ ...base, choice: 'CHOOSE_A', order: 'A_laya' }))
      .toMatchObject({ selected: 'laya', selectedSkill: 'diagram-maker' });
  });

  test('ABSTAIN 不改变选择', () => {
    expect(resolveArbitration({ ...base, choice: 'ABSTAIN', order: 'A_native' }))
      .toMatchObject({ selected: 'abstain', selectedSkill: null });
  });

  test('选到候选外 Skill → 回落 Native 并记原因', () => {
    expect(resolveArbitration({
      choice: 'CHOOSE_B', order: 'A_native',
      nativeSkill: 'frontend-design', layaSkill: 'not-in-shortlist', candidates: ['frontend-design'],
    })).toMatchObject({ selected: 'native', selectedSkill: 'frontend-design', rejectedReason: 'selection_not_in_candidates' });
  });
});

describe('buildDualPathTrace / toSkillFilter', () => {
  test('trace 带 schema 与 timing，filter 三态正确', () => {
    const trace = buildDualPathTrace({
      run_id: 'r1', mode: 'observe', skip_stage2: false, seed: 1,
      stage1_candidates: ['docx'], native: { status: 'ok', choice: 'docx', latency_ms: 1200 },
      laya: { status: 'ok', choice: 'pdf', latency_ms: 250 }, agree: false,
      arbitration: { invoked: true, order: 'A_native', choice: 'CHOOSE_A', selected: 'native', selected_skill: 'docx', rejected_reason: null, latency_ms: 1800 },
      final_filter: ['docx'],
      timing_ms: { routing_total: 3000, stage2: 1200, laya: 250, arbitration: 1800, stage1_to_stage2_end: null, stage1_to_laya_end: 250 },
    });
    expect(trace.schema).toBe('nextwork-dual-path-v1');
    expect(toSkillFilter(null)).toEqual([]);
    expect(toSkillFilter('pptx')).toEqual(['pptx']);
  });
});

describe('2026-11-04 P0 修复：isLegalLayaResult / normalizeLayaChoice / selectDualPathSkill / shouldRunDualPathArbitration', () => {
  test('isLegalLayaResult：ok+none 与 ok+候选内 id 合法；error/timeout、候选外 id 非法', () => {
    expect(isLegalLayaResult({ status: 'ok', skill: null }, ['docx'])).toBe(true);
    expect(isLegalLayaResult({ status: 'ok', skill: 'docx' }, ['docx', 'pdf'])).toBe(true);
    expect(isLegalLayaResult({ status: 'timeout', skill: null }, ['docx'])).toBe(false);
    expect(isLegalLayaResult({ status: 'error', skill: 'docx' }, ['docx'])).toBe(false);
    expect(isLegalLayaResult({ status: 'ok', skill: 'not-in-list' }, ['docx'])).toBe(false);
  });

  test('normalizeLayaChoice：显式 none 字符串 → 合法 none（skill=null）', () => {
    expect(normalizeLayaChoice({ choice: 'none' })).toMatchObject({ ok: true, skill: null, reason: null });
  });

  test('normalizeLayaChoice：显式技能 id 保留（候选合法性交上层校验）', () => {
    expect(normalizeLayaChoice({ choice: ' docx ' })).toMatchObject({ ok: true, skill: 'docx', reason: null });
  });

  test('normalizeLayaChoice：answers 缺失 / null / 非对象答案 → missing', () => {
    expect(normalizeLayaChoice(undefined)).toMatchObject({ ok: false, skill: null, reason: 'missing' });
    expect(normalizeLayaChoice(null)).toMatchObject({ ok: false, skill: null, reason: 'missing' });
    expect(normalizeLayaChoice('skill_choice')).toMatchObject({ ok: false, skill: null, reason: 'missing' });
  });

  test('normalizeLayaChoice：对象缺 choice 字段 → wrong_type（choice 非字符串）', () => {
    expect(normalizeLayaChoice({})).toMatchObject({ ok: false, skill: null, reason: 'wrong_type' });
  });

  test('normalizeLayaChoice：空串 / 全空白 → blank（不得伪装成 none）', () => {
    expect(normalizeLayaChoice({ choice: '' })).toMatchObject({ ok: false, skill: null, reason: 'blank' });
    expect(normalizeLayaChoice({ choice: '   ' })).toMatchObject({ ok: false, skill: null, reason: 'blank' });
  });

  test('normalizeLayaChoice：数字 / 对象 / 数组类型 → wrong_type', () => {
    expect(normalizeLayaChoice({ choice: 88 })).toMatchObject({ ok: false, skill: null, reason: 'wrong_type' });
    expect(normalizeLayaChoice({ choice: { id: 'docx' } })).toMatchObject({ ok: false, skill: null, reason: 'wrong_type' });
    expect(normalizeLayaChoice(['docx'])).toMatchObject({ ok: false, skill: null, reason: 'missing' });
  });

  test('selectDualPathSkill（P0-1 核心）：Fast 回退且 Stage2 非空 → 采用 Stage2 终选，不再丢弃', () => {
    expect(selectDualPathSkill({
      mode: 'execute_laya', skipStage2: true, fellBackToStage2: true,
      layaSkill: null, nativeSkill: 'docx',
    })).toBe('docx');
  });

  test('selectDualPathSkill：Fast 回退且 Stage2 空终选 → null（[] 为正确语义）', () => {
    expect(selectDualPathSkill({
      mode: 'execute_laya', skipStage2: true, fellBackToStage2: true,
      layaSkill: null, nativeSkill: null,
    })).toBeNull();
  });

  test('selectDualPathSkill：Fast 正常轮取 Laya（技能或合法 none）', () => {
    expect(selectDualPathSkill({
      mode: 'execute_laya', skipStage2: true, fellBackToStage2: false,
      layaSkill: 'docx', nativeSkill: null,
    })).toBe('docx');
    expect(selectDualPathSkill({
      mode: 'execute_laya', skipStage2: true, fellBackToStage2: false,
      layaSkill: null, nativeSkill: 'docx',
    })).toBeNull();
  });

  test('selectDualPathSkill：实验 B（skipStage2=false）强制 Laya filter 的设计零回归', () => {
    expect(selectDualPathSkill({
      mode: 'execute_laya', skipStage2: false, fellBackToStage2: false,
      layaSkill: null, nativeSkill: 'docx',
    })).toBeNull();
    expect(selectDualPathSkill({
      mode: 'execute_laya', skipStage2: false, fellBackToStage2: false,
      layaSkill: 'pptx', nativeSkill: 'docx',
    })).toBe('pptx');
  });

  test('selectDualPathSkill：execute_native / observe 取 Native 终选', () => {
    expect(selectDualPathSkill({
      mode: 'execute_native', skipStage2: false, fellBackToStage2: false,
      layaSkill: 'pptx', nativeSkill: 'docx',
    })).toBe('docx');
    expect(selectDualPathSkill({
      mode: 'observe', skipStage2: false, fellBackToStage2: false,
      layaSkill: 'pptx', nativeSkill: null,
    })).toBeNull();
  });

  test('shouldRunDualPathArbitration（C2）：回退轮一律不仲裁；正常轮仅分歧时仲裁', () => {
    expect(shouldRunDualPathArbitration(true, false)).toBe(false);
    expect(shouldRunDualPathArbitration(true, true)).toBe(false);
    expect(shouldRunDualPathArbitration(false, false)).toBe(true);
    expect(shouldRunDualPathArbitration(false, true)).toBe(false);
  });

  test('trace 分类字段（C3）：fallback 轮显式记录 classification 与 fallback_filter_applied', () => {
    const trace = buildDualPathTrace({
      run_id: 'r-fb', mode: 'execute_laya', skip_stage2: true, seed: 1,
      stage1_candidates: ['docx'],
      native: { status: 'fallback_stage2', choice: 'docx', latency_ms: 1200 },
      laya: { status: 'timeout', choice: null, latency_ms: 900 },
      agree: false,
      arbitration: {
        invoked: false, order: null, choice: null, selected: null, selected_skill: null,
        rejected_reason: null, latency_ms: null, input_tokens: null, output_tokens: null,
        finish_reason: null,
      },
      final_filter: ['docx'],
      classification: 'fallback_stage2',
      fallback_filter_applied: true,
      timing_ms: {
        routing_total: 2100, stage2: 1200, laya: 900, arbitration: null,
        stage1_to_stage2_end: 1200, stage1_to_laya_end: 900,
      },
    });
    expect(trace.classification).toBe('fallback_stage2');
    expect(trace.fallback_filter_applied).toBe(true);
    expect(trace.final_filter).toEqual(['docx']);
  });

  test('trace 分类字段（P1）：stage1_timeout 最小留痕行可被单独分类', () => {
    const trace = buildDualPathTrace({
      run_id: 'r-s1', mode: 'execute_laya', skip_stage2: true, seed: 1,
      stage1_candidates: [],
      native: { status: 'stage1_timeout', choice: null, latency_ms: 2016 },
      laya: { status: 'not_invoked', choice: null, latency_ms: null },
      agree: false,
      arbitration: {
        invoked: false, order: null, choice: null, selected: null, selected_skill: null,
        rejected_reason: null, latency_ms: null, input_tokens: null, output_tokens: null,
        finish_reason: null,
      },
      final_filter: [],
      classification: 'stage1_timeout',
      fallback_filter_applied: false,
      timing_ms: {
        routing_total: null, stage2: null, laya: null, arbitration: null,
        stage1_to_stage2_end: null, stage1_to_laya_end: null,
      },
    });
    expect(trace.classification).toBe('stage1_timeout');
    expect(trace.final_filter).toEqual([]);
  });
});
