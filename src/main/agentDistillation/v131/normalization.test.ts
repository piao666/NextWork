import { describe, expect, test } from 'vitest';

import { conflictsSchema, EvidenceConfidence, extractionSchemaV13 } from '../../../shared/agentDistillation/v13';
import { ChangeOp, resolutionResultSchema } from '../../../shared/agentDistillation/v131';
import { leaf, makeExtraction } from '../v13/fixtures.test.helpers';
import { validateResolved } from '../v13/pipeline';
import { assertChangesMatch } from './changes';
import { conflict, makeResult, sources } from './fixtures.test.helpers';
import regression from './fixtures/after-sales-confidence-regression.json';
import { normalizeResolutionMetadata, ResolutionNormalizationKind } from './normalization';
import type { RestrictionReviewCheck } from './restrictionEvidence';
import { validateResolutionResult } from './validation';

function fixture() {
  return { original: extractionSchemaV13.parse(regression.original), result: resolutionResultSchema.parse(regression.result),
    conflicts: conflictsSchema.parse({ conflicts: regression.conflicts }).conflicts };
}

describe('audited resolution metadata normalization', () => {
  test('replays the real failure by lowering derived confidence without changing any business value or evidence', () => {
    const { original, result, conflicts } = fixture();
    const snapshot = JSON.stringify({ original, result });
    expect(() => validateResolutionResult(original, conflicts, result, regression.sources, () => {})).toThrow('skills[0].steps[1]');
    const normalized = normalizeResolutionMetadata(original, result, regression.sources);
    expect(normalized.corrections).toContainEqual({ kind: ResolutionNormalizationKind.DerivedConfidence,
      path: 'skills[0].steps[1].confidence', before: EvidenceConfidence.High, after: EvidenceConfidence.Low });
    expect(normalized.result.resolved_extraction.skills[0].steps[1]).toEqual({ ...result.resolved_extraction.skills[0].steps[1], confidence: EvidenceConfidence.Low });
    expect(() => assertChangesMatch(original, normalized.result.resolved_extraction, normalized.result.decisions.flatMap(decision => decision.changes))).not.toThrow();
    const checks: RestrictionReviewCheck[] = [];
    expect(() => validateResolutionResult(original, conflicts, normalized.result, regression.sources, check => checks.push(check))).not.toThrow();
    expect(() => validateResolved(normalized.result.resolved_extraction, regression.sources, true)).not.toThrow();
    expect(JSON.stringify({ original, result })).toBe(snapshot);
    expect(normalizeResolutionMetadata(original, normalized.result, regression.sources)).toEqual({ result: normalized.result, corrections: [] });
  });

  test('normalizes all derived high-confidence values in one pass, not one model repair per field', () => {
    const { original, result, conflicts } = fixture();
    const excluded = result.resolved_extraction.agents.mission.excluded!;
    excluded.confidence = EvidenceConfidence.High;
    const change = result.decisions.flatMap(decision => decision.changes).find(change => change.op === ChangeOp.Set && change.path === 'agents.mission.excluded');
    if (!change || !('value' in change)) throw new Error('Fixture is missing the exclusion edit');
    change.value = structuredClone(excluded);
    expect(() => validateResolutionResult(original, conflicts, result, regression.sources, () => {})).toThrow(/agents\.mission\.excluded; skills\[0\]\.steps\[1\]/);
    const normalized = normalizeResolutionMetadata(original, result, regression.sources);
    expect(normalized.corrections.map(correction => correction.path)).toEqual(['agents.mission.excluded.confidence', 'skills[0].steps[1].confidence']);
    expect(() => validateResolutionResult(original, conflicts, normalized.result, regression.sources, () => {})).not.toThrow();
  });

  test('removes only a redundant known keep path while preserving the no-op contract', () => {
    const original = makeExtraction();
    const result = makeResult(original);
    Object.assign(result.decisions[0].changes[0], { path: conflict.in[0] });
    expect(resolutionResultSchema.safeParse(result).success).toBe(false);
    const normalized = normalizeResolutionMetadata(original, result, sources);
    expect(normalized.result.decisions[0].changes).toEqual([{ op: ChangeOp.Keep }]);
    expect(normalized.result.resolved_extraction).toEqual(original);
    expect(normalized.corrections).toEqual([{ kind: ResolutionNormalizationKind.KeepPath, path: 'decisions[0].changes[0].path', before: conflict.in[0] }]);
    expect(result.decisions[0].changes[0]).toHaveProperty('path', conflict.in[0]);
  });

  test.each(['agents.missing', 'identity.name', '__proto__.polluted'])('does not remove an invalid or unrelated keep path: %s', location => {
    const original = makeExtraction();
    const result = makeResult(original);
    Object.assign(result.decisions[0].changes[0], { path: location });
    expect(() => normalizeResolutionMetadata(original, result, sources)).toThrow();
  });

  test('does not discard a value or destination disguised as a keep operation', () => {
    const original = makeExtraction();
    for (const additional of [{ value: 'new permissions' }, { to: 'agents.rules.must_not' }]) {
      const result = makeResult(original);
      Object.assign(result.decisions[0].changes[0], { path: conflict.in[0], ...additional });
      expect(() => normalizeResolutionMetadata(original, result, sources)).toThrow();
    }
  });

  test('never repairs missing evidence or an unaudited candidate by adjusting confidence', () => {
    const { original, result } = fixture();
    result.resolved_extraction.skills[0].steps[1].evidence = '未知制度：允许退款';
    expect(() => normalizeResolutionMetadata(original, result, regression.sources)).toThrow('audited changes');
    const change = result.decisions.flatMap(decision => decision.changes).find(change => change.op === ChangeOp.Set && change.path === 'skills[0].steps');
    if (!change || !('value' in change)) throw new Error('Fixture is missing the steps edit');
    change.value = structuredClone(result.resolved_extraction.skills[0].steps);
    expect(() => normalizeResolutionMetadata(original, result, regression.sources)).toThrow('Evidence');
  });

  test('does not upgrade medium or low confidence or alter direct source text', () => {
    const original = makeExtraction();
    for (const confidence of Object.values(EvidenceConfidence)) {
      const value = { ...leaf('核对售后材料', '希望帮你做什么'), confidence };
      const result = makeResult(original, [conflict], [{ op: ChangeOp.Set, path: conflict.in[0], value }]);
      expect(normalizeResolutionMetadata(original, result, sources)).toEqual({ result, corrections: [] });
    }
  });

  test('leaves scalar text edits for explicit repair when a confidence edit cannot be replayed from their audit', () => {
    const original = makeExtraction();
    const result = makeResult(original, [conflict], [{ op: ChangeOp.Set, path: 'agents.mission.responsible.value', value: '按要求核对所有售后材料' }]);
    expect(normalizeResolutionMetadata(original, result, sources)).toEqual({ result, corrections: [] });
    expect(() => validateResolutionResult(original, [conflict], result, sources)).toThrow('Derived text requires');
  });
});
