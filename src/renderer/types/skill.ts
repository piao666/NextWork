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
  /**
   * 市场来源绑定（主进程 `skills_state` 里持久化，装/升一次市场技能才会写）。
   * 落地 key 由**包内 SKILL.md 的 frontmatter name** 决定，市场 id 是后端另一套命名，
   * 两者正常同名、偶尔完全不同（2026-10-28 的 openpods：包内 `YoudaoOpenPods`
   * vs 市场 `openpods-personal-api`）。有了这一项，匹配不再靠名字猜。
   */
  marketplaceId?: string;
  /** 市场来源绑定：当初用的下载地址（含唯一时间戳前缀），身份匹配最可靠的一路。 */
  sourceUrl?: string;
  /** 11-12 技能静态加密：true = 磁盘 SKILL.md 为 OCENC1 密文（prompt 恒为占位文案）。 */
  encrypted?: boolean;
  /** 解密失败原因（本机缺钥/AAD 失配）——锁定态提示用；正常解密时无此字段。 */
  lockedReason?: string;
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
  /** 11-12 技能加密分发: true = 包内 SKILL.md 为 OCENC1 密文(服务端 §3 契约,
   *  仅 true 时输出;明文技能无此字段)。 */
  encrypted?: boolean;
  /** 密文头自声明的 kid(仅加密技能输出)。 */
  keyId?: string;
  /** 安装目录名(AAD 三方契约权威源;缺省 = 按 name 落位,现状行为)。 */
  installDir?: string;
}
