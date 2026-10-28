import { describe, expect, test } from 'vitest';

import type { MarketplaceSkill, Skill } from '../../types/skill';
import {
  isConfidentMarketplaceMatch,
  matchInstalledMarketplaceSkill,
  matchesInstalledMarketplaceSkill,
} from './skillIdentity';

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

/**
 * 2026-10-28 openpods 现场：市场 id 是 `openpods-personal-api`，但包内 SKILL.md 写的
 * 是 `name: YoudaoOpenPods` → 落地 key 变成 `youdaoopenpods`。文本零交集，只有
 * 安装时记下的来源绑定能把两边对上。
 */
describe('marketplace origin binding', () => {
  const openpodsInstalled = (overrides: Partial<Skill> = {}): Skill => installedSkill({
    id: 'youdaoopenpods',
    skillKey: 'youdaoopenpods',
    name: 'YoudaoOpenPods',
    nameZh: undefined,
    ...overrides,
  });
  const openpodsMarketplace = (overrides: Partial<MarketplaceSkill> = {}): MarketplaceSkill => marketplaceSkill({
    id: 'openpods-personal-api',
    name: 'openpods-personal-api',
    nameZh: 'openpods个人API',
    url: 'https://example.com/1791964084163openpods-personal-api.zip',
    version: '1.2.5',
    ...overrides,
  });

  test('identity match fails without a binding — names have nothing in common', () => {
    const marketplace = openpodsMarketplace({ nameZh: undefined });
    expect(matchesInstalledMarketplaceSkill(marketplace, openpodsInstalled())).toBe(false);
  });

  test('marketplaceId binding matches and counts as confident', () => {
    const installed = openpodsInstalled({ marketplaceId: 'openpods-personal-api' });
    const marketplace = openpodsMarketplace();

    expect(matchInstalledMarketplaceSkill(marketplace, installed)).toEqual({ matched: true, by: 'bound' });
    expect(isConfidentMarketplaceMatch(marketplace, installed)).toBe(true);
  });

  test('sourceUrl binding matches even when marketplaceId is missing', () => {
    const installed = openpodsInstalled({ sourceUrl: 'https://example.com/1791964084163openpods-personal-api.zip' });

    expect(matchInstalledMarketplaceSkill(openpodsMarketplace(), installed)).toEqual({ matched: true, by: 'bound' });
    expect(isConfidentMarketplaceMatch(openpodsMarketplace(), installed)).toBe(true);
  });

  test('empty bindings never match each other', () => {
    // 两边都缺绑定、下载地址也是空的 —— 不能因为「都是 undefined」就判成相等。
    const marketplace = openpodsMarketplace({ url: undefined as unknown as string });
    const installed = openpodsInstalled({ sourceUrl: undefined, marketplaceId: undefined });

    expect(matchesInstalledMarketplaceSkill(marketplace, installed)).toBe(false);
    expect(isConfidentMarketplaceMatch(marketplace, installed)).toBe(false);
  });

  test('display-name-only match still reports matched but is not confident', () => {
    // 展示名撞上（nameZh 相同）只够「认出是同一个」，不够据以提示更新 ——
    // 这正是用户要求的「判不准就别提示更新」。
    const installed = installedSkill({ nameZh: 'openpods个人API' });
    const marketplace = openpodsMarketplace();

    expect(matchInstalledMarketplaceSkill(marketplace, installed)).toEqual({ matched: true, by: 'name' });
    expect(isConfidentMarketplaceMatch(marketplace, installed)).toBe(false);
  });

  test('id equality counts as confident even without a binding', () => {
    const installed = installedSkill({ id: 'openpods-personal-api', skillKey: 'openpods-personal-api' });

    expect(matchInstalledMarketplaceSkill(openpodsMarketplace(), installed)).toEqual({ matched: true, by: 'identity' });
    expect(isConfidentMarketplaceMatch(openpodsMarketplace(), installed)).toBe(true);
  });
});
