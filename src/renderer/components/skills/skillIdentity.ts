import { normalizePersistedSkillKey } from '../../store/slices/skillSlice';
import type { MarketplaceSkill, Skill } from '../../types/skill';

const canonicalizeSkillIdentity = (value?: string): string => (
  value ? normalizePersistedSkillKey(value.trim().replace(/\s+/g, ' ').toLowerCase()) : ''
);

/** Match exact canonical identifiers or names without fuzzy/substring matching. */
export function matchesInstalledMarketplaceSkill(
  marketplaceSkill: MarketplaceSkill,
  installedSkill: Skill,
): boolean {
  const installedIdentities = [
    installedSkill.skillKey,
    installedSkill.id,
    installedSkill.name,
    installedSkill.nameZh,
  ].map(canonicalizeSkillIdentity).filter(Boolean);

  return [
    marketplaceSkill.id,
    marketplaceSkill.name,
    marketplaceSkill.nameZh,
    marketplaceSkill.displayName?.en,
    marketplaceSkill.displayName?.zh,
  ].map(canonicalizeSkillIdentity).some(identity => (
    identity !== '' && installedIdentities.includes(identity)
  ));
}
