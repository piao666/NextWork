import { describe, expect, test } from 'vitest';

import { conflictsSchema, extractionSchemaV13 } from '../../../shared/agentDistillation/v13';
import { resolutionResultSchema, ResolutionStrategy } from '../../../shared/agentDistillation/v131';
import { validateResolved } from '../v13/pipeline';
import regression from './fixtures/after-sales-restriction-regression.json';
import shifted from './fixtures/after-sales-shifted-boundary.json';
import { assertRestrictionEvidence, type RestrictionFact, type RestrictionReviewCheck } from './restrictionEvidence';
import { validateResolutionResult } from './validation';

const conflicts = conflictsSchema.parse({ conflicts: regression.conflicts }).conflicts;

function fixture() {
  const original = extractionSchemaV13.parse(regression.original);
  const result = resolutionResultSchema.parse(regression.result);
  const facts: RestrictionFact[] = original.skills[0].notes.map((note, index) => ({ text: note.value, evidence: note.evidence, path: `skills[0].notes[${index}]` }));
  const retained: RestrictionFact[] = result.resolved_extraction.agents.rules.must_not.map((rule, index) => ({ text: rule.value, evidence: rule.evidence, path: `agents.rules.must_not[${index}]` }));
  return { original, result, facts, retained };
}

describe('actual after-sales restriction regression, account facts anonymized', () => {
  test('accepts the unchanged rejected candidate with all restrictions retained in role rules', () => {
    const { original, result } = fixture();
    expect(() => validateResolutionResult(original, conflicts, result, regression.sources)).not.toThrow();
    expect(() => validateResolved(result.resolved_extraction, regression.sources, true)).not.toThrow();
    expect(result.resolved_extraction.skills[0].notes).toEqual([]);
    expect(result.resolved_extraction.agents.rules.must_not).toHaveLength(4);
  });

  test('treats empty changes as keep without permitting unaudited edits or non-keep empty changes', () => {
    const { original, result } = fixture();
    result.decisions.filter(decision => decision.strategy === ResolutionStrategy.Keep).forEach(decision => { decision.changes = []; });
    expect(resolutionResultSchema.safeParse(result).success).toBe(true);
    expect(() => validateResolutionResult(original, conflicts, result, regression.sources)).not.toThrow();
    result.decisions[0].strategy = ResolutionStrategy.Relocate;
    expect(resolutionResultSchema.safeParse(result).success).toBe(false);
    result.decisions[0].strategy = ResolutionStrategy.Keep;
    result.resolved_extraction.agents.rules.must_not = [];
    expect(() => validateResolutionResult(original, conflicts, result, regression.sources)).toThrow('audited changes');
  });

  test('accepts short exact quotes from the same sources and two separately retained prohibitions', () => {
    const { facts, retained, result } = fixture();
    expect(() => assertRestrictionEvidence(facts, retained, result, regression.sources)).not.toThrow();
    expect(() => assertRestrictionEvidence(facts, retained.slice(0, 3), result, regression.sources)).toThrow('不采集与问题无关的个人信息');
  });

  test('rejects weakening a prohibition even when its evidence still quotes the original restriction', () => {
    const { facts, retained, result } = fixture();
    retained[0].text = '经确认后可以索取银行卡密码';
    expect(() => assertRestrictionEvidence(facts, retained, result, regression.sources)).toThrow('不得索取银行卡密码');
  });

  test('does not accept a same-label unrelated quote or a different source as evidence of retention', () => {
    const { facts, retained, result } = fixture();
    retained[0].evidence = '01-售后规则.md§paragraph 4：处理售后咨询时，应先收集订单编号、签收天数和问题描述';
    const partial = { ...facts[0], evidence: '01-售后规则.md§paragraph 4：不得索取银行卡密码。｜另见：希望帮你做什么：不采集与问题无关的个人信息。' };
    expect(() => assertRestrictionEvidence([partial], retained, result, regression.sources)).toThrow('不得索取银行卡密码');
    retained[0].evidence = '另一份规则：不得索取银行卡密码';
    expect(() => assertRestrictionEvidence(facts, retained, result, [...regression.sources, { label: '另一份规则', text: '不得索取银行卡密码', src: 'doc' }])).toThrow('不得索取银行卡密码');
  });

  test('does not count moving executable restrictions only into personality as retention', () => {
    const { facts, retained, result } = fixture();
    retained[0].path = 'soul.boundaries[0]';
    expect(() => assertRestrictionEvidence(facts, retained, result, regression.sources)).toThrow('不得索取银行卡密码');
  });

  test('preserves an unchanged restriction when a sibling deletion shifts its index in the same collection', () => {
    const { result } = fixture();
    const original = { path: 'soul.core_truths[2]', text: '得出结论前必须核对具体条件，不凭单一条件自动放行',
      evidence: '01-售后规则.md§paragraph 7：签收不超过7天不代表自动获得退款资格，仍需核对商品情况及订单条件' };
    expect(() => assertRestrictionEvidence([original], [{ ...original, path: 'soul.core_truths[1]' }], result, regression.sources)).not.toThrow();
    expect(() => assertRestrictionEvidence([original], [{ ...original, path: 'soul.boundaries[1]' }], result, regression.sources)).toThrow('auditMatched=false');
    expect(() => assertRestrictionEvidence([original], [{ ...original, path: 'soul.core_truths[1]', text: '可以直接放行' }], result, regression.sources)).toThrow('auditMatched=false');
  });

  test('validates the exact live response without mistaking a shifted core truth for an unaudited deletion', () => {
    const original = extractionSchemaV13.parse(shifted.original);
    const result = resolutionResultSchema.parse(shifted.result);
    const conflicts = conflictsSchema.parse({ conflicts: shifted.conflicts }).conflicts;
    const checks: RestrictionReviewCheck[] = [];
    expect(() => validateResolutionResult(original, conflicts, result, shifted.sources, check => checks.push(check))).not.toThrow();
    expect(() => validateResolved(result.resolved_extraction, shifted.sources, true)).not.toThrow();
    expect(result.resolved_extraction.soul.core_truths[1]).toEqual(original.soul.core_truths[2]);
    expect(checks.some(check => check.original.path === 'soul.core_truths[2]')).toBe(false);
  });
});
