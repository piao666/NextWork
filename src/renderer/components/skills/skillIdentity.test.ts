import { describe, expect, test } from 'vitest';

import type { MarketplaceSkill, Skill } from '../../types/skill';
import { matchesInstalledMarketplaceSkill } from './skillIdentity';

const installedSkill = (overrides: Partial<Skill> = {}): Skill => ({
  id: '88',
  skillKey: '88',
  name: '88企业调研',
  nameZh: '企业调研',
  description: '',
  enabled: true,
  isOfficial: false,
  isBuiltIn: false,
  updatedAt: 0,
  prompt: '',
  skillPath: '',
  ...overrides,
});

const marketplaceSkill = (overrides: Partial<MarketplaceSkill> = {}): MarketplaceSkill => ({
  id: '88char-search',
  name: '88企业调研',
  nameZh: '企业调研',
  description: '',
  url: 'https://example.com/88char-search.zip',
  version: '1.0.0',
  source: { from: 'Github', url: 'https://example.com/repo' },
  ...overrides,
});

describe('matchesInstalledMarketplaceSkill', () => {
  test('matches marketplace id 88char-search to installed directory/key 88', () => {
    expect(matchesInstalledMarketplaceSkill(
      marketplaceSkill({ name: 'Enterprise Research', nameZh: undefined }),
      installedSkill(),
    )).toBe(true);
  });

  test('matches exact raw and localized names across marketplace and installed metadata', () => {
    expect(matchesInstalledMarketplaceSkill(
      marketplaceSkill({ id: 'market-88', name: ' 88企业调研 ', nameZh: undefined }),
      installedSkill(),
    )).toBe(true);
    expect(matchesInstalledMarketplaceSkill(
      marketplaceSkill({ id: 'market-88', name: 'Enterprise Research', nameZh: '企业调研' }),
      installedSkill({ id: 'local-88', skillKey: 'local-88', name: 'Research', nameZh: ' 企业调研 ' }),
    )).toBe(true);
  });

  test('preserves canonical marketplace id aliases', () => {
    expect(matchesInstalledMarketplaceSkill(
      marketplaceSkill({ id: 'REMOTION', name: 'Unrelated', nameZh: undefined }),
      installedSkill({ id: 'remotion-best-practices', skillKey: 'remotion-best-practices', name: 'Other', nameZh: undefined }),
    )).toBe(true);
  });

  test('does not match partial or unrelated identities', () => {
    expect(matchesInstalledMarketplaceSkill(
      marketplaceSkill({ id: '880', name: '88企业调研增强版', nameZh: '高级企业调研' }),
      installedSkill(),
    )).toBe(false);
    expect(matchesInstalledMarketplaceSkill(
      marketplaceSkill({ id: 'other', name: 'Other', nameZh: '其他' }),
      installedSkill(),
    )).toBe(false);
  });
});
