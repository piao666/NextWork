import { normalizePersistedSkillKey } from '../../store/slices/skillSlice';
import type { MarketplaceSkill, Skill } from '../../types/skill';

const canonicalizeSkillIdentity = (value?: string): string => (
  value ? normalizePersistedSkillKey(value.trim().replace(/\s+/g, ' ').toLowerCase()) : ''
);

/**
 * Match a marketplace entry to an installed skill.
 *
 * 三条路，按可靠性从高到低：
 *
 * 1. **市场来源绑定（`marketplaceId`）** —— 安装/升级时主进程把市场条目 id 记进了
 *    `skills_state`，匹配时直接全等比较。这条是本函数唯一的**确定性**依据。
 * 2. **下载地址（`sourceUrl`）** —— 市场包的 url 带唯一时间戳前缀，正常不会与别的
 *    条目撞车，作为绑定的第二路佐证。
 * 3. **名字/id 文本比对** —— 历史技能（绑定时还没这个字段）只能靠这条。
 *
 * 为什么必须加前两条：落地 key 由**包内 SKILL.md 的 frontmatter `name`** 决定，
 * 市场 `id` 是后端数据库里的另一套命名。二者通常同名，但 2026-10-28 的
 * `openpods-personal-api` 包内写的是 `name: YoudaoOpenPods` → 落地 `youdaoopenpods`
 * → 与市场 id/name/nameZh 零交集 → 卡片明明装着却显示「安装」，点下去才弹
 * 「该技能已安装，无需重复安装」。文本比对永远补不上这一类，只有绑定能补。
 *
 * 注意这里**仍然不做模糊/子串匹配**：宁可认不出（UI 显示「安装」，点一次会命中
 * 主进程的 already-installed 兜底），也不要认错 —— 认错会把 A 技能的版本号套到 B 上。
 */
export type InstalledSkillMatch = {
  matched: boolean;
  /**
   * 命中的是哪一档，可靠性从高到低：
   * - `bound`：来源绑定（`marketplaceId` / `sourceUrl`）命中，确定性依据；
   * - `identity`：市场 `id` 或 `name` canonicalize 后等于落地 key —— 落地 key 本来就
   *   来自包内 SKILL.md 的 name，等于市场 name/id 说明确实是同一个包；
   * - `name`：只靠 `nameZh` / `displayName` 这类展示名撞上，**不可靠** ——
   *   不同技能完全可以共用一个中文展示名。
   */
  by: 'bound' | 'identity' | 'name' | null;
};

/** 把「市场条目 ↔ 已装技能」的匹配连同可靠性档位一起返回。 */
export function matchInstalledMarketplaceSkill(
  marketplaceSkill: MarketplaceSkill,
  installedSkill: Skill,
): InstalledSkillMatch {
  // 1 + 2：来源绑定。只在两边都非空时比较，避免「都为空」被判成相等。
  const boundMarketplaceId = canonicalizeSkillIdentity(installedSkill.marketplaceId);
  if (boundMarketplaceId && boundMarketplaceId === canonicalizeSkillIdentity(marketplaceSkill.id)) {
    return { matched: true, by: 'bound' };
  }
  const boundSourceUrl = installedSkill.sourceUrl?.trim();
  const marketplaceUrl = typeof marketplaceSkill.url === 'string' ? marketplaceSkill.url.trim() : '';
  if (boundSourceUrl && marketplaceUrl && boundSourceUrl === marketplaceUrl) {
    return { matched: true, by: 'bound' };
  }

  // 3：落地 key 这一档 —— 市场 id / name 与已装的 skillKey / id / name 全等。
  // 注意 `installedSkill.name` 必须留在这一档而不是下面那一档：它就是包内 SKILL.md
  // 的 frontmatter name，落地 key 本来就是从它算出来的，市场 `name` 也来自同一个
  // SKILL.md —— 两边全等说明是同名包的强证据（88char-search 这条历史用例就靠它）。
  // 真正的「展示名」只有 nameZh / displayName，那一档才算不可靠。
  const installedKeys = [
    installedSkill.skillKey,
    installedSkill.id,
    installedSkill.name,
  ].map(canonicalizeSkillIdentity).filter(Boolean);
  const marketplaceKeys = [
    marketplaceSkill.id,
    marketplaceSkill.name,
  ].map(canonicalizeSkillIdentity).filter(Boolean);
  if (marketplaceKeys.some(key => installedKeys.includes(key))) {
    return { matched: true, by: 'identity' };
  }

  // 4：只剩展示名可比（中文名 / 双语展示名），可靠性最低。
  const installedNames = [
    installedSkill.nameZh,
  ].map(canonicalizeSkillIdentity).filter(Boolean);
  const marketplaceNames = [
    marketplaceSkill.nameZh,
    marketplaceSkill.displayName?.en,
    marketplaceSkill.displayName?.zh,
  ].map(canonicalizeSkillIdentity).filter(Boolean);
  if (marketplaceNames.some(name => installedNames.includes(name))) {
    return { matched: true, by: 'name' };
  }

  return { matched: false, by: null };
}

/**
 * 匹配结果是否足以**据以提示更新**。
 *
 * 这是 2026-10-28 用户明确要求的「收紧更新判定」落点：身份对不上（只靠展示名撞上）
 * 时，即使市场版本号更高也不提示 —— 「宁可少提示一次，也不要提示一个装了也没用的更新」。
 * 展示名撞车的代价只是漏一次更新提示（下次市场数据对齐后仍会提示）；
 * 认错的代价是把别的技能的版本号套到这条上，用户点下去还可能覆盖掉不相干的技能。
 */
export function isConfidentMarketplaceMatch(
  marketplaceSkill: MarketplaceSkill,
  installedSkill: Skill,
): boolean {
  const { by } = matchInstalledMarketplaceSkill(marketplaceSkill, installedSkill);
  return by === 'bound' || by === 'identity';
}

export function matchesInstalledMarketplaceSkill(
  marketplaceSkill: MarketplaceSkill,
  installedSkill: Skill,
): boolean {
  return matchInstalledMarketplaceSkill(marketplaceSkill, installedSkill).matched;
}
