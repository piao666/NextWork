import { describe, expect, test } from 'vitest';

import { ConflictKind, DecisionOp, decisionsSchema, type ExtractionConflict } from '../../../shared/agentDistillation/v13';
import { conflictScopes, normalizeDecisionOperationFields, validateAutomaticScopes } from './decisionContract';

const conflicts: ExtractionConflict[] = [
  { type: ConflictKind.Misplaced, detail: '岗位规则归属', in: ['soul.boundaries[1]'], resolution_hint: '' },
  { type: ConflictKind.Misplaced, detail: '另一条规则', in: ['soul.boundaries[10]'], resolution_hint: '' },
];

describe('automatic decision contract', () => {
  test('normalizes only an unambiguous known action alias without altering nested facts', () => {
    const nested = { action: '保留业务原文' };
    const raw = { decisions: [{ conflict: 0, action: DecisionOp.Move, path: 'soul.boundaries[1]', to: 'agents.rules.must_not', value: nested }] };
    const normalized = normalizeDecisionOperationFields(raw);
    expect(normalized.aliases).toEqual([0]);
    expect(decisionsSchema.parse(normalized.value).decisions[0]).toMatchObject({ op: DecisionOp.Move, value: nested });
    expect(raw.decisions[0]).not.toHaveProperty('op');
    for (const decision of [{ action: 'do something' }, { action: DecisionOp.Move, op: DecisionOp.Delete }]) {
      const rejected = normalizeDecisionOperationFields({ decisions: [decision] });
      expect(rejected.aliases).toEqual([]);
      expect(decisionsSchema.safeParse(rejected.value).success).toBe(false);
    }
  });

  test('provides zero-based scopes and allows a move destination outside the source', () => {
    expect(conflictScopes(conflicts)).toEqual([{ conflict: 0, sourcePaths: ['soul.boundaries[1]'] }, { conflict: 1, sourcePaths: ['soul.boundaries[10]'] }]);
    expect(() => validateAutomaticScopes([{ conflict: 0, op: DecisionOp.Move, path: 'soul.boundaries[1]', to: 'agents.rules.must_not' }], conflicts)).not.toThrow();
    expect(() => validateAutomaticScopes([{ conflict: 0, op: DecisionOp.Set, path: 'soul.boundaries[1].value', value: '原文' }], conflicts)).not.toThrow();
  });

  test('rejects parent writes, swapped source and destination, and accidental matching of indices 1 and 10', () => {
    for (const path of ['soul.boundaries', 'soul', 'soul.boundaries[10]', 'agents.rules.must_not']) {
      expect(() => validateAutomaticScopes([{ conflict: 0, op: DecisionOp.Move, path, to: 'soul.boundaries[1]' }], conflicts)).toThrow(/decisions\[0\].*conflict=0.*sourcePaths=/);
    }
    expect(() => validateAutomaticScopes([{ conflict: 2, op: DecisionOp.Keep }], conflicts)).toThrow('0..1');
    expect(()=> validateAutomaticScopes([{ conflict: 0, op: DecisionOp.Delete, path: 'soul.boundaries[10]' }], conflicts)).toThrow('Other matching conflict indices=[1]');
  });
});
