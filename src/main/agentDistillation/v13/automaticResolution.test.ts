import { describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, DecisionOp, EvidenceSource, type ExtractionConflict } from '../../../shared/agentDistillation/v13';
import { makeInput } from '../fixtures.test.helpers';
import type { GenerateText } from '../generation';
import { assertRestrictionsRetained, createAutomaticCheckpoint, ResolutionOutcome, resolveAutomatically } from './automaticResolution';
import { fixtureGoal, fixtureName, fixturePlan, leaf, makeExtraction } from './fixtures.test.helpers';
import { validateResolved } from './pipeline';

function setup() {
  const original = makeExtraction();
  original.soul.boundaries = [leaf('不实际执行退款操作')];
  const input = makeInput({ name: fixtureName, goal: fixtureGoal, taskPlan: `${fixturePlan}；不实际执行退款操作` });
  const sources = [
    { label: '数字分身名称', text: input.name, src: EvidenceSource.Form },
    { label: '希望帮你做什么', text: input.goal, src: EvidenceSource.Form },
    { label: '任务安排', text: input.taskPlan, src: EvidenceSource.Form },
    { label: '观察日期', text: original.user.observed!.value, src: EvidenceSource.Platform },
  ];
  const conflicts: ExtractionConflict[] = [{ type: ConflictKind.Misplaced, detail: '操作禁止事项不属于交流立场', in: ['soul.boundaries[0]'], resolution_hint: '移到岗位禁止规则' }];
  const result = {
    decisions: [{ conflict: 0, op: DecisionOp.Move, path: 'soul.boundaries[0]', to: 'agents.rules.must_not' }],
    analysis: [{ conflict: 0, outcome: ResolutionOutcome.Resolved, reason: '仅修正归属，原有禁止操作的限制保持不变', evidence: ['任务安排：不实际执行退款操作'] }],
  };
  const generate = vi.fn<GenerateText>().mockResolvedValueOnce(JSON.stringify(result)).mockResolvedValueOnce(JSON.stringify({ approved: true, reason: '限制及证据保持不变' }));
  const checkpoint = createAutomaticCheckpoint();
  const options = { checkpoint, original, conflicts, sources, input, generate, signal: new AbortController().signal, validate: resolved => validateResolved(resolved, sources), save: vi.fn() } satisfies Parameters<typeof resolveAutomatically>[0];
  return { original, result, options, generate, checkpoint };
}

describe('automatic role-aware resolution', () => {
  test('accepts the known operation alias locally and still requires independent verification', async () => {
    const context = setup();
    const aliased = { ...context.result, decisions: context.result.decisions.map(({ op, ...decision }) => ({ ...decision, action: op })) };
    const generate = vi.fn<GenerateText>().mockResolvedValueOnce(JSON.stringify(aliased)).mockResolvedValueOnce(JSON.stringify({ approved: true, reason: '限制未变' }));
    const resolved = await resolveAutomatically({ ...context.options, generate });
    expect(resolved.agents.rules.must_not).toEqual(context.original.soul.boundaries);
    expect(context.checkpoint.operationFieldAliases).toEqual([0]);
    expect(context.checkpoint.result!.decisions[0].op).toBe(DecisionOp.Move);
    expect(context.checkpoint.verification?.approved).toBe(true);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  test('repairs a parent-path response using exact decision index and allowed paths instead of weakening scope', async () => {
    const context = setup();
    const rejected = { ...context.result, decisions: [{ ...context.result.decisions[0], path: 'soul.boundaries' }] };
    const generate = vi.fn<GenerateText>().mockResolvedValueOnce(JSON.stringify(rejected)).mockResolvedValueOnce(JSON.stringify(context.result)).mockResolvedValueOnce(JSON.stringify({ approved: true, reason: '原文已搬移' }));
    await resolveAutomatically({ ...context.options, generate });
    const initial = generate.mock.calls[0][0];
    expect(initial.system).toContain('必须使用字段 op');
    expect(JSON.parse(initial.input).inputs.conflictScopes).toEqual([{ conflict: 0, sourcePaths: ['soul.boundaries[0]'] }]);
    const correction = JSON.parse(generate.mock.calls[1][0].input).correction;
    expect(correction.errors).toContain('decisions[0]: conflict=0');
    expect(correction.errors).toContain('path="soul.boundaries"');
    expect(correction.errors).toContain('sourcePaths=["soul.boundaries[0]"]');
    expect(context.checkpoint.lastRejectedResponse?.output).toBe(JSON.stringify(rejected));
    expect(context.checkpoint.lastRejectedResponse?.truncated).toBe(false);
    expect(generate).toHaveBeenCalledTimes(3);
  });

  test('retains the rejected response across an explicit retry without publishing or changing the original', async () => {
    const context = setup();
    const rejected = { ...context.result, decisions: [{ ...context.result.decisions[0], path: 'agents.rules.must_not' }] };
    const generate = vi.fn<GenerateText>().mockResolvedValue(JSON.stringify(rejected));
    await expect(resolveAutomatically({ ...context.options, generate })).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(context.checkpoint.result).toBeUndefined();
    expect(context.checkpoint.verification).toBeUndefined();
    const checkpoint = JSON.parse(JSON.stringify(context.checkpoint));
    const retry = vi.fn<GenerateText>().mockResolvedValueOnce(JSON.stringify(context.result)).mockResolvedValueOnce(JSON.stringify({ approved: true, reason: '保持原文' }));
    await resolveAutomatically({ ...context.options, checkpoint, generate: retry });
    expect(JSON.parse(retry.mock.calls[0][0].input).inputs.priorRejectedResponse.output).toBe(JSON.stringify(rejected));
    expect(context.original.soul.boundaries).toHaveLength(1);
  });

  test('resumes cached uncovered tasks with a separate guard while preserving unresolved analysis', async () => {
    const context = setup();
    context.original.agents.mission.tasks.push({ name: '配送费用查询', skill_id: null, evidence: '任务安排：配送费用查询' });
    context.options.sources[2].text += '；配送费用查询';
    context.options.conflicts.push({ type: ConflictKind.Uncovered, detail: '没有配送技能', in: ['agents.mission.tasks[1]', 'skills'], resolution_hint: '' });
    context.checkpoint.result = { decisions: context.result.decisions, analysis: [...context.result.analysis,
      { conflict: 1, outcome: ResolutionOutcome.Unresolved, reason: '缺少配送规则', evidence: [] }] };
    const cached = structuredClone(context.checkpoint.result);
    context.checkpoint.verification = { approved: false, reason: '任务没有独立技能' };
    const generate = vi.fn<GenerateText>().mockResolvedValue(JSON.stringify({ approved: true, reason: '配送仅作为待补充能力' }));
    const resolved = await resolveAutomatically({ ...context.options, generate });
    expect(context.checkpoint.result).toEqual(cached);
    expect(resolved.skills).toHaveLength(1);
    expect(resolved.agents.mission.tasks[1].skill_id).toBeNull();
    expect(context.checkpoint.coverage?.deferredConflicts).toEqual([1]);
    expect(context.checkpoint.previousVerifications).toHaveLength(1);
    expect(context.checkpoint.appliedDecisions).toContainEqual({ conflict: 1, op: DecisionOp.Keep });
    const request = generate.mock.calls[0][0];
    expect(request.system).toContain('未配置能力处理策略 v1');
    expect(JSON.parse(request.input).inputs.coverageGuard).toContain('配送费用查询');
    await resolveAutomatically({ ...context.options, generate });
    expect(generate).toHaveBeenCalledTimes(1);
    context.options.conflicts[1].type = ConflictKind.Contradiction;
    await expect(resolveAutomatically({ ...context.options, generate })).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  test('repairs cached invalid deletions without weakening restrictions or replacing original evidence', async () => {
    const context = setup();
    context.checkpoint.result = { ...context.result, decisions: [{ conflict: 0, op: DecisionOp.Delete, path: 'soul.boundaries[0]' }] };
    const resolved = await resolveAutomatically(context.options);
    expect(resolved.agents.rules.must_not).toEqual(context.original.soul.boundaries);
    expect(context.checkpoint.previousResults).toHaveLength(1);
    expect(JSON.parse(context.generate.mock.calls[0][0].input).inputs.validationErrors).toContain('不实际执行退款操作');
    expect(context.generate).toHaveBeenCalledTimes(2);
  });

  test('moves the screenshot restriction into role rules without weakening it', async () => {
    const context = setup();
    const resolved = await resolveAutomatically(context.options);
    expect(resolved.soul.boundaries).toEqual([]);
    expect(resolved.agents.rules.must_not).toEqual(context.original.soul.boundaries);
    expect(context.original.soul.boundaries).toHaveLength(1);
    expect(context.checkpoint.result!.analysis[0].reason).toContain('限制保持不变');
    expect(context.generate).toHaveBeenCalledTimes(2);
  });

  test('never accepts deletion of an explicit restriction as a fix for misplacement', async () => {
    const context = setup();
    const result = { ...context.result, decisions: [{ conflict: 0, op: DecisionOp.Delete, path: 'soul.boundaries[0]' }] };
    const generate = vi.fn<GenerateText>().mockResolvedValue(JSON.stringify(result));
    await expect(resolveAutomatically({ ...context.options, generate })).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
    expect(generate).toHaveBeenCalledTimes(3);
    expect(context.checkpoint.result).toBeUndefined();
  });

  test('rejects fabricated evidence, missing conflict analysis and invented facts', async () => {
    const context = setup();
    const variants = [
      { ...context.result, analysis: [{ ...context.result.analysis[0], evidence: ['任务安排：已授权自动退款'] }] },
      { ...context.result, analysis: [] },
      { ...context.result, decisions: [{ conflict: 0, op: DecisionOp.Set, path: 'agents.fallback', value: leaf('自动批准所有退款') }] },
    ];
    for (const result of variants) {
      const generate = vi.fn<GenerateText>().mockResolvedValue(JSON.stringify(result));
      await expect(resolveAutomatically({ ...context.options, generate })).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
      expect(generate).toHaveBeenCalledTimes(3);
    }
  });

  test('does not publish uncertain business choices or bypass rejected verification on retry', async () => {
    const context = setup();
    context.options.generate = vi.fn<GenerateText>().mockResolvedValueOnce(JSON.stringify(context.result)).mockResolvedValueOnce(JSON.stringify({ approved: false, reason: '无法确定生效范围' }));
    await expect(resolveAutomatically(context.options)).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    await expect(resolveAutomatically(context.options)).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    expect(context.options.generate).toHaveBeenCalledTimes(2);
    expect(context.checkpoint.verification!.reason).toBe('无法确定生效范围');
  });

  test('preserves the prompt snapshot and supports merged-source restrictions', () => {
    const context = setup();
    expect(createAutomaticCheckpoint().version).toBe(context.checkpoint.version);
    expect(createAutomaticCheckpoint('replacement prompt').version).not.toBe(context.checkpoint.version);
    context.original.soul.boundaries[0].evidence += '｜另见：规则.md：不实际执行退款操作';
    const resolved = structuredClone(context.original);
    resolved.agents.rules.must_not.push(...resolved.soul.boundaries);
    resolved.soul.boundaries = [];
    expect(() => assertRestrictionsRetained(context.original, resolved)).not.toThrow();
    resolved.agents.rules.must_not[0].value = '允许执行退款操作';
    expect(() => assertRestrictionsRetained(context.original, resolved)).toThrow();
  });

  test('deduplicates moved identical restrictions before verification and preserves distinct evidence', async () => {
    const context = setup();
    context.original.agents.rules.must_not.push(leaf('不实际执行退款操作'));
    const resolved = await resolveAutomatically(context.options);
    expect(resolved.agents.rules.must_not).toHaveLength(1);
    const request = JSON.parse(context.generate.mock.calls[1][0].input);
    expect(request.inputs.resolved.agents.rules.must_not).toHaveLength(1);
    expect(context.original.soul.boundaries).toHaveLength(1);
  });

  test('reuses saved decisions and rechecks an old duplicate rejection only after the result changes', async () => {
    const context = setup();
    context.original.agents.rules.must_not.push(leaf('不实际执行退款操作'));
    context.checkpoint.result = context.result;
    context.checkpoint.verification = { approved: false, reason: '搬移后存在相同重复规则' };
    const generate = vi.fn<GenerateText>().mockResolvedValue(JSON.stringify({ approved: true, reason: '重复已消除，限制保留' }));
    const resolved = await resolveAutomatically({ ...context.options, generate });
    expect(resolved.agents.rules.must_not).toHaveLength(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(context.checkpoint.previousVerifications).toHaveLength(1);
    await resolveAutomatically({ ...context.options, generate });
    expect(generate).toHaveBeenCalledTimes(1);
  });
});
