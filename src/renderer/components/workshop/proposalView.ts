/**
 * 进化工坊的展示层辅助（纯函数，无副作用）。
 *
 * 数据本体来自引擎 skills.proposals.*（类型见 shared/skills/workshop.ts），本文件只把
 * 引擎给的时间戳/状态换算成界面用的标签与配色，不做任何业务判断——尤其不要再琢磨
 * 「这个提案该不该变成已过时」，那是引擎侧的判定（见 apply-transition.ts）。
 *
 * 配色一律返回 Tailwind 类名（走 theme/tailwind/plugin.cjs 里那套 --lobster-* 语义色），
 * 不返回行内 style 对象。原型的 hex 值只在语义能对上时采样，对不上就用最近的语义色，
 * 别把设计稿的十六进制搬进代码。
 */
import {
  SKILL_PROPOSAL_STATUS_LABEL,
  type SkillProposalKind,
  type SkillProposalManifestEntry,
  type SkillProposalScanState,
  type SkillProposalStatus,
  type SkillProposalOptimizedDimensions,
} from '../../../shared/skills/workshop';
import { containsChinese, resolveInstalledSkillDescriptionSync, skillService } from '../../services/skill';

export { SKILL_PROPOSAL_STATUS_LABEL };

type InstalledSkill = ReturnType<typeof skillService.getSkills>[number];
export type { SkillProposalStatus };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * 引擎给的是 ISO 字符串。解析失败一律回落到 0（当作很久以前），不要在这里抛异常——
 * 一个坏时间戳不该让整个列表白屏。
 */
const toTimestamp = (iso: string | undefined | null): number => {
  if (!iso) return 0;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * 同技能重复提案去重（2026-10-25，当天按用户口径重做）：引擎对「该技能已有 pending
 * 提案」只有提示词层面的建议，没有硬校验，同一个技能会攒出多条（真机 8.1 库：
 * pptx×3 pending、dingtalk-chat×4）。展示层两级裁决：
 *
 * ① **技能终态优先**：一个技能存在 rejected / applied 终态条目时，只展示该技能
 *    **最新终态**那条——其余 pending 全部隐藏（旧 pending 是被拒/被采纳版本的
 *    过时旧稿，不该再顶上来让人处理一遍；真机场景：拒掉 dingtalk v2 后 9 月的
 *    v1 旧稿又冒回待处理，用户 2026-10-25 实测打回）。
 *    【2026-10-31 修正】例外：**applied 之后更新的 pending 要放行**——否则技能
 *    采纳一次就永久退出待处理，「持续进化」断流（idiom-generator 真机现场）。
 *    rejected 仍是永久静音（用户定过的口径），不设此例外。
 * ② 无终态的技能：按 (技能, 状态) 分组留 updatedAt 最新一条。
 *
 * ⚠️ quarantined / stale 是引擎自动判的作废终态，**不**参与①的压制——技能有一条
 * stale 的旧稿不该遮住它更新的 pending（否则一次作废就永远堵死该技能的待处理）。
 * ⚠️ 版本号不参与裁决（只按 updatedAt）：引擎版本号是草稿稿次，不是单调时间
 * （revise 起点可能是 v3，旧稿可以是 v1），按版本号排会错；updatedAt 才是权威时序。
 * ⚠️ skillKey 缺失（老数据）按 skillName 兜底；时间戳解析失败按 0（很旧）。
 */
const TERMINAL_DECIDED_STATUSES = new Set<SkillProposalStatus>(['applied', 'rejected']);

export const dedupeProposals = (
  entries: readonly SkillProposalManifestEntry[],
): SkillProposalManifestEntry[] => {
  // 第一遍：每个技能各自找出「最新的已决终态」和「各状态最新一条」。
  const skillKeyOf = (entry: SkillProposalManifestEntry): string =>
    `${entry.skillKey || entry.skillName}`;
  const latestDecided = new Map<string, SkillProposalManifestEntry>(); // 技能 → 最新 applied/rejected
  const latestPerStatus = new Map<string, SkillProposalManifestEntry>(); // (技能,状态) → 最新
  for (const entry of entries) {
    const skill = skillKeyOf(entry);
    if (TERMINAL_DECIDED_STATUSES.has(entry.status)) {
      const current = latestDecided.get(skill);
      if (!current || toTimestamp(entry.updatedAt) > toTimestamp(current.updatedAt)) {
        latestDecided.set(skill, entry);
      }
    }
    const key = `${skill}\u0000${entry.status}`;
    const current = latestPerStatus.get(key);
    if (!current || toTimestamp(entry.updatedAt) > toTimestamp(current.updatedAt)) {
      latestPerStatus.set(key, entry);
    }
  }
  // 第二遍：逐条裁决。
  return entries.filter((entry) => {
    const skill = skillKeyOf(entry);
    const decided = latestDecided.get(skill);
    if (decided) {
      // 终态条目本身照常放行（看板/历史 tab 要看）。
      if (entry === decided) return true;
      // 【2026-10-31 修】applied 之后又出了**更新的** pending：放行，别吞。
      // 旧规则是「有终态就只放终态那一条」，把「已采纳技能的后续 update 提案」也静音了
      // （真机现场：idiom-generator 早上 applied、傍晚新 update pending，待处理页只剩
      // pptx 一张卡、计数「1 个等待中」，而引擎库里 7 条 pending）。自进化的本义就是
      // 迭代——技能采纳过一次之后，后续扫描发现的改进必须还能上待处理。
      // 仅当 pending 比 decided **新**才放行：旧 pending 仍是过时旧稿（规则①的原意）。
      if (
        entry.status === 'pending'
        && decided.status === 'applied'
        && toTimestamp(entry.updatedAt) > toTimestamp(decided.updatedAt)
      ) {
        return true;
      }
      return false;
    }
    const key = `${skill}\u0000${entry.status}`;
    return latestPerStatus.get(key) === entry;
  });
};

/** 列表右侧的短标签：「刚刚 / 31m / 8d」。 */
export const formatAgeLabel = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  if (diff < MINUTE) return '刚刚';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  return `${Math.floor(diff / DAY)}d`;
};

/**
 * 把 ISO 时间串换算成「年-月-日 时:分:秒」（2026-12-01 用户：「看板里面详细：日期处理」）。
 * 看板详情正文块顶部那段 frontmatter 里的 `date:` 行用的，原先直接把引擎的 ISO 串
 * （`"2026-12-01T09:13:06.261Z"`）原样打在屏幕上。**按本机时区换算**，别照抄 UTC 串——
 * 否则北京时间会比用户表盘慢 8 小时。解析失败返回空串。
 */
export const formatProposalDateTime = (iso: string | undefined | null): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const at = new Date(ts);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} `
    + `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
};

/** frontmatter `date:` 行：行首 + 带双引号的 ISO 串。引擎 `yamlScalar` 以 JSON 字符串写值，两侧恒为双引号。 */
const PROPOSAL_DATE_LINE = /^([ \t]*date:[ \t]*)"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))"([ \t]*)$/gm;

/**
 * 看板详情正文块的展示整形（2026-12-01）：frontmatter 里 `date:` 那一行的值换成
 * 「年-月-日 时:分:秒」。其它任何字符都不动——`---`、`name:` / `description:` / `status:` /
 * `version:` 以及正文全部原样。
 *
 * **纯展示层**：草稿文件（PROPOSAL.md）与引擎 record 一个字节都不改，inspect 给的
 * `detail.content` 也不改（`## 修订依据` 那段判据还靠它）。
 * 只认**行首** `date:` —— 正文里出现 `date: xxx`（比如模型写的表格说明）不碰。
 */
export const formatProposalDetailContent = (content: string): string => {
  return content.replace(PROPOSAL_DATE_LINE, (_match, prefix: string, iso: string, suffix: string) => {
    const formatted = formatProposalDateTime(iso);
    // 换算不出来就保留引擎原文，别把这一行弄空。
    return formatted ? `${prefix}"${formatted}"` : `${prefix}"${iso}"${suffix}`;
  });
};

/** 提案版本号 → 界面标签：v2 → V2.0，已是 `1.0.0` 这类带点的值原样保留。 */
export const proposalVersionLabel = (raw: string | undefined | null): string => {
  const trimmed = raw?.trim();
  if (!trimmed) return '';
  const bare = trimmed.replace(/^v/i, '');
  return `V${/^\d+$/.test(bare) ? `${bare}.0` : bare}`;
};

/** 技能当前生效版本的版本号标签：有版本号用版本号，退回初始内容时显示「初始版本」。 */
export const activeSkillVersionLabel = (
  currentSkill: { activeVersion?: string } | null | undefined,
): string => {
  const label = proposalVersionLabel(currentSkill?.activeVersion);
  return label || '初始版本';
};

/** 回退后详情正文 frontmatter 里的 `status` / `version` 行（只认行首，正文里的同名文字不碰）。 */
const CURRENT_SKILL_STATUS_LINE = /^status:[ \t]*.*$/m;
const CURRENT_SKILL_VERSION_LINE = /^version:[ \t]*.*$/m;

/**
 * 详情正文（2026-12-07 产品口径）：回退后显示**技能当前的内容**，而不是被退那一版的提案内容。
 *
 * 背景：回退只恢复磁盘上的 SKILL.md，提案记录不变。界面照提案内容显示的话，回退前后
 * 一字不差，用户无从判断回退是否生效（现场：pptx 回退后详情仍显示 v2 的提案全文）。
 *
 * 口径（算法 / 产品已确认）：
 *   · 这条提案对应的那一版**已被回退** ⇒ 正文换成磁盘上当前的 SKILL.md，并把 frontmatter
 *     的 `version` 写成当前生效的版本号（没有版本号 = 退回初始内容 ⇒ 写「初始版本」），
 *     `status` 写成「已回退」。
 *   · 磁盘上的 SKILL.md 没有这两行（采纳写盘时 `status` / `version` / `date` 被剥掉）：
 *     有 frontmatter 就补在它里面，没有就在开头加一个只含这两行的 frontmatter。
 *   · 未被回退、或引擎没给当前状态（旧引擎 / 读盘失败）⇒ 原样显示提案内容，行为不变。
 *
 * ⚠️ **纯展示层**：只改界面显示，不改提案记录、不改磁盘文件。
 */
export const displayProposalDetailContent = (
  detail: {
    content: string;
    currentSkill?: { rolledBack: boolean; currentContent?: string; activeVersion?: string };
  } | null | undefined,
): string => {
  const proposalContent = formatProposalDetailContent(detail?.content ?? '');
  const currentSkill = detail?.currentSkill;
  if (!currentSkill?.rolledBack || !currentSkill.currentContent) return proposalContent;
  const versionLine = `version: ${JSON.stringify(activeSkillVersionLabel(currentSkill))}`;
  const statusLine = 'status: "已回退"';
  let content = currentSkill.currentContent.replace(/\r\n/g, '\n');
  const hasStatus = CURRENT_SKILL_STATUS_LINE.test(content);
  const hasVersion = CURRENT_SKILL_VERSION_LINE.test(content);
  if (hasStatus) content = content.replace(CURRENT_SKILL_STATUS_LINE, statusLine);
  if (hasVersion) content = content.replace(CURRENT_SKILL_VERSION_LINE, versionLine);
  if (hasStatus && hasVersion) return content;
  const extra = [!hasStatus ? statusLine : '', !hasVersion ? versionLine : ''].filter(Boolean);
  // frontmatter = 文件以 `---` 开头、后面还有一行收尾的 `---`。
  const frontmatterClose = content.startsWith('---\n') ? content.indexOf('\n---', 4) : -1;
  if (frontmatterClose >= 0) {
    return `${content.slice(0, frontmatterClose)}\n${extra.join('\n')}${content.slice(frontmatterClose)}`;
  }
  return `---\n${extra.join('\n')}\n---\n\n${content}`;
};

/**
 * 「N 个支持文件」的显示判据 `shouldShowSupportFileCount` 已于 2026-12-03 删除：
 * 用户定案这一段在前端不再显示（无论几个）。原因见 `ProposalDetail.tsx` 元信息行处的注释。
 */

/**
 * 列表里右侧那个时间标签（设计稿 2026-10-23 的看板左栏）：
 * **今天的直接给钟点**「11:30」，更早的给相对量「3天前 / 1周前 / 1月前」。
 * 与 `formatAgeLabel`（「刚刚 / 31m / 8d」，看板缩略卡与旧列表用的那套）是**两套口径**，
 * 设计稿给的是这套，别互相替换。
 * 解析失败给空串，别在列表里冒出一个「NaN月前」。
 */
export const formatListAge = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const at = new Date(ts);
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfAt = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfAt) / DAY);
  // 同一天（含跨零点的几小时）走钟点——「0天前」不是人话。
  if (dayDiff <= 0) return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  if (dayDiff < 7) return `${dayDiff}天前`;
  if (dayDiff < 30) return `${Math.floor(dayDiff / 7)}周前`;
  return `${Math.floor(dayDiff / 30)}月前`;
};

/** 详情里的完整说法：「编辑于 32 分钟前」。 */
export const formatEditedAt = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  if (diff < MINUTE) return '编辑于刚刚';
  if (diff < HOUR) return `编辑于 ${Math.floor(diff / MINUTE)} 分钟前`;
  if (diff < DAY) return `编辑于 ${Math.floor(diff / HOUR)} 小时前`;
  return `编辑于 ${Math.floor(diff / DAY)} 天前`;
};

/**
 * 看板状态胶囊里的等待时长：「1小时28分钟」。
 * 粒度到分钟就够了——提案是给人审的，秒级变化没有意义。
 */
export const formatWaitDuration = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '';
  const totalMinutes = Math.floor(Math.max(0, now - ts) / MINUTE);
  if (totalMinutes < 1) return '不到 1 分钟';
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  // **分钟补零到两位**（2026-10-23 用户要求）：「1小时05分钟」而不是「1小时5分钟」。
  // **小时不补** —— 设计稿写的就是「2小时35分钟」，补成「02小时」反而跟稿子对不上。
  // 天数同理不补（「3天5小时」）。
  const mm = String(minutes).padStart(2, '0');
  if (days > 0) return hours > 0 ? `${days}天${hours}小时` : `${days}天`;
  if (hours > 0) return minutes > 0 ? `${hours}小时${mm}分钟` : `${hours}小时`;
  return `${mm}分钟`;
};

/**
 * 上次扫描的短标签：「今天 10:30 / 昨天 10:30 / 3月5日 10:30」。
 * 引擎从没扫过时不给 lastScanAt，此时如实说「尚未扫描」，不要落成「今天 00:00」。
 */
export const formatLastScan = (iso: string | undefined | null, now: number = Date.now()): string => {
  const ts = toTimestamp(iso);
  if (!ts) return '尚未扫描';
  const at = new Date(ts);
  const hhmm = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const today = new Date(now);
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfAt = new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfAt) / DAY);
  if (dayDiff <= 0) return `今天 ${hhmm}`;
  if (dayDiff === 1) return `昨天 ${hhmm}`;
  return `${at.getMonth() + 1}月${at.getDate()}日 ${hhmm}`;
};

export type RecencyGroupName = '今天' | '更早';

/**
 * 原型把列表分成「今天 / 更早」两段。这里按自然日切：同一日历日算今天，
 * 其余一律归到第二段（原型也只有两段，不再细分）。
 * 2026-10-23 按设计稿把第二段的文案从「本周较早时候」改成**「更早」**——
 * 它本来就不只覆盖本周（`recencyGroupOf` 只按自然日切，一个月前的也落这里），
 * 旧文案是错的。
 */
export const recencyGroupOf = (iso: string | undefined | null, now: number = Date.now()): RecencyGroupName => {
  const ts = toTimestamp(iso);
  if (!ts) return '更早';
  const then = new Date(ts);
  const today = new Date(now);
  const sameDay =
    then.getFullYear() === today.getFullYear() &&
    then.getMonth() === today.getMonth() &&
    then.getDate() === today.getDate();
  return sameDay ? '今天' : '更早';
};

export const RECENCY_GROUP_ORDER: RecencyGroupName[] = ['今天', '更早'];

/**
 * 状态徽标配色。已隔离与已过时共用灰调——两者都是「不用你管了」的终态，
 * 区分它们的是 statusReason 文案而不是颜色。
 */
const STATUS_BADGE_CLASS: Record<SkillProposalStatus, string> = {
  pending: 'text-warning',
  applied: 'text-success',
  rejected: 'text-secondary',
  quarantined: 'text-muted',
  stale: 'text-muted',
};

/**
 * 引擎的 title 是 `Create X` / `Update X` 这样的机器串（见引擎 service-propose.ts），
 * 直接显示等于把动词当标题。展示时剥掉前缀——设计稿的卡片标题是「办公文档输出验证」
 * 这样的人话，不是「Update 办公文档输出验证」。
 * 剥完为空就退回原文，别把标题弄没了。
 */
export const displayProposalTitle = (title: string): string => {
  const stripped = title.replace(/^(Create|Update)\s+/i, '').trim();
  return stripped || title;
};

/** 提案侧能提供的、用于「认出这是哪个已装技能」的全部字段。 */
type ProposalIdentity = {
  skillName: string;
  skillKey?: string;
  /** 引擎的 `Create X` / `Update X` 标题，取名字做点名判据用。 */
  title?: string;
  /** 提案描述（英文原文，引擎产物）。同样只用于点名判据。 */
  description?: string;
};

/**
 * 提案 → 已装技能表里的**同一条技能记录**，找不到返回 undefined。
 *
 * 三档，按可靠性从高到低：
 *   1. `name` 精确等值；
 *   2. `id` / `skillKey` 尾段等值（提案的 skillKey 可能是 `agentId/name` 这种复合形式，
 *      尾部才是技能名）；
 *   3. **派生前缀**（2026-10-29 补，见 `findDerivedInstalledSkill`）—— 上面两档都 miss
 *      时的兜底，专门收拾引擎把「改现有技能」写成 `create` 的情形。
 *
 * ⚠️ **技能名与描述的中文取值共用它**（同名同描述两条链要是各查各的，同一张卡片
 * 上会出现「中文名 + 另一条技能的中文描述」这种错配），改口径只改这里一处。
 */
const findInstalledSkillForProposal = (entry: ProposalIdentity): InstalledSkill | undefined => {
  const bare = entry.skillKey ? entry.skillKey.split('/').pop() : undefined;
  const exact = skillService.getSkills().find(
    s => s.name === entry.skillName
      || (bare !== undefined && (s.id === bare || s.id === entry.skillKey || s.name === bare)),
  );
  return exact ?? findDerivedInstalledSkill(entry);
};

/** 技能名里的分隔符：前缀回落必须落在这些字符上，否则 `pdf` 会匹配到 `pdfx-...`。 */
const SKILL_NAME_BOUNDARY = new Set(['-', '_', '.', ' ', '/']);

/** 与 `skillService` 里 `normalizeSkillNameKey` 同口径：去掉分隔符 + 转小写后做子串比较。 */
const normalizeForNaming = (value: string): string => value.replace(/[\s_\-./（）()]/g, '').toLowerCase();

/**
 * 提案 slug 派生自哪个已装技能 —— 前缀命中 **且提案正文点到了这个名字**，取命中的最长的那个。
 *
 * 为什么需要这一档（2026-10-29 用户：「这俩技能一样么？…名称、英文、翻译对不上」）：
 * 引擎把「给 `technology-search` 加范围边界与回退」这件事记成了一条 **create** 提案，
 * 名字是 `technology-search-domain-fallback`。于是：
 *   · 已装技能表里查不到它（表里只有 `technology-search`）⇒ 上面两档全 miss；
 *   · 名称只能拿整串 slug 去 dict/LLM 硬翻 ⇒ 中文变成「技术搜索领域可依靠的东西」；
 *   · 而技能页那条走的是 `technology-search` 的拆词（technology→技术、search→搜索）
 *     ⇒「技术搜索」。
 * 同一个技能，两处两套输入、两条兜底链，结果必然对不上。这一档把 create 提案接回
 * 它派生自的那条已装技能，名称/描述于是和技能界面同源。
 *
 * ⚠️ **光有前缀不够，正文还必须点名**（2026-10-29 用户定案，真机 10 条 create 提案逐条验过）：
 *   · 只按前缀 ⇒ `nextclaw-financial-query` 会被挂到「企业人员与账单」的 `nextclaw` 上，
 *     而它讲的是股票行情、跟那个技能毫无关系 —— 标题和正文对不上，比不折叠更糟；
 *   · 加上点名 ⇒ 上面这条 MISS（正文只有 Financial/stock quotes，没提 nextclaw），
 *     而 `technology-search-domain-fallback`、`chinese-calendar-unified-exec-20261027`、
 *     `resume-review flexible input`、`pptx chinese font` 全部命中。
 *   点名判据 = 候选名归一化后是正文子串，**或**它的首段词（第一个分隔符之前、≥4 字符）
 *   是正文子串 —— 后者兜住 `article-writer quick write` 这种正文只写 `article` 不提全名、
 *   `resume-review flexible input` 这种正文写 `Resume review`（空格版）的情形。
 *   正文只取 `title` + `description`：`goal` / `evidence` 不在清单条目上（要 inspect 才有），
 *   而这张表在列表阶段就要用。
 *
 * ⚠️ **只做前缀匹配，不做子串/模糊匹配**：宁可认不出（落回提案自己的 slug），也不要
 * 认错 —— 认错会把 A 技能的中文名和描述套到 B 技能的提案上。
 * ⚠️ 候选名最短 4 个字符：3 个字母的短名（`pdf`）在任何英文正文里都会撞，而这类提案
 * 本来就走上面两档精确命中，不需要这一档。
 * ⚠️ 多个候选都命中时取**最长的**（`docx-pptx-xxx` 取 `docx-pptx` 而不是 `docx`）。
 */
const findDerivedInstalledSkill = (entry: ProposalIdentity): InstalledSkill | undefined => {
  // 两个字段都试：引擎老数据里 `skillName` 可能带空格（`pptx chinese font`）而
  // skillKey 是连字符形式（`pptx-chinese-font`），任一路能前缀命中就算数。
  const slugs = [entry.skillKey, entry.skillName]
    .map(slug => (slug || '').trim().toLowerCase())
    .filter(Boolean);
  if (slugs.length === 0) return undefined;
  // 点名判据的取文：title + description，剔除提案**自己的 slug**（否则「自己点名自己」，
  // `Create xlsx-style-inject` 里的 `xlsx` 会把每个立项提案都判成派生自 xlsx）。
  let body = normalizeForNaming(`${entry.title ?? ''}\n${entry.description ?? ''}`);
  for (const slug of new Set([entry.skillName, entry.skillKey, entry.skillKey?.split('/').pop()])) {
    const normalized = normalizeForNaming(slug || '');
    if (normalized) body = body.split(normalized).join('\u0000');
  }
  if (!body) return undefined;
  let best: { skill: InstalledSkill; length: number } | undefined;
  for (const skill of skillService.getSkills()) {
    const candidates = [skill.skillKey, skill.id, skill.name]
      .map(value => (value || '').trim().toLowerCase())
      .filter(Boolean);
    for (const candidate of candidates) {
      if (candidate.length < 4) continue; // 见上：3 字符短名误配风险远大于收益
      const normalized = normalizeForNaming(candidate);
      const head = candidate.split(/[-_. /]/)[0];
      const named = body.includes(normalized) || (head.length >= 4 && body.includes(head));
      if (!named) continue;
      for (const slug of slugs) {
        if (slug === candidate || !slug.startsWith(candidate)) continue;
        if (!SKILL_NAME_BOUNDARY.has(slug[candidate.length] ?? '')) continue;
        if (!best || candidate.length > best.length) best = { skill, length: candidate.length };
      }
    }
  }
  return best?.skill;
};

/**
 * 提案技能名的中文化展示（2026-10-25 用户点名「跟技能、已安装这块的翻译逻辑一致」）。
 * 直接走技能界面那条 `resolveSkillNameParts` 链，**且 L1/L2 也对齐**：
 *   L1 nameZh —— 从**已装技能表**按名/前缀捞出该技能的 nameZh（SKILL.md frontmatter，
 *      主进程 skills:list 时已带出，见 skillManager 的 [skills:nameZh] 日志）。工坊提案
 *      多数是已装技能的升级，`dingtalk-chat` → 「钉钉群聊 / 消息 Skill」就是这层命中的
 *      —— 2026-10-25 第一版只递了 dict/LLM 兜底（漏 L1），结果 LLM 现翻出
 *      「Dingtalk-对话」，与已安装界面不一致，被用户打回。
 *   L2 市场缓存 nameZh（getMarketplaceNameZh，走 resolveSkillNameParts 内部）。
 *   之后 dict-translate / LLM 兜底同链路。
 * 那条「已装技能记录」的查找见 `findInstalledSkillForProposal`（与描述共用）。
 * 名单的**补译触发**在 WorkshopView（ensureNameTranslationsForNames），译名落地后靠
 * onNameTranslationsUpdated 订阅重渲染；已装技能表为空时（loadSkills 未完）L1 自然
 * miss，落到 L2 以下，行为不变。
 *
 * ⚠️ 入参要**带上 title / description**（`SkillProposalManifestEntry` 整个传进来即可）：
 * 派生前缀那一档要靠提案正文点名才认（见 `findDerivedInstalledSkill`），只传名字认不出
 * `technology-search-domain-fallback` 这类被引擎写成 create 的升级。
 */
export const displayProposalSkillName = (entry: ProposalIdentity): string => {
  const installed = findInstalledSkillForProposal(entry);
  // ⚠️ **命中原技能时三个入参必须整组取自那条已装记录**（2026-10-29 用户：「技能工坊的
  // 技能名称、翻译，要跟技能界面一致」）。SkillsManager 那行渲染是
  // `resolveInstalledSkillNameParts(skill)` —— 直接拿已装技能对象。这里如果只借
  // `nameZh`、`id`/`name` 仍用提案自己的值，就会在下面这种场景与技能界面分叉：
  //   · 提案的 skillKey 是复合形式（`agentId/name`）或与已装 id 不同名 ⇒
  //     `getMarketplaceNameZh(传入 id)` 精确比较 miss ⇒ 跳过市场那一档，
  //     落到 dict/LLM 现翻，而技能界面用真实 id 命中市场 nameZh ⇒ 两处中文不同。
  // 所以命中就整组换成已装记录，只有查不到（create 类新技能）才退回提案自己的键。
  // 「查得到」包含 `findDerivedInstalledSkill` 的前缀回落 —— 引擎把「改现有技能」写成
  // create 提案时（`technology-search-domain-fallback`），正是靠那一档才能与技能页同源。
  const parts = skillService.resolveInstalledSkillNameParts(
    installed
      ? { id: installed.id, name: installed.name, nameZh: installed.nameZh }
      : { id: entry.skillKey || entry.skillName, name: entry.skillName },
  );
  return parts.zh ?? parts.en;
};

/**
 * 首字母大写（2026-12-03，工坊标题的公共方法）：**只**把开头的第一个字母转成大写，
 * 其余字母原样保留 —— 不是按单词逐个的 Title Case。
 * 开头不是拉丁字母（中文、数字、符号、空串）时原样返回。
 */
export const capitalizeFirstLetter = (text: string): string =>
  text.replace(/^[a-z]/, (first) => first.toUpperCase());

/**
 * 提案卡**第一行**（版式上那行英文标题）的取值。
 *
 * 技能界面的版式是「英文主标题 + 中文副标题」（`SkillsManager` 里 `parts.en` / `parts.zh`），
 * 工坊是「标题 + 中文名」两行。2026-10-29 用户：「技能工坊的升级，这块的**技能名称、英文**、
 * 翻译，要跟技能界面一致」—— 于是第一行也改成 `parts.en`，不再直接用引擎的 title：
 *   · title 是机器串（`Create X` / `Update X`），剥掉前缀后**对 create 类提案就是那个 slug**
 *     （`technology-search-domain-fallback`），跟技能页的 `technology-search` 对不上；
 *   · 命中已装记录（含前缀回落）时改读 `parts.en`，与技能页两行取自同一个函数；
 *   · **查不到已装记录**（真正的新技能，如 `node-script-execution`）只能退回 title ——
 *     这时两处本来就没有同一个技能可比，退回原文比编一个假名字诚实。
 * ⚠️ 别把它并入 `displayProposalTitle`：那个还用于搜索匹配与文案兜底，语义是「引擎给的
 * 标题剥前缀」，保留原样。
 * 【2026-12-03】返回值统一过 `capitalizeFirstLetter`（用户：「首字母大写」+「建议用一个公共
 * 大写的方法」）：大卡 / 缩略条 / 看板列表 / 看板详情的标题都取自这里，一处改四处一致。
 * ⚠️ 它只用于渲染，不参与搜索匹配 —— 所以在这里改大小写不会影响匹配。
 */
export const displayProposalHeading = (
  entry: ProposalIdentity,
): string => {
  const installed = findInstalledSkillForProposal(entry);
  // `title` 在 `ProposalIdentity` 上是可选的（列表阶段的入参可能不带），
  // `displayProposalTitle` 只收 string ⇒ 这里先兜底成空串再交出去。
  const fallbackTitle = displayProposalTitle(entry.title ?? '');
  if (!installed) return capitalizeFirstLetter(fallbackTitle);
  const parts = skillService.resolveInstalledSkillNameParts({
    id: installed.id,
    name: installed.name,
    nameZh: installed.nameZh,
  });
  // parts.en 兜底成空串时（name 为空）退回 title，别让标题行整个消失。
  return capitalizeFirstLetter(parts.en || fallbackTitle);
};

/**
 * 提案描述的**中文展示**（2026-10-26 用户：「看板里这块里面的内容没翻译」——
 * 提案卡片的描述一直是引擎给的英文原文，而技能名那行早就有中文）。
 *
 * 走**技能界面那条描述链**（`getLocalizedSkillDescription`，与技能名用同一条
 * 「已装技能记录」查找）：
 *   L1 descriptionZh —— 已装技能 SKILL.md frontmatter 自带的中文描述（skill-creator
 *      产出的技能都有，见主进程 `[skills:nameZh]` 日志），**绝大多数 update 类提案走这层**；
 *   L2 市场缓存描述 → L3 内置 kit 描述 → L4 LLM 翻译兜底（`ensureDescriptionTranslationsForEntries`
 *      异步填空，见 WorkshopView）→ 全 miss 回英文原文。
 *
 * ⚠️ **描述是「按技能身份」取中文，不是「按这段英文」翻译** —— 与技能名同一取舍：
 * 提案若改写了 description，这里显示的是该技能**当前已装版本**的中文描述（可能与提案
 * 里的英文有新差）。要消除这点只能让引擎在提案里直接下发 descriptionZh，别在渲染侧
 * 自作聪明去比对英文串（比对不出「这版改了没改」）。
 * ⚠️ `resolveInstalledSkillDescriptionSync` 只是 i18n 取值 + 文案清洗，非中文界面下
 * 它会返回英文原文，不用在这里判语言。
 */
export const displayProposalDescription = (
  entry: { skillName: string; skillKey?: string; description: string },
): string => {
  const installed = findInstalledSkillForProposal(entry);
  return resolveInstalledSkillDescriptionSync(
    skillService.getLocalizedSkillDescription(
      // 查找键优先用**已装记录的 id**（市场/LLM 层都按它缓存），没有再退回提案的 skillKey/name
      installed?.id || entry.skillKey || entry.skillName,
      entry.skillName,
      entry.description,
      installed?.descriptionZh,
    ),
  );
};

/** 提案描述的**补译入参**（WorkshopView 起翻译用）：查找键与 displayProposalDescription 同一口径。 */
export const proposalDescriptionTranslationEntry = (
  entry: { skillName: string; skillKey?: string; description: string },
): { id: string; name: string; description: string } => {
  const installed = findInstalledSkillForProposal(entry);
  return {
    id: installed?.id || entry.skillKey || entry.skillName,
    name: entry.skillName,
    description: entry.description,
  };
};

/**
 * 提案描述的取值（2026-12-03 技能进化描述文案优化）：有 `goal` 时显示「这次改了什么」，
 * 没有则回退技能功能介绍（`displayProposalDescription`）。
 *
 * 为什么：`description` 回答的是「这个技能是什么」，`goal` 才回答「这次改了什么」。
 * 看板卡片是用户决定采不采纳的地方，读的应该是后者。
 *
 * ⚠️ `goal` 只在 **inspect 结果的 record** 上有（列表接口不带）。切卡后 inspect 回来之前
 *    record 为空，此时按技能介绍显示，回来后再切换 —— 这是已知且接受的行为。
 * ⚠️ `goal` 没有翻译链路，引擎写什么这里就显示什么（提示词里已要求写中文）。
 * ⚠️ 存量提案的 `goal` 为空，会一直显示技能介绍，这是预期行为。
 * ⚠️ 【2026-12-07】`goal` 不含中文时不直接显示英文原文：有补译（`skillService.getGoalZh`，
 *    见 `ensureGoalTranslations`）用译文；译文还没回来（或未登录 / 翻译失败）先回退技能介绍。
 *    来源是改动前写出的存量提案 —— 引擎自 2026-12-07 起拒绝非中文的 `goal`。
 *
 * @param record  inspect 返回的 record，未加载时传 undefined / null
 * @param entry   提案条目，回退时用
 */
export const displayProposalChangeNote = (
  record: { goal?: string } | null | undefined,
  entry: { id: string; skillName: string; skillKey?: string; description: string },
): string => {
  const goal = record?.goal?.trim();
  if (!goal) return displayProposalDescription(entry);
  if (containsChinese(goal)) return goal;
  return skillService.getGoalZh(entry.id) || displayProposalDescription(entry);
};

/**
 * 详情卡左上角那颗蓝色 pill（设计稿的「SKILL UPDATE」）。
 *
 * ⚠️ **2026-10-29 用户定案：`create` 也显示「SKILL UPDATE」** —— 原来这里是
 * `kind === 'create' ? 'SKILL CREATE' : 'SKILL UPDATE'`，用户贴出「SKILL CREATE」那张图
 * 要求「这个换成这个（SKILL UPDATE）」，追问后确认是**两支统一成一个文案**，
 * 不是把 create 换成别的新词。⇒ 现在**不看 kind**，恒返回同一个串。
 *
 * 参数留着（改名 `_kind` 只为过 `noUnusedParameters`）：调用点还是按 kind 传，
 * 将来要恢复区分就改这一行、不用动两个调用点（`ProposalBoard` / `ProposalDetail`
 * 都经由 `ProposalChrome.tsx` 的 `KindBadge`）。
 * 也**别改成从 title 文案里猜** —— title 是机器串（`Create X` / `Update X`），
 * 那是实现细节不是契约。
 */
export const proposalKindLabel = (_kind: SkillProposalKind): string => 'SKILL UPDATE';

/**
 * 设计稿（2026-10-23）：
 *   height 26px / border-radius 6px / padding 5px 8px / background rgba(41,74,251,0.1)；
 *   文字 PingFang SC 13px / 500 / 行高 16px / 字距 0 / #294AFB。
 * 背景**不写 `bg-primary/10`**：`--lobster-primary-muted` 就是 `rgba(41,74,251,0.10)`，
 * 跟设计稿那个值一模一样，但它是语义 token，跟随主题。
 * **纵向 padding 那 5px 没落** —— 高度由 `h-[26px]` 钉死，再给 `py` 就是同一个维度两个来源，
 * 改一个忘一个必然出事。横向 8px = `px-2`。
 */
export const PROPOSAL_KIND_BADGE_CLASS =
  'inline-flex h-[26px] shrink-0 items-center rounded-[6px] bg-primary-muted px-2 text-[13px] font-medium uppercase leading-4 tracking-normal text-primary';

/**
 * 「待处理」tab 的卡片列宽。
 *
 * ⚠️ **2026-10-29 用户定案：改成百分比，不要 `max-w` 封顶**。
 * 原话：「max-w-[540px]，改成百分比」「改成自适应的？类似我本地这种效果」。
 * 起因是高 DPI / 大分辨率机器（窗口 2560 宽）上，540 封顶让卡片在内容区里只占
 * 约 23%，四周空一大片，2K 屏看着像「卡片缩成一小条」；而他本机 1280 窗口下
 * 卡片约占内容区 53%，那个比例才是设计稿给的比例。
 *
 * 取值 `52.94%` = 设计稿 540 / 内容区 1020 —— **保持设计稿的比例，跟着窗口等比放大**：
 * 内容区 1020 时仍是 540（跟改前完全一致），2560 窗口时自动变成 ≈1240，不再一小条。
 *
 * ⚠️ 别再加回 `max-w-*`：用户明确要的就是「不封顶、按比例」。
 * 也别改回 `w-full`（那就是 100% 满宽，卡片会顶到内容区两边，比设计稿松得多）。
 *
 * ⚠️ **2026-10-31 补「窄窗口固定、宽窗口百分比」的下限**（用户原话：「本来我客户端很小的时候，
 * 按道理这块就是原来的那种固定宽度，大于多少的时候才是百分比……现在左右没有那么多留白了」）。
 * 纯 `52.94%` 是**相对父内容盒**算的，窗口一窄就跟着一起窄：内容盒 634 时只剩 336，
 * 两侧各空 149，比设计稿的 540 窄一大截。
 * ⇒ 现在写 `min(100%, max(540px, 52.94%))`，三段行为：
 *   · 内容盒 < 1020：`max` 取 540 ⇒ **固定 540（= 设计稿原值，也就是他说的「原来的固定宽度」）**；
 *   · 内容盒 > 1020：`max` 取 52.94% ⇒ 按比例跟着变宽（2560 窗口 ≈1165，2K 屏不再是一小条）；
 *   · 极窄（内容盒 < 540）：外层 `min(100%, …)` 兜底成满宽，**不会横向溢出**。
 *   （`min` 必须在外层：只写 `min-w-[540px]` 时按 CSS 规范 min-width 压过 max-width，
 *   窄窗口会硬撑出横向滚动条。）
 *   切换点 1020 = 540 ÷ 52.94%，也就是设计稿的内容区宽，不需要另设断点。
 *
 * 上面的计数行（「N 个 SKILLS 等待中 / 当前第 N 个」）共用这个类，左右边界才对得齐。
 */
export const BOARD_CARD_COLUMN_CLASS = 'mx-auto w-[min(100%,max(540px,52.94%))]';

/**
 * 大卡**左右留白**的宽度类（2026-12-04）：卡片两侧各留 24px 给它的外阴影
 * （卡片区会滚动、会裁掉溢出的内容，不留边阴影会被切成直边）。
 * ⚠️ 计数行（`WorkshopView` 的 `.workshop-board-count-row`）要和卡片**左右对齐**，
 * 所以它也挂这同一个类 —— 两处共用一个来源，改留白时不会一处改了一处没改。
 */
export const BOARD_CARD_GUTTER_CLASS = 'px-6';

/**
 * 状态胶囊。`sm` 给列表徽标与详情头部（跟 26px 的 kind 胶囊并排，高度对得上），
 * `md` 大一号。
 * `sm` 原来没有 `gap` —— 那时胶囊里只有文字；2026-10-23 用户要求详情头部复用这颗胶囊
 * 并且**前面带圆点**（`ProposalChrome.tsx` 的 `ProposalStatusIndicator`），
 * 补 `gap-1` 让点与字不贴在一起。
 *
 * ⚠️ **2026-10-23 五档一起去掉了背景色与边框**（用户贴出当前渲染串
 * `… rounded-lg border … bg-surface-raised text-muted border-border`，
 * 说「这块去掉背景色，边框」；问过范围后选的是**五档全去**，不是只去灰底那三档）。
 * ⇒ 基串里的 `border`（宽度）删掉，各档的 `bg-*` 与 `border-*` 全删，**只留文字色**。
 * · `rounded-lg` / padding / `inline-flex` 都留着 —— 它现在是个纯文字标签，
 *   但**换回带底色的形态时这些还得用**，删了就是一串连锁改动。
 * · 于是这颗胶囊与它前面那颗圆点（`ProposalStatusIndicator` / `boardStatusDotClass`）
 *   **成了唯一的颜色载体**：颜色只从文字色和圆点来，别再加底/框。
 * · ⚠️ 它是**共用**的：`ProposalBoard`（待处理大卡）与 `ProposalDetail`（看板详情）
 *   同时受影响。两处一起变，不要只按其中一处调。
 */
export const proposalStatusBadgeClass = (
  status: SkillProposalStatus,
  size: 'sm' | 'md' = 'sm',
): string => {
  const sizeClass =
    size === 'sm' ? 'gap-1 px-2 py-0.5 text-[11px] leading-[18px]' : 'gap-1.5 px-2.5 py-1 text-[13px] leading-[20px]';
  return `inline-flex shrink-0 items-center rounded-lg ${sizeClass} ${STATUS_BADGE_CLASS[status]}`;
};

/**
 * 看板状态胶囊前面那个小圆点。原型里只有「待处理」那颗是**带白描边的橙色发光点**，
 * 所以这套描边+光晕只给 pending；`applied` 是后加的素色点，仍只给颜色；
 * 其余终态返回 null，表示不画点（**别再按「终态一律 null」改回去**，`applied` 是要点的）。
 *
 * 设计稿（2026-10-23）：
 *   8×8 / `linear-gradient(180deg, #fc8c15cc 0%, #fc8c15 100%)` /
 *   `border: 1px solid #FFFFFF` / `box-shadow: 0 1px 4px 2px rgba(252,140,21,0.15)`。
 * ⚠️ **橙色写精确值，没走 `warning` token**：`--lobster-warning` 是 `#f59e0b`（琥珀，偏黄一档），
 * 跟设计稿这颗偏红的橙 `#fc8c15` **不是一个色**。10 套主题里 warning 都是同一个值，
 * 说明它是固定色板而非随主题变的语义色，所以用精确值不损失主题化能力。
 * 形状走 `border-box`：`h-2 w-2` 是含边框的总尺寸 8px，内容盒自动让出 1px 白边。
 *
 * ⚠️ **2026-10-28 描边从 `border-surface` 改成 `border-white`**：用户贴出这串类名，给了
 * 深色模式的精确值 `border: 1px solid #FFFFFF`。原来写 `border-surface` 是靠主题变量在浅色下
 * 取到 `#FFFFFF`、深色下翻成 `#1A1D27`（≈ 无描边）—— 用户要的是**两种模式都是白边**，
 * 所以这里改成恒定白，别改回 `border-surface`（那会把深色态又翻暗）。
 * 渐变与投影两项用户给的值与现状完全一致，**没动**。
 */
const PENDING_DOT_STYLE =
  'border border-white bg-gradient-to-b from-[#fc8c15cc] to-[#fc8c15] shadow-[0px_1px_4px_2px_rgba(252,140,21,0.15)]';

/**
 * 同一处的「已采纳」那颗点（2026-10-28 用户：「采纳是这个：`background: #06BC64;
 * border: 1px solid #FFFFFF`」）。
 *
 * ⚠️ 值是用户给的**写死值**，没走 `bg-success`：`--lobster-success` 是 `#22c55e`，
 * 比这个绿亮一档（同 `listStatusDotClass` 那条注释的结论）。
 * `border-white` 而不是 `border-surface`，理由同上一颗 —— 白边与明暗无关。
 */
const APPLIED_DOT_STYLE = 'border border-white bg-[#06BC64]';

export const boardStatusDotClass = (status: SkillProposalStatus): string | null =>
  status === 'pending' ? PENDING_DOT_STYLE : status === 'applied' ? APPLIED_DOT_STYLE : null;

/** 看板上代表「这条提案还没人管」的小圆点样式，与 `boardStatusDotClass('pending')` 同源。 */
export const PENDING_DOT_CLASS = PENDING_DOT_STYLE;

/**
 * 「看板」左栏列表项状态行那颗点（设计稿 2026-10-23 给了每个状态的精确值）。
 *
 * 与 `boardStatusDotClass` **不是同一个函数**，别合并：
 * - 那个是给详情卡用的 —— 终态一律不画点（返回 null），且 pending 那颗带**白描边 + 橙色光晕**；
 * - 这个是给列表用的 —— **终态也要画点**（灰点，正是靠它区分「已拒绝 / 已隔离 / 已过时」）。
 *
 * ⚠️ **2026-10-23 用户给了三档精确值，全是写死的（都不是主题 token）**：
 * · 待处理 `#FC8C15`、已采纳 `#06BC64`、已拒绝 `#B5B5B5`，**三颗都带 `1px solid #FFFFFF` 白边**。
 * · 白边这一条**推翻了本文档早先的写法**：原来我判「列表底色是浅灰、白描边会显白圈」所以没画边，
 *   用户直接给了 `border: 1px solid #FFFFFF` ⇒ **白边照画**（`h-2 w-2` 是含边框的总尺寸 8px，
 *   `border-box` 下内容盒自动让出 1px）。
 * · `#06BC64` **不是** `--lobster-success`（那是 `#22c55e`，亮一档）——所以没沿用 `bg-success`。
 * · ⚠️ **已隔离 / 已过时用户没单独给**：这里跟「已拒绝」共用 `#B5B5B5`。要是它们该有别的灰，说一声。
 */
export const listStatusDotClass = (status: SkillProposalStatus): string => {
  if (status === 'pending') return 'border border-white bg-[#FC8C15]';
  if (status === 'applied') return 'border border-white bg-[#06BC64]';
  return 'border border-white bg-[#B5B5B5]';
};

/**
 * 列表项状态文案的颜色，跟上面那颗点配对（pending 橙 / applied 绿 / 终态中性灰）。
 * 字号 12px / 字重 500 / 行高 16px 是共用规格，写在 JSX 那层，这里只管颜色。
 *
 * ⚠️ **待处理的文字色跟点不同**：点 `#FC8C15`、文字 **`#ED871A`**（设计稿两个值，别拉平）。
 * ⚠️ **已采纳的文字色用户没给**：这里跟着点走 `#06BC64`（原来是 `text-success` = `#22c55e`，
 *   跟点会是两种绿，所以改掉了）。**这条是配的、不是他给的**。
 */
export const listStatusTextClass = (status: SkillProposalStatus): string => {
  if (status === 'pending') return 'text-[#ED871A]';
  return 'font-normal text-[#585858]';
};

/**
 * 看板详情卡的状态胶囊文案。待处理态带等待时长，其余显示终态名。
 * 「跳过」与「拒绝」在引擎里同一个 rejected 状态，只是看板沿用原型的说法。
 */
export const boardStatusLabel = (entry: SkillProposalManifestEntry, now: number = Date.now()): string => {
  switch (entry.status) {
    case 'pending': {
      const wait = formatWaitDuration(entry.createdAt, now);
      return wait ? `已等待 ${wait}` : '等待审核';
    }
    case 'applied':
      return '已应用';
    case 'rejected':
      return '已跳过';
    case 'quarantined':
      return '已隔离';
    case 'stale':
      return '已过时';
    default:
      return '';
  }
};

/**
 * 扫描状态文案。只用于详情里的补充信息；提案状态才是主状态。
 * 注意 scan.state 与提案 status 是两个枚举，quarantined 在两边同名但含义层次不同。
 */
export const SCAN_STATE_LABEL: Record<SkillProposalScanState, string> = {
  pending: '待扫描',
  clean: '扫描通过',
  failed: '扫描失败',
  quarantined: '已隔离',
};

/** 列表 tab 的顺序与文案，跟状态枚举一一对应。 */
export type ProposalTabKey = 'all' | SkillProposalStatus;

export const PROPOSAL_TABS: { key: ProposalTabKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待处理' },
  { key: 'applied', label: '已应用' },
  { key: 'rejected', label: '已拒绝' },
  { key: 'quarantined', label: '已隔离' },
  { key: 'stale', label: '已过时' },
];

/** 提案来源会话，仅展示不可跳转。 */
export const sourceSessionLabel = (sessionKey: string | undefined | null): string => {
  const raw = (sessionKey ?? '').trim();
  if (!raw) return '';
  // managed key 形态是 agent:<agentId>:lobsterai:<sessionId>，展示只要尾段。
  const parts = raw.split(':');
  return parts[parts.length - 1] || raw;
};

/**
 * 「已进化 N 个 SKILL」——必须按技能去重，不能数提案条数：
 * 同一个技能可能被反复修订，每次修订都是一条独立的 applied 提案。
 */
export const countEvolvedSkills = (proposals: SkillProposalManifestEntry[]): number => {
  const keys = new Set<string>();
  for (const p of proposals) {
    if (p.status === 'applied') keys.add(p.skillKey || p.id);
  }
  return keys.size;
};

/** 待处理提案数（含看板计数与「N 个提案等待中」）。 */
export const countPending = (proposals: SkillProposalManifestEntry[]): number =>
  proposals.filter((p) => p.status === 'pending').length;

/**
 * 「回退上一版」按钮的唯一可见性判据（2026-11-26 用户点名）。
 *
 * 用户原话：「进化工坊/看板，待处理，右下角不要显示回退按钮」。
 * 回退是**已应用提案的事后反悔**；审批中（pending）的右下角只能是
 * 不采纳 / 修改 / 采纳 三个审批动作，待处理永远不该出现回退。
 *
 * ⚠️ **三处消费点必须共用这一个判据，别各自再写 `status === 'applied'`**：
 *   · `ProposalDetail` 的 `isApplied`（回退按钮行的渲染闸）
 *   · `ProposalDetail` 的 `canRollback`（回退可点闸）
 *   · `ProposalList` 往 `ProposalDetail` 透传 `onRollback`（入口闸）
 * 口径一旦分裂，就会出现「代码里写着只有已应用、界面上待处理却冒出按钮」这类
 * 只能靠现场截图才能发现的偏差（同类事故：1125 媒体工具品牌白名单分裂）。
 *
 * 判据写死 `=== 'applied'`：pending / rejected / quarantined / stale 一律 false。
 */
export const canShowRollbackAction = (
  entry: Pick<SkillProposalManifestEntry, 'status'>,
): boolean => entry.status === 'applied';

/** 「本次已优化 N 个维度」取数函数的入参：提案详情里用得到的那一部分（未加载时为 null）。 */
export type OptimizedDimensionsSource = {
  record: { optimizedDimensions?: SkillProposalOptimizedDimensions };
} | null;

/**
 * 「本次已优化 N 个维度」里的 N（2026-12-04 算法定案，替换掉 12-03 的临时取值）。
 *
 * 取 `record.optimizedDimensions.count`：引擎在提案写入时对「提案正文」和「磁盘上的
 * SKILL.md」各评一次 8 维分，前后分数有变化的维度个数就是 N（一个都没变则为 3）。
 * 上线前就已存在的旧提案由引擎在读取时按需算好带上，界面不用区分新旧。
 *
 * ⚠️ 12-03 的取法是「安全扫描里 info 级问题的条数（`scan.info`）」—— 那只是当时没有
 *    维度数据时的临时替代数字，和「优化了几个维度」无关，**已作废，别改回去**。
 *
 * 返回值分三种：
 *   - 数字串：拿到了，照常显示；
 *   - `'--'`：提案详情还没加载回来（`detail` 为 null），占位用，加载回来后会换成真实数字；
 *   - `null`：详情已加载，但这条提案算不出维度数（「新建技能」类提案没有旧版本可比、
 *     或评分出错）⇒ 调用方据此把整条扫描结果条隐藏，见 `shouldShowScanBar`。
 */
export const optimizedDimensionCount = (detail: OptimizedDimensionsSource): string | null => {
  if (!detail) return '--';
  const count = detail.record.optimizedDimensions?.count;
  return typeof count === 'number' ? String(count) : null;
};

/**
 * 待处理大卡底部的扫描结果条要不要显示（2026-12-04）。
 *
 * 详情还没回来时**先显示**（数字位置是 `--`）：此时不知道这条提案有没有维度数据，
 * 先藏起来再出现会让卡片高度跳一下。详情回来后如果没有维度数据，再整条隐藏
 * （「本次已优化 0 个维度」看起来像进化失败，不如不显示）。
 * ⚠️ 详情浮层（`AnchoredPopover`）靠结果条上的两个 ref 定位，隐藏结果条时必须连浮层
 *    一起不渲染（见 `ProposalBoard` 的调用处）。
 */
export const shouldShowScanBar = (detail: OptimizedDimensionsSource): boolean =>
  optimizedDimensionCount(detail) !== null;
