import { describe, expect, test } from 'vitest';

import type { Skill } from '../types/skill';
import {
  buildCoworkCapabilitySelection,
  resolveCoworkRuntimeSkillFilter,
  shouldAllowAutomaticSkillRouting,
} from './coworkCapabilitySelection';

const makeSkill = (id: string, enabled = true): Skill => ({
  id,
  name: id,
  description: id,
  enabled,
  isOfficial: false,
  isBuiltIn: false,
  updatedAt: 1,
  prompt: '',
  skillPath: `/skills/${id}/SKILL.md`,
});

describe('buildCoworkCapabilitySelection', () => {
  test('keeps routable direct skills in both direct and runtime selections', () => {
    const result = buildCoworkCapabilitySelection(
      ['skill-a', 'skill-disabled', 'skill-a'],
      [],
      [makeSkill('skill-a'), makeSkill('skill-disabled', false)],
      {},
      [],
    );

    expect(result.directSkillIds).toEqual(['skill-a']);
    expect(result.runtimeSkillIds).toEqual(['skill-a']);
  });
});

describe('resolveCoworkRuntimeSkillFilter', () => {
  test('disables the default skill catalog for an unselected main-agent turn', () => {
    expect(resolveCoworkRuntimeSkillFilter('main', [], false)).toEqual([]);
  });

  test('keeps explicit runtime skills for the current turn', () => {
    expect(resolveCoworkRuntimeSkillFilter('main', ['docx'], false)).toEqual(['docx']);
  });

  test('disables execution skills in plan mode', () => {
    expect(resolveCoworkRuntimeSkillFilter('writer', [], true)).toEqual([]);
    expect(resolveCoworkRuntimeSkillFilter('writer', ['docx'], true)).toEqual([]);
  });

  test('falls back to a non-main agent configured skills when this turn has no override', () => {
    expect(resolveCoworkRuntimeSkillFilter('writer', [], false)).toBeUndefined();
  });
});

describe('shouldAllowAutomaticSkillRouting', () => {
  test('allows discovery only for an unselected main-agent execution turn', () => {
    expect(shouldAllowAutomaticSkillRouting('main', [], [], false)).toBe(true);
    expect(shouldAllowAutomaticSkillRouting('main', ['docx'], [], false)).toBe(false);
    expect(shouldAllowAutomaticSkillRouting('main', [], ['office-kit'], false)).toBe(false);
    expect(shouldAllowAutomaticSkillRouting('main', [], [], true)).toBe(false);
    expect(shouldAllowAutomaticSkillRouting('writer', [], [], false)).toBe(false);
  });
});
