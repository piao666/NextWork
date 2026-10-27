import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, DistillationStage } from '../../../shared/agentDistillation/contracts';
import { conflictsSchema, extractionSchemaV13, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, resolutionResultSchema, ResolutionStatus, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import { DistillationError } from '../errors';
import type { GenerateText } from '../generation';
import { loadDistillationPrompts } from '../prompts';
import { validateResolved } from '../v13/pipeline';
import { applyChanges } from './changes';
import regression from './fixtures/after-sales-missing-boundary.json';
import { createResolutionCheckpoint, resolveV131 } from './resolution';
import { type RestrictionReviewCheck } from './restrictionEvidence';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (!path.resolve(directory).startsWith(path.join(os.tmpdir(), 'distillation-repair-'))) throw new Error('Unsafe cleanup');
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const rejectionReason = '遗漏了不承诺退款结果（成功）的并列限制';

function setup() {
  const original = extractionSchemaV13.parse(regression.original);
  const conflicts = conflictsSchema.parse({ conflicts: regression.conflicts }).conflicts;
  const rejected = resolutionResultSchema.parse(regression.result);
  const corrected = resolutionResultSchema.parse(regression.result);
  const boundary = { ...original.agents.rules.must_not[1], value: '不得直接承诺退款成功或审批已通过', confidence: 'medium' as const };
  corrected.decisions.push({ conflict: null, status: ResolutionStatus.Resolved, paths: ['agents.rules.must_not[1]'], strategy: ResolutionStrategy.Merge,
    reason: '补回原文的退款成功禁止，完整保留审批与退款两项限制', evidence: [boundary.evidence],
    changes: [{ op: ChangeOp.Set, path: 'agents.rules.must_not[1]', value: boundary }] });
  corrected.resolved_extraction = applyChanges(original, corrected.decisions.flatMap(decision => decision.changes));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-repair-'));
  directories.push(directory);
  const prompts = loadDistillationPrompts();
  const generate = vi.fn<GenerateText>(async request => {
    if (request.stage === DistillationStage.Resolve) return JSON.stringify(corrected);
    const { inputs } = JSON.parse(request.input);
    if (!inputs.checks) return '{"conflicts":[]}';
    return JSON.stringify({ checks: (inputs.checks as RestrictionReviewCheck[]).map(check => {
      const retained = check.candidates.filter(candidate => candidate.text.includes(boundary.value));
      return { original_path: check.original.path, covered: retained.length > 0, retained_paths: retained.map(candidate => candidate.path),
        reason: retained.length ? '完整保留审批与退款两项禁止，仅语序不同' : rejectionReason };
    }) });
  });
  const context = { original, conflicts, directory, prompts, generate, sources: regression.sources, signal: new AbortController().signal,
    checkpoint: createResolutionCheckpoint(original, conflicts, prompts), save: vi.fn(), onStage: vi.fn(), onValidationError: vi.fn(),
    supplementConflicts: (_extraction: ExtractionV13, reported: typeof conflicts) => reported,
    validate: (resolved: ExtractionV13) => validateResolved(resolved, regression.sources, true) };
  return { context, rejected, corrected };
}

describe('evidence-backed restriction repair', () => {
  test('repairs the real missing refund prohibition, reviews the changed candidate, and preserves rejected audit', async () => {
    const { context, rejected, corrected } = setup();
    context.generate.mockResolvedValueOnce(JSON.stringify(rejected));
    const result = await resolveV131(context);
    expect(result).toEqual(corrected.resolved_extraction);
    expect(context.generate.mock.calls.map(([request]) => request.stage)).toEqual([
      DistillationStage.Resolve, DistillationStage.Verify, DistillationStage.Resolve, DistillationStage.Verify, DistillationStage.Verify,
    ]);
    const repair = context.generate.mock.calls[2][0];
    expect(JSON.parse(repair.input).correction.errors).toContain(rejectionReason);
    expect(JSON.parse(repair.input).inputs['extraction.json']).toEqual(regression.original);
    expect(context.checkpoint.rounds[0].restrictionRejections).toHaveLength(1);
    expect(context.checkpoint.rounds[0].restrictionRejections![0].candidate).toEqual(rejected);
    expect(context.checkpoint.rounds[0].pendingResult).toBeUndefined();
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/extraction.resolved.json'))).toBe(true);
    const calls = context.generate.mock.calls.length;
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledTimes(calls);
  });

  test('repairs a cached rejected candidate instead of getting permanently stuck or rerolling its review', async () => {
    const { context, rejected, corrected } = setup();
    context.checkpoint.rounds[0].result = rejected;
    expect(await resolveV131(context)).toEqual(corrected.resolved_extraction);
    const requests = context.generate.mock.calls.map(([request]) => request);
    expect(requests.map(request => request.stage)).toEqual([DistillationStage.Verify, DistillationStage.Resolve, DistillationStage.Verify, DistillationStage.Verify]);
    expect(JSON.parse(requests[1].input).inputs.previousRejected.detail).toContain(rejectionReason);
  });

  test('invalidates downstream reconciliation and second-round snapshots when an earlier candidate is repaired', async () => {
    const { context, rejected, corrected } = setup();
    context.checkpoint.rounds[0].result = rejected;
    context.checkpoint.review = context.conflicts;
    context.checkpoint.rounds.push({ original: rejected.resolved_extraction, conflicts: context.conflicts });
    expect(await resolveV131(context)).toEqual(corrected.resolved_extraction);
    expect(context.checkpoint.rounds).toHaveLength(1);
    expect(context.checkpoint.review).toEqual([]);
    expect(context.generate.mock.calls.map(([request]) => request.stage)).toEqual([DistillationStage.Verify, DistillationStage.Resolve, DistillationStage.Verify, DistillationStage.Verify]);
  });

  test('repeatedly returning the same unsafe candidate fails within three repair attempts without rerolling review', async () => {
    const { context, rejected } = setup();
    const generate = context.generate.getMockImplementation()!;
    context.checkpoint.rounds[0].result = rejected;
    context.generate.mockImplementation(request => request.stage === DistillationStage.Resolve ? Promise.resolve(JSON.stringify(rejected)) : generate(request));
    await expect(resolveV131(context)).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
    expect(context.generate.mock.calls.filter(([request]) => request.stage === DistillationStage.Resolve)).toHaveLength(3);
    expect(context.generate.mock.calls.filter(([request]) => request.stage === DistillationStage.Verify)).toHaveLength(1);
    expect(context.checkpoint.rounds[0].result).toBeUndefined();
    expect(context.checkpoint.rounds[0].restrictionRejections).toHaveLength(1);
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/extraction.resolved.json'))).toBe(false);
  });

  test('a verbatim boundary repair needs no semantic call and does not attach an old denial as the final review', async () => {
    const { context, rejected } = setup();
    const repaired = resolutionResultSchema.parse(rejected);
    const boundary = context.original.soul.boundaries[1];
    repaired.decisions.push({ conflict: null, status: ResolutionStatus.Resolved, paths: ['agents.rules.must_not'], strategy: ResolutionStrategy.Merge,
      reason: '完整保留原有限制', evidence: [boundary.evidence], changes: [{ op: ChangeOp.Append, path: 'agents.rules.must_not', value: boundary }] });
    repaired.resolved_extraction = applyChanges(context.original, repaired.decisions.flatMap(decision => decision.changes));
    const generate = context.generate.getMockImplementation()!;
    context.checkpoint.rounds[0].result = rejected;
    context.generate.mockImplementation(request => request.stage === DistillationStage.Resolve ? Promise.resolve(JSON.stringify(repaired)) : generate(request));
    expect(await resolveV131(context)).toEqual(repaired.resolved_extraction);
    expect(context.checkpoint.rounds[0].restrictionReview).toBeUndefined();
    expect(context.checkpoint.rounds[0].restrictionRejections).toHaveLength(1);
    expect(context.generate.mock.calls.map(([request]) => request.stage)).toEqual([DistillationStage.Verify, DistillationStage.Resolve, DistillationStage.Verify]);
  });

  test.each([DistillationErrorCode.Timeout, DistillationErrorCode.Cancelled, DistillationErrorCode.ModelUnavailable])('preserves pending candidates on %s without regenerating 07', async code => {
    const { context, corrected } = setup();
    const generate = context.generate.getMockImplementation()!;
    context.generate.mockImplementation(request => request.stage === DistillationStage.Verify ? Promise.reject(new DistillationError(code)) : generate(request));
    await expect(resolveV131(context)).rejects.toMatchObject({ code });
    expect(context.generate).toHaveBeenCalledTimes(2);
    expect(context.checkpoint.rounds[0].result).toBeUndefined();
    expect(context.checkpoint.rounds[0].pendingResult).toEqual(corrected);
    expect(context.checkpoint.rounds[0].rejected).toBeUndefined();
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/extraction.resolved.json'))).toBe(false);
    context.generate.mockImplementation(generate);
    await resolveV131(context);
    expect(context.generate.mock.calls.filter(([request]) => request.stage === DistillationStage.Resolve)).toHaveLength(1);
  });

  test('a malformed semantic review exhausts only its own budget and does not cause nested resolution retries', async () => {
    const { context, corrected } = setup();
    context.generate.mockImplementation(async request => request.stage === DistillationStage.Resolve ? JSON.stringify(corrected) : '{"checks":[]}');
    await expect(resolveV131(context)).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
    expect(context.generate.mock.calls.filter(([request]) => request.stage === DistillationStage.Resolve)).toHaveLength(1);
    expect(context.generate.mock.calls.filter(([request]) => request.stage === DistillationStage.Verify)).toHaveLength(3);
    expect(context.checkpoint.rounds[0].pendingResult).toEqual(corrected);
  });
});
