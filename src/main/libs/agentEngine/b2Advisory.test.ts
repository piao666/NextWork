import { describe, expect, test } from 'vitest';

import {
  B2AdvisoryDecision,
  type B2PreflightContext,
  type B2PreflightResponse,
  B2ReasonCode,
  B2RejectReason,
  buildB2PreflightTrace,
  computeNetImprovement,
  keepNativeOnPreflightFailure,
  parseB2PreflightResponse,
  resolveB2Commit,
  shouldInvokeB2Preflight,
} from './b2Advisory';

const base = (overrides: Partial<B2PreflightContext> = {}): B2PreflightContext => ({
  runId: 'run-1',
  nativeSkill: 'playwright',
  layaSkill: null,
  candidates: ['playwright'],
  ...overrides,
});

const accept = (selectedSkillId: string | null): B2PreflightResponse => ({
  decision: B2AdvisoryDecision.AcceptLaya,
  selectedSkillId,
  reasonCode: B2ReasonCode.NativeMissedValidCandidate,
});

describe('shouldInvokeB2Preflight — 规格第 4 节门控表', () => {
  test('Native = Laya → 不调用', () => {
    const gate = shouldInvokeB2Preflight(base({ layaSkill: 'playwright' }));
    expect(gate.invoked).toBe(false);
    expect(gate).toMatchObject({ reason: B2RejectReason.PreflightNotInvoked });
  });

  test('Native = none，Laya = 合法候选 → 调用（可能补救漏选）', () => {
    expect(shouldInvokeB2Preflight(base({ nativeSkill: null, layaSkill: 'pptx', candidates: ['pptx'] })).invoked).toBe(true);
  });

  test('Native = A，Laya = B（均在候选内）→ 调用（需要判断谁更合适）', () => {
    expect(shouldInvokeB2Preflight(base({ nativeSkill: 'frontend-design', layaSkill: 'diagram-maker', candidates: ['frontend-design', 'diagram-maker'] })).invoked).toBe(true);
  });

  test('Native = playwright，Laya = none → 调用（验证冗余注入）', () => {
    expect(shouldInvokeB2Preflight(base()).invoked).toBe(true);
  });

  test('Laya 返回非法 id → 不调用并保留 Native', () => {
    const gate = shouldInvokeB2Preflight(base({ nativeSkill: null, layaSkill: 'not-in-candidates', candidates: ['pptx'] }));
    expect(gate).toMatchObject({ invoked: false, reason: B2RejectReason.LayaLegalIdViolation });
  });

  test('用户显式手选 Skill → 不调用（不可被覆盖）', () => {
    const gate = shouldInvokeB2Preflight(base({ explicitSkillIds: ['docx'], nativeSkill: 'docx', layaSkill: null, candidates: ['docx'] }));
    expect(gate).toMatchObject({ invoked: false, reason: B2RejectReason.ExplicitSkillGate });
  });

  test('Plan / Prewarm / Scheduled 模式 → 不调用', () => {
    expect(shouldInvokeB2Preflight(base({ planMode: true }))).toMatchObject({ invoked: false, reason: B2RejectReason.ModeGated });
    expect(shouldInvokeB2Preflight(base({ prewarm: true }))).toMatchObject({ invoked: false, reason: B2RejectReason.ModeGated });
    expect(shouldInvokeB2Preflight(base({ scheduled: true }))).toMatchObject({ invoked: false, reason: B2RejectReason.ModeGated });
  });

  test('shortlist 为空 → 不调用（没有合法候选可采纳）', () => {
    const gate = shouldInvokeB2Preflight(base({ nativeSkill: null, layaSkill: null, candidates: [] }));
    expect(gate).toMatchObject({ invoked: false, reason: B2RejectReason.NoValidCandidate });
  });
});

describe('parseB2PreflightResponse — 严格结构化', () => {
  test('三种决策都能解析（理由码与决策语义匹配）', () => {
    const cases = [
      [B2AdvisoryDecision.AcceptLaya, 'pptx', B2ReasonCode.NativeMissedValidCandidate],
      [B2AdvisoryDecision.KeepNative, null, B2ReasonCode.NativeMoreRelevant],
      [B2AdvisoryDecision.Abstain, null, B2ReasonCode.InsufficientEvidence],
    ] as const;
    for (const [decision, selected, reason] of cases) {
      const parsed = parseB2PreflightResponse({ decision, selected_skill_id: selected, reason_code: reason });
      expect(parsed.ok).toBe(true);
    }
  });

  test('KEEP / ABSTAIN 携带 selected_skill_id → 判 inconsistent_selection', () => {
    for (const decision of [B2AdvisoryDecision.KeepNative, B2AdvisoryDecision.Abstain]) {
      const reason = decision === B2AdvisoryDecision.KeepNative
        ? B2ReasonCode.NativeMoreRelevant
        : B2ReasonCode.InsufficientEvidence;
      expect(parseB2PreflightResponse({
        decision,
        selected_skill_id: 'pptx',
        reason_code: reason,
      })).toMatchObject({ ok: false, reason: B2RejectReason.InconsistentSelection });
    }
  });

  test('理由码与决策语义不匹配 → 判 reason_code_mismatch', () => {
    expect(parseB2PreflightResponse({
      decision: B2AdvisoryDecision.KeepNative,
      selected_skill_id: null,
      reason_code: B2ReasonCode.RedundantSkillInjection,
    })).toMatchObject({ ok: false, reason: B2RejectReason.ReasonCodeMismatch });
    expect(parseB2PreflightResponse({
      decision: B2AdvisoryDecision.AcceptLaya,
      selected_skill_id: 'pptx',
      reason_code: B2ReasonCode.NativeMoreRelevant,
    })).toMatchObject({ ok: false, reason: B2RejectReason.ReasonCodeMismatch });
    expect(parseB2PreflightResponse({
      decision: B2AdvisoryDecision.Abstain,
      selected_skill_id: null,
      reason_code: B2ReasonCode.NativeMissedValidCandidate,
    })).toMatchObject({ ok: false, reason: B2RejectReason.ReasonCodeMismatch });
  });

  test('接受 JSON 字符串', () => {
    const parsed = parseB2PreflightResponse(JSON.stringify({
      decision: 'ACCEPT_LAYA',
      selected_skill_id: 'pptx',
      reason_code: 'NATIVE_MISSED_VALID_CANDIDATE',
    }));
    expect(parsed).toMatchObject({ ok: true, response: { selectedSkillId: 'pptx' } });
  });

  test('畸形 JSON / 非对象 / 多字段 / 未知枚举 → 拒绝', () => {
    expect(parseB2PreflightResponse('{bad json')).toMatchObject({ ok: false, reason: B2RejectReason.MalformedResponse });
    expect(parseB2PreflightResponse(null)).toMatchObject({ ok: false, reason: B2RejectReason.MalformedResponse });
    expect(parseB2PreflightResponse([])).toMatchObject({ ok: false, reason: B2RejectReason.MalformedResponse });
    expect(parseB2PreflightResponse({
      decision: 'ACCEPT_LAYA', selected_skill_id: 'pptx', reason_code: 'NATIVE_MISSED_VALID_CANDIDATE', extra: 1,
    })).toMatchObject({ ok: false, reason: B2RejectReason.MalformedResponse });
    expect(parseB2PreflightResponse({
      decision: 'MAYBE', selected_skill_id: null, reason_code: 'INSUFFICIENT_EVIDENCE',
    })).toMatchObject({ ok: false, reason: B2RejectReason.UnknownDecision });
    expect(parseB2PreflightResponse({
      decision: 'KEEP_NATIVE', selected_skill_id: null, reason_code: 'MADE_UP',
    })).toMatchObject({ ok: false, reason: B2RejectReason.UnknownReasonCode });
    expect(parseB2PreflightResponse({
      decision: 'ACCEPT_LAYA', selected_skill_id: 42, reason_code: 'NATIVE_MISSED_VALID_CANDIDATE',
    })).toMatchObject({ ok: false, reason: B2RejectReason.MalformedResponse });
  });
});

describe('resolveB2Commit — Runtime 最终校验', () => {
  test('ACCEPT_LAYA + 合法 Laya 建议 → 采纳，但 applied 恒为 false', () => {
    const result = resolveB2Commit(
      base({ nativeSkill: null, layaSkill: 'pptx', candidates: ['pptx'] }),
      accept('pptx'),
    );
    expect(result).toMatchObject({ finalSkill: 'pptx', simulatedFilter: ['pptx'], accepted: true, mode: 'mock', applied: false });
  });

  test('ACCEPT_LAYA + selected 与 Laya 建议不一致（编造第三个 Skill）→ 回落 Native', () => {
    const result = resolveB2Commit(
      base({ nativeSkill: 'docx', layaSkill: 'pdf', candidates: ['docx', 'pdf'] }),
      accept('xlsx'),
    );
    expect(result).toMatchObject({ finalSkill: 'docx', accepted: false, rejectReason: B2RejectReason.SelectionNotLayaRecommendation });
  });

  test('ACCEPT_LAYA + 采纳「无技能」是合法的（冗余注入场景）', () => {
    const result = resolveB2Commit(base(), accept(null));
    expect(result).toMatchObject({ finalSkill: null, simulatedFilter: [], accepted: true });
  });

  test('ACCEPT_LAYA 报「冗余注入」却仍选 Skill → Runtime 拒绝（语义矛盾）', () => {
    const result = resolveB2Commit(base({ nativeSkill: 'playwright', layaSkill: null, candidates: ['playwright'] }), {
      decision: B2AdvisoryDecision.AcceptLaya,
      selectedSkillId: 'playwright',
      reasonCode: B2ReasonCode.RedundantSkillInjection,
    });
    expect(result).toMatchObject({ finalSkill: 'playwright', accepted: false, rejectReason: B2RejectReason.ReasonCodeMismatch });
  });

  test('ACCEPT_LAYA 报「冗余注入」且 selected=null → 采纳「无技能」', () => {
    const result = resolveB2Commit(base(), {
      decision: B2AdvisoryDecision.AcceptLaya,
      selectedSkillId: null,
      reasonCode: B2ReasonCode.RedundantSkillInjection,
    });
    expect(result).toMatchObject({ finalSkill: null, simulatedFilter: [], accepted: true });
  });

  test('显式手选时即使主 Agent 说 ACCEPT 也回落 Native', () => {
    const result = resolveB2Commit(
      base({ nativeSkill: 'docx', layaSkill: 'pdf', candidates: ['docx', 'pdf'], explicitSkillIds: ['docx'] }),
      accept('pdf'),
    );
    expect(result).toMatchObject({ finalSkill: 'docx', rejectReason: B2RejectReason.ExplicitSkillGate });
  });

  test('Plan 门控时回落 Native', () => {
    const result = resolveB2Commit(
      base({ nativeSkill: 'frontend-design', layaSkill: 'playwright', candidates: ['frontend-design', 'playwright'], planMode: true }),
      accept('playwright'),
    );
    expect(result).toMatchObject({ finalSkill: 'frontend-design', rejectReason: B2RejectReason.ModeGated });
  });

  test('KEEP_NATIVE / ABSTAIN → 保留 Native 原始 filter', () => {
    for (const decision of [B2AdvisoryDecision.KeepNative, B2AdvisoryDecision.Abstain]) {
      const result = resolveB2Commit(base(), {
        decision,
        selectedSkillId: null,
        reasonCode: B2ReasonCode.NativeMoreRelevant,
      });
      expect(result).toMatchObject({ finalSkill: 'playwright', simulatedFilter: ['playwright'], accepted: false });
    }
  });

  test('超时/模型异常的统一回落保留 Native', () => {
    const result = keepNativeOnPreflightFailure(base(), B2RejectReason.Timeout);
    expect(result).toMatchObject({ finalSkill: 'playwright', rejectReason: B2RejectReason.Timeout, applied: false });
  });

  test('门控未触发时 resolve 也不会改动 Native', () => {
    const result = resolveB2Commit(base({ layaSkill: 'playwright' }), accept('playwright'));
    expect(result).toMatchObject({ finalSkill: 'playwright', rejectReason: B2RejectReason.PreflightNotInvoked });
  });
});

describe('buildB2PreflightTrace — P4 trace 字段', () => {
  test('包含 native/laya/preflight/commit/simulated_filter 且 applied=false', () => {
    const context = base({ nativeSkill: null, layaSkill: 'pptx', candidates: ['pptx'] });
    const gate = shouldInvokeB2Preflight(context);
    const commit = resolveB2Commit(context, accept('pptx'));
    const trace = buildB2PreflightTrace(context, gate, commit, { latencyMs: 137 });
    expect(trace).toMatchObject({
      run_id: 'run-1',
      native_skill: null,
      laya_skill: 'pptx',
      preflight: { invoked: true, decision: 'ACCEPT_LAYA', latency_ms: 137 },
      commit: { mode: 'mock', final_skill: 'pptx', applied: false },
      simulated_filter: ['pptx'],
      native_filter: [],
    });
  });

  test('preflight.invoked 直接来自 Gate：no_valid_candidate 必须是 false', () => {
    const context = base({ nativeSkill: null, layaSkill: null, candidates: [] });
    const gate = shouldInvokeB2Preflight(context);
    expect(gate).toMatchObject({ invoked: false, reason: B2RejectReason.NoValidCandidate });
    const commit = resolveB2Commit(context, {
      decision: B2AdvisoryDecision.KeepNative,
      selectedSkillId: null,
      reasonCode: B2ReasonCode.NativeMoreRelevant,
    });
    const trace = buildB2PreflightTrace(context, gate, commit);
    expect(trace.preflight).toMatchObject({
      invoked: false,
      decision: null,
      reason_code: null,
      latency_ms: null,
      reject_reason: B2RejectReason.NoValidCandidate,
    });
  });

  test('preflight.invoked 直接来自 Gate：explicit / plan 门控也必须是 false', () => {
    const explicit = base({ explicitSkillIds: ['docx'], nativeSkill: 'docx', layaSkill: null, candidates: ['docx'] });
    const explicitGate = shouldInvokeB2Preflight(explicit);
    expect(explicitGate).toMatchObject({ invoked: false, reason: B2RejectReason.ExplicitSkillGate });
    const explicitCommit = resolveB2Commit(explicit, { decision: B2AdvisoryDecision.KeepNative, selectedSkillId: null, reasonCode: B2ReasonCode.NativeMoreRelevant });
    expect(buildB2PreflightTrace(explicit, explicitGate, explicitCommit).preflight.invoked).toBe(false);

    const plan = base({ planMode: true });
    const planGate = shouldInvokeB2Preflight(plan);
    expect(planGate).toMatchObject({ invoked: false, reason: B2RejectReason.ModeGated });
    const planCommit = resolveB2Commit(plan, { decision: B2AdvisoryDecision.KeepNative, selectedSkillId: null, reasonCode: B2ReasonCode.NativeMoreRelevant });
    expect(buildB2PreflightTrace(plan, planGate, planCommit).preflight.invoked).toBe(false);
  });
});

describe('computeNetImprovement', () => {
  test('纠正 2、破坏 1、可比较 10 → 0.1', () => {
    const rows = [
      { comparable: true, nativeCorrect: false, finalCorrect: true },
      { comparable: true, nativeCorrect: false, finalCorrect: true },
      { comparable: true, nativeCorrect: true, finalCorrect: false },
      ...Array.from({ length: 7 }, () => ({ comparable: true, nativeCorrect: true, finalCorrect: true })),
      { comparable: false, nativeCorrect: false, finalCorrect: false },
    ];
    expect(computeNetImprovement(rows)).toMatchObject({ comparable: 10, corrected: 2, broken: 1, unchanged: 7 });
    expect(computeNetImprovement(rows).netImprovement).toBeCloseTo(0.1, 6);
  });

  test('无可比较轮次时返回 null', () => {
    expect(computeNetImprovement([]).netImprovement).toBeNull();
  });
});
