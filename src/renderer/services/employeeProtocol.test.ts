import { describe, expect, test } from 'vitest';

import { findMissingInstalledSkillIds } from './employeeProtocol';

describe('findMissingInstalledSkillIds', () => {
  test('treats legacy marketplace ids as installed canonical skill keys', () => {
    expect(findMissingInstalledSkillIds(
      ['88char-search', 'remotion', 'technology-news-search', 'new-skill'],
      ['88', 'remotion-best-practices', 'technology-search'],
    )).toEqual(['new-skill']);
  });
});
