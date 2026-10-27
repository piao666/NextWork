import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { DistillationStage } from '../../../shared/agentDistillation/contracts';
import { ConflictKind, conflictsSchema, type ExtractionConflict, extractionSchemaV13, type ExtractionV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, NoticeKind, resolutionResultSchema, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import type { GenerateText } from '../generation';
import { loadDistillationPrompts } from '../prompts';
import { makeExtraction } from '../v13/fixtures.test.helpers';
import { validateResolved } from '../v13/pipeline';
import { conflict, makeResult, sources } from './fixtures.test.helpers';
import confidenceRegression from './fixtures/after-sales-confidence-regression.json';
import regression from './fixtures/after-sales-restriction-regression.json';
import secondRound from './fixtures/after-sales-second-round.json';
import { createResolutionCheckpoint, resolveV131 } from './resolution';
import { resolutionValidationPolicy } from './restrictionEvidence';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    if (!path.resolve(directory).startsWith(path.join(os.tmpdir(), 'distillation-v131-'))) throw new Error('Unsafe cleanup');
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function setup(original: ExtractionV13 = makeExtraction(), conflicts: ExtractionConflict[] = [conflict]) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'distillation-v131-'));
  directories.push(directory);
  const prompts = loadDistillationPrompts();
  const generate = vi.fn<GenerateText>(async request => {
    const { inputs } = JSON.parse(request.input);
    expect(inputs.sources).toBeUndefined();
    expect(request.system).not.toContain('scoped-decisions-v1');
    expect(request.system).not.toContain('敏感限制专项提示词尚未接入');
    if (request.stage === DistillationStage.Verify) {
      expect(inputs['conflicts.json']).toBeUndefined();
      expect(inputs).not.toHaveProperty('notices');
      return JSON.stringify({ conflicts: [] });
    }
    expect(inputs['裁决补充材料']).toBe('');
    return JSON.stringify(makeResult(inputs['extraction.json'], inputs['conflicts.json'].conflicts));
  });
  return { original, conflicts, directory, prompts, generate, sources, signal: new AbortController().signal,
    checkpoint: createResolutionCheckpoint(original, conflicts, prompts), save: vi.fn(), onStage: vi.fn(),
    supplementConflicts: (_extraction: ExtractionV13, reported: ExtractionConflict[]) => reported,
    validate: (value: ExtractionV13) => validateResolved(value, sources, true),
  };
}

describe('v1.3.1 bounded automatic resolution', () => {
  test('resumes the latest real confidence failure without regenerating 07 and persists the raw normalization audit', async () => {
    const original = extractionSchemaV13.parse(confidenceRegression.original);
    const conflicts = conflictsSchema.parse({ conflicts: confidenceRegression.conflicts }).conflicts;
    const context = setup(original, conflicts);
    context.sources = confidenceRegression.sources;
    context.validate = resolved => validateResolved(resolved, confidenceRegression.sources, true);
    context.prompts.version = 'engineer-v1.3.1-adapter.3';
    const frozenPrompts = JSON.stringify(context.prompts);
    context.checkpoint = createResolutionCheckpoint(original, conflicts, context.prompts);
    context.checkpoint.rounds[0].rejected = { output: JSON.stringify(confidenceRegression.result), detail: 'Derived text requires medium or low confidence: skills[0].steps[1]', truncated: false };
    context.generate.mockImplementation(async request => {
      expect(request.stage).toBe(DistillationStage.Verify);
      const { inputs } = JSON.parse(request.input);
      if (!inputs.checks) return '{"conflicts":[]}';
      return JSON.stringify({ checks: inputs.checks.map((check: { original: { path: string }; candidates: { path: string }[] }) => ({
        original_path: check.original.path, covered: true, retained_paths: check.candidates.map(candidate => candidate.path), reason: '原文限制保留在最终全局执行边界',
      })) });
    });
    await resolveV131(context);
    expect(context.generate.mock.calls.every(([request]) => request.stage === DistillationStage.Verify)).toBe(true);
    const audit = context.checkpoint.rounds[0].normalizations!;
    expect(audit).toHaveLength(1);
    expect(audit[0].original).toEqual(confidenceRegression.result);
    expect(audit[0].corrections.some(correction => correction.path === 'skills[0].steps[1].confidence')).toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(context.directory, 'resolution-v1.3.1/round-1.json'), 'utf8'));
    expect(saved.normalizations).toEqual(audit);
    expect(JSON.stringify(context.prompts)).toBe(frozenPrompts);
    const requests = context.generate.mock.calls.length;
    context.checkpoint = JSON.parse(JSON.stringify(context.checkpoint));
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledTimes(requests);
    expect(context.checkpoint.rounds[0].normalizations).toHaveLength(1);
  });

  test('revalidates a complete previously rejected output locally and resumes at independent review', async () => {
    const context = setup();
    const candidate = makeResult();
    candidate.decisions[0].changes = [];
    context.checkpoint.rounds[0].rejected = { output: JSON.stringify(candidate), detail: 'Previous validator required nonempty changes', truncated: false };
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledOnce();
    expect(context.generate.mock.calls[0][0].stage).toBe(DistillationStage.Verify);
    expect(context.checkpoint.rounds[0].recoveredWithValidationPolicy).toBe(resolutionValidationPolicy);
    expect(context.checkpoint.validationPolicy).toBe(resolutionValidationPolicy);
  });

  test('never recovers truncated cached output or skips review when cached output becomes valid', async () => {
    const context = setup();
    context.checkpoint.rounds[0].rejected = { output: JSON.stringify(makeResult()), detail: 'Truncated', truncated: true };
    await resolveV131(context);
    expect(context.generate.mock.calls.map(([request]) => request.stage)).toEqual([DistillationStage.Resolve, DistillationStage.Verify]);
    expect(context.checkpoint.rounds[0].recoveredWithValidationPolicy).toBeUndefined();
  });

  test('resumes the anonymized real adapter.1 failure from review without changing the prompt snapshot', async () => {
    const original = resolutionResultSchema.parse(regression.result);
    const context = setup(original.resolved_extraction, []);
    context.original = extractionSchemaV13.parse(regression.original);
    context.conflicts = conflictsSchema.parse({ conflicts: regression.conflicts }).conflicts;
    context.sources = regression.sources;
    context.validate = resolved => validateResolved(resolved, regression.sources, true);
    context.prompts.version = 'engineer-v1.3.1-adapter.1';
    const promptSnapshot = JSON.stringify(context.prompts);
    context.checkpoint = createResolutionCheckpoint(context.original, context.conflicts, context.prompts);
    context.checkpoint.rounds[0].rejected = { output: JSON.stringify(regression.result), detail: 'Previous restriction equality failure', truncated: false };
    context.generate.mockImplementation(async request => {
      expect(request.stage).toBe(DistillationStage.Verify);
      return '{"conflicts":[]}';
    });
    expect(await resolveV131(context)).toEqual(original.resolved_extraction);
    expect(context.generate).toHaveBeenCalledOnce();
    expect(context.checkpoint.rounds[0].recoveredWithValidationPolicy).toBe(resolutionValidationPolicy);
    expect(JSON.stringify(context.prompts)).toBe(promptSnapshot);
  });

  test('replays both real rounds and reviews paraphrases once before finishing without another resolve request', async () => {
    const context = setup(extractionSchemaV13.parse(regression.original), conflictsSchema.parse({ conflicts: regression.conflicts }).conflicts);
    context.sources = regression.sources;
    context.validate = resolved => validateResolved(resolved, context.sources, true);
    context.checkpoint.rounds[0].result = resolutionResultSchema.parse(regression.result);
    context.checkpoint.review = conflictsSchema.parse({ conflicts: secondRound.conflicts }).conflicts;
    context.checkpoint.rounds[1] = { original: extractionSchemaV13.parse(secondRound.original), conflicts: context.checkpoint.review,
      rejected: { output: JSON.stringify(secondRound.result), detail: 'Previous literal comparison failure', truncated: false } };
    context.generate.mockImplementation(async request => {
      expect(request.stage).toBe(DistillationStage.Verify);
      const { inputs } = JSON.parse(request.input);
      return JSON.stringify({ checks: inputs.checks.map((check: { original: { path: string }; candidates: Array<{ path: string }> }) => ({
        original_path: check.original.path, covered: true, retained_paths: check.candidates.map(candidate => candidate.path), reason: '相同业务边界保留在全局岗位规则' })) });
    });
    expect(await resolveV131(context)).toEqual(secondRound.result.resolved_extraction);
    expect(context.generate).toHaveBeenCalledOnce();
    expect(context.checkpoint.rounds[1].restrictionReview?.result?.checks).toHaveLength(2);
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledOnce();
  });

  test('checks and writes no-conflict output without adding an unnecessary model round', async () => {
    const context = setup(makeExtraction(), []);
    expect(await resolveV131(context)).toEqual(context.original);
    expect(context.generate).not.toHaveBeenCalled();
    const output = JSON.parse(fs.readFileSync(path.join(context.directory, 'resolution-v1.3.1/decisions.json'), 'utf8'));
    expect(output.decisions).toEqual([]);
    expect(output).not.toHaveProperty('resolved_extraction');
  });

  test('performs one 07 call and one independent 06 review, saves audit and resumes without requests', async () => {
    const context = setup();
    await resolveV131(context);
    expect(context.generate.mock.calls.map(([request]) => request.stage)).toEqual([DistillationStage.Resolve, DistillationStage.Verify]);
    expect(context.checkpoint.rounds).toHaveLength(1);
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/round-1.json'))).toBe(true);
    context.checkpoint = JSON.parse(JSON.stringify(context.checkpoint));
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledTimes(2);
    const wrongPrompts = { ...context.prompts, version: 'another-version' };
    await expect(resolveV131({ ...context, prompts: wrongPrompts })).rejects.toThrow('frozen prompt');
  });

  test('uses at most one additional 07 correction after review, not a review loop', async () => {
    const context = setup();
    const generate = context.generate.getMockImplementation()!;
    context.generate.mockImplementation(request => request.stage === DistillationStage.Verify ? Promise.resolve(JSON.stringify({ conflicts: [conflict] })) : generate(request));
    await resolveV131(context);
    expect(context.generate.mock.calls.map(([request]) => request.stage)).toEqual([DistillationStage.Resolve, DistillationStage.Verify, DistillationStage.Resolve]);
    expect(context.checkpoint.rounds).toHaveLength(2);
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledTimes(3);
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/round-2.json'))).toBe(true);
  });

  test('resumes after a review timeout without repeating a valid resolution or ignoring review', async () => {
    const context = setup();
    const generate = context.generate.getMockImplementation()!;
    context.generate.mockImplementation(request => request.stage === DistillationStage.Verify ? Promise.reject(new Error('timeout')) : generate(request));
    await expect(resolveV131(context)).rejects.toThrow('timeout');
    expect(context.checkpoint.rounds[0].result).toBeDefined();
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/extraction.resolved.json'))).toBe(false);
    context.generate.mockImplementation(generate);
    await resolveV131(context);
    expect(context.generate.mock.calls.filter(([request]) => request.stage === DistillationStage.Resolve)).toHaveLength(1);
  });

  test('repairs technical failures within a bounded attempt budget and saves rejected output for retry', async () => {
    const context = setup();
    context.generate.mockResolvedValue('{"status":"blocked"}');
    await expect(resolveV131(context)).rejects.toThrow();
    expect(context.generate).toHaveBeenCalledTimes(3);
    expect(context.checkpoint.rounds[0].result).toBeUndefined();
    expect(context.checkpoint.rounds[0].rejected?.output).toContain('blocked');
    expect(JSON.parse(context.generate.mock.calls[1][0].input).correction.previousOutput).toContain('blocked');
    context.generate.mockImplementation(async request => {
      if (request.stage === DistillationStage.Verify) return '{"conflicts":[]}';
      expect(JSON.parse(request.input).inputs.previousRejected.output).toContain('blocked');
      return JSON.stringify(makeResult());
    });
    await resolveV131(context);
    expect(context.generate).toHaveBeenCalledTimes(5);
  });

  test('retains an entirely unavailable task, produces no fake skill, and does not loop on the same gap', async () => {
    const original = makeExtraction();
    original.skills = [];
    original.agents.routing = [];
    original.agents.mission.tasks = [{ name: '售后核对', skill_id: null, evidence: '任务安排：售后核对' }];
    const gap = { ...conflict, type: ConflictKind.Uncovered, in: ['agents.mission.tasks[0]', 'skills'] };
    const context = setup(original, [gap]);
    const resolved = makeResult(original, [gap]);
    resolved.decisions[0].strategy = ResolutionStrategy.Unavailable;
    resolved.notices = [{ conflict: 0, kind: NoticeKind.Unavailable, summary: '保留售后核对，当前无可执行实现', affected_paths: gap.in }];
    context.generate.mockImplementation(async request => JSON.stringify(request.stage === DistillationStage.Verify ? { conflicts: [gap] } : resolved));
    expect((await resolveV131(context)).skills).toEqual([]);
    expect(context.generate).toHaveBeenCalledTimes(2);
    expect(context.checkpoint.rounds[0].result!.notices[0].summary).toContain('无可执行实现');
    const removed = makeResult(original, [gap], [{ op: ChangeOp.Delete, path: 'agents.mission.tasks[0]' }]);
    const invalid = setup(original, [gap]);
    invalid.generate.mockResolvedValue(JSON.stringify(removed));
    await expect(resolveV131(invalid)).rejects.toThrow('Original task must be retained');
  });

  test('cancellation prevents requests and audit publication', async () => {
    const context = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(resolveV131({ ...context, signal: controller.signal })).rejects.toThrow();
    expect(context.generate).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(context.directory, 'resolution-v1.3.1/extraction.resolved.json'))).toBe(false);
  });
});
