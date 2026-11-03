import { describe, expect, test } from 'vitest';

import {
  buildBlindedArbitrationPrompt,
  buildDualPathTrace,
  decideProposalOrder,
  parseArbitrationChoice,
  readDualPathConfig,
  resolveArbitration,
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
