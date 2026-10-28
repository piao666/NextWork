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
} from '../../../shared/skills/workshop';
import { resolveInstalledSkillDescriptionSync, skillService } from '../../services/skill';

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
  // 第二遍：逐条裁决——技能有已决终态时，只放行那条终态条目本身。
  return entries.filter((entry) => {
    const skill = skillKeyOf(entry);
    const decided = latestDecided.get(skill);
    if (decided) return entry === decided;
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

/**
 * 提案 → 已装技能表里的**同一条技能记录**，找不到返回 undefined。
 * 两条键：`name` 精确等值，或 `id`/`skillKey` 尾段等值（提案的 skillKey 可能是
 * `agentId/name` 这种复合形式，尾部才是技能名）。
 * ⚠️ **技能名与描述的中文取值共用它**（同名同描述两条链要是各查各的，同一张卡片
 * 上会出现「中文名 + 另一条技能的中文描述」这种错配），改口径只改这里一处。
 */
const findInstalledSkillForProposal = (entry: { skillName: string; skillKey?: string }): InstalledSkill | undefined => {
  const bare = entry.skillKey ? entry.skillKey.split('/').pop() : undefined;
  return skillService.getSkills().find(
    s => s.name === entry.skillName
      || (bare !== undefined && (s.id === bare || s.id === entry.skillKey || s.name === bare)),
  );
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
 */
export const displayProposalSkillName = (entry: { skillName: string; skillKey?: string }): string => {
  const installed = findInstalledSkillForProposal(entry);
  const parts = skillService.resolveInstalledSkillNameParts({
    id: entry.skillKey || entry.skillName,
    name: entry.skillName,
    nameZh: installed?.nameZh,
  });
  return parts.zh ?? parts.en;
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
 * 详情卡左上角那颗蓝色 pill（设计稿的「SKILL UPDATE」）。
 * 直接用引擎的 kind，不要从 title 文案里猜——title 是机器串（`Create X` / `Update X`），
 * 虽然现在恰好能对上，但那是实现细节不是契约。
 */
export const proposalKindLabel = (kind: SkillProposalKind): string =>
  kind === 'create' ? 'SKILL CREATE' : 'SKILL UPDATE';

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
 * 设计稿：右侧内容区满宽 1020、中间卡片 **540**。落成 `w-full max-w-[540px] mx-auto`：
 * 窄屏跟着内容区收缩（不留空），宽屏**封顶 540**。
 *
 * ⚠️ **原来写的是百分比 `w-[52.94%]`，已改掉** —— 百分比是相对**内容盒**算的，
 * 而这张卡挂在带 `px-6` 的容器里，内容盒只有 972 宽，`52.94%` 渲染出来只有 **515px**，
 * 比设计稿窄 25px。当时注释里写「要实打实 540 得写 55.56%」——那只是把 padding 的
 * 24×2 硬算进去，**容器 padding 一改就又跑偏**。硬上限 `max-w` 跟 padding 无关，不会再悄悄漂。
 *
 * 上面的计数行（「N 个 SKILLS 等待中 / 当前第 N 个」）共用这个类，左右边界才对得齐。
 */
export const BOARD_CARD_COLUMN_CLASS = 'mx-auto w-full max-w-[540px]';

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
  if (status === 'pending') return 'bg-[#FC8C15]';
  if (status === 'applied') return 'bg-[#06BC64]';
  return 'bg-[#B5B5B5]';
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
  if (status === 'applied') return 'text-[#06BC64]';
  return 'text-[#868686]';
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