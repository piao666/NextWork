import { describe, expect, test } from 'vitest';

import { buildCoworkSkillPlacementSegments } from './skillPlacement';

describe('buildCoworkSkillPlacementSegments', () => {
  test('keeps skills before, within, and after the message text', () => {
    expect(buildCoworkSkillPlacementSegments('hello', [
      { skillId: 'first', offset: 0 },
      { skillId: 'middle', offset: 2 },
      { skillId: 'last', offset: 5 },
    ])).toEqual([
      { kind: 'skill', skillId: 'first' },
      { kind: 'text', text: 'he' },
      { kind: 'skill', skillId: 'middle' },
      { kind: 'text', text: 'llo' },
      { kind: 'skill', skillId: 'last' },
    ]);
  });

  test('clamps invalid offsets and preserves skill order at the same offset', () => {
    expect(buildCoworkSkillPlacementSegments('x', [
      { skillId: 'end-a', offset: 99 },
      { skillId: 'start', offset: -1 },
      { skillId: 'end-b', offset: 1 },
    ])).toEqual([
      { kind: 'skill', skillId: 'start' },
      { kind: 'text', text: 'x' },
      { kind: 'skill', skillId: 'end-a' },
      { kind: 'skill', skillId: 'end-b' },
    ]);
  });
});
