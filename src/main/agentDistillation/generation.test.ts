import { describe, expect, test, vi } from 'vitest';

import { DistillationErrorCode, ExperienceTarget, planSchema, ProfileFile } from '../../shared/agentDistillation/contracts';
import { renderArtifacts, validateArtifacts } from './artifacts';
import { makeInput, makePlan, makeUnit } from './fixtures.test.helpers';
import { applyExperienceDecision, chunkBlocks, generateValidated, materializeExperience, MergeDecision, planModelInput, validateEvidence, validateMergeDecision } from './generation';
import { loadDistillationPrompts, promptFingerprint } from './prompts';

describe('grounded generation', () => {
  test('requires name and goal and enforces Unicode name and file limits', () => {
    expect(makeInput()).toMatchObject({ taskPlan: '', files: [], skillIds: [], collaboratorAgentIds: [] });
    expect(() => makeInput({ name: '' })).toThrow();
    expect(() => makeInput({ goal: '  ' })).toThrow();
    expect(() => makeInput({ name: '长'.repeat(21) })).toThrow();
    expect(() => makeInput({ files: Array.from({ length: 11 }, () => ({ path: 'file.md', name: 'file.md', note: '' })) })).toThrow();
  });
  test('plans without material and renders deterministic bounded files', () => {
    const input = makeInput({ files: [{ path: '/private/file.md', name: 'file.md', note: 'secret' }] });
    expect(planModelInput(input)).toEqual({ name: input.name, goal: input.goal, taskPlan: '' });
    const base = renderArtifacts('twin-test', input, makePlan(), []);
    const next = renderArtifacts('twin-test', input, makePlan(), [makeUnit({ target: ExperienceTarget.Task })]);
    expect(next.files[ProfileFile.User]).toBe(base.files[ProfileFile.User]);
    expect(next.files[ProfileFile.Identity]).not.toContain('规范.md');
    expect(next.skills[0].content).toContain('1. 核对材料是否完整');
    expect(next.skills[0].content).toContain('经验ID：experience-1');
    expect(next.skills[0].id).toBe('distilled-twin-test-1');
    expect(() => validateArtifacts({ ...base, skills: [{ ...base.skills[0], id: '../escape' }] })).toThrow();
  });

  test('repairs JSON/schema failures at most twice', async () => {
    const generate = vi.fn().mockResolvedValueOnce('bad-json').mockResolvedValueOnce('{}').mockResolvedValue(JSON.stringify(makePlan()));
    const options = { generate, prompts: loadDistillationPrompts(), system: 'plan', input: makeInput(), schema: planSchema, signal: new AbortController().signal };
    expect(await generateValidated(options)).toEqual(makePlan());
    expect(generate).toHaveBeenCalledTimes(3);
    expect(generate.mock.calls[1][0].input).toContain('Validation errors');
    generate.mockReset().mockResolvedValue('{}');
    await expect(generateValidated(options)).rejects.toMatchObject({ code: DistillationErrorCode.InvalidOutput });
    expect(generate).toHaveBeenCalledTimes(3);
  });

  test('rejects fabricated quotes, task references and dates', () => {
    const unit = makeUnit();
    const blocks = [{ id: unit.blockId, locator: 'p1', text: unit.quote }];
    expect(() => validateEvidence([unit], blocks, 1)).not.toThrow();
    expect(() => validateEvidence([{ ...unit, quote: '7天内可自动退款' }], blocks, 1)).toThrow();
    expect(() => validateEvidence([{ ...unit, taskIndex: 1 }], blocks, 1)).toThrow();
    expect(() => validateEvidence([{ ...unit, effectiveFrom: '2026-02-30' }], blocks, 1)).toThrow();
    expect(() => validateEvidence([{ ...unit, effectiveFrom: '2026-01-01' }], blocks, 1)).toThrow();
    expect(() => validateEvidence([{ ...unit, effectiveFrom: '2026-01-01' }], [{ ...blocks[0], text: `2026年1月1日生效：${unit.quote}` }], 1)).not.toThrow();
    expect(materializeExperience(unit, blocks[0], 'a', 'a.md').id).not.toBe(materializeExperience({ ...unit, effectiveFrom: '2026-01-01' }, blocks[0], 'a', 'a.md').id);
  });

  test('combines short blocks and preserves overlap on long blocks', () => {
    const blocks = Array.from({ length: 30 }, (_, index) => ({ id: String(index), text: '短段落', locator: `paragraph ${index}` }));
    expect(chunkBlocks(blocks)).toHaveLength(1);
    const long = chunkBlocks([{ id: 'long', locator: 'p1', text: 'a'.repeat(6100) }]);
    expect(long).toHaveLength(2);
    expect(long[1][0].text).toHaveLength(300);
    expect(long[0][0].id).not.toBe(long[1][0].id);
  });

  test('deduplicates sources without rewriting constraints', () => {
    const original = makeUnit();
    const duplicate = makeUnit({ sources: [{ fileId: 'second', fileName: 'second.md', locator: 'p2', quote: original.quote }] });
    const result = applyExperienceDecision([original], duplicate, { decision: MergeDecision.Duplicate, existingId: original.id }, '2026-10-26');
    expect(result.units[0].sources).toHaveLength(2);
    expect(result.units[0].text).toBe('超过7天必须人工审批');
    expect(original.sources).toHaveLength(1);
  });

  test('quarantines undated conflicts and only uses explicit effective dates', () => {
    const older = makeUnit();
    const newer = makeUnit({ id: 'new', text: '超过3天必须人工审批' });
    const decision = { decision: MergeDecision.Conflict, existingId: older.id };
    expect(applyExperienceDecision([older], newer, decision, '2026-10-26')).toEqual({ units: [], warning: 'unresolved_conflict' });
    expect(applyExperienceDecision([{ ...older, effectiveFrom: '2026-01-01' }], { ...newer, effectiveFrom: '2026-02-01' }, decision, '2026-10-26').units[0].id).toBe('new');
    expect(applyExperienceDecision([older], { ...newer, effectiveFrom: '2027-01-01' }, decision, '2026-10-26').warning).toBe('future_rule');
    expect(() => validateMergeDecision({ decision: MergeDecision.Conflict, existingId: 'fake' }, [older])).toThrow();
  });

  test('fingerprints the exact prompt content', () => {
    const prompts = loadDistillationPrompts();
    expect(promptFingerprint(prompts)).not.toBe(promptFingerprint({ ...prompts, repair: `${prompts.repair}!` }));
  });
});
