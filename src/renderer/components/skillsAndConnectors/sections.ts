/**
 * Top-level sections of the merged Skills / Connectors / Kits page.
 *
 * Skills, MCP servers ("connectors") and expert kits ("kits") share one
 * sidebar entry; the page anchors on Skills and switches sections without
 * leaving the view. The three managers underneath stay independent — this is
 * navigation state only.
 */
export const SkillsConnectorsSection = {
  Skills: 'skills',
  Connectors: 'connectors',
  Kits: 'kits',
} as const;
export type SkillsConnectorsSection = typeof SkillsConnectorsSection[keyof typeof SkillsConnectorsSection];

/** Skills first: it is the default anchor when the sidebar entry is opened. */
export const SKILLS_CONNECTORS_SECTION_ORDER: readonly SkillsConnectorsSection[] = [
  SkillsConnectorsSection.Skills,
  SkillsConnectorsSection.Connectors,
  SkillsConnectorsSection.Kits,
];

export const SKILLS_CONNECTORS_SECTION_LABEL_KEYS: Record<SkillsConnectorsSection, string> = {
  [SkillsConnectorsSection.Skills]: 'skills',
  [SkillsConnectorsSection.Connectors]: 'connectors',
  [SkillsConnectorsSection.Kits]: 'kits',
};
