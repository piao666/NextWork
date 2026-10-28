import { describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, DistillationStage } from '../../../shared/agentDistillation/contracts';
import { conflictsSchema, extractionSchemaV13 } from '../../../shared/agentDistillation/v13';
import { resolutionResultSchema } from '../../../shared/agentDistillation/v131';
import type { GenerateText } from '../generation';
import regression from './fixtures/after-sales-second-round.json';
import { type RestrictionReviewCheck } from './restrictionEvidence';
import { type RestrictionReviewCheckpoint, reviewRestrictions } from './restrictionReview';
import { validateResolutionResult } from './validation';

function setup() {
  const original = extractionSchemaV13.parse(regression.original);
  const conflicts = conflictsSchema.parse({ conflicts: regression.conflicts }).conflicts;
  const result = resolutionResultSchema.parse(regression.result);
  const checks: RestrictionReviewCheck[] = [];
  validateResolutionResult(original, conflicts, result, regression.sources, check => checks.push(check));
  const generate = vi.fn<GenerateText>(async request => {
    expect(request.stage).toBe(DistillationStage.Verify);
    const { inputs } = JSON.parse(request.input);
    return JSON.stringify({ checks: inputs.checks.map((check: RestrictionReviewCheck) => ({
      original_path: check.original.path, covered: true, retained_paths: check.candidates.map(candidate => candidate.path), reason: '原文中的禁止项完整保留在全局岗位规则中，仅语序和所在字段改变',
    })) });
  });
  return { checks, candidate: result, generate, signal: new AbortController().signal, save: vi.fn(), onStage: vi.fn() };
}

describe('bounded semantic restriction review', () => {
  test('routes the actual second-round paraphrases to one grounded global review instead of re-generating decisions', async () => {
    const context = setup();
    expect(context.checks.map(check => check.original.path)).toEqual(['soul.boundaries[1]', 'agents.mission.excluded']);
    const scope = context.checks.find(check => check.original.path === 'agents.mission.excluded')!;
    expect(scope.candidates.some(candidate => candidate.text === '不能执行真实退款操作')).toBe(true);
    await reviewRestrictions(context);
    expect(context.generate).toHaveBeenCalledOnce();
    expect(context.save).toHaveBeenCalledOnce();
  });

  test('binds review caching to the complete candidate and does not reuse approval for changed permissions', async () => {
    const context = setup();
    await reviewRestrictions(context);
    const previous = context.save.mock.calls[0][0] as RestrictionReviewCheckpoint;
    await reviewRestrictions({ ...context, previous });
    expect(context.generate).toHaveBeenCalledOnce();
    await reviewRestrictions({ ...context, previous, candidate: { ...context.candidate, changed: true } });
    expect(context.generate).toHaveBeenCalledTimes(2);
  });

  test('a negative semantic decision blocks publication and is not retried until the candidate changes', async () => {
    const context = setup();
    context.generate.mockImplementation(async () => JSON.stringify({ checks: context.checks.map(check => ({ original_path: check.original.path,
      covered: false, retained_paths: [], reason: '候选把禁止承诺改成允许承诺，不能通过' })) }));
    await expect(reviewRestrictions(context)).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    const previous = context.save.mock.calls[0][0] as RestrictionReviewCheckpoint;
    await expect(reviewRestrictions({ ...context, previous })).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    expect(context.generate).toHaveBeenCalledOnce();
  });

  test('rejects incomplete coverage and invented retained paths even if the model says covered', async () => {
    const context = setup();
    context.generate.mockResolvedValue(JSON.stringify({ checks: [] }));
    await expect(reviewRestrictions(context)).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
    expect(context.generate).toHaveBeenCalledTimes(3);
    expect(context.save).not.toHaveBeenCalled();
    context.generate.mockResolvedValue(JSON.stringify({ checks: context.checks.map(check => ({ original_path: check.original.path,
      covered: true, retained_paths: ['agents.made_up'], reason: '通过' })) }));
    await expect(reviewRestrictions(context)).rejects.toThrow('unknown retained boundary');
  });

  test('reuses a historical denial when an earlier rejected candidate reappears', async () => {
    const context = setup();
    context.generate.mockImplementation(async () => JSON.stringify({ checks: context.checks.map(check => ({ original_path: check.original.path,
      covered: false, retained_paths: [], reason: '遗漏限制，不能发布' })) }));
    await expect(reviewRestrictions(context)).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    const denied = context.save.mock.calls[0][0] as RestrictionReviewCheckpoint;
    const unrelated = { ...denied, fingerprint: 'another-candidate' };
    await expect(reviewRestrictions({ ...context, previous: unrelated, history: [denied] })).rejects.toMatchObject({ code: DistillationErrorCode.UnresolvedConflict });
    expect(context.generate).toHaveBeenCalledOnce();
  });

  test('performs no review for deterministically retained constraints or cancelled work', async () => {
    const context = setup();
    await reviewRestrictions({ ...context, checks: [] });
    const controller = new AbortController();
    controller.abort();
    await expect(reviewRestrictions({ ...context, signal: controller.signal })).rejects.toThrow();
    expect(context.generate).not.toHaveBeenCalled();
  });
});
