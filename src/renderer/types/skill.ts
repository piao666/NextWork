// Skill type definition
export interface Skill {
  id: string;
  skillKey: string;
  name: string;
  description: string;
  enabled: boolean;       // Whether visible in popover
  isOfficial: boolean;    // "官方" badge
  isBuiltIn: boolean;     // Bundled with app, cannot be deleted
  updatedAt: number;      // Timestamp
  prompt: string;         // SKILL.md body for management; do not inline into Cowork prompts
  skillPath: string;      // Absolute path to SKILL.md
  version?: string;       // Skill version from SKILL.md frontmatter
  nameZh?: string;        // SKILL.md frontmatter nameZh（skill-creator 生成时产出），中文界面直接做副标题
  descriptionZh?: string; // SKILL.md frontmatter descriptionZh（中文描述），中文界面直接展示
}

export type LocalizedText = { en: string; zh: string };

export interface MarketTag {
  id: string;
  en: string;
  zh: string;
}

export interface LocalSkillInfo {
  id: string;
  name: string;
  nameZh?: string;
  description: string | LocalizedText;
  version: string;
}

export interface MarketplaceSkill {
  id: string;
  name: string;
  nameZh?: string;
  /** 服务端 skill-store 下发的双语展示名（en/zh）；加载时映射进 name / nameZh */
  displayName?: { en?: string; zh?: string };
  description: string | LocalizedText;
  tags?: string[];
  url: string;              // Download URL (.zip)
  version: string;
  source: {
    from: string;           // e.g. "Github"
    url: string;            // Source repo URL
    author?: string;        // Author name
  };
}
