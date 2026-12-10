/**
 * TODO(cxy): 技能市场改造——删除社区 youdao 市场代码，接自己后端。
 *
 * 要删的：
 *   - fetchMarketplaceSkills() / loadMarketplaceSkills() (L~660-733)
 *   - marketplaceCache / marketplaceFetchPromise / marketplaceSkillDescriptions 字段
 *   - getMarketplaceNameZh() 中对 marketplaceCache 的依赖
 *   - handlers.ts  skills:fetchMarketplace handler
 *   - preload.ts   skills.fetchMarketplace bridge
 *   - electron.d.ts skills.fetchMarketplace 类型
 *   - endpoints.ts getSkillStoreUrl
 *
 * 后端接口文档（给他看）：
 *   返回 { data: { marketplace: MarketplaceSkill[], marketTags: MarketTag[] } }
 *   MarketplaceSkill: { id, name, nameZh?, description, tags?, url, version, source: { from, url, author? } }
 *   MarketTag: { id, en, zh }
 */
import { replaceOpenClawBrandText } from '@shared/branding/openClawBrandText';

import { LocalizedText, MarketplaceSkill, MarketTag, Skill } from '../types/skill';
import { authService } from './auth';

/**
 * 11-12 技能加密分发:从市场技能记录构造装机元数据(installDir 是 AAD 三方契约
 * 输入)。明文技能(无 encrypted 字段)返回 undefined → 走既有明文分支零变化。
 */
export const buildMarketEncryptedMeta = (
  skill: Pick<MarketplaceSkill, 'encrypted' | 'keyId' | 'installDir'>,
): { encrypted: boolean; keyId?: string; installDir?: string } | undefined => {
  if (skill.encrypted !== true) return undefined;
  return {
    encrypted: true,
    ...(skill.keyId ? { keyId: skill.keyId } : {}),
    ...(skill.installDir ? { installDir: skill.installDir } : {}),
  };
};
import { getGeneralTranslateUrl, getSkillDictTranslateUrl } from './endpoints';
import { i18nService } from './i18n';
const FORBIDDEN_USER_FACING_BRAND_RE = /lobster(?:[\s-]*ai)?/ig;

/** 应保持大写的缩写：prettify 时不得变成 "Hr" / "Ai"。 */
const SKILL_NAME_ACRONYMS = new Set([
  'ai', 'api', 'cli', 'csv', 'hr', 'html', 'im', 'json',
  'pdf', 'ppt', 'qq', 'seo', 'sql', 'ui', 'url',
]);

/**
 * 兜底色：把 id 式技能名美化成可读英文标题（上游 prettifySkillName 同款），
 * 词典翻不出的技能不至于露 "companion-bot" 这种原始 slug。
 * `canvas-design` → `Canvas Design`、`hr-recruitment` → `HR Recruitment`、
 * 已含空格/非 ASCII 的名字原样返回。
 */
export function prettifySkillName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  const hasNonAscii = Array.from(trimmed).some(char => char.charCodeAt(0) > 127);
  if (hasNonAscii || /\s/.test(trimmed)) return trimmed;
  return trimmed
    .split(/[-_.]+/)
    .filter(Boolean)
    .map(part => (
      SKILL_NAME_ACRONYMS.has(part.toLowerCase())
        ? part.toUpperCase()
        : part.charAt(0).toUpperCase() + part.slice(1)
    ))
    .join(' ');
}

export function sanitizeUserFacingSkillText(text: string): string {
  if (!text) return '';
  // 技能名/描述/来源里带 openclaw 的不少（同步自引擎的技能、目录名兜底），先统一成产品名，
  // 再走下面的 lobster 剔除与空白归一 —— 否则这些字样会原样出现在技能列表和同步弹窗里。
  const result = replaceOpenClawBrandText(text)
    .replace(FORBIDDEN_USER_FACING_BRAND_RE, '')
    .replace(/[\s_-]{2,}/g, ' ')
    .replace(/^[\s_-]+|[\s_-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
  return result;
}

/**
 * 服务端对「无来源地址」会用占位值下发（内置技能常见 url="0"），
 * 这些值虽然 truthy，但对用户没有可点击地址。统一视为空，避免
 * 弹窗展现出 "0"、点击 openExternal("0") 之类的脏展示。
 */
export function isUsableSourceUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const t = url.trim();
  if (!t) return false;
  if (t === '0' || t === '-') return false;
  if (t.toLowerCase() === 'null' || t.toLowerCase() === 'undefined' || t.toLowerCase() === 'none') return false;
  return true;
}

export function resolveLocalizedText(text: string | LocalizedText): string {
  if (!text) return '';
  if (typeof text === 'string') return text;
  const lang = i18nService.getLanguage();
  return text[lang] || text.en || '';
}

/**
 * 是否「真正含中文」的本地化描述：要求 zh 字段开头 40 字符内出现中文字符。
 * 服务端偶发把未翻译的英文原文塞进 zh 字段（或同 id 下发两版、先英文后中文），
 * 市场去重时用它优先保留真正的中文版，避免展示成 "zh 字段的英文"。
 */
export function hasRealChineseLocalizedText(desc: unknown): boolean {
  if (typeof desc !== 'object' || desc == null) return false;
  const zh = (desc as LocalizedText).zh;
  return typeof zh === 'string' && CJK_CHARS_RE.test(zh.slice(0, 40));
}

// ===== 隐藏 C 端相关技能 =====
// 需求：这些 C 端技能（有道云笔记、有道宝库、有道云笔记-LLM维基、
// 有道云笔记-OKF维基、淘宝原生、美团优惠券龙虾AI）不在技能中心、
// 数字员工配置技能、技能弹层中展示，并按 id + 名称（中/英文）匹配，
// 保证所有展示场景一致隐藏。
const HIDDEN_C_SKILL_IDS = new Set([
  'youdaonote',
  'youdaonote-llm-wiki',
  'youdaonote-okf-wiki',
  // 2026-11-24 用户机现场：市场 id openpods-personal-api 的卡片在市场正常展示，
  // 但包内 frontmatter name: YoudaoOpenPods → 落地 key youdaoopenpods 被「youdao」
  // 关键词在已安装列表隐藏；用户点「安装」判重命中 already-installed 弹「已安装」，
  // 已安装列表里却看不到 —— 两边口径不一致。拍板：市场卡片一并隐藏，id + openpods
  // 名字关键词双路匹配（市场条目 name 就叫 openpods，描述里的「有道」不参与判定）。
  'openpods-personal-api',
  // 2026-11-26 office-base 是 OOXML 共享底座（validate/normalize/content_assert/s3），
  // 必须物化到 userData 供上层技能按 $SKILLS_ROOT 引用，但不是用户技能：
  // skills.config.json 里 enabled:true 只为保证物化（enabled:false 会被物化 allowlist
  // 跳过），UI 各展示面（技能中心/弹层/数字员工配置/进化工坊）在此统一隐藏。
  // 模型可见面另由 mediaSkillVisibility.ts 的 INTERNAL_BASE_SKILL_IDS 收口。
  'office-base',
]);
const HIDDEN_C_SKILL_NAME_KEYWORDS = [
  // youdao 全系列：中英文名、拼音、id 里带 youdao 的都算（如 Youdao Note、有道词典、友道）
  '有道',
  '友道',
  'youdao',
  '有道云笔记',
  '有道宝库',
  '云笔记',
  '宝库',
  '淘宝',
  'taobao',
  '美团',
  'meituan',
  '优惠券',
  '龙虾',
  // 有道 OpenPods 市场技能（id 见上），英文名 openpods；与已安装列表的 youdao
  // 关键词口径对齐，避免「市场看得见、已安装看不见」的分裂展示。
  'openpods',
];
function normalizeSkillNameKey(text: string): string {
  return (text || '').toLowerCase().replace(/[\s_\-./（）()]/g, '');
}

/**
 * 把技能名拆成单词 token（连接符/下划线/点/空白分隔，只留 ≥2 位字母数字）。
 * 后端 dict-translate 只收单词：整串复合名（web-search）查不到，
 * 需按词逐个查再拼接（后端要求"一个单词一个单词地搜索"）。
 */
function tokenizeSkillNameWords(name: string): string[] {
  return (name || '').toLowerCase().split(/[-_.()/ ]+/).filter(token => /^[a-z0-9]{2,}$/.test(token));
}

/** 拆分技能名并保留原文标点分隔符：返回 [段, 分隔符?, 段, ...]（段=字母数字词，分隔符原样保留用于拼接）。 */
function splitSkillNameSegments(name: string): string[] {
  return (name || '').split(/([-_.()/ ]+)/).filter(Boolean);
}

// ===== 技能名中文化 =====
// 需求：中文界面下「所有技能都要出中文副标题」。翻译已服务端化（市场下发 nameZh、
// 已安装技能调 dict-translate 查表），查询 miss 或断网时直接 prettify 成可读英文标题兜底。

// 单个来源文本（from / author）含 youdao（如 netease-youdao、youdaonote 等）时，
// 不展示该块来源信息；技能本身与其余来源（如 github）照常保留展示。
export function hasYoudaoSkillText(text?: string): boolean {
  return normalizeSkillNameKey(text || '').includes('youdao');
}

// main 进程 api:fetch 未启用在线翻译，超时常量已随在线链路一并移除。
const CJK_CHARS_RE = /[一-龥]/;
const LATIN_LETTER_RE = /[A-Za-zÀ-ɏ]/;

/** 文本是否含中文字符（含中文的标题不再翻译）。 */
export function containsChinese(text: string): boolean {
  return CJK_CHARS_RE.test(text || '');
}

/** 文本是否含拉丁字母——产品规则：标题只要含字母，底下就要翻译。 */
export function containsLatinLetter(text: string): boolean {
  return LATIN_LETTER_RE.test(text || '');
}

// ===== Tailwind/HTML 类名垃圾名检测 =====
// 市场/下发数据偶发把 CSS 类整串塞进 name 或 displayName（如
// "text-sm font-medium text-foreground truncate"）。它不是可翻译的自然语言，
// 识别出来后不翻译、不轰炸翻译接口、不产出脏副标题。特征：
// ≥2 个纯小写-数字-中划线 token，且过半命中常见类名前缀。
const TAILWIND_TOKEN_RE = /^[a-z0-9-]+$/;
const TAILWIND_HINT_RE = /^(?:text|font|bg|color|w|h|p|m|px|py|mx|my|gap|rounded|border|shadow|flex|grid|items|justify|leading|tracking|overflow|truncate|transition|duration|cursor|select|opacity|z|inset|divide|space|line-clamp|aspect|rotate|scale|translate)-/;
export function isClassNameLike(text: string): boolean {
  if (!text || containsChinese(text)) return false;
  const tokens = text.trim().split(/\s+/);
  if (tokens.length < 2) return false;
  if (!tokens.every(t => TAILWIND_TOKEN_RE.test(t))) return false;
  const hinted = tokens.filter(t => TAILWIND_HINT_RE.test(t)).length;
  return hinted >= Math.max(2, Math.ceil(tokens.length / 2));
}

// 描述词级翻译已随本地离线词典一并移除（翻译服务端化，前端不再兜底）。
// 若后续需要本地兜底描述，还原 translateSkillDescriptionZh（原逻辑基于本地离线词典词级拆分，命中须回补词典数据源）。

/** 把服务端 skill-store 下发的 displayName.{en,zh} 映射进 name / nameZh。 */
export function normalizeMarketplaceSkillLocalization(item: MarketplaceSkill): MarketplaceSkill {
  const dn = item.displayName;
  if (!dn) return item;
  const en = typeof dn.en === 'string' ? dn.en.trim() : '';
  const zh = typeof dn.zh === 'string' ? dn.zh.trim() : '';
  return {
    ...item,
    name: en || item.name,
    nameZh: zh || item.nameZh,
  };
}

export function isHiddenCSkill(id: string, name: string, nameZh?: string): boolean {
  if (id && HIDDEN_C_SKILL_IDS.has(id)) return true;
  // 中英文名都参与匹配：服务端市场技能经 normalizeMarketplaceSkillLocalization 后
  // 中文在 nameZh、英文在 name，漏掉任何一个都会躲过过滤。
  const key = `${normalizeSkillNameKey(name)} ${normalizeSkillNameKey(nameZh || '')}`;
  return HIDDEN_C_SKILL_NAME_KEYWORDS.some(kw => key.includes(normalizeSkillNameKey(kw)));
}

/**
 * 市场条目是否属于有道——来源信息或下载地址里任一处包含 youdao 即算。
 *
 * 【2026-12-08 用户口径】「只要是 youdao 安装、搜索，都要做过滤」，判定范围是
 * 「只要包含 youdao」。参与判定的字段：
 *   - 下载地址 `url`（安装包从哪里下载，是「是不是 youdao 下载的」最直接的依据）
 *   - `source.from` / `source.url` / `source.author`（来源名、仓库地址、作者）
 * 以上任一字段包含 youdao（不分大小写）即过滤。技能名和描述不参与：那是技能内容，
 * 只在正文里提到有道的无关技能不应被误伤。
 *
 * 这是市场条目专用的判定，与 isHiddenCSkill（按 id / 展示名）互补：
 * 有道来源的技能 id 和名字可以是任意值（如 openpods-personal-api），靠名字拦不住。
 */
// source 在类型上是必填，但服务端数据可能缺失（2026-12-08 现场：scheduled-task 卡片的
// 来源区域空白），所以这里按「可能没有」处理。url 同样按可选处理，缺失时只看来源信息。
export function isYoudaoMarketplaceSkill(
  skill: { url?: string; source?: MarketplaceSkill['source'] },
): boolean {
  const source = skill.source;
  return [
    skill.url,
    source?.from,
    source?.url,
    source?.author,
  ].some(field => hasYoudaoSkillText(field));
}

/**
 * 手动导入的来源地址是否属于有道（用户粘贴到「导入技能」里的 GitHub 地址、
 * zip 下载地址、npm 包名等）。市场列表已按 isYoudaoMarketplaceSkill 过滤，
 * 但手动导入不经过市场列表，所以这里对用户输入的来源地址单独判一次。
 * 口径与市场一致：地址里包含 youdao（不分大小写）即拦。
 */
export function isYoudaoImportSource(source: string): boolean {
  return hasYoudaoSkillText(source);
}

// 技能名称展示：中文环境用服务端下发的 nameZh（兜底 name），英文环境用 name。
// nameZh 缺失或被下发英文原文时，进入完整兜底链（离线表 → 运行时缓存 → 词典 → 懒翻译），
// 与 resolveMarketplaceSkillNameParts 行为一致——避免同一技能在市场列表/详情/卡片文案不一致
// （列表只认 nameZh 会导致「弹层里已是中文、刷新后列表/标题又变回英文」）。
export function resolveMarketplaceSkillNameSync(skill: MarketplaceSkill): string {
  const en = sanitizeUserFacingSkillText(skill.name || '');
  if (!en) return '';
  if (i18nService.getLanguage() !== 'zh') return en;
  if (skill.nameZh && containsChinese(skill.nameZh)) {
    return sanitizeUserFacingSkillText(skill.nameZh);
  }
  const parts = skillService.resolveMarketplaceSkillNameParts(skill);
  return parts.zh ?? parts.en;
}

export function resolveInstalledSkillNameSync(skill: { id: string; name: string; nameZh?: string }): string {
  const en = sanitizeUserFacingSkillText(skill.name || '');
  if (!en) return '';
  if (i18nService.getLanguage() !== 'zh') return en;
  if (skill.nameZh && containsChinese(skill.nameZh)) {
    return sanitizeUserFacingSkillText(skill.nameZh);
  }
  const parts = skillService.resolveInstalledSkillNameParts(skill);
  return parts.zh ?? parts.en;
}

export interface SkillNameParts {
  en: string;
  zh?: string;
  /** 中文名来源（仅调试打点用）：backend=服务端下发，dict=本地词典，runtime-cache=前端在线翻译缓存，llm=通用大模型翻译兜底。 */
  origin?: 'backend' | 'dict' | 'runtime-cache' | 'llm';
}

/** 已安装技能的「双语可搜索文本」：中英文名 + id 都拼进去，便于前端按任一语言/id 搜索。 */
export function getSkillSearchableText(skill: {
  id: string;
  name: string;
  nameZh?: string;
}, getDictZh?: (id: string, name: string) => string | undefined): string {
  const en = sanitizeUserFacingSkillText(skill.name || '');
  const zh = sanitizeUserFacingSkillText(skill.nameZh || '')
    || getDictZh?.(skill.id, skill.name)
    || '';
  // id 也参与搜索：技能名可能是纯中文（合同审核 → id=contract-review），
  // 用户按英文关键词（contract）时命中 id 也能搜到。
  const id = sanitizeUserFacingSkillText(skill.id || '').toLowerCase();
  return [id, en, zh].filter(Boolean).join(' ').toLowerCase();
}

/**
 * 已安装/市场技能名中文化（zh 环境）：服务端数据优先，全部 miss 则 prettify 英文。
 *   L1 nameZh —— SKILL.md frontmatter / 市场下发自带。英文原文（后端未翻译，如 "Nano PDF"）
 *      或与标题相同的英文 slug（docx/pdf/xlsx…）一律丢弃——不能拿英文当副标题。
 *   L2 市场缓存 nameZh（getMarketZh，同源后端数据，避免列表/详情文案不一致）。
 *   L3 dict-translate 接口查表结果（getServerZh，服务端离线词典，异步批量填充）。
 *   L4 通用大模型翻译兜底（getLlmZh，/api/translate，dict miss 的旧已装技能名），异步批量填充。
 *   L5 prettify 英文标题——不再本地离线词典/词级拆分兜底（翻译兜底已交棒服务端）。
 */
function resolveSkillNameParts(
  name: string,
  nameZh: string | undefined,
  id: string | undefined,
  getMarketZh: (id: string, name: string) => string | undefined,
  getServerZh: (id: string, name: string) => string | undefined,
  getLlmZh: (id: string, name: string) => string | undefined,
  prettifyOnMiss = true,
): SkillNameParts {
  const en = sanitizeUserFacingSkillText(name || '');
  if (!en) return { en: '' };
  // CSS 类名串垃圾名（"text-sm font-medium text-foreground truncate"）：不是可翻译的自然
  // 语言，原样返回，不补副标题也不触发任何翻译请求。
  if (isClassNameLike(en)) return { en };
  if (i18nService.getLanguage() !== 'zh') {
    return { en };
  }
  const marketZh = nameZh || (id ? getMarketZh(id, name) : undefined) || undefined;
  const serverZh = marketZh ? sanitizeUserFacingSkillText(marketZh) : '';
  if (serverZh && serverZh !== en && containsChinese(serverZh)) {
    return { en, zh: serverZh, origin: 'backend' };
  }
  const dictZh = (id ? getServerZh(id, name) : undefined);
  if (dictZh) {
    return { en, zh: dictZh, origin: 'dict' };
  }
  const llmZh = (id ? getLlmZh(id, name) : undefined);
  if (llmZh) {
    return { en, zh: llmZh, origin: 'llm' };
  }
  if (containsChinese(en)) {
    return { en, zh: en };
  }
  // 已安装技能 miss：可读英文标题兜底（companion-bot → Companion Bot），不硬拼中文。
  // 市场技能 miss：后端已兜底，这里不再 prettify，原样返回（prettifyOnMiss=false）。
  return { en: prettifyOnMiss ? prettifySkillName(en) : en };
}

export function resolveInstalledSkillNameParts(skill: { id: string; name: string; nameZh?: string }): SkillNameParts {
  return skillService.resolveInstalledSkillNameParts(skill);
}

export function resolveMarketplaceSkillNameParts(skill: MarketplaceSkill): SkillNameParts {
  return skillService.resolveMarketplaceSkillNameParts(skill);
}

export function resolveMarketplaceSkillDescriptionSync(description: string | LocalizedText): string {
  return sanitizeUserFacingSkillText(resolveLocalizedText(description));
}

export function resolveInstalledSkillDescriptionSync(description: string): string {
  return sanitizeUserFacingSkillText(resolveLocalizedText(description));
}

// 技能来源归一化：凡是 youdao 相关来源（youdao、youdaonote、netease-youdao 等）
// 统一展示为 github，其余来源沿用原有清理逻辑。
export function resolveSkillSourceFromSync(from: string): string {
  if (!from) return '';
  if (normalizeSkillNameKey(from).includes('youdao')) {
    return 'github';
  }
  return sanitizeUserFacingSkillText(from);
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(s => parseInt(s, 10) || 0);
  const pb = b.split('.').map(s => parseInt(s, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

type EmailConnectivityCheck = {
  code: 'imap_connection' | 'smtp_connection';
  level: 'pass' | 'fail';
  message: string;
  durationMs: number;
};

type EmailConnectivityTestResult = {
  testedAt: number;
  verdict: 'pass' | 'fail';
  checks: EmailConnectivityCheck[];
};

export type EmailSkillAccountConfig = {
  id: string;
  name: string;
  enabled: boolean;
  provider?: string;
  email: string;
  password?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  imapRejectUnauthorized?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpRejectUnauthorized?: boolean;
  smtpFrom?: string;
  mailbox?: string;
  requireSendConfirmation?: boolean;
};

export type EmailSkillAccountsConfig = {
  version: 1;
  defaultAccountId: string;
  accounts: EmailSkillAccountConfig[];
};

class SkillService {
  private skills: Skill[] = [];
  private initialized = false;
  private skillsLoadPromise: Promise<Skill[]> | null = null;
  private skillsGeneration = 0;

  constructor() {
    // 把已落地的通用大模型翻译缓存（localStorage）读回来，跨启动不重复调 LLM 计费
    this.loadLlmCaches();
  }

  private marketplaceSkillDescriptions: Map<string, string | LocalizedText> = new Map();
  private installedKitSkillDescriptions: Map<string, string | LocalizedText> = new Map();
  private marketplaceCache: { skills: MarketplaceSkill[]; tags: MarketTag[] } | null = null;
  private marketplaceFetchPromise: Promise<{ skills: MarketplaceSkill[]; tags: MarketTag[] }> | null = null;
  private runtimeTranslationListeners = new Set<() => void>();
  // 服务端离线词典（dict-translate 接口）查询结果缓存：normalizeSkillNameKey(名) → 译文
  private dictZhByKey = new Map<string, string>();
  // 单词级查询结果（dict-translate 只收单词）：用于复合名 miss 时拆词拼接
  private dictZhByWord = new Map<string, string>();
  // 通用大模型翻译兜底（/api/translate）结果缓存：normalizeSkillNameKey(名) → 译文；localStorage 持久化免重复计费
  private llmNameZhByKey = new Map<string, string>();
  private llmDescZhBySkillId = new Map<string, string>();
  // 进化工坊提案「这次改了什么」（record.goal）的中文译文：提案 id → 译文，localStorage 持久化。
  // 单独一张表、按提案 id 建键：llmDescZhBySkillId 按技能 id 建键，两者混用会串文案。
  private goalZhByProposalId = new Map<string, string>();
  // 上面那份译文对应的 `goal` 原文：提案 id → 原文。「修改」后提案 id 不变而原文会变，
  // 靠它判断该不该重译（见 `ensureGoalTranslations`）。
  private goalSourceByProposalId = new Map<string, string>();
  // 已提交、还没返回的提案 id：在途期间同一提案不重复提交（见 `ensureGoalTranslations`）。
  private goalTranslateInFlightIds = new Set<string>();
  // 通用接口对拆词 token 的原文返回（含不带的品牌保留原文，如 openai→OpenAI），仅用于标点分隔名拆词拼接
  private llmRawByKey = new Map<string, string>();
  private llmFallbackInFlight: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.loadSkills();
    this.initialized = true;
  }

  async loadSkills(): Promise<Skill[]> {
    if (this.skillsLoadPromise) {
      return this.skillsLoadPromise;
    }

    const generation = ++this.skillsGeneration;
    const request = this.fetchSkills(generation);
    this.skillsLoadPromise = request;
    try {
      return await request;
    } finally {
      if (this.skillsLoadPromise === request) {
        this.skillsLoadPromise = null;
      }
    }
  }

  private async fetchSkills(generation: number): Promise<Skill[]> {
    try {
      const result = await window.electron.skills.list();
      if (generation !== this.skillsGeneration) {
        return this.skills;
      }
      this.skills = result.success && result.skills ? result.skills : [];
      await this.loadInstalledKitSkillDescriptions();
      // fire-and-forget：服务端离线词典批量翻译已装技能名（失败静默 → 展示 prettify 英文）；
      // 词典 miss 的旧已装技能名/详情后面再走通用大模型翻译兜底（慢，单独链路）。
      void this.ensureDictTranslations()
        .then(() => this.ensureLlmFallbackTranslations())
        .catch(error => console.warn('[skill:llm-translate] fallback chain failed (names stay prettified):', error));
      return this.skills;
    } catch (error) {
      console.error('Failed to load skills:', error);
      if (generation === this.skillsGeneration) {
        this.skills = [];
      }
      return this.skills;
    }
  }

  async setSkillEnabled(skillKey: string, enabled: boolean): Promise<Skill[]> {
    try {
      const result = await window.electron.skills.setEnabled({ id: skillKey, enabled });
      if (result.success && result.skills) {
        this.skills = result.skills;
        return this.skills;
      }
      throw new Error(result.error || 'Failed to update skill');
    } catch (error) {
      console.error('Failed to update skill:', error);
      throw error;
    }
  }

  async deleteSkill(skillKey: string): Promise<{ success: boolean; skills?: Skill[]; error?: string }> {
    try {
      const result = await window.electron.skills.delete(skillKey);
      if (result.success && result.skills) {
        this.skills = result.skills;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete skill';
      console.error('Failed to delete skill:', error);
      return { success: false, error: message };
    }
  }

  /**
   * 安装一个技能来源。
   * `marketplaceId`：从技能市场安装时传市场条目的 `id`，主进程会把它 persist 进
   * `skills_state`，作为「市场条目 ↔ 已装技能」的绑定。缺了它，包内 SKILL.md 的 name
   * 与市场 id 不一致的技能（2026-10-28 的 openpods）在界面会一直显示「安装」。
   * `marketMeta`：11-12 市场密文包元数据——服务端记录带 `encrypted: true` 时传
   * `{ encrypted, keyId, installDir }`（installDir 是解密 AAD 契约输入）；
   * 旧记录不带加密字段 → 不传，明文包流程零变化。
   */
  async downloadSkill(
    source: string,
    marketplaceId?: string,
    marketMeta?: { encrypted?: boolean; keyId?: string; installDir?: string },
  ): Promise<{
    success: boolean;
    skills?: Skill[];
    error?: string;
    auditReport?: any;
    pendingInstallId?: string;
  }> {
    try {
      const result = await window.electron.skills.download(source, marketplaceId, marketMeta);
      if (result.success && result.skills) {
        this.skills = result.skills;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to download skill';
      console.error('Failed to download skill:', error);
      return { success: false, error: message };
    }
  }

  async confirmInstall(
    pendingId: string,
    action: string
  ): Promise<{ success: boolean; skills?: Skill[]; error?: string }> {
    try {
      const result = await window.electron.skills.confirmInstall(pendingId, action);
      if (result.success && result.skills) {
        this.skills = result.skills;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to confirm install';
      console.error('Failed to confirm install:', error);
      return { success: false, error: message };
    }
  }

  /**
   * 11-12 §4.5:重置技能解密密钥(锁定态入口)。新主钥生成后——bundled 技能立即
   * 重物化(rematerialized),marketplace/导入技能留锁定态(locked,重装自愈)。
   */
  async resetEncryptedKey(): Promise<{
    success: boolean;
    rematerialized?: string[];
    locked?: string[];
    error?: string;
  }> {
    try {
      const result = await window.electron.skills.resetEncryptedKey();
      if (result.success) {
        // 重物化/锁定态变化 → 刷新列表(锁定态技能带 lockedReason)。
        const generation = ++this.skillsGeneration;
        await this.fetchSkills(generation).catch(() => undefined);
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to reset the skill decryption key';
      console.error('Failed to reset the skill decryption key:', error);
      return { success: false, error: message };
    }
  }

  /**
   * 用市场包升级已装技能。
   * `marketplaceId`：市场条目 id，升级成功后主进程会把它（连同下载 url）写进
   * `skills_state`。老技能第一次走这条升级路径就是绑定被补上的时机。
   */
  async upgradeSkill(skillId: string, downloadUrl: string, marketplaceId?: string): Promise<{
    success: boolean;
    skills?: Skill[];
    error?: string;
    auditReport?: any;
    pendingInstallId?: string;
  }> {
    try {
      const result = await window.electron.skills.upgrade(skillId, downloadUrl, marketplaceId);
      if (result.success && result.skills) {
        this.skills = result.skills;
      }
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to upgrade skill';
      console.error('Failed to upgrade skill:', error);
      return { success: false, error: message };
    }
  }

  async getSkillsRoot(): Promise<string | null> {
    try {
      const result = await window.electron.skills.getRoot();
      if (result.success && result.path) {
        return result.path;
      }
      return null;
    } catch (error) {
      console.error('Failed to get skills root:', error);
      return null;
    }
  }

  async getBundledSkillSource(skillId: string): Promise<string | null> {
    try {
      const result = await window.electron.skills.getBundledSource(skillId);
      if (result.success && result.path) {
        return result.path;
      }
      return null;
    } catch (error) {
      console.error('Failed to get bundled skill source:', error);
      return null;
    }
  }

  onSkillsChanged(callback: () => void): () => void {
    return window.electron.skills.onChanged(callback);
  }

  getSkills(): Skill[] {
    return this.skills;
  }

  getEnabledSkills(): Skill[] {
    return this.skills.filter(s => s.enabled);
  }

  getSkillById(skillKey: string): Skill | undefined {
    return this.skills.find(skill => skill.skillKey === skillKey);
  }

  async getSkillConfig(skillId: string): Promise<Record<string, string>> {
    try {
      const result = await window.electron.skills.getConfig(skillId);
      if (result.success && result.config) {
        return result.config;
      }
      return {};
    } catch (error) {
      console.error('Failed to get skill config:', error);
      return {};
    }
  }

  async setSkillConfig(skillId: string, config: Record<string, string>): Promise<boolean> {
    try {
      const result = await window.electron.skills.setConfig(skillId, config);
      return result.success;
    } catch (error) {
      console.error('Failed to set skill config:', error);
      return false;
    }
  }

  async testEmailConnectivity(
    skillId: string,
    config: Record<string, string>
  ): Promise<EmailConnectivityTestResult | null> {
    try {
      const result = await window.electron.skills.testEmailConnectivity(skillId, config);
      if (result.success && result.result) {
        return result.result;
      }
      return null;
    } catch (error) {
      console.error('Failed to test email connectivity:', error);
      return null;
    }
  }

  async getEmailAccountsConfig(skillId: string): Promise<EmailSkillAccountsConfig> {
    try {
      console.debug('[EmailSkill] loading email accounts config', { skillId });
      const result = await window.electron.skills.getEmailAccountsConfig(skillId);
      if (result.success && result.config) {
        console.debug('[EmailSkill] loaded email accounts config', {
          skillId,
          accountCount: result.config.accounts.length,
          enabledAccountCount: result.config.accounts.filter(account => account.enabled).length,
          defaultAccountId: result.config.defaultAccountId,
        });
        return result.config;
      }
      console.warn('[EmailSkill] failed to load email accounts config', { skillId, error: result.error });
      return { version: 1, defaultAccountId: '', accounts: [] };
    } catch (error) {
      console.error('Failed to get email accounts config:', error);
      return { version: 1, defaultAccountId: '', accounts: [] };
    }
  }

  async setEmailAccountsConfig(
    skillId: string,
    config: EmailSkillAccountsConfig,
  ): Promise<boolean> {
    try {
      console.debug('[EmailSkill] saving email accounts config', {
        skillId,
        accountCount: config.accounts.length,
        enabledAccountCount: config.accounts.filter(account => account.enabled).length,
        defaultAccountId: config.defaultAccountId,
      });
      const result = await window.electron.skills.setEmailAccountsConfig(skillId, config);
      if (!result.success) {
        console.warn('[EmailSkill] failed to save email accounts config', { skillId, error: result.error });
      }
      return result.success;
    } catch (error) {
      console.error('Failed to set email accounts config:', error);
      return false;
    }
  }

  async testEmailAccountConnectivity(
    skillId: string,
    account: EmailSkillAccountConfig,
  ): Promise<EmailConnectivityTestResult | null> {
    try {
      console.debug('[EmailSkill] testing email account connectivity', {
        skillId,
        accountId: account.id,
        hasEmail: Boolean(account.email),
        hasPassword: Boolean(account.password),
        hasImapHost: Boolean(account.imapHost),
        hasSmtpHost: Boolean(account.smtpHost),
      });
      const result = await window.electron.skills.testEmailAccountConnectivity(skillId, account);
      if (result.success && result.result) {
        console.debug('[EmailSkill] email account connectivity test completed', {
          skillId,
          accountId: account.id,
          verdict: result.result.verdict,
        });
        return result.result;
      }
      console.warn('[EmailSkill] email account connectivity test failed', {
        skillId,
        accountId: account.id,
        error: result.error,
      });
      return null;
    } catch (error) {
      console.error('Failed to test email account connectivity:', error);
      return null;
    }
  }

  async getAutoRoutingPrompt(): Promise<string | null> {
    try {
      const result = await window.electron.skills.autoRoutingPrompt();
      return result.success ? (result.prompt || null) : null;
    } catch (error) {
      console.error('Failed to get auto-routing prompt:', error);
      return null;
    }
  }
  hasLocalizedSkillDescriptions(): boolean {
    return this.marketplaceSkillDescriptions.size > 0
      || this.installedKitSkillDescriptions.size > 0;
  }

  async fetchMarketplaceSkills(force = false): Promise<{ skills: MarketplaceSkill[]; tags: MarketTag[] }> {
    // force=true：跳过缓存强制重新调接口（技能市场不跨 tab 缓存，切 tab 即刷新）。
    // 其余调用方（弹层/已安装名翻译兜底等）沿用默认缓存，避免重复请求。
    if (!force && this.marketplaceCache) {
      return this.marketplaceCache;
    }
    if (!force && this.marketplaceFetchPromise) {
      return this.marketplaceFetchPromise;
    }

    this.marketplaceFetchPromise = this.loadMarketplaceSkills();
    const result = await this.marketplaceFetchPromise;
    this.marketplaceFetchPromise = null;
    return result;
  }

  private async loadMarketplaceSkills(): Promise<{ skills: MarketplaceSkill[]; tags: MarketTag[] }> {
    try {
      const result = await window.electron.skills.fetchMarketplace();

      let skills: MarketplaceSkill[] = [];
      let tags: MarketTag[] = [];
      if (result.success && result.data) {
        const json = JSON.parse(result.data);
        const data = json?.data;
        skills = Array.isArray(data?.marketplace) ? [...data.marketplace] : [];
        tags = Array.isArray(data?.marketTags) ? [...data.marketTags] : [];
        // 服务端下发的是 displayName.{en,zh}（不是 nameZh 字段），先映射进 name/nameZh，
        // 让市场 tab 与「已安装技能按 id 查中文名」都能命中。
        skills = skills.map(normalizeMarketplaceSkillLocalization);
      } else {
        console.warn('[Skill] Official marketplace request failed:', result.error || 'Failed to fetch official marketplace');
      }

      // Deduplicate by id and hide C 端相关技能。同 id 出现多份（服务端偶发下发两版，
      // 先英文后中文）时，优先保留真正含中文描述的条目，避免展示成「zh 字段的英文」。
      // 有道来源的条目也在这里一并滤掉：loadMarketplaceSkills 是市场数据进客户端的
      // 唯一入口，技能市场（列表/搜索/安装）与数字员工的技能列表都读同一份缓存，
      // 所以在这一处过滤，所有调用方拿到的就是同一份过滤后的列表。
      const dedupedSkills: MarketplaceSkill[] = [];
      for (const skill of skills) {
        if (isHiddenCSkill(skill.id, skill.name, skill.nameZh)) continue;
        if (isYoudaoMarketplaceSkill(skill)) continue;
        const existingIdx = dedupedSkills.findIndex(s => s.id === skill.id);
        if (existingIdx === -1) {
          dedupedSkills.push(skill);
        } else if (hasRealChineseLocalizedText(skill.description)
          && !hasRealChineseLocalizedText(dedupedSkills[existingIdx].description)) {
          // 重复条目里后到的这份才是真正的中文版，替换替掉英文假 zh
          dedupedSkills[existingIdx] = skill;
        }
      }
      skills = dedupedSkills;
      // 定位：技能市场弹窗 URL 为空 —— 检查服务端下发里哪些技能缺失 source.url
      const missingSourceSkills = skills.filter(ms => !ms.source?.url);
      if (missingSourceSkills.length > 0) {
        console.warn(
          `[SkillMarketplace] ${missingSourceSkills.length}/${skills.length} skills missing source.url:`,
          missingSourceSkills.map(ms => ms.id),
        );
      }
      // Store marketplace skill descriptions for i18n lookup (keyed by id)
      this.marketplaceSkillDescriptions.clear();
      for (const ms of skills) {
        if (typeof ms.description === 'object') {
          this.marketplaceSkillDescriptions.set(ms.id, ms.description);
        }
      }
      this.marketplaceCache = { skills, tags };
      // 市场技能描述缓存就绪后通知订阅者重渲染：已安装卡片首次渲染时缓存尚未填充（回退英文），
      // 这里保证市场落地后强制重读一次描述，把中文刷出来。
      for (const callback of this.runtimeTranslationListeners) {
        try { callback(); } catch { /* 订阅者渲染异常不影响市场加载 */ }
      }
      // 市场直接走 /api/skills/dict-translate 补译：下发 nameZh 缺失/非中文（docx/pdf/github…）
      // 的整批加班查词典，命中了再推一次重渲染。
      void this.ensureMarketplaceDictTranslations();
      return this.marketplaceCache;
    } catch (error) {
      console.error('Failed to fetch marketplace skills:', error);
      return { skills: [], tags: [] };
    }
  }

  private async loadInstalledKitSkillDescriptions(): Promise<void> {
    this.installedKitSkillDescriptions.clear();
    try {
      const result = await window.electron.kits.listInstalled();
      if (!result.success || !result.installed) return;

      for (const kit of Object.values(result.installed)) {
        const metadata = kit.skills?.metadata ?? {};
        for (const [skillId, skillMetadata] of Object.entries(metadata)) {
          if (skillMetadata.description != null) {
            this.installedKitSkillDescriptions.set(skillId, skillMetadata.description);
          }
        }
      }
    } catch (error) {
      console.error('Failed to load installed kit skill descriptions:', error);
    }
  }

  getLocalizedSkillDescription(
    skillId: string,
    _skillName: string,
    fallback: string,
    descriptionZh?: string,
  ): string {
    // 生成时自带中文描述（skill-creator 按 prompt 产出的 nameZh/descriptionZh）：
    // 命中即用，不查市场、不翻译、不重启懒翻译链路。
    if (descriptionZh && containsChinese(descriptionZh)) {
      return sanitizeUserFacingSkillText(descriptionZh);
    }
    // 市场描述优先按 canonical skillKey 查；保留 name fallback 仅覆盖外部导入记录。
    const marketDesc = this.marketplaceSkillDescriptions.get(skillId)
      ?? (_skillName && _skillName !== skillId ? this.marketplaceSkillDescriptions.get(_skillName) : undefined);
    if (marketDesc != null) {
      return sanitizeUserFacingSkillText(resolveLocalizedText(marketDesc));
    }
    const kitDesc = this.installedKitSkillDescriptions.get(skillId);
    if (kitDesc != null) {
      return sanitizeUserFacingSkillText(resolveLocalizedText(kitDesc));
    }
    // 通用大模型翻译兜底（/api/translate）：旧已装技能描述全链 miss 时用它（慢，异步填充，有本地缓存）。
    const llmDesc = this.llmDescZhBySkillId.get(skillId);
    if (llmDesc) {
      return sanitizeUserFacingSkillText(llmDesc);
    }
    return sanitizeUserFacingSkillText(fallback);
  }

  /** 通过 id（或 frontmatter name）从市场缓存里查 nameZh（空串视为未下发，返回 undefined 走后续兜底） */
  getMarketplaceNameZh(skillId: string, skillName?: string): string | undefined {
    const entry = this.marketplaceCache?.skills.find(
      s => s.id === skillId || (skillName && s.id === skillName),
    );
    const zh = entry?.nameZh;
    return zh ? zh : undefined;
  }

  /**
   * 市场技能展示描述：双语取当前语言值。翻译兜底已交棒服务端，本地不再做词级拆译，
   * 后端补齐 zh 后此路径自然回归后端数据。
   */
  getMarketplaceSkillLocalizedDescription(skill: { id: string; name: string; description: string | LocalizedText }): string {
    return sanitizeUserFacingSkillText(resolveLocalizedText(skill.description));
  }

  /** 已安装技能名称：nameZh（frontmatter | 市场缓存） → dict-translate 接口 → prettify 英文。 */
  resolveInstalledSkillName(skill: { id: string; name: string; nameZh?: string }): string {
    const nameZh = skill.nameZh || this.getMarketplaceNameZh(skill.id, skill.name) || this.getDictZhBySkill(skill);
    const name = i18nService.getLanguage() === 'zh'
      ? (nameZh || prettifySkillName(skill.name))
      : skill.name;
    return sanitizeUserFacingSkillText(name);
  }

  /** 已安装技能名称（双语拆分）：nameZh → 市场缓存 → dict-translate → 通用大模型兜底 → prettify 英文。 */
  resolveInstalledSkillNameParts(skill: { id: string; name: string; nameZh?: string }): SkillNameParts {
    return resolveSkillNameParts(
      skill.name,
      skill.nameZh,
      skill.id,
      (id, name) => this.getMarketplaceNameZh(id, name),
      (_id, name) => this.getDictZhByName(name),
      (_id, name) => this.getLlmZhByName(name),
    );
  }

  /** 市场技能名称（双语拆分）：nameZh → 市场缓存 → dict-translate 接口直查。dict miss 不 prettify，按原文展示。 */
  resolveMarketplaceSkillNameParts(skill: MarketplaceSkill): SkillNameParts {
    return resolveSkillNameParts(
      skill.name,
      skill.nameZh,
      skill.id,
      (id, name) => this.getMarketplaceNameZh(id, name),
      (_id, name) => this.getDictZhByName(name),
      () => undefined,
      false,
    );
  }

  /** 已安装技能双语搜索：POST-search 时中英文都能命中 */
  getInstalledSkillSearchableText(skill: { id: string; name: string; nameZh?: string }): string {
    return getSkillSearchableText(
      {
        id: skill.id,
        name: skill.name,
        nameZh: skill.nameZh ?? this.getMarketplaceNameZh(skill.id, skill.name),
      },
      (_id, name) => this.getDictZhByName(name),
    );
  }

  /** dict-translate 接口查询结果（服务端离线词典，按归一化名缓存），无则 undefined。 */
  getDictZhByName(name: string): string | undefined {
    if (!name) return undefined;
    return this.dictZhByKey.get(normalizeSkillNameKey(name));
  }

  /** 通用大模型翻译兜底结果（/api/translate，按归一化名缓存），无则 undefined。 */
  getLlmZhByName(name: string): string | undefined {
    if (!name) return undefined;
    return this.llmNameZhByKey.get(normalizeSkillNameKey(name));
  }

  /**
   * 带标点的复合名（openai-whisper）按段翻译后拼接：段优先取词典词级译文
   * （whisper→耳语），再取 LLM 原文回传（品牌保留如 openai→OpenAI），最后 prettify 兜底。
   * 不要求全部段命中——任一段有中文即采用。分隔符处理：全部词段都有中文时去掉分隔符
   * 自然成词（web + search → 网页搜索）；有英文残留（品牌等）时保留原分隔符便于辨认
   * （openai + whisper → Openai-耳语）。
   */
  private joinSplitNameZh(name: string): string | undefined {
    const segments = splitSkillNameSegments(name);
    if (segments.length < 3) return undefined; // 需要「段 + 分隔符 + 段」才算复合名
    let hasAnyZh = false;
    let allWordsZh = true;
    const mapped = segments.map(segment => {
      if (/^[a-z0-9]{2,}$/i.test(segment)) {
        const key = normalizeSkillNameKey(segment);
        const zh = this.dictZhByWord.get(key) ?? this.llmRawByKey.get(key);
        if (zh) {
          if (containsChinese(zh)) { hasAnyZh = true; return zh; }
          allWordsZh = false;
          return prettifySkillName(zh); // 非中文回传（品牌保留小写）圆整成可读标题
        }
        allWordsZh = false;
        return prettifySkillName(segment);
      }
      return segment; // 分隔符（含 1 位数字等不足 2 字符片段）原样保留
    });
    if (!hasAnyZh) return undefined;
    return allWordsZh
      ? mapped.filter(seg => !/^[-_.()/ ]+$/.test(seg)).join('')
      : mapped.join('');
  }

  /** 单个已安装技能的 dict-translate/LLM 译文；先走 frontmatter/市场 nameZh，接口翻译仅兜底。 */
  getDictZhBySkill(skill: { id: string; name: string; nameZh?: string }): string | undefined {
    return skill.nameZh
      ?? this.getMarketplaceNameZh(skill.id, skill.name)
      ?? this.getDictZhByName(skill.name)
      ?? this.getLlmZhByName(skill.name);
  }

  /**
   * 批量拉取已安装技能的英文名翻译（服务端离线词典查表）。fire-and-forget：
   * 失败静默（纯接口策略下断网 = 展示 prettify 英文），返回后通知订阅者重渲染。
   * 只查「frontmatter 无 nameZh 且市场缓存未命中」的技能，避免浪费请求。
   * 后端 dict-translate 只收单词，整串复合名（web-search）一次传查不到——
   * 因此整串名与拆出的单词**同一批**请求：整串命中直接缓存；整串 miss 但
   * 所有单词命中时，把单词译文拼接成整名中文（如 web + search → 网页搜索）。
   * 全词有任一 miss 不拼，保持 prettify 英文。
   */
  async ensureDictTranslations(): Promise<void> {
    try {
      // 先离线查询：只看「真的还没中文」的技能名。前端 nameZh / 市场 nameZh 若非中文视为未翻译，
      // 与 resolve 链路同一判据（如市场下发 nameZh="Nano PDF" 这类英文，不该挡掉离线词典兜底）。
      const pending = this.skills.filter(s => {
        const marketZh = this.getMarketplaceNameZh(s.id, s.name);
        return !(s.nameZh && containsChinese(s.nameZh))
          && !containsChinese(s.name)
          && !(marketZh && containsChinese(marketZh))
          && !this.dictZhByKey.has(normalizeSkillNameKey(s.name));
      });
      const names = [...new Set(pending.map(s => s.name).filter(Boolean))];
      if (names.length === 0) return;
      const addedCount = await this.fillDictZhForNames(names);
      if (addedCount > 0) {
        for (const callback of this.runtimeTranslationListeners) {
          try { callback(); } catch { /* 订阅者渲染异常不影响翻译落地 */ }
        }
      }
    } catch (error) {
      console.warn('[skill:dict] dict-translate fetch failed (skill names stay prettified):', error);
    }
  }

  /**
   * 技能市场直接查 dict-translate 补译：市场下发 nameZh 缺失/非中文（如 docx/pdf/github 品牌词）
   * 整批 POST /api/skills/dict-translate，命中写入 dictZhByKey，通知订阅者重渲染。
   * fire-and-forget：失败静默 → 展示原文（prettifyOnMiss=false）。
   */
  async ensureMarketplaceDictTranslations(): Promise<void> {
    try {
      const skills = this.marketplaceCache?.skills ?? [];
      const pending = skills.filter(s => {
        const nameZh = s.nameZh ?? this.getMarketplaceNameZh(s.id, s.name);
        return !containsChinese(s.name)
          && !(nameZh && containsChinese(nameZh))
          && !this.dictZhByKey.has(normalizeSkillNameKey(s.name));
      });
      const names = [...new Set(pending.map(s => s.name).filter(Boolean))];
      if (names.length === 0) return;
      const addedCount = await this.fillDictZhForNames(names);
      if (addedCount > 0) {
        for (const callback of this.runtimeTranslationListeners) {
          try { callback(); } catch { /* 订阅者渲染异常不影响翻译落地 */ }
        }
      }
    } catch (error) {
      console.warn('[skill:market-dict] dict-translate fetch failed (market names stay original):', error);
    }
  }

  /**
   * 按名单补译技能名（进化工坊提案的 skillName 等**非已安装技能**来源的英文名）：
   * 与 ensureDictTranslations / runLlmFallbackTranslations 共用同一套缓存（dictZhByKey /
   * llmNameZhByKey）与同一批订阅通知（onNameTranslationsUpdated），译名落地后调用方靠订阅
   * 重渲染、渲染时走 resolveInstalledSkillNameParts 同步取值。
   * 链路与已装技能一致：dict-translate 先查（整串 + 拆词）；dict miss 的再走 /api/translate
   * LLM 兜底（整名 20 条一批 + 拆词 token 独立请求后拼接）。fire-and-forget，失败静默。
   * 已有中文 / 已命中缓存的名单入参直接被滤掉，重复调用不产生多余请求。
   */
  async ensureNameTranslationsForNames(names: string[]): Promise<void> {
    try {
      const pending = [...new Set(
        names.map(name => (name || '').trim()).filter(Boolean),
      )].filter(name =>
        !containsChinese(name)
        && !isClassNameLike(name)
        && !this.getDictZhByName(name)
        && !this.getLlmZhByName(name),
      );
      if (pending.length === 0) return;
      await this.fillDictZhForNames(pending); // 整串+拆词同批，命中即通知订阅者
      const llmPending = pending.filter(name => !this.getDictZhByName(name));
      if (llmPending.length === 0) return;
      await this.fillLlmZhForNames(llmPending);
    } catch (error) {
      console.warn('[skill:name-translate] failed (names stay original):', error);
    }
  }

  /**
   * 按名单补译**描述**（进化工坊提案卡片那类「不在已装技能表里、也不是名字」的英文文案，
   * 2026-10-26 用户：「看板里这块里面的内容没翻译」）。
   *
   * 与 runLlmFallbackTranslations 的描述段**共用同一份缓存**（llmDescZhBySkillId，
   * localStorage 持久化、跨启动复用，避免重复计费）与同一批订阅通知
   * （onNameTranslationsUpdated）：渲染侧走 displayProposalDescription 同步取值，
   * 译文落地后调用方靠订阅重渲染。
   * 入参 id 用**已装技能记录的 id**（与 getLocalizedSkillDescription 的查找键一致）；
   * 技能还没装过的提案退到 skillKey —— 这类没有 L1/L2 可命中，只有大模型这一条路。
   * fire-and-forget，失败静默 → 描述保持英文原文。
   *
   * ⚠️ 两道过滤都得在**发请求之前**：接口单条上限 200 字符（超长连送都别送），
   * 已命中前几层（descriptionZh / 市场 / 内置 kit）的也直接跳过 —— 那层已经给过中文，
   * 再调一次大模型是白花钱。
   */
  async ensureDescriptionTranslationsForEntries(
    entries: { id: string; name: string; description: string }[],
  ): Promise<void> {
    try {
      const seen = new Set<string>();
      const idsByKey = new Map<string, string[]>(); // 归一化描述 → 提案 id 列表（同文本只发一次）
      const textsByDesc = new Map<string, string>(); // 归一化描述 → 描述原文（发给接口的是原文）
      for (const entry of entries) {
        const id = (entry.id || '').trim();
        const desc = (entry.description || '').trim();
        if (!id || !desc || seen.has(id)) continue;
        if (desc.length > 200 || containsChinese(desc)) continue;
        if (this.llmDescZhBySkillId.has(id)) continue;
        // 前面几层已经给过中文（descriptionZh / 市场 / 内置 kit）的不必再调大模型
        if (containsChinese(this.getLocalizedSkillDescription(id, entry.name, desc))) continue;
        seen.add(id);
        const key = normalizeSkillNameKey(desc);
        const ids = idsByKey.get(key);
        if (ids) { ids.push(id); continue; }
        idsByKey.set(key, [id]);
        textsByDesc.set(key, desc);
      }
      if (idsByKey.size === 0) return;
      const accessToken = authService.getAccessToken();
      if (!accessToken) return; // 与其余 LLM 段同一闸：未登录不动大模型接口（登录态翻真后重跑）
      const url = getGeneralTranslateUrl();
      const post = async (batch: string[]): Promise<[string, string][]> => {
        const response = await window.electron.api.fetch({
          url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ texts: batch, targetLang: 'zh' }),
        });
        if (!response.ok) return [];
        const data = response.data as { code?: number; data?: Record<string, string> };
        if (data?.code !== 200 || !data.data) return [];
        return Object.entries(data.data);
      };
      const texts = [...textsByDesc.values()];
      const requests: Promise<[string, string][]>[] = [];
      for (let i = 0; i < texts.length; i += 20) { // 接口单次最多 20 条，批次并发
        requests.push(post(texts.slice(i, i + 20)));
      }
      const results = await Promise.all(requests);
      let addedCount = 0;
      for (const entries of results) {
        for (const [raw, zh] of entries) {
          const zhText = sanitizeUserFacingSkillText(String(zh || ''));
          if (!containsChinese(zhText)) continue; // 原文返回（未翻出中文）不冒充译文
          const ids = idsByKey.get(normalizeSkillNameKey(String(raw)));
          if (!ids) continue;
          for (const id of ids) {
            this.llmDescZhBySkillId.set(id, zhText);
            addedCount += 1;
          }
        }
      }
      if (addedCount > 0) {
        this.persistLlmCaches();
        for (const callback of this.runtimeTranslationListeners) {
          try { callback(); } catch { /* 订阅者渲染异常不影响翻译落地 */ }
        }
      }
    } catch (error) {
      console.warn('[skill:desc-translate] failed (descriptions stay original):', error);
    }
  }

  /** 进化工坊提案 `goal` 的中文译文（见 ensureGoalTranslations），没有则 undefined。 */
  getGoalZh(proposalId: string): string | undefined {
    return this.goalZhByProposalId.get(proposalId);
  }

  /**
   * 补译进化工坊提案的 `goal`（「这次改了什么」）。
   *
   * 【2026-12-07 测试机 1.2.2】卡片原样显示 `goal`、没有翻译层。引擎自 2026-12-07 起会拒绝
   * 非中文的 `goal`，但在那之前写出的存量提案仍是英文 —— 中文界面上就是整段英文。
   * 这里只兜存量：`goal` 不含中文的才送 /api/translate，译文按提案 id 缓存。
   * 与 ensureDescriptionTranslationsForEntries 同一接口、同一批订阅通知；未登录 / 失败静默。
   * 入参是 inspect 结果的 (提案 id, goal)，已有中文或已有译文的直接跳过。
   *
   * 【2026-12-08 测试机 1.2.3】同一条提案的描述几次进出工坊后文案不一样。原因：这里只在
   * 请求**成功返回后**才登记译文，而工坊页每次读到提案详情（挂载 / 弹窗预读 / 8 秒补读 /
   * 切标签重挂）都会调一次 ⇒ 上一发还在途时同一句英文又被提交，机器翻译每次措辞不同，
   * 卡片跟着最后一次译文变（现场 51 秒内提交 3 次、三版中文各不相同）。
   * 口径（算法）：版本号不变的提案，描述不应每次不同。用户口径：每次翻译前先判断，
   * 翻过的不要重复翻译。
   * ⇒ 每次调用先判断下面三件事，全部满足才提交：
   *   ① 原文是英文（中文不需要翻）；
   *   ② 这条提案没有在途的翻译（`goalTranslateInFlightIds`）；
   *   ③ 这条提案还没有对应**同一句原文**的译文。
   * 在途的提案请求结束（成功或没翻出中文）即移出，所以失败不会被「粘住」。
   * 同一批里同一个提案出现两次时只留第一条。
   *
   * ⚠️ 译文按「提案 id + 原文」认，不能只按 id：「修改」提案后版本号 +1 但提案 id 不变、
   * `goal` 原文会变 —— 那时必须重译（版本号变了，描述才跟着变）。所以这里同时核对
   * `goalSourceByProposalId`（该提案译文对应的原文）；原文与已有译文对不上就重新提交。
   */
  async ensureGoalTranslations(
    entries: { id: string; goal: string }[],
  ): Promise<void> {
    try {
      const pending = entries.filter(
        (entry) =>
          entry.id.trim() &&
          entry.goal.trim() &&
          !containsChinese(entry.goal) &&
          !this.goalTranslateInFlightIds.has(entry.id) &&
          !(this.goalZhByProposalId.has(entry.id) && this.goalSourceByProposalId.get(entry.id) === entry.goal),
      );
      if (pending.length === 0) return;
      for (const entry of pending) this.goalTranslateInFlightIds.add(entry.id);
      try {
        // 同一批里按提案 id 去重：重复条目与首条原文相同，多发只会多翻一次、多一种措辞。
        const seen = new Set<string>();
        const unique = pending.filter((entry) => {
          if (seen.has(entry.id)) return false;
          seen.add(entry.id);
          return true;
        });
        await this.submitGoalTranslations(unique);
      } finally {
        for (const entry of pending) this.goalTranslateInFlightIds.delete(entry.id);
      }
    } catch (error) {
      console.warn('[skill:goal-translate] failed (proposal goal stays untranslated):', error);
    }
  }

  /** 把一批英文 `goal` 提交 /api/translate 并登记译文。调用方负责在途去重（见 `ensureGoalTranslations`）。 */
  private async submitGoalTranslations(entries: { id: string; goal: string }[]): Promise<void> {
    const accessToken = authService.getAccessToken();
    if (!accessToken) return;
    const response = await window.electron.api.fetch({
      url: getGeneralTranslateUrl(),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ texts: entries.map((entry) => entry.goal), targetLang: 'zh' }),
    });
    if (!response.ok) return;
    const data = response.data as { code?: number; data?: Record<string, string> };
    if (data?.code !== 200 || !data.data) return;
    let addedCount = 0;
    for (const entry of entries) {
      const zhText = sanitizeUserFacingSkillText(String(data.data[entry.goal] || ''));
      if (!containsChinese(zhText)) continue; // 原文返回（未翻出中文）不冒充译文
      this.goalZhByProposalId.set(entry.id, zhText);
      this.goalSourceByProposalId.set(entry.id, entry.goal);
      addedCount += 1;
    }
    if (addedCount === 0) return;
    this.persistLlmCaches();
    for (const callback of this.runtimeTranslationListeners) {
      try { callback(); } catch { /* 订阅者渲染异常不影响翻译落地 */ }
    }
  }

  /** ensureNameTranslationsForNames 的 LLM 段：整名 20 条一批 + 拆词 token 独立请求，
   * token 间互不干扰（同 runLlmFallbackTranslations 的口径：品牌词混批会被 LLM 保留不译）；
   * 整串 miss 且拆词译文能拼出中文时拼接。落译写 llmNameZhByKey、持久化并通知订阅者。 */
  private async fillLlmZhForNames(names: string[]): Promise<void> {
    const accessToken = authService.getAccessToken();
    if (!accessToken) return; // 与 runLlmFallbackTranslations 同一闸：未登录不动大模型接口
    const url = getGeneralTranslateUrl();
    const post = async (singleTexts: string[]): Promise<[string, string][]> => {
      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ texts: singleTexts, targetLang: 'zh' }),
      });
      if (!response.ok) return [];
      const data = response.data as { code?: number; data?: Record<string, string> };
      if (data?.code !== 200 || !data.data) return [];
      return Object.entries(data.data);
    };
    const tokens = [...new Set(names.flatMap(tokenizeSkillNameWords))]
      .filter(word => !this.llmRawByKey.has(normalizeSkillNameKey(word)));
    const requests: Promise<[string, string][]>[] = [];
    for (let i = 0; i < names.length; i += 20) { // 接口单次最多 20 条，批次并发
      requests.push(post(names.slice(i, i + 20)));
    }
    for (const token of tokens) {
      requests.push(post([token]));
    }
    const results = await Promise.all(requests);
    const nameKeys = new Set(names.map(normalizeSkillNameKey));
    let addedCount = 0;
    for (const entries of results) {
      for (const [raw, zh] of entries) {
        const zhText = sanitizeUserFacingSkillText(String(zh || ''));
        if (!zhText) continue;
        const key = normalizeSkillNameKey(raw);
        // 原文返回也记着（品牌保留翻译如 openai→OpenAI），供拆词拼接用
        this.llmRawByKey.set(key, zhText);
        if (containsChinese(zhText) && nameKeys.has(key)) {
          this.llmNameZhByKey.set(key, zhText);
          addedCount += 1;
        }
      }
    }
    // 整串大模型没翻（品牌等）→ 用拆词的译文拼回：office + verification → 办公-验证
    for (const name of names) {
      const key = normalizeSkillNameKey(name);
      if (this.llmNameZhByKey.has(key)) continue;
      const joined = this.joinSplitNameZh(name);
      if (joined) {
        this.llmNameZhByKey.set(key, sanitizeUserFacingSkillText(joined));
        addedCount += 1;
      }
    }
    if (addedCount > 0) {
      this.persistLlmCaches();
      for (const callback of this.runtimeTranslationListeners) {
        try { callback(); } catch { /* 订阅者渲染异常不影响翻译落地 */ }
      }
    }
  }

  /**
   * POST /api/skills/dict-translate 批量查表：整串名 + 拆词单词同一批发出，
   * 整串命中直接缓存；整串 miss 但单词全部命中时拼接成整名中文（web + search → 网页搜索）。
   * 返回本次新增的中文译名数量。
   */
  private async fillDictZhForNames(names: string[]): Promise<number> {
    if (names.length === 0) return 0;
    const words = [...new Set(names.flatMap(tokenizeSkillNameWords))]
      .filter(word => !this.dictZhByWord.has(normalizeSkillNameKey(word)));
    const texts = [...names, ...words];
    if (texts.length === 0) return 0;
    const url = getSkillDictTranslateUrl();
    const chunks: string[][] = [];
    for (let i = 0; i < texts.length; i += 1000) {
      chunks.push(texts.slice(i, i + 1000));
    }
    let addedCount = 0;
    const nameKeys = new Set(names.map(normalizeSkillNameKey));
    for (const chunk of chunks) {
      const response = await window.electron.api.fetch({
        url,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texts: chunk }),
      });
      if (!response.ok) continue;
      const data = response.data as { code?: number; data?: Record<string, string> };
      if (data?.code !== 0 || !data.data) continue;
      for (const [raw, zh] of Object.entries(data.data)) {
        const zhText = sanitizeUserFacingSkillText(zh || '');
        if (!zhText || !containsChinese(zhText)) continue;
        const key = normalizeSkillNameKey(raw);
        if (nameKeys.has(key)) {
          this.dictZhByKey.set(key, zhText);
          addedCount += 1;
        } else {
          this.dictZhByWord.set(key, zhText);
        }
      }
    }
    // 整串 miss：按段拼回（web + search → 网页搜索 / openai-whisper → Openai-耳语），
    // 分隔符原样保留、且任一段有中文即采用，不再要求全部单词命中
    for (const name of names) {
      const key = normalizeSkillNameKey(name);
      if (this.dictZhByKey.has(key)) continue;
      const joined = this.joinSplitNameZh(name);
      if (joined) {
        this.dictZhByKey.set(key, joined);
        addedCount += 1;
      }
    }
    return addedCount;
  }

  /**
   * 通用大模型翻译兜底（POST /api/translate，需登录、同步 LLM 翻译、慢——与 dict-translate
   * 完全独立）。只处理「dict-translate 之后仍无中文」的旧已装技能名/详情：名字按归一化名缓存、
   * 描述按技能 id 缓存，结果持久化 localStorage（固定文案跨启动复用，避免重复计费）。
   * 失败静默 → 名字保持 prettify 英文、描述保持原文。
   */
  ensureLlmFallbackTranslations(): Promise<void> {
    if (this.llmFallbackInFlight) return this.llmFallbackInFlight;
    this.llmFallbackInFlight = this.runLlmFallbackTranslations().finally(() => {
      this.llmFallbackInFlight = null;
    });
    return this.llmFallbackInFlight;
  }

  private async runLlmFallbackTranslations(): Promise<void> {
    try {
      const accessToken = authService.getAccessToken();
      if (!accessToken) return; // 需登录：未登录不动大模型接口（下轮启动再试）
      // 市场加载绝不阻塞大模型兜底（市场域名慢/挂会把整条翻译链路拖死）——只是并发发起，
      // 让后面界面复用共享 promise；待翻集按当前已知状态算。市场带中文的技能略贵一点，
      // 换来启动即开翻、翻译链路不被外部市场接口卡住。
      if (!this.marketplaceCache) {
        try { void this.fetchMarketplaceSkills(); } catch { /* 市场失败不阻塞兜底 */ }
      }
      const nameKeys = new Set<string>();
      const pendingSplit = new Map<string, string>(); // 归一化名 → 原文名（拆词后按原分隔符重新拼接）
      const splitTokens = new Set<string>(); // 拆词 token：各自独立请求，不与兄弟品牌 token 同批
      const descByKey = new Map<string, string[]>(); // 归一化描述 → 技能 id 列表（同文本只发一次）
      const texts: string[] = [];
      const pushText = (text: string) => {
        const t = text.trim();
        if (t && !texts.includes(t)) texts.push(t);
      };
      for (const skill of this.skills) {
        if (!skill) continue;
        const name = skill.name || '';
        if (!containsChinese(name)
          && !isClassNameLike(name)
          && !this.llmNameZhByKey.has(normalizeSkillNameKey(name))) {
          const parts = this.resolveInstalledSkillNameParts(skill);
          if (!parts.zh) {
            const key = normalizeSkillNameKey(name);
            if (!nameKeys.has(key)) {
              nameKeys.add(key);
              // 带标点的复合名（openai-whisper）：整串不送（十有八九被当品牌保留，白花一次
              // LLM 调用），改成按标点拆词、每个 token 独立请求——避免 openai/whisper 同批
              // 被模型一并当品牌保留。独立请求下 whisper 单独能翻出中文。
              const tokens = tokenizeSkillNameWords(name);
              if (tokens.length >= 2) {
                pendingSplit.set(key, name);
                for (const token of tokens) splitTokens.add(token);
              } else {
                pushText(name);
              }
            }
          }
        }
        const desc = (skill.description || '').trim();
        if (desc && desc.length <= 200 // 接口单条上限 200 字符，超长不送
          && !containsChinese(desc)
          && !this.llmDescZhBySkillId.has(skill.id)) {
          const shown = this.getLocalizedSkillDescription(skill.id, skill.name, skill.description, skill.descriptionZh);
          if (!containsChinese(shown)) {
            const key = normalizeSkillNameKey(desc);
            if (!descByKey.has(key)) { descByKey.set(key, [skill.id]); pushText(desc); }
            else { descByKey.get(key)!.push(skill.id); }
          }
        }
      }
      if (texts.length === 0 && splitTokens.size === 0) return;
      const url = getGeneralTranslateUrl();
      let addedCount = 0;
      // 一个 token 一次独立请求：单条文本的 LLM 语境干净（whisper 单独能翻成中文，
      // 跟 openai 同批就被当品牌保留），token 间互不干扰、也绝不成批 20 条混发。
      const post = async (singleTexts: string[]): Promise<[string, string][]> => {
        const response = await window.electron.api.fetch({
          url,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ texts: singleTexts, targetLang: 'zh' }),
        });
        if (!response.ok) return [];
        const data = response.data as { code?: number; data?: Record<string, string> };
        // 后端明确失败（code!==200，如 LLM 全挂）返回报错，不静默回原文冒充译文
        if (data?.code !== 200 || !data.data) return [];
        return Object.entries(data.data);
      };
      const requests: Promise<[string, string][]>[] = [];
      for (let i = 0; i < texts.length; i += 20) { // 整名/描述：接口单次最多 20 条，批次并发
        requests.push(post(texts.slice(i, i + 20)));
      }
      for (const token of splitTokens) {
        if (this.llmRawByKey.has(normalizeSkillNameKey(token))) continue;
        requests.push(post([token]));
      }
      // 并发发出：每批/每个 token 都是一次独立 LLM 调用（慢、5~30s），串行会把时间乘上次数
      const results = await Promise.all(requests);
      for (const entries of results) {
        for (const [raw, zh] of entries) {
          const zhText = sanitizeUserFacingSkillText(String(zh || ''));
          if (!zhText) continue;
          const key = normalizeSkillNameKey(raw);
          // 原文返回也记着（品牌保留翻译如 openai→OpenAI），供拆词拼接用
          this.llmRawByKey.set(key, zhText);
          if (!containsChinese(zhText)) continue;
          if (nameKeys.has(key)) {
            this.llmNameZhByKey.set(key, zhText);
            addedCount += 1;
          } else if (descByKey.has(key)) {
            for (const id of descByKey.get(key)!) this.llmDescZhBySkillId.set(id, zhText);
            addedCount += 1;
          }
        }
      }
      // 整串大模型没翻（品牌等）→ 用拆词的译文拼回：openai + whisper → OpenAI-耳语（- 原样恢复）。
      // 拆词译文优先词典词级（whisper→耳语），再 LLM 原文回传，最后 prettify；任一段有中文即拼。
      for (const [nameKey, originalName] of pendingSplit) {
        if (this.llmNameZhByKey.has(nameKey)) continue;
        const joined = this.joinSplitNameZh(originalName);
        if (joined) {
          this.llmNameZhByKey.set(nameKey, sanitizeUserFacingSkillText(joined));
          addedCount += 1;
        }
      }
      if (addedCount > 0) {
        this.persistLlmCaches();
        for (const callback of this.runtimeTranslationListeners) {
          try { callback(); } catch { /* 订阅者渲染异常不影响翻译落地 */ }
        }
      }
    } catch (error) {
      console.warn('[skill:llm-translate] /api/translate failed (names stay prettified, desc stays original):', error);
    }
  }

  private static readonly LLM_NAME_CACHE_KEY = 'skill-llm-name-zh-cache-v1';
  private static readonly LLM_DESC_CACHE_KEY = 'skill-llm-desc-zh-cache-v1';
  private static readonly GOAL_ZH_CACHE_KEY = 'skill-workshop-goal-zh-cache-v1';
  private static readonly GOAL_SOURCE_CACHE_KEY = 'skill-workshop-goal-source-cache-v1';

  /** 读取 localStorage 里的通用大模型翻译缓存（固定技能文案跨启动复用，防重复计费）。 */
  private loadLlmCaches(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const nameCache = window.localStorage.getItem(SkillService.LLM_NAME_CACHE_KEY);
      if (nameCache) {
        const parsed = JSON.parse(nameCache) as Record<string, string>;
        for (const [key, value] of Object.entries(parsed)) {
          if (value && containsChinese(value)) this.llmNameZhByKey.set(key, String(value));
        }
      }
      const descCache = window.localStorage.getItem(SkillService.LLM_DESC_CACHE_KEY);
      if (descCache) {
        const parsed = JSON.parse(descCache) as Record<string, string>;
        for (const [key, value] of Object.entries(parsed)) {
          if (value && containsChinese(value)) this.llmDescZhBySkillId.set(key, String(value));
        }
      }
      const goalCache = window.localStorage.getItem(SkillService.GOAL_ZH_CACHE_KEY);
      if (goalCache) {
        const parsed = JSON.parse(goalCache) as Record<string, string>;
        const sourcesRaw = window.localStorage.getItem(SkillService.GOAL_SOURCE_CACHE_KEY);
        const goalSources = sourcesRaw ? (JSON.parse(sourcesRaw) as Record<string, string>) : {};
        for (const [key, value] of Object.entries(parsed)) {
          if (value && containsChinese(value)) {
            this.goalZhByProposalId.set(key, String(value));
            // 老缓存只存了译文、没存原文（12-08 之前写的）：没有原文就没法判断「修改后该不该
            // 重译」，按「对不上」处理 ⇒ 下次读到详情时重译一次并补上原文。
            this.goalSourceByProposalId.set(key, goalSources[key] ?? '');
          }
        }
      }
    } catch (error) {
      // 缓存损坏/不可用不影响翻译链路
      console.warn('[skill:llm-translate] failed to load localStorage cache:', error);
    }
  }

  private persistLlmCaches(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(SkillService.LLM_NAME_CACHE_KEY, JSON.stringify(Object.fromEntries(this.llmNameZhByKey)));
      window.localStorage.setItem(SkillService.LLM_DESC_CACHE_KEY, JSON.stringify(Object.fromEntries(this.llmDescZhBySkillId)));
      window.localStorage.setItem(SkillService.GOAL_ZH_CACHE_KEY, JSON.stringify(Object.fromEntries(this.goalZhByProposalId)));
      window.localStorage.setItem(SkillService.GOAL_SOURCE_CACHE_KEY, JSON.stringify(Object.fromEntries(this.goalSourceByProposalId)));
    } catch (error) {
      console.warn('[skill:llm-translate] failed to persist localStorage cache:', error);
    }
  }

  // ===== 技能展示数据就绪订阅 =====

  /** 订阅"技能展示数据就绪"事件（dict-translate 译文落地等），返回取消订阅函数。 */
  onNameTranslationsUpdated(callback: () => void): () => void {
    this.runtimeTranslationListeners.add(callback);
    return () => { this.runtimeTranslationListeners.delete(callback); };
  }
}

export const skillService = new SkillService();
