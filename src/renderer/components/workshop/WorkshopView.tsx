/**
 * 进化工坊（技能自进化）—— 设计稿的「待处理 / 看板」双 tab 形态。
 *
 * 数据**全部来自引擎** skills.proposals.*（IPC 通道见 ipcHandlers/skills/workshop.ts），
 * 本文件只管编排：拉列表、按需 inspect、动作调用、错误翻译。
 *
 * 布局口径（设计明确给过，别自己改）：
 * - **本视图是侧边栏主视图，不是浮层弹窗**（`App.tsx` 里 mainView === 'workshop'）。
 *   设计稿 22 画的是弹窗形态、23/26 画的是独立界面形态，**以 23/26 为准**：铺满内容区、
 *   无遮罩、左侧边栏始终可见。别再加回 Modal。
 * - ⚠️ **内容区宽度：设计稿写的是「固定 972、窗口再宽也不跟着变」，但 2026-10-23 用户
 *   两次要求跟随窗口**（先「右侧要能吃满客户端屏幕」给看板、再「这块宽度为啥没 100%」
 *   给待处理）⇒ **两屏现在都是 100%，`max-w-[1020px]` 与 `mx-auto` 都已去掉**。
 *   设计稿那条口径**当前不再生效**，别再按它把封顶加回去（历史原委见下面那层的注释）。
 * - **≤960** 才开始响应式，做法是隐藏部分次要内容（hero 插画、上次扫描文字、
 *   tab 图标），不是重排主结构。
 *   **断点为什么是 960 而不是设计稿写的 540**：媒体查询量的是**视口**宽度，而内容区
 *   = 视口 − 侧边栏（默认 260，可拖 220~420），主窗口又写死了
 *   `setMinimumSize(MIN_APP_WINDOW_WIDTH=800, ...)`（windowState.ts:7-8）——
 *   所以视口这辈子都到不了 540，照 540 写就是个**永远不触发的死断点**（踩过）。
 *   960 是布局的物理临界：hero 的插画 122 + 文字 520 + 内边距 56 ≈ 698 内容区宽，
 *   对应视口 ≈960；再窄插画就会压到文字上。
 *   正的解是容器查询（按内容区而非视口断），但项目没装
 *   `@tailwindcss/container-queries`，为这一处引依赖不划算，先用视口近似。
 * - 状态对应设计稿：**有数据**（23）、**自进化未开启的缺省引导**（26）、开关开了但还没扫出
 *   提案。前两种有专属版式，别混用。
 *
 * 几条不能想当然的约束（都踩过）：
 * - 写动作（apply / reject / evaluate / requestRevision）**必须带 expectedRevisionHash**，
 *   那是引擎的乐观锁。哈希只从 inspect 拿，列表接口不给。拿不到就禁用按钮，别硬发。
 * - 乐观锁冲突的判据是错误里的 details.code === SKILL_PROPOSAL_REVISION_CHANGED，
 *   不是文案。撞上就刷新，不要重试同一个哈希。
 * - 「已隔离 / 已过时」不是界面判断出来的，是引擎在 apply 或 reconcile 时写进去的，
 *   解释文案在 record.statusReason 里。界面只负责如实展示，不要自己造原因。
 * - requestRevision 的 sessionKey 由主进程从 cowork 会话解析（裸 uuid 会被引擎拒收），
 *   所以这里只传 coworkSessionId。
 * - **提案状态是单向门**：pending → applied/rejected 之后不可逆，引擎源码里是
 *   `Only pending proposals can be ...` 硬校验。所以这里没有「恢复待审核」，toast 上也
 *   没有「撤销」。设计稿画了这两个交互，但引擎做不到，宁可缺也不做假的。
 * - **「已进化 N 个 SKILLS」只能前端数**：引擎没有聚合统计接口，historyStatus 只给
 *   reviewedSessions / ideasFound。数的时候必须按 skillKey 去重（同一个技能会被反复修订，
 *   每次修订都是一条独立的 applied 提案），见 proposalView.countEvolvedSkills。
 * - **自主进化开关直接放顶栏**，没有独立的设置弹窗：设计稿顶栏右侧就是这个开关。
 *   开关语义见 shared/skills/workshop.ts（开 → mode=propose + 下发周期，关 → mode=off + 周期 0）。
 * - 设计稿顶栏还有一个「1天 ⌄」进化周期下拉（展开是 1/3/7 天，设计稿 29 给了展开态）。
 *   **只在开关开着时才显示**（设计稿 29：关态顶栏没有这个控件）。
 *   【2026-10-26 已接真】它写 `CoworkConfig.skillWorkshopScanIntervalDays`，一路下发到引擎的
 *   `skills.workshop.autonomous.historyScanIntervalDays` —— **这才是「扫不扫」的唯一开关**
 *   （0 = 不扫，连 cron job 都不排）。此前它只是个不落盘的视觉件（可选值见 EVOLUTION_PERIODS）。
 * - 【2026-11-01 用户定案（终版）】**扫描触发点只有两个**：拨开自主进化开关那一刻
 *   （`commitAutonomous` 成功返回后补一枪，固定 `'newer'`）+ 引擎侧 cron 定时
 *   （`historyScanIntervalDays`）。此前的「带开关启动 / 重新进工坊页补一枪」
 *   （2026-10-26 口径 ②）与「1 天档实时循环」（口径 ③）均已删除。
 *   用户原话：「没有进工坊页的条件，触发扫描只有打开自进化开关和定时扫描」。
 *   ⚠️ **方向固定 `'newer'`**：用户要的是「点开启就扫到**我刚才那段对话**里的技能」。
 *   引擎默认的三态在 `hasMore=true` 时给 `'older'`，而 older **只取比 oldestCursor 更旧**的
 *   会话，刚聊的在 `newestCursor` 之后 ⇒ 够不着，这正是「开着也扫不到 docx」的根因。
 *   ⚠️ 这套闭环是 2026-10-26 补的。此前的形态就是用户反馈的「开了也永远扫不到」
 *   （铁证：`cron_run_receipts` 里 `skill-history-scan` **0 条回执**、
 *   `plugin_state_entries` 里 `namespace='history-scan'` **一行都没有** ⇒ hasScanned 恒 false）：
 *   引擎周期任务首次触发时刻是 `hash(seed:agentId) % 周期`（0~一个周期内的随机点，实测锚点落在
 *   凌晨 2:15，当天排的任务当天不跑）⇒ **锚点跟「开启时刻」无关**，而用户要的正是「按开启时刻起算」。
 *   那一半属引擎侧改动（按约定引擎侧只写文档不改代码），客户端先在 ③ 里补上可感知的部分。
 * - ⛔ **顶栏没有「立即扫描」按钮**（2026-10-26 用户明确要求删掉：「这块我没让你加这个功能，
 *   删了。只要自进化的 switch 开启，里面就调用扫描」）。同一天稍早我曾按「旧注释说删掉按钮后
 *   它就不会自己走了」恢复过它，**被否**：不该在界面上再开一个手动入口（原话接续：
 *   「这块状态变成，扫描中，原来的逻辑，不要添加多余的按钮」）。
 *   10-22 那次按设计稿 23 删按钮是对的，不要第三次加回来。
 *   **进行中的状态由顶栏那个「扫描中 / 尚未扫描」角标承载** —— 拨开开关那一刻就变「扫描中」
 *   （`scanning` 标记），不等引擎把结果报回来。
 *   引擎侧 historyScan **不受 mode 门控**（history-scan.ts 里没有 mode 引用），随时可调 ——
 *   但「能不能调」不等于「界面上该有这个按钮」。
 * - **提案三个动作的 toast 是写死的死文案，且「点下去就弹」**（2026-10-28 用户定案）。
 *   原话：「按道理我们这块只有这几种状态，只要他点击编辑，那么就是编辑的 message，
 *   修改了，就是已修改，没有其他的懂么？…不要直接把 error，或者成功的消息展示，
 *   需要判定状态，然后写死返回内容」。
 *   ⇒ 界面上**只有这三句**：`技能已修改！`(success) / `技能已进化！`(success) / `技能未采纳！`(info)。
 *   ⇒ **失败一条都不弹**：引擎英文原文、`UNTRANSLATED_ENGINE_ERROR_MESSAGE` 兜底句、
 *      「尚未取到版本哈希」「建不出修订会话」这些全部退出 toast，改用 `logProposalFailure`
 *      落 `main-*.log`（渲染层 console 不落盘，见该函数的注释）。
 *   ⚠️ 扫描完成 / 扫描失败 / 自主进化开关 / 列表加载这几路**没有收口**（用户选的是
 *      「只收口提案三个动作」），它们仍走 `explainFailure` → 兜底句那条老路，
 *      所以在这几路上看到「操作未完成，请稍后重试」是**预期内的**，别再当 bug 查。
 *      （详情加载这条路 2026-11-25 起已单独收口：inspect 失败——主因是评估/修订 run
 *      持有 target lease，inspect 等锁超时——在 `ProposalDetail` 里一律改灰色状态行
 *      「待处理中 / 已应用 / 已拒绝…」（跟 `SKILL_PROPOSAL_STATUS_LABEL` 口径对齐），
 *      不再出任何红字。列表加载那条仍保留红字。）
 */
import { ChevronDownIcon, ClipboardDocumentIcon, XMarkIcon } from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { OpenClawEnginePhase } from '../../../shared/openclawEngine/constants';
import {
  DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS,
  formatScanIntervalDays,
  SKILL_PROPOSAL_REVISION_CHANGED_CODE,
  SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS,
  type SkillHistoryScanResult,
  type SkillProposalInspectResult,
  type SkillProposalManifestEntry,
  type SkillWorkshopSettings,
} from '../../../shared/skills/workshop';
import { coworkService } from '../../services/cowork';
import { copyTextToClipboardDetailed } from '../../services/clipboard';
import { i18nService } from '../../services/i18n';
import { isHiddenCSkill } from '../../services/skill';
import { skillService } from '../../services/skill';
import { useAutoHideScrollbar } from '../agent/useAutoHideScrollbar';
import Modal from '../common/Modal';
import Toast from '../common/Toast';
import SidebarMenuIcon, { SidebarMenuIconName } from '../icons/SidebarMenuIcon';
import SidebarToggleIcon from '../icons/SidebarToggleIcon';
import AdjustProposalDialog from './AdjustProposalDialog';
import { decideAdjustPrefetch } from './adjustPrefetch';
import { createAutonomousToggleCommitter } from './autonomousToggleCommitter';
import ProposalBoard from './ProposalBoard';
import { PROPOSAL_ACTION_BLOCKED_MESSAGE, type ProposalActionBlockedReason } from './ProposalChrome';
import ProposalList from './ProposalList';
import { BOARD_CARD_COLUMN_CLASS, countEvolvedSkills, countPending, dedupeProposals, displayProposalSkillName, displayProposalTitle, proposalDescriptionTranslationEntry } from './proposalView';
import {
  commitHistoryStats,
  createHistoryStatsFetcher,
  createHistoryStatsStore,
  historyStatsEqual,
} from './workshopHistoryStats';

interface WorkshopViewProps {
  /**
   * 取一个能承载修订 run 的 cowork 会话 id：有当前会话就复用，没有就新建。
   * 返回 null 表示建不出来（此时不要发 requestRevision）。
   *
   * ⚠️ 【2026-10-28 改】**实现方不得切走主视图**（不能 `setMainView('cowork')`）。
   * 本组件在 `App.tsx` 里是条件渲染，一旦切走就会被卸载，`handleSubmitRevision` 末尾
   * 那句「技能已修改！」根本没机会渲染出来 —— 用户原话「我这块 message，弹出人家看不到」。
   */
  resolveRevisionSession: (proposalTitle: string) => Promise<string | null>;
  /**
   * 侧边栏收起后的「展开」按钮 + 「新建任务」入口。
   *
   * ⚠️ 为什么本组件也要这一套：侧边栏收起时 `Sidebar` 整条宽度归 0，
   * 里面的 `onToggleCollapse` 按钮跟着一起消失。其它主视图（`CoworkView` /
   * `AgentsView` / `LibraryView` / `ScheduledTasksView` …）都在自己的顶栏里补一份
   * `isSidebarCollapsed && !isWindows` 的按钮组，**工坊漏了** ⇒ Mac 上收起后
   * 没有任何入口能再展开，用户只能重启。2026-10-29 用户真机截图点名。
   *
   * - Windows 不给：那边 `WindowsAppTitleBar` 常驻独立标题栏，收起态按钮在它身上，
   *   再补一份会重复（与其它视图口径一致）。
   * - `pl-[68px]` 是躲 Mac 左上角红绿灯那三颗按钮，跟 `CoworkView` 的 `homeHeader` 同值。
   */
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onNewChat?: () => void;
  updateBadge?: React.ReactNode;
}

/** 引擎没就绪时的统一说法，别让用户以为是操作失败。 */
const ENGINE_NOT_READY_MESSAGE = '引擎尚未就绪，请稍后再试';
const REVISION_CHANGED_MESSAGE = '该提案已被修改，已为你刷新，请重新操作';

/**
 * 【1130 修】提案详情（inspect）失败后的自动补试间隔：8 秒。
 *
 * 取值依据：inspect 被挡的主因之一是评估 / 修订 run 持有 target lease，引擎侧等锁
 * `TARGET_LEASE_WAIT_MS = 5_000`（openclaw/src/skills/workshop/target-lock.ts）超时后报错。
 * 首次请求可能已经耗掉这 5 秒，再留 3 秒余量，所以是 8 秒。只补**一次**，见使用处那段注释。
 *
 * ⚠️ 能救的范围有限，别当成根治：lease 最长 `TARGET_LEASE_MS = 60_000`，且修订 run 本身
 * 可达数分钟 —— 被长时间占着时这一枪同样会失败。它的作用是兜住瞬时失败（引擎刚重启、
 * 网关抖动、run 刚好收尾），失败原因由 `inspect-failed` 留痕落到 main-*.log 供事后判读。
 */
const INSPECT_RETRY_DELAY_MS = 8_000;

/**
 * 引擎**已知**英文错误消息 → 中文。
 *
 * 【2026-10-27 用户定案】原话：「这块消息提示冒出来一个什么英文的 project 啥玩野的，
 * 我不要这个英文的 message 提示」——他看到的是扫描失败那条 toast（一闪 2 秒）。
 *
 * 背景：`explainFailure` 一直**原样透传**引擎消息，理由是「引擎那侧的消息比我们编的更准」。
 * 这个判断对**业务类**错误成立（「技能在提案创建后被改过」这种，引擎确实比我们准），
 * 但引擎的**内部失败消息**是写给开发者的（`Historical skill scan has failed proposal
 * mutations to retry.` 之类），直接摊在 toast 上就是外星语。
 *
 * ⚠️ key 必须与引擎里的字面量**逐字一致**（含句末的 `.`）。引擎改了这里不会报错，
 *    只会静默退化成下面的兜底文案 —— 改引擎这几处时同步改这里：
 *      `openclaw/src/skills/workshop/review-outcome.ts`（扫描收尾判定）
 *      `openclaw/src/skills/workshop/history-scan-review.ts`（模型 run 失败）
 *      `openclaw/src/skills/workshop/history-scan.ts`（进度/完成 checkpoint）
 *      `openclaw/src/skills/workshop/service*.ts`（提案写操作）
 */
const ENGINE_ERROR_MESSAGES_ZH: Record<string, string> = {
  'Historical skill scan has failed proposal mutations to retry.':
    '扫描未完成：有提案没能保存，稍后重试即可',
  'Historical skill scan proposal accounting is inconsistent.':
    '扫描未完成：提案计数异常，请重新扫描',
  'Historical skill scan model run failed.': '扫描未完成：审阅模型运行失败，请稍后重试',
  'Historical skill scan was aborted.': '扫描未完成：审阅被中断，请稍后重试',
  'Historical skill scan did not confirm batch completion.':
    '扫描未完成：审阅没有正常收尾，请稍后重试',
  'Historical skill scan progress checkpoint changed.':
    '扫描未完成：扫描进度已变化，请重新扫描',
  'Historical skill scan completion checkpoint changed.':
    '扫描未完成：扫描状态已变化，请重新扫描',
  'Skill review model run failed.': '审阅模型运行失败，请稍后重试',
  'Skill review model run aborted.': '审阅模型被中断，请稍后重试',
  'Skill target changed after evaluation; retry the operation.':
    '技能在评估后被改动过，请重新操作',
  'Skill proposal evaluation changed before apply; retry the operation.':
    '提案在采纳前被改动过，请重新操作',
  'Skill proposal changed before revision commit.': '提案在提交修改前被改动过，请重新操作',
  'Skill proposal is too large.': '提案内容超出大小限制',
  'Skill proposal support files exceed the total size limit.': '附带文件总大小超出限制',
  'Skill name must contain at least one letter or number.': '技能名至少要含一个字母或数字',
  'Skill Workshop can only update SKILL.md targets.': '只能修改 SKILL.md 这个文件',
};

/**
 * 兜底：引擎消息里**一个汉字都没有**时用它，把英文挡在界面外。
 * 原文走 `console.warn`（DevTools 里查得到），不塞进 toast —— 用户的诉求就是「别再给我看英文」。
 * 有中文的消息（业务类错误、或引擎本来就写的中文）照旧原样透传，不碰。
 */
const UNTRANSLATED_ENGINE_ERROR_MESSAGE = '操作未完成，请稍后重试';
const CJK_PATTERN = /[一-鿿]/;

/**
 * 引擎消息 → 界面可读文案。空消息返回空串，由调用方补自己的默认文案。
 * 模块级（不是组件内）是因为 `loadList` / `loadDetail` 和写动作三处都要用同一套口径，
 * 免得「toast 说中文、卡片里还挂英文」这种半拉子状态。
 */
const translateEngineErrorMessage = (raw: string | undefined, code?: string): string => {
  const message = raw?.trim();
  if (!message) return '';
  const known = ENGINE_ERROR_MESSAGES_ZH[message];
  if (known) return known;
  if (!CJK_PATTERN.test(message)) {
    console.warn('[workshop] 未翻译的引擎错误，已用中文兜底:', code ?? '(无 code)', message);
    return UNTRANSLATED_ENGINE_ERROR_MESSAGE;
  }
  return message;
};

/**
 * 提案三个动作（采纳 / 不采纳 / 修改）失败时的留痕。
 *
 * 【2026-10-28 用户定案】这块 toast **只许出现固定的那几句话**，失败一律不弹。
 * 原话：「不要直接把 error，或者成功的消息展示，需要判定状态，然后写死返回内容」。
 * ⇒ 失败反馈彻底退出界面，那就必须留一条能事后查的记录，否则等于把问题藏起来。
 *
 * ⚠️ 为什么不能只写 `console.warn`：**渲染层 console 不落主进程日志**（实测
 *    `main-*.log` 里 `[renderer]` 计数为 0），只有走 `log.fromRenderer` 才会写进
 *    `main-*.log`。2026-10-28 那条兜底文案之所以查不出来，就是这个原因 ——
 *    原文只进了 DevTools，事后翻日志一片空白。
 */
const logProposalFailure = (
  action: string,
  response: { error?: string; code?: string; engineNotReady?: boolean } | undefined,
): void => {
  const detail =
    `action=${action} engineNotReady=${Boolean(response?.engineNotReady)} ` +
    `code=${response?.code ?? '(none)'} error=${response?.error ?? '(none)'}`;
  console.warn('[workshop] 提案动作失败（按要求不弹 toast，仅留痕）:', detail);
  try {
    window.electron?.log?.fromRenderer?.('warn', 'WorkshopView', detail);
  } catch {
    // 日志通道缺失不该影响主流程
  }
};

/**
 * 提案列表的**模块级**缓存（2026-10-25 用户：「打开的时候不能直接加载出来么？」）。
 * 组件卸载不丢、重挂载瞬开（切视图回来不再盯「正在加载提案…」）；
 * 同时落 localStorage，**刷新页面/重启应用也瞬开**（数据回填后照旧后台校准）。
 * 拿到新数据时**有 diff 才 setState**（按 id+status+updatedAt+skillName 逐条比）——引擎侧会在
 * 后台 reconcile 改状态，写操作后也走这条校准，没变化时界面一动不动。
 * ⚠️ 写操作（采纳/拒绝/调整）后仍必须 loadList() 校准：缓存只省「读」的等待，
 * 不碰写路径的刷新。
 * ⚠️ localStorage 里的是**陈旧快照**，只当首屏占位用——校准失败且有快照时保持现状
 * （旧数据好过一条报错），别把它当权威数据。
 */
const WORKSHOP_LIST_CACHE_KEY = 'workshop-proposals-cache-v1';
const readCachedProposals = (): SkillProposalManifestEntry[] | null => {
  try {
    const raw = window.localStorage.getItem(WORKSHOP_LIST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SkillProposalManifestEntry[]) : null;
  } catch { return null; } // 缓存损坏不影响主流程，当作没有
};
const workshopListCache = (() => {
  let cached: SkillProposalManifestEntry[] | null = readCachedProposals();
  const differs = (a: SkillProposalManifestEntry[], b: SkillProposalManifestEntry[]) => {
    if (a.length !== b.length) return true;
    return a.some((item, i) =>
      item.id !== b[i]?.id
      || item.status !== b[i]?.status
      || item.updatedAt !== b[i]?.updatedAt
      || item.skillName !== b[i]?.skillName,
    );
  };
  return {
    get: () => cached,
    set: (next: SkillProposalManifestEntry[]) => {
      cached = next;
      try { window.localStorage.setItem(WORKSHOP_LIST_CACHE_KEY, JSON.stringify(next)); }
      catch { /* 写不进就算了，内存缓存仍有效 */ }
    },
    differs,
  };
})();

/**
 * 上次修订意见的本地回显（2026-10-25）：引擎把 instructions 当一条聊天消息投进会话
 * （skills.ts 的 forwardSkillWorkshopRevisionToChatSend），提案记录上没有存它的字段，
 * 「点击修改时看到上次写了什么」只能客户端自记——提交成功时按 proposalId 落
 * localStorage，弹窗打开时带回。
 * ⚠️ 这是**本地单机**的记录：换机器/清了 localStorage 就没有，且只存最新一次
 * （多次修订会被覆盖）——引擎侧没有权威数据源，回显属于尽力而为。
 */
const REVISION_NOTE_CACHE_KEY = 'workshop-revision-note-v1';
const readCachedRevisionNotes = (): Record<string, { note: string; updatedAt: number }> => {
  try {
    const raw = window.localStorage.getItem(REVISION_NOTE_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, { note: string; updatedAt: number }>)
      : {};
  } catch { return {}; } // 缓存损坏不影响主流程，当作没有
};
const revisionNoteCache = (() => {
  let cached = readCachedRevisionNotes();
  return {
    get: (proposalId: string): string | undefined => cached[proposalId]?.note,
    set: (proposalId: string, note: string) => {
      cached[proposalId] = { note, updatedAt: Date.now() };
      try { window.localStorage.setItem(REVISION_NOTE_CACHE_KEY, JSON.stringify(cached)); }
      catch { /* 写不进就算了，内存里的仍有效（本次会话内还能回显） */ }
    },
  };
})();

/**
 * 「已审阅 N 个会话」统计的暂存（2026-12-01）。实现与口径都在 `workshopHistoryStats.ts`
 * （那里有单测），这里只建一份模块级实例 + 提供取数口。调用时机见组件里
 * `workshopHistoryCache.subscribe` 上方那段注释。
 */
const workshopHistoryCache = createHistoryStatsStore();

/**
 * proposals.list 的 in-flight 去重（2026-10-25）：引擎 ready 边沿的 prefetch 和用户
 * 打开工坊触发的 loadList 会在同一窗口并发（真机 13:34 两个 list 同时发、同时 7.8s
 * 超时——引擎侧 Skill Workshop 有 target lease，并发请求互相等锁）。共享同一个
 * Promise，lease 只被抢一次。
 */
let proposalsFetchInFlight: Promise<
  Awaited<ReturnType<typeof window.electron.skillWorkshop.list>>
> | null = null;
const fetchProposalsShared = () => {
  if (!proposalsFetchInFlight) {
    proposalsFetchInFlight = window.electron.skillWorkshop.list().finally(() => {
      proposalsFetchInFlight = null;
    });
  }
  return proposalsFetchInFlight;
};

/**
 * 「已审阅」统计的写入口与取数口 —— 实现与口径都在 `workshopHistoryStats.ts`
 * （含来龙去脉与单测，尤其「空分片不覆盖非空」的回归测试）。
 *
 * · `commitWorkshopHistoryStats`：写暂存的唯一入口。`historyStatus` 取回来的、
 *   `historyScan` 扫完返回的，都要从这里进。
 * · `fetchWorkshopHistoryStats`：打一次 `historyStatus` 并 commit，带 in-flight 去重
 *   （App 的预热点与扫描失败后的补取可能同一窗口并发，只打引擎一次）。
 */
const commitWorkshopHistoryStats = (next: SkillHistoryScanResult): boolean =>
  commitHistoryStats(workshopHistoryCache, next);

/**
 * 取数留痕 → 落主进程日志。判据 = `[WorkshopView] history-fetch-`。
 * 模块加载时 `window.electron.log` 可能还没就绪，所以每次调用时再取、再 try。
 */
const traceHistoryFetch = (message: string) => {
  try {
    window.electron?.log?.fromRenderer?.('info', 'WorkshopView', message);
  } catch {
    // 日志通道缺失不该影响主流程
  }
};

const fetchWorkshopHistoryStats = createHistoryStatsFetcher({
  store: workshopHistoryCache,
  fetchRemote: () => window.electron.skillWorkshop.historyStatus(),
  trace: traceHistoryFetch,
});

/**
 * 去**本机引擎**取一次「已审阅」统计并写暂存（会发一次 `historyStatus`）。
 * 只有两个调用时机（2026-12-01 用户口径：打开工坊**不**核对）：
 *   ① 引擎 ready —— App.tsx 的 ready 边沿；
 *   ② 扫描完成 —— App.tsx 常驻订阅（引擎 cron 的 finished 事件）。
 * 引擎没就绪或回空分片时返回 null。fire-and-forget，别 await 它。
 */
export const prefetchWorkshopHistory = (): Promise<SkillHistoryScanResult | null> =>
  fetchWorkshopHistoryStats();

/** 模块加载时暂存里有没有值（用于启动留痕，判据 `[WorkshopView] history-cache-boot`）。 */
const bootCachedHistory = workshopHistoryCache.get();
traceHistoryFetch(`history-cache-boot hasCached=${Boolean(bootCachedHistory)} reviewedSessions=${bootCachedHistory?.reviewedSessions ?? '(none)'} hasLocalStorage=${(() => { try { return Boolean(window.localStorage); } catch { return false; } })()}`);

/**
 * 空结果能不能覆盖已有快照（2026-11-07 修「切个 tab 回来待处理数据就没了」）。
 *
 * 现场：关掉自主进化 switch → 切到别的 tab → 再进工坊，**本来待审核的提案整片消失**，
 * 已审阅统计也归零。三样一起空，说明不是业务状态变了，而是**读到的数据本身是空的**。
 * 引擎侧确实存在这种空读（同一个 agent 按 workspaceDir+storePath 分片，解析到另一套
 * home / 骨架库时 list 就是空数组；`historyStatus` 同理，见 history-scan-state.ts 的
 * `historyScanStateKey`）。
 *
 * 此时如果照旧把 `[]` 写进 localStorage，**这次空读就被固化成本地快照**——之后每次
 * 进页面都先瞬开一个空列表，等引擎回来才可能恢复（而用户看到的是「数据没了」）。
 *
 * 所以口径改成：**空结果不改写持久化快照**（内存里照旧生效、界面如实显示空，
 * 只是不让它在下次启动时继续占位）。真有提案被处理完的情况也不受影响：下一次
 * 非空结果会把它写回去；确实长期为空的库，旧的几条占位最坏也只是瞬开一下就被
 * 后台校准抹掉，比「整片数据假性消失」轻。
 */
const canReplaceListCache = (
  prev: SkillProposalManifestEntry[] | null,
  next: SkillProposalManifestEntry[],
): boolean => next.length > 0 || !prev || prev.length === 0;

/**
 * 后台预热提案列表（App 启动 / 引擎 running 时调，见 App.tsx 的 engine status 回调）：
 * 只拉数据进缓存，**不碰任何 React 状态**——等用户真打开工坊时 loadList 从缓存瞬开。
 * 引擎没就绪（engineNotReady / 异常）返回 false，调用方可择机重试。fire-and-forget，别 await 它。
 */
export const prefetchWorkshopList = async (): Promise<boolean> => {
  try {
    const response = await fetchProposalsShared();
    if (!response?.success || !response.data) return false;
    // 结构不对（没有 proposals 数组）**按失败处理**，不要兜成空列表 —— 见 loadList 里的长注释。
    if (!Array.isArray(response.data.proposals)) return false;
    // 去重见 proposalView.dedupeProposals：引擎会攒同技能重复提案，缓存与界面
    // 都只存去重后的（每技能每状态一条最新）。
    const next = dedupeProposals(response.data.proposals);
    const prev = workshopListCache.get();
    if (!canReplaceListCache(prev, next)) return true;
    if (!prev || workshopListCache.differs(prev, next)) workshopListCache.set(next);
    return true;
  } catch {
    return false;
  }
};


/**
 * hero 的图来自 public/skill/。显示尺寸要按逻辑尺寸给，别按原始像素。
 * 走 BASE_URL 是因为生产环境 vite base 是 './'。
 *
 * ⚠️ **底纹有两张，不是一张图的两种配色**（2026-10-28 用户给的第二张）：
 * · 浅色 `baniner.webp`   1944×715（两倍图，逻辑 972×357.5），配 `#EDEEFF` 底色；
 *   它自带 alpha=102（40%），本身不含卡片底色，**底色不能省**。
 * · 深色 `baninerBlack.webp` 1944×272 —— **既不是两倍图，也不是同一画板**：
 *   高度只有浅色那张的 38%，且自带一层 20% alpha 的深蓝底纹。
 * 两张都靠 `object-cover` 铺满 hero，但**裁切轴相反**（浅色图更「高」⇒ 裁上下，
 * 深色图更「扁」⇒ 裁左右各约 86px），这是素材比例决定的，别当成同一张图去调。
 *
 * 插画 `IdentIficon.webp` 是 640×320 的两倍图，浅深共用（深色没换素材）。
 */
const BANNER_IMAGE = `${import.meta.env.BASE_URL}skill/baniner.webp`;
const BANNER_DARK_IMAGE = `${import.meta.env.BASE_URL}skill/baninerBlack.webp`;
const ILLUSTRATION_IMAGE = `${import.meta.env.BASE_URL}skill/IdentIficon.webp`;

/**
 * 【2026-10-29】修订锁的兜底超时（10 分钟）。
 *
 * 修订锁的正常出口是 `cowork:stream:complete` / `cowork:stream:error`（见下面那个 effect）。
 * 但这两种信标都有可能**整份丢失**：主进程 `isPrewarmTurn` 的轮次不发 complete、
 * 引擎硬重启会把在跑的 run 掐掉而不发 error、界面在此期间被卸载重挂也不会补发。
 * 一旦丢了，那颗「修改」按钮就永远灰着 —— 比误锁更糟。所以再压一道时间上限：
 * 到点无条件放行，让用户自己去点，真撞上乐观锁会按既有口径静默留痕。
 *
 * 取值依据：`REQUEST_REVISION_TIMEOUT_MS`（主进程 IPC 超时）是 2 分钟，只是**建 run**；
 * 引擎侧一个修订 agent run 含模型多轮工具调用，现场最长见过 6 分多钟（压缩阶段 364s）。
 * 10 分钟足够覆盖正常耗时，又不至于让用户对着灰按钮干等。
 */
const REVISION_LOCK_TIMEOUT_MS = 10 * 60_000;

/** 「待处理」是卡片流（引擎 today），「看板」是列表详情（引擎 board）。 */
type WorkshopTabKey = 'pending' | 'board';

/**
 * 【已停用】原来的设计走查开关 `DEMO_MODE`（true 时全部走 `demoData.ts`、一次 IPC 都不发）
 * 于 2026-10-23 **撤掉了**（用户：「不要假数据了，整体需求逻辑打通」）。
 *
 * · 七处短路全部删除，现在**所有读写都走引擎** `skills.proposals.*`；
 * · `demoData.ts` 已于 2026-11-01 **删除**（死文件，零 import 不进包）；
 * · ⚠️ 撤掉之后界面必须自己扛住**空列表**：引擎里一条提案都没有时，
 *   待处理页与看板页都只有空态 —— 这条路径以前被 DEMO_MODE 遮着，**从没走过**。
 *
 * 特别提醒（当时写这个开关的原因，现在仍然成立）：**真列表为空时应该老实显示空态**，
 * 不能让「采纳」变成用户以为生效、实际什么都没发生的假动作。
 */

/**
 * 「待处理 / 看板」两个 tab。
 * 图标走 **iconfont 字体图标**（`public/iconfont/iconfont.css`，已在 index.html:20 引入），
 * 类名到那个 css 里查；尺寸按设计给的 16×16，用 `text-[16px]` 控制（字体图标靠 font-size 缩放）。
 * 原来是 heroicons 的 16px svg，已换掉。
 */
const WORKSHOP_TABS: { key: WorkshopTabKey; label: string; iconClass: string }[] = [
  { key: 'pending', label: '待处理', iconClass: 'icon-NW_icon_daichuli' },
  { key: 'board', label: '看板', iconClass: 'icon-NW_icon_kanban' },
];

/**
 * hero 里两个统计胶囊（已审阅 / 已进化）。设计给的是一条玻璃拟态：
 * 28 高、圆角 99、padding 4/10、gap 4，白色渐变底 + 白描边 + 极淡的蓝色光晕。
 * 底色是**带 alpha 的白**（#ffffff80 → #ffffffcc），别拿 surface 顶上——那会盖住 hero 底纹。
 */
const STAT_PILL_CLASS =
  'flex h-7 items-center gap-1 rounded-full border border-white bg-gradient-to-b from-[#ffffff80] to-[#ffffffcc] px-2.5 py-1 text-[12px] font-normal leading-[20px] text-[#7E8096] shadow-[0px_0px_4px_0px_rgba(41,74,251,0.05)]';

/** 胶囊里的数字。跟两侧文字靠容器的 gap-1(4px) 隔开，**不要再加 mx**，会变成 8px。 */
const STAT_VALUE_CLASS = 'text-[14px] font-medium leading-[20px] text-foreground';

/**
 * 顶栏「1天 ⌄」的可选项 —— 就是引擎侧 `skills.workshop.autonomous.historyScanIntervalDays`。
 *
 * ⚠️ **2026-10-26：这段原来写的是「【待接引擎·视觉件】……现在它不落盘、也不生效」，
 * 那句已经作废，别再照它办事。** 「引擎侧 strictObject 没有周期字段、周期硬编码 7 天」
 * 在写下它的那天是对的，但引擎后来把字段补上了（`zod-schema.root-shape.ts` 的
 * `skills.workshop.autonomous` 收了 `historyScanIntervalDays`，0-30；实际运行的
 * `vendor/openclaw-runtime` 里也有），**客户端一直没跟上**。
 *
 * 后果不是「选了不起作用」这么轻 —— 引擎侧**这个字段才是「扫不扫」的唯一开关**
 * （0 = 不扫：连 skill-history-scan 的 cron job 都不会排），而 `autonomousEnabled`
 * 对应的 `mode` 只管扫出来的提案是待审还是自动应用。只发 mode 不发周期 ⇒ 引擎永远读
 * 默认 0 ⇒ 永远不扫 ⇒ 界面永远停在「尚未扫描」「已审阅 0 个会话」。**这就是测试反馈
 * 「开了自主进化也检测不到任何技能」的根因。**
 *
 * 现在它**已经落盘且生效**：选中写 `CoworkConfig.skillWorkshopScanIntervalDays`，
 * 由 `openclawConfigSync` 随 mode 一起下发。**别再当视觉件删掉。**
 *
 * 【2026-11-01】调试档位已删：1/5/10 分钟档（小数天落同一字段）连调试条一起移除，
 * 引擎侧「0-30 任意数 + 只有 0 = 关闭」的放宽**保留不回滚**（天档行为不变）。
 * 【2026-11-28】再次删除（11-02、11-22 两度恢复用于测试，测试完毕），口径不变。
 * 【2026-11-30】第三次恢复，换成 **1/3/5 分钟**，且这次是**长驻**的测试档位
 * （用户原话：「把之前我们技能自己进化的测试功能加回来，就是1，3，5分钟扫描周期的」）。
 * 动机：自进化扫描的线上问题排查耗时一下午，「1 天档最坏等近 24 小时才轮到定时扫描」
 * 让问题没法快速复现。分钟档落在同一个字段（小数天），coworkStore 读回时不再归一。
 */
const EVOLUTION_PERIODS: ReadonlyArray<{ days: number; label: string }> =
  SKILL_WORKSHOP_SCAN_INTERVAL_DAY_OPTIONS.map((days) => ({
    days,
    // 【1130】文案走 formatScanIntervalDays，不能裸拼 `${days}天`：分钟档是小数天，
    // 裸拼会显示成「0.00069444444444444天」。与按钮上的显示同一口径。
    label: formatScanIntervalDays(days),
  }));

/**
 * 周期值 → 下拉按钮上的文案。
 *
 * **不反查 `EVOLUTION_PERIODS`**：引擎侧合法范围是 0-30 的任意数（含小数），
 * 反查不到就会落成空字符串。换算口径统一收在 `formatScanIntervalDays`
 * （见 shared/skills/workshop.ts，那里写了两个踩过的坑）。
 *
 * ⚠️ **2026-10-31 加分钟档时补的**：原来这一步是裸的 `{evolutionPeriodDays}天`，
 *    分钟档会显示成 `0.0020833333333333333天`。
 */
const formatEvolutionPeriod = formatScanIntervalDays;

// 【2026-11-01 已删除】「进页面补一枪」连同其 3 秒短防抖（原 INITIAL_SCAN_DEBOUNCE_MS）
// 一起下线 —— 用户定案：触发点只剩「拨开开关 + 引擎 cron」，见组件内定案注释。

const WorkshopView: React.FC<WorkshopViewProps> = ({
  resolveRevisionSession,
  isSidebarCollapsed,
  onToggleSidebar,
  onNewChat,
  updateBadge,
}) => {
  const isWindows = window.electron?.platform === 'win32';
  const handleScrollCapture = useAutoHideScrollbar();
  // 引擎拉回来的提案列表。
  const [proposals, setProposals] = useState<SkillProposalManifestEntry[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  /**
   * 【2026-12-01】上一次 list 是因为「引擎没就绪」被打回的。
   *
   * 这不是终态错误：引擎每次冷启动 / 配置同步硬重启都有一段不可用窗口
   * （本机实测冷启动到稳定 running 长达 4 分钟），期间进的工坊必然撞上。
   * 旧写法把它直接写成 `listError`（红字 + 手动重试），且**之后不会自动重试** ——
   * 引擎起来了界面也不动，只能切走再切回。
   * 现在：引擎未就绪时**不亮错误**，只记这个标记；引擎回到 running 那一刻
   * （下面的 engine status 订阅）自动重拉一次。真失败才走 `listError`。
   */
  const [listBlockedByEngine, setListBlockedByEngine] = useState(false);

  const [details, setDetails] = useState<Record<string, SkillProposalInspectResult>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  /**
   * 【2026-12-01】初值直接取模块级暂存（`workshopHistoryCache`，见文件头那段注释）：
   * 进工坊**第一帧**就显示上次的「已审阅」数，不等引擎、**也不发请求核对**
   * （用户口径，详见下面订阅 effect 上方那段）。原来的 `useState<...>(null)` 每次挂载
   * 都从 `--` 等起。
   *
   * 【2026-11-07】原来这里还有一个 `historyRef`（state 的同步副本，给空依赖的
   * `loadHistory` 读「上一次的值」）。那道「空分片不覆盖非空」的保护连同写暂存一起
   * 上收到了模块级 `commitHistoryStats`，组件里不再需要 ref —— `setHistory` 只有
   * `workshopHistoryCache.subscribe` 这一个调用方，没有旁路。
   */
  const [history, setHistory] = useState<SkillHistoryScanResult | null>(workshopHistoryCache.get);
  const [settings, setSettings] = useState<SkillWorkshopSettings | null>(null);

  const [activeTab, setActiveTab] = useState<WorkshopTabKey>('pending');
  const [boardIndex, setBoardIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<SkillProposalManifestEntry | null>(null);
  const [submittingRevision, setSubmittingRevision] = useState(false);
  /**
   * 【2026-10-29】正在执行的修订 run 台账：`proposalId -> { sessionId, startedAt }`。
   *
   * 背景（用户报的「第三次修改没有自动关闭 就没有生效」）：`submittingRevision` 只在
   * `requestRevision` 这一次 IPC 往返期间为 true，而修订本身是引擎侧**一整个 agent run**
   * （`forwardSkillWorkshopRevisionToChatSend` 转成 `chat.send`，`queueMode:"followup"`，
   * 几十秒到几分钟）。ACK 一回来按钮就恢复可点 ⇒ 用户连点三次，三个修订 run 排进
   * **同一个会话**的 followup 队列，第三个要等前两个跑完，看起来就是「没生效」。
   *
   * 引擎侧没有「这条提案有没有修订在跑」的查询接口（`skills.proposals.requestRevision`
   * 只校验 status 与 hash，见 openclaw/src/gateway/server-methods/skills.ts），
   * 渲染层也没有查会话忙闲的 IPC ⇒ 只能自己记账、自己解锁。
   *
   * 解锁信标用 `cowork:stream:complete` 的 `sessionId`：`resolveRevisionSession` 返回的就是
   * 它，而主进程 `runtime.on('complete', (sessionId, ...))` 推的就是同一个 id
   * （main.ts 的 `cowork:stream:complete` 转发）。
   *
   * ⚠️ `sessionId` 会**被多条提案共用**（`App.tsx` 的 `handleResolveRevisionSession` 复用
   * `currentSessionId`）。解锁时按 `sessionId` 匹配、把**所有**挂着它的提案一起放行：
   * 那一个 run 结束不代表别的提案也被改好了，但它们本来就排在这同一队列里，
   * 逐个精确归属做不到（complete 只带 sessionId 不带 runId）。
   * 宁可一起放行 + 立刻强刷 detail（拿到最新 revisionHash），也不要留一串永远灰的按钮。
   */
  const [revisionRuns, setRevisionRuns] = useState<
    Record<string, { sessionId: string; startedAt: number }>
  >({});
  const [busy, setBusy] = useState(false);

  /**
   * 【2026-11-25d 初始版本提示】点回退时技能已是初始版本（链空 / 无快照）——
   * 不走 toast 灰提示，弹设计稿提示框（插画 + 说明 +「知道了」）。
   * `noticeText` 由引擎 skipped reason 映射（no rollback chain /
   * no content snapshot 都是「初始版本」语义）。
   */
  const [rollbackNotice, setRollbackNotice] = useState<string | null>(null);

  /**
   * 【2026-11-27/28 回退确认窗】引擎说能退（chain.canRollback）时挂起，
   * 等用户点「确定」后才真执行。文案的版本号都来自引擎读出的真实值：
   * - currentVersion →「确定后将从 V4.0 …」；
   * - targetVersion →「… 回退至 V3.0」；targetIsInitial 时退回采纳前的初始内容，
   *   没有提案版本号，显示「初始版本」。
   */
  const [rollbackConfirm, setRollbackConfirm] = useState<{
    entry: SkillProposalManifestEntry;
    targetVersion: string;
    targetIsInitial: boolean;
    currentVersion: string;
  } | null>(null);

  const [toast, setToast] = useState<string | null>(null);
  const [toastType, setToastType] = useState<'success' | 'info' | 'error'>('success');
  /**
   * 【2026-10-27】toast 停留时长（毫秒）。
   *
   * `Toast` 组件默认 `duration = 2000`（2 秒），对原来那些四五个字的短提示够用
   * （「扫描完成」「已开启自主进化」）。但 2026-10-27 起「扫描完成」要带上本次的真实计数
   * （见 `runHistoryScanOnce` 里那段注释），文案变成二十多个字 —— **2 秒读不完等于没提示**，
   * 用户那句「要么你更新完了给我提示」就白说了。
   * 所以改成按条给时长：长文案显式传 4 秒，其余调用点不传、行为一个字没变。
   */
  const [toastDuration, setToastDuration] = useState<number>(2000);
  // 进化周期下拉的值**不另立 state**：界面显示的永远是真值（settings 还没回来时用默认档兜住）。
  // 【1130】默认值用专门的常量，不再拿档位列表的 [0]：分钟档加回后列表首项是「1 分钟」，
  // 拿它兜底会让设置还没回来时按钮先闪一下「1分钟」。
  const evolutionPeriodDays =
    settings?.scanIntervalDays ?? DEFAULT_SKILL_WORKSHOP_SCAN_INTERVAL_DAYS;
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);
  // 「拨开自主进化后那一枪在飞」的标记。**只用来驱动顶栏那个角标**（进行中显示「扫描中」），
  // 2026-10-26 用户口径：状态就落在这块角标上，**不加按钮**（见文件头 ⛔ 那条）。
  const [scanning, setScanning] = useState(false);

  const pendingCount = countPending(proposals);
  const evolvedCount = countEvolvedSkills(proposals);

  /**
   * 「待处理」页只翻待处理的提案。设计稿的口径就是这个：缩略卡条只有几张、
   * 计数行写「6 个 SKILLS 等待中」+「当前第 3 个」，都对得上「这里是一条待处理队列」。
   * 已处理的记录去「看板」tab 回看。
   */
  const pendingProposals = useMemo(() => proposals.filter((p) => p.status === 'pending'), [proposals]);

  const boardCurrent =
    pendingProposals.length === 0
      ? null
      : pendingProposals[Math.min(Math.max(boardIndex, 0), pendingProposals.length - 1)];
  /** 当前该展示详情的提案：看板 tab 看列表选中项，否则看待处理那张卡。 */
  const activeProposalId = activeTab === 'board' ? selectedId : boardCurrent?.id ?? null;

  /**
   * 【2026-10-29】这条提案的修订 run 是否还在跑。
   *
   * 作用是给「修改 / 采纳 / 不采纳」上锁：引擎侧修订 run 期间持有 target lease
   * （`skill-workshop-target`），这期间 inspect / apply / reject 都会撞，
   * 现场表现就是用户报的「第三次修改没生效」+「这块数据没显示」。
   * 台账与解锁见 `revisionRuns` 那段注释。
   */
  const isRevisionRunning = (proposalId: string | null | undefined): boolean =>
    Boolean(proposalId && revisionRuns[proposalId]);

  /**
   * `revisionRuns` 的 ref 孪生。订阅回调 / `handleSubmitRevision` 都要在**不重建回调**的
   * 前提下读到最新的台账，所以每次渲染同步一次（与 `detailsRef` 同一手法）。
   */
  const revisionRunsRef = useRef(revisionRuns);
  revisionRunsRef.current = revisionRuns;

  // details 的读取要用 ref，避免把 loadDetail 变成 details 的依赖而无限重建。
  const detailsRef = useRef(details);
  detailsRef.current = details;

  const notify = (
    message: string,
    type: 'success' | 'info' | 'error' = 'success',
    /** 省略 = 沿用 `Toast` 的默认 2 秒。只有长文案才需要显式加长，见 `toastDuration` 的注释。 */
    duration?: number,
  ) => {
    setToastType(type);
    setToast(message);
    setToastDuration(duration ?? 2000);
  };

  const loadList = useCallback(async (
    /**
     * 【2026-11-07】是否允许**空结果抹掉已有列表**（默认不允许，见 canReplaceListCache）。
     * 只在用户点列表上的「刷新」时为 true —— 那是人的明确意图，空就该空。
     * 挂载 / 后台校准 / 扫描完成广播这些自动路径一律 false：那条空读更可能是
     * 引擎解析到了另一套 workspace/storePath（`history-scan-state.ts` 按
     * `agentId + workspaceDir + storePath` 分片，同一个 agent 会有多份统计），
     * 而不是提案真的被删干净了（提案表没有删除路径，只有状态跃迁）。
     */
    options?: { allowEmpty?: boolean },
  ): Promise<SkillProposalManifestEntry[]> => {
    const allowEmpty = options?.allowEmpty === true;
    setListError(null);
    // 缓存命中：先瞬开（零等待），再后台校准——数据回来了有 diff 才 setState，
    // 没变化就什么都不做（不闪不跳）。引擎热着时 list 只要 ~50ms，这次校准
    // 用户基本无感；引擎冷启动时（首拉 8~9s）界面也早就有内容了。
    const cached = workshopListCache.get();
    if (cached) {
      setProposals(cached);
      setListError(null);
    }
    try {
      // 走共享 in-flight 口：引擎 ready 边沿的 prefetch 若正在跑同一次 list，这里
      // 直接搭它的车（引擎侧 workshop lease 冷态串行，并发两个 list 会双双超时）。
      const response = await fetchProposalsShared();
      if (!response?.success) {
        // 校准失败且**没有缓存可显示**时才亮错误；有缓存时保持现状（上次的数据
        // 好过一条报错，失败只 console 留痕）——用户下次重进自然重试。
        if (response?.engineNotReady) {
          // 引擎没就绪 = 暂时性，不算失败：不亮红字，等引擎 running 自动重拉（见 state 声明处）。
          setListBlockedByEngine(true);
        } else if (!cached) {
          setListError(
            translateEngineErrorMessage(response?.error, response?.code) || '加载提案失败',
          );
        } else {
          console.warn('[WorkshopView] list refresh failed (showing cached proposals):', response?.error);
        }
        return cached ?? [];
      }
      // 【2026-11-07】结构不对时**按失败处理**：原写法 `response.data?.proposals ?? []`
      // 会把「引擎给了个没有 proposals 字段的壳」当成「一条提案都没有」，直接洗掉列表
      // 与缓存。现在只有真的是数组才继续。
      if (!Array.isArray(response.data?.proposals)) {
        console.warn('[WorkshopView] list response has no proposals array (keeping current state):', response.data);
        if (!cached) setListError('加载提案失败');
        return cached ?? [];
      }
      // 引擎给了合法响应 = 已经可用，撤掉「等引擎就绪重拉」的标记，免得下次引擎重启白拉一次。
      setListBlockedByEngine(false);
      // 去重口径与 prefetch 一致：界面与缓存都不见引擎攒出来的同技能重复条目。
      // 1120：C 端隐藏技能（有道系/淘宝/美团等）不进工坊——展示层隐藏名单与
      // 技能中心/技能弹层同一套（isHiddenCSkill），存量提案（引擎侧不知道客户端
      // 隐藏口径）在渲染层统一滤掉。用户处理不到它们 = 等同不存在。
      const next = dedupeProposals(response.data.proposals).filter(
        (entry) => !isHiddenCSkill(entry.skillKey, entry.skillName, entry.skillName),
      );
      // 【2026-11-07】空结果不回写快照，也不抹掉屏幕上已有的列表（详见 canReplaceListCache）。
      if (!allowEmpty && !canReplaceListCache(cached, next)) {
        console.warn('[WorkshopView] list came back empty while a non-empty snapshot exists (ignored):', cached?.length);
        return cached ?? [];
      }
      // `allowEmpty`（用户点重试、明确要重拉）时空结果也一并写快照，否则会出现
      // 「屏幕已经空了、localStorage 里还留着旧列表」——下次进页面又从旧快照瞬开。
      if (allowEmpty || canReplaceListCache(cached, next)) workshopListCache.set(next);
      if (!cached || workshopListCache.differs(cached, next)) setProposals(next);
      return next;
    } catch (error) {
      if (!cached) {
        setListError(error instanceof Error ? error.message : '加载提案失败');
      } else {
        console.warn('[WorkshopView] list refresh threw (showing cached proposals):', error);
      }
      return cached ?? [];
    }
  }, []);

  const loadDetail = useCallback(
    async (proposalId: string, force = false): Promise<SkillProposalInspectResult | null> => {
      if (!force && detailsRef.current[proposalId]) return detailsRef.current[proposalId];
      setDetailLoadingId(proposalId);
      setDetailError(null);
      try {
        const response = await window.electron.skillWorkshop.inspect({ proposalId });
        if (!response?.success || !response.data) {
          // 【1130 诊断留痕】inspect 失败 ⇒ 拿不到 revisionHash ⇒ 采纳/不采纳/修改全灰，
          // 且不会自动重试。此前这里只 setDetailError、不落任何日志（渲染层 console 不进
          // main-*.log），线上「采纳置灰」只能靠用户悬停看到「尚未取到提案版本哈希」，
          // 事后从引擎日志反查不到原因。判据 = `[WorkshopView] inspect-failed`。
          try {
            window.electron?.log?.fromRenderer?.(
              'warn',
              'WorkshopView',
              `inspect-failed id=${proposalId} engineNotReady=${Boolean(response?.engineNotReady)} code=${response?.code ?? '(none)'} error=${response?.error ?? '(none)'}`,
            );
          } catch {
            // 日志通道缺失不该影响主流程
          }
          setDetailError(
            response?.engineNotReady
              ? ENGINE_NOT_READY_MESSAGE
              : translateEngineErrorMessage(response?.error, response?.code) || '读取提案失败',
          );
          return null;
        }
        const detail = response.data;
        if (!detail?.revisionHash) {
          // 【1130 诊断留痕】接口成功但结果里没有 revisionHash —— 同样会让按钮全灰，
          // 且界面不会显示任何错误（走的是「有 detail 但无哈希」这条路）。
          try {
            window.electron?.log?.fromRenderer?.(
              'warn',
              'WorkshopView',
              `inspect-no-revision-hash id=${proposalId} keys=${detail ? Object.keys(detail).join(',') : '(null)'}`,
            );
          } catch {
            // 日志通道缺失不该影响主流程
          }
        }
        setDetails((prev) => ({ ...prev, [proposalId]: detail }));
        return detail;
      } catch (error) {
        // 【1130 诊断留痕】inspect 抛异常（IPC 超时等）——同上，此前不留痕。
        try {
          window.electron?.log?.fromRenderer?.(
            'warn',
            'WorkshopView',
            `inspect-threw id=${proposalId} error=${error instanceof Error ? error.message : String(error)}`,
          );
        } catch {
          // 日志通道缺失不该影响主流程
        }
        setDetailError(error instanceof Error ? error.message : '读取提案失败');
        return null;
      } finally {
        setDetailLoadingId((current) => (current === proposalId ? null : current));
      }
    },
    [],
  );

  /**
   * 【2026-11-07】「辅助信息」不再**静默失败**（`settings` 那条见下面 `loadSettings`）。
   *
   * 原来 `history` 的 `catch {}` 让「引擎没就绪 / 网关超时」与「真的扫描过 0 个会话」
   * 长得一模一样：胶囊 `history?.reviewedSessions ?? 0` 显示 **0**。用户切个 tab 回来
   * 看到的就是「已审阅归零」，而库里其实一行都没变。口径：没数据就是 null ⇒ 显示 `--`。
   *
   * 【2026-12-01 用户口径】**打开工坊只读暂存、不发请求核对。**
   * 原话：「退出的时候把上次的审阅梳理暂存，然后下次打开的时候，读取」。
   * 所以组件里**没有任何一处**在挂载时调 `historyStatus`：`useState` 的初值就是暂存值
   * （第一帧即显示，连 `--` 都不闪），之后只靠下面这个订阅跟上暂存的变化。
   *
   * 暂存（`workshopHistoryCache`）的写入只有三条路，全过 `commitHistoryStats` 那道闸：
   *   ① 引擎 ready —— App.tsx 的 `prefetchWorkshopHistory`（应用启动 / 引擎重启）；
   *   ② 扫描完成 —— 引擎 cron 的 finished 事件（App.tsx 常驻订阅里预热）；
   *   ③ 本页拨开关那一枪 —— `runHistoryScanOnce`：成功用 `historyScan` 的响应直接写，
   *      失败后补取一次（引擎侧可能已推进状态）。
   * 代价（已告知用户）：①②③ 都没成功时页面会一直显示旧数字，直到下次扫描成功。
   */

  // 暂存被更新（App 预热 / 扫描完成）→ 页面开着时跟上。只读暂存，不发请求。
  // 有 diff 才 setState：引擎每次回的都是新对象，不能靠引用比。
  useEffect(
    () => workshopHistoryCache.subscribe((next) => {
      setHistory((prev) => (prev && historyStatsEqual(prev, next) ? prev : next));
    }),
    [],
  );

  const loadSettings = useCallback(async () => {
    try {
      const response = await window.electron.skillWorkshop.getSettings();
      if (response?.success && response.data) {
        setSettings(response.data);
        // 引擎侧当前已同步的开关值——防抖提交靠它判断「拨回原值就不用发」。
        autonomousSyncedRef.current = response.data.autonomousEnabled;
        return;
      }
      // 读不到就保持上一次的值（首次为 null ⇒ 开关禁用 + 周期下拉不渲染，如实反映
      // 「配置没读到」，而不是谎报「已关闭」）。
      console.warn('[WorkshopView] getSettings failed (keeping previous):', response?.error);
    } catch (error) {
      console.warn('[WorkshopView] getSettings threw (keeping previous):', error);
    }
  }, []);

  // 作为主视图挂载时拉一次数据。切到别的视图时本组件会卸载，回来重新拉，
  // 所以不会看到陈旧状态（提案状态会被引擎在后台 reconcile 改掉）。
  useEffect(() => {
    setDetails({});
    setDetailError(null);
    setSelectedId(null);
    setActiveTab('pending');
    setBoardIndex(0);
    void loadList().then((next) => {
      // 归位到**第一条待处理**：`boardIndex` 的消费端（boardCurrent / ProposalBoard 的
      // currentIndex）全部按 `pendingProposals`（**过滤后**）取值，0 就是第一条待处理。
      // ⚠️ 【2026-11-18 修「重进工坊自动跳到第二个技能」】旧写法在全量列表 `next` 上
      //    `findIndex(p => p.status === 'pending')`，算出来的是**全量索引**：列表头部
      //    排着刚被采纳/拒绝的提案（updatedAt 最新、非 pending）时它会偏移，挂载归位
      //    就落到 `pendingProposals[1]`（第二个待处理）—— 头上有几条非 pending 偏几格。
      //    没有待处理时 boardCurrent 本来就是 null（boardIndex 是几都不影响显示），
      //    所以直接归零即可，不需要在全量列表上找位置。
      setBoardIndex(0);
      setSelectedId(next[0]?.id ?? null);
    });
    // 「已审阅」统计：**这里不发请求**（2026-12-01 口径）。值来自 `useState` 的初值
    // （= 暂存），之后的更新全靠上面 `workshopHistoryCache.subscribe` 那个订阅 ——
    // 订阅与本 effect 同一次提交里建立，中间没有「漏掉一次更新」的窗口。
    void loadSettings();
  }, [loadList, loadSettings]);

  /**
   * 【2026-10-31】引擎 cron 自动扫描完成 → 强制校准列表与扫描状态。
   *
   * 背景：周期扫描在引擎侧跑（`skill-history-scan:<agentId>` cron job），产出新提案后
   * 客户端此前毫无感知——本组件只在挂载/写操作后拉列表，页面开着也停在旧快照上
   * （真机 17:30 引擎扫出成语提案、界面 4 分钟零刷新）。主进程现在会把 cron
   * finished 事件转发过来（`skillWorkshop:historyScanFinished`），这里收到就刷。
   *
   * · `loadList` 自带「缓存先瞬开、后台校准、有 diff 才 setState」——不会闪不会跳，
   *   引擎热时一次 list ~50ms；测试档 60s 一枪的频率完全扛得住。
   * · loadList 与 App.tsx 常驻的 prefetch 走同一个 in-flight 去重口，两边同时收到
   *   事件也只发一次请求。
   * · 事件不带扫描结果，空转扫描（游标已最新）也会触发一次校准——list 很便宜，可接受；
   *   刻意不做「只在出提案时才刷」的筛选：事件 payload 里没有 ideas 计数，客户端
   *   自查就得再拉一遍，不如直接拉列表。
   * · 【2026-12-01】「已审阅」统计**这里不再自己拉**：App.tsx 的常驻订阅在同一事件里
   *   调 `prefetchWorkshopHistory` 写暂存，本组件通过 `workshopHistoryCache.subscribe`
   *   跟上（见上面那个 effect）。两边都拉就是同一个请求发两遍。
   */
  useEffect(
    () => window.electron.skillWorkshop.onHistoryScanFinished(() => {
      void loadList();
    }),
    [loadList],
  );

  // 选中项变化就补一次详情（已缓存的直接命中，不重复请求）。
  useEffect(() => {
    if (!activeProposalId) return;
    if (detailsRef.current[activeProposalId]) return;
    void loadDetail(activeProposalId);
    // 【1130 修】inspect 失败后自动补一次。
    //
    // 现场（Intel Mac 生产 1.2.0）：提案「待处理中」，但「采纳」置灰、悬停提示
    // 「尚未取到提案版本哈希」—— 按钮点亮靠 revisionHash，它只在 inspect 结果里；
    // inspect 一失败就全灰。而此前失败后**没有任何重试**：只有翻到别的卡再翻回来
    // 才会再发。用户看到的就是「待处理中却点不了」，只能干等或反复进出页面。
    //
    // inspect 失败的常见主因是瞬时的：评估 / 修订 run 持有 target lease 时读会被挡
    // （实测锁 5s 超时），run 一结束就恢复。所以这里隔一段时间补一次。
    //
    // 约束（避免请求风暴）：
    // - 只对**当前选中**的提案、只补**一次**；仍失败就停，交给用户翻卡或下次选中；
    // - 切换选中项即取消（cleanup 清定时器），不会给已经不看的提案发请求；
    // - 成功后有缓存，上面的 `detailsRef` 短路保证不会再发。
    const retryTimer = window.setTimeout(() => {
      if (detailsRef.current[activeProposalId]) return;
      void loadDetail(activeProposalId, true);
    }, INSPECT_RETRY_DELAY_MS);
    return () => window.clearTimeout(retryTimer);
  }, [activeProposalId, loadDetail]);

  /**
   * 【2026-12-01】打开「修改」弹窗时预取详情，别让用户点「发送修改」之后才开始等。
   *
   * 现场：用户反馈「修改的时候，提交中，感觉这块很慢」。慢的不是提交本身，是提交链路的第一步
   * `ensureDetail` —— 详情没缓存时它要现发一次 inspect 拿 revisionHash，而 inspect 在
   * **引擎发「就绪」后的头 30 多秒**里会被启动维护拖到 8~34 秒（本机 73 次启动的引擎日志：
   * 就绪后 ≤60s 内 inspect 平均 12.3s、最大 34s；+37s 之后稳定 100~300ms）。
   * 那段时间用户只能盯着按钮上的「提交中…」。
   *
   * 做法：弹窗一打开、这条提案还没有可用哈希时就补读。用户读提案、打修订意见的这几秒
   * 正好把 inspect 消化掉，点「发送修改」时 `ensureDetail` 命中缓存、零等待。
   * 发不发、去重怎么判，全在 `decideAdjustPrefetch`（分支说明与测试在那边）。
   *
   * ⚠️ 这里**刻意直接复用 `loadDetail`**（带 `force`），而不是另写一条静默的请求：
   * - 读回来的详情写进 `details` ⇒ 弹窗的描述 / 证据段跟着从旧快照换成最新 record；
   * - 失败走它原有的留痕（`inspect-failed` 落 main-*.log）与错误态，不造第二条静默路径；
   * - 它是采纳 / 不采纳 / 回退共用的核心路径，**别**为了给这个预取做请求层去重去改它。
   *
   * 副作用范围：`loadDetail` 会设 `detailLoadingId` / 清 `detailError`，作用于「这条提案」。
   * 两条入口都安全 —— 列表路径的「修改」要求有哈希才可点 ⇒ 那条路恒不发请求；
   * 看板路径下弹窗瞄准的就是当前卡片（用户正看着的那条）⇒ 背后的卡片从「待处理中」
   * 状态行变成「正在读取提案内容…」，再变回内容，是合理的。
   *
   * 与上面 8 秒补读的关系：两者可能各发一次（隔了几秒，不是并发）。多这一次可接受。
   */
  const adjustPrefetchedForRef = useRef<string | null>(null);
  useEffect(() => {
    const decision = decideAdjustPrefetch({
      targetId: adjustTarget?.id ?? null,
      prefetchedFor: adjustPrefetchedForRef.current,
      hasRevisionHash: adjustTarget ? Boolean(detailsRef.current[adjustTarget.id]?.revisionHash) : false,
    });
    adjustPrefetchedForRef.current = decision.nextPrefetchedFor;
    if (decision.inspectId) void loadDetail(decision.inspectId, true);
  }, [adjustTarget, details, loadDetail]);

  // 提案技能名的中文补译（2026-10-25 用户点名「复用技能界面的翻译逻辑」）：
  // 名单一到就触发，复用 skillService 的 dict-translate / LLM 兜底链与同一套缓存；
  // 渲染侧走 displayProposalSkillName 同步取值，译名落地后靠下面的订阅 bump 重渲染。
  // ensureNameTranslationsForNames 内部过滤「已有中文 / 已命中缓存」的名单，重复调用不产生请求。
  // ⚠️ deps 里有 loginReady（Redux 登录态）：LLM 兜底那一段要 access token，而工坊
  // list 首拉经常落在**登录态注水完成之前**（引擎冷启动 20~40s，登录恢复也在异步跑），
  // 没这一条的话那次 fire-and-forget 会静默死掉且永不重试（真机 12:58 已复现：
  // dict 全 miss 后 /api/translate 零请求）。登录态翻真后重跑，名单滤过不重复发。
  const loginReady = useSelector((s: { login?: { isLoggedIn?: boolean } }) => Boolean(s.login?.isLoggedIn));

  // 引擎非 running（starting/ready/installing…）时，操作按钮组整组换成「扫描中…」
  // 加载行（2026-10-25 用户：「等启动好了再显示原来的按钮组」）——写操作（采纳/不采纳/
  // 调整）本来就要引擎，禁用按钮让用户自己猜为什么点不动，不如直接告诉他。
  // 【2026-10-26 文案】说的是「扫描中…」不是「引擎启动中…」——用户不知道啥叫引擎
  // （他原话：「这块引擎启动中改成扫描中，合理。用户不知道啥叫引擎」）。
  // **判断条件一个字没动**（仍是等引擎 running），只换了写给用户的那句话。
  // onOpenClawEngineStatus 注册时若已有快照会**立即回调一次**（见 cowork.ts），所以
  // 首帧就能拿到状态，不用等下一个事件。
  const [engineStarting, setEngineStarting] = useState(
    () => coworkService.getOpenClawEngineStatusSnapshot()?.phase !== OpenClawEnginePhase.Running,
  );
  /**
   * 引擎回到 running 时要不要补拉一次列表（2026-12-01）。
   *
   * 触发源 = `loadList` 因 `engineNotReady` 被打回（见 `listBlockedByEngine` 那段注释）。
   * 用 ref 而不是把 `loadList` / state 放进下面订阅的 deps：订阅只在挂载时建一次，
   * 否则每次渲染都要退订重订。ref 每次渲染同步一次，与 `detailsRef` 同一手法。
   */
  const listBlockedByEngineRef = useRef(listBlockedByEngine);
  listBlockedByEngineRef.current = listBlockedByEngine;
  useEffect(
    () => coworkService.onOpenClawEngineStatus((status) => {
      const running = status?.phase === OpenClawEnginePhase.Running;
      setEngineStarting(!running);
      if (running && listBlockedByEngineRef.current) {
        setListBlockedByEngine(false);
        window.console.info('[WorkshopView] engine running, retrying blocked proposal list');
        void loadList();
      }
    }),
    // loadList 是 useCallback 稳定引用；放进 deps 会让订阅每次渲染重建，语义上也不需要。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  /**
   * 【2026-10-29】修订 run 的解锁：`complete` / `error` 任一到达，就把挂着该 sessionId 的
   * 提案全放行，并强刷它们的 detail + 列表（理由见 `revisionRuns` 的注释）。
   *
   * ⚠️ 这里**不能**在 cleanup 之外持有 `revisionRuns` 的闭包旧值 —— 所以解锁动作走
   * `setRevisionRuns` 的函数式更新，副作用（loadDetail / loadList）在 updater **外面**
   * 从 `revisionRunsRef` 读，避免 React 18 严格模式下 updater 被调两次导致重复请求。
   */
  useEffect(() => {
    const release = (sessionId: string) => {
      const released = Object.entries(revisionRunsRef.current)
        .filter(([, run]) => run.sessionId === sessionId)
        .map(([proposalId]) => proposalId);
      if (released.length === 0) return;
      // 兜底超时也走这里：超时那一枪同样要刷一遍，否则界面停在旧正文上。
      console.warn(`[workshop] 修订 run 结束，解锁 ${released.length} 条提案:`, released.join(','));
      try {
        window.electron?.log?.fromRenderer?.(
          'info',
          'WorkshopView',
          `revision-unlock sessionId=${sessionId} proposals=${released.join(',')}`,
        );
      } catch {
        // 日志通道缺失不该影响主流程
      }
      setRevisionRuns((prev) => {
        const next = { ...prev };
        for (const proposalId of released) delete next[proposalId];
        return next;
      });
      for (const proposalId of released) void loadDetail(proposalId, true);
      void loadList();
    };
    // 主进程在 run 正常结束 / 失败时都会推，两个都听（失败那条不发 complete）。
    const offComplete = window.electron.cowork.onStreamComplete(({ sessionId }) => release(sessionId));
    const offError = window.electron.cowork.onStreamError(({ sessionId }) => release(sessionId));
    return () => {
      offComplete();
      offError();
    };
    // loadDetail / loadList 都是 useCallback 稳定引用，但放进 deps 会让 lint 每次渲染重订阅；
    // 它们内部只读 ref / setState，语义上与挂载期一致 ⇒ 刻意留空的 deps 见下面那行 disable。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * 修订锁的兜底超时（2026-10-29）。`revisionRuns` 一变就重排一次定时器：
   * 到点仍挂着就无条件放行（理由见 `REVISION_LOCK_TIMEOUT_MS`）。
   *
   * 这里**只清台账、不刷 detail**：超时意味着「不知道引擎那边到底跑完没」，
   * 此时刷 detail 很可能又撞上 target lease 等满 5 秒后抛错，反而把正文换成报错。
   * 让用户自己点一次，那时按用户动作的既有口径走。
   */
  useEffect(() => {
    const entries = Object.entries(revisionRuns);
    if (entries.length === 0) return;
    const nextExpiry = Math.min(...entries.map(([, run]) => run.startedAt + REVISION_LOCK_TIMEOUT_MS));
    const timer = window.setTimeout(() => {
      const now = Date.now();
      const expired = Object.entries(revisionRunsRef.current)
        .filter(([, run]) => now - run.startedAt >= REVISION_LOCK_TIMEOUT_MS)
        .map(([proposalId]) => proposalId);
      if (expired.length === 0) return;
      console.warn(`[workshop] 修订锁超时放行:`, expired.join(','));
      try {
        window.electron?.log?.fromRenderer?.(
          'warn',
          'WorkshopView',
          `revision-lock-timeout proposals=${expired.join(',')}`,
        );
      } catch {
        // 同上
      }
      setRevisionRuns((prev) => {
        const next = { ...prev };
        for (const proposalId of expired) delete next[proposalId];
        return next;
      });
    }, Math.max(0, nextExpiry - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [revisionRuns]);

  /**
   * 「修改」被锁住时点下去的提示（2026-10-29）。
   *
   * 用户原话：「修改应该加禁用，并且点击的时候有个消息提示，正在修改中，要等修改完了才能继续修改」。
   * ⚠️ 这句是 `notify` 的**第四种文案** —— 与既有「只有三句死文案」（`技能已修改！` /
   * `技能已进化！` / `技能未采纳！`，2026-10-28 定案）**不冲突**：那三句管的是「动作的结果」，
   * 这一句是「动作没被发起」的原因，走 `info` 档、停留 3 秒（够读完十来个字）。
   */
  const handleAdjustBlocked = () => {
    notify('当前修改任务正在执行中，请等修改完成后再操作', 'info', 3000);
  };

  /**
   * 【2026-11-30 用户口径】「采纳 / 不采纳」置灰时**点下去**的提示。
   * 原话：「采纳的时候不能不可点击，如果置灰，真的不能点，需要提示消息」。
   *
   * 此前这两个按钮是原生 `disabled`：点不动、也不触发 click ⇒ 用户对着灰按钮点，
   * **没有任何反应**，只有悬停才有一句技术用语。生产 1.2.0 现场（提案「待处理中」
   * 但采纳灰）就是这么被报上来的。
   *
   * 文案按原因分，**只在 `ProposalChrome` 写一遍**（两副壳共用）。这里只管播报：
   * `info` 档、停 3 秒，与 `handleAdjustBlocked` 同规格。
   * ⚠️ 这句是「动作没被发起」的原因，不是动作结果 —— 10-28「三个动作只有三句死文案、
   * 失败一条不弹」那条口径管的是结果，这里不碰它（与 `handleAdjustBlocked` 同一先例）。
   */
  const handleActionBlocked = (reason: ProposalActionBlockedReason) => {
    notify(PROPOSAL_ACTION_BLOCKED_MESSAGE[reason], 'info', 3000);
  };

  /**
   * 发一次历史扫描。
   *
   * 【2026-11-01 用户定案（终版）】调用方**只有一条路**：拨开自主进化那一刻
   * （`commitAutonomous` 成功返回后 → `runInitialScanWhenReady`，固定 `'newer'`）。
   * 其余时间扫描由引擎侧 cron 定时负责（`historyScanIntervalDays`）。
   * 此前的 ②「带开关启动 / 重新进工坊页补一枪」与 ③「1 天档实时循环」均已删除
   * （用户原话：「没有进工坊页的条件，触发扫描只有打开自进化开关和定时扫描」）。
   *
   * ⚠️ **`silent` 参数现在没有任何调用方传 `true`**（唯一的甲方是已删的实时循环）。
   * 留着它是因为 API 形状合理、且内部两处 `notify` 都受它管辖；但**别据此以为
   * 「后台静默扫描」还存在** —— 现在应用里唯一会发起扫描的动作就是拨开开关。
   * 顶栏那个手动「立即扫描」按钮 2026-10-26 已按用户要求删掉 —— **别再第三次加回来**。
   *
   * 不弹「正在扫描历史会话…」：拨开开关那一刻界面刚弹过「已开启自主进化」，而 notify 是
   * 单条 toast，后一条会把前一条盖掉。
   *
   * 【失败也回读 historyStatus】扫描中断时引擎会在 pending 里留断点，下一次同方向调用是
   * **续跑**而不是重来；界面不把这条状态同步回来，方向就可能跟引擎对不上。
   */
  // ref 管重入（state 在当前 tick 内读到的是旧值）。
  const scanInFlightRef = useRef(false);

  /**
   * 跑一次历史扫描。
   *
   * 返回值：`true` = 这一枪已经处理完（成功，或真失败且已报过），调用方不必再等；
   * `false` = **只有**「引擎还没就绪」这一种，调用方可以稍后再试。
   *
   * @param directionOverride 指定方向；省略则按引擎那套三态自算（见下方注释）。
   * @param silent **后台那一枪**用（周期选「1 天」时的实时循环）：不出任何 toast。
   *   实时循环每 5 分钟一次，照常弹「扫描完成」就是**每 5 分钟扰一次民**。
   *   注意扫描进行中的角标（`scanning`）**照旧亮** —— 那是正在发生的事实，不是提示。
   */
  const runHistoryScanOnce = async (
    directionOverride?: 'older' | 'newer',
    silent = false,
  ): Promise<boolean> => {
    if (scanInFlightRef.current) {
      // 【1130 诊断留痕】已有扫描在飞时再来一枪会被静默合并（返回 true，调用方以为发过了）。
      try {
        window.electron?.log?.fromRenderer?.(
          'warn',
          'WorkshopView',
          'toggle-trace step=scan-skipped-in-flight',
        );
      } catch {
        // 日志通道缺失不该影响主流程
      }
      return true;
    }
    scanInFlightRef.current = true;
    setScanning(true);
    try {
      try {
        window.electron?.log?.fromRenderer?.(
          'info',
          'WorkshopView',
          `toggle-trace step=scan-send direction=${directionOverride ?? 'auto'}`,
        );
      } catch {
        // 日志通道缺失不该影响主流程
      }
      // 【2026-10-26 用户定案】调用方可以指定方向。开关开启那条路固定传 `'newer'`
      // （见 runInitialScanWhenReady）—— 用户要的是「点开启就扫到我刚聊的那段对话」。
      // 引擎的三态裁决在 `hasMore=true` 时给的是 `'older'`，而 older 的实现是
      // **只取「比 oldestCursor 更旧」的会话**（history-scan-candidates.ts 的
      // candidateOlderThanCursor），刚聊的会话在 newestCursor 之后，older 窗口够不着 ——
      // 这就是「开着也扫不到 docx」的根因。
      // 引擎接受传入值（history-scan.ts: `params.direction ?? "older"`），三态裁决只在
      // **周期任务**那条路上（history-scan-cron.ts）；旧历史仍由引擎的 cron 按三态补，两边不冲突。
      const threeState = history?.hasScanned && !history.hasMore ? 'newer' : 'older';
      const preferred = directionOverride ?? threeState;
      const send = (direction: 'older' | 'newer') =>
        window.electron.skillWorkshop.historyScan({ direction });

      let response = await send(preferred);

      // 【2026-10-26 兜底：被中断的批次】引擎侧另有一条硬约束 —— state 里若留着**扫到一半就被
      // 掐死的批次**（`stored.pending`），传入方向与 `stored.pending.direction` 不同就直接 throw
      // （`history-scan.ts` 的 "...must finish first."）。开关那一枪写死 `newer` 之后正好会撞上它，
      // 而「扫到一半时拨开关 ⇒ 引擎硬重启掐死这一枪」是很现实的路径。
      // 退回**引擎自己的三态方向**再发一次即可 —— 中断批次的方向就是三态算出来的那个，必然对得上。
      // 只在「方向本来就有分歧」时退，三态同向时不退（否则就是同一个请求发两遍）。
      if (!response?.success && !response?.engineNotReady && preferred !== threeState) {
        response = await send(threeState);
      }

      if (response?.success) {
        // 扫完两边都要刷：提案列表、以及「扫描中 / 尚未扫描」角标（都读引擎侧状态）。
        await loadList();
        // 【2026-12-01】统计直接用 `historyScan` 的响应，**不再多发一次 historyStatus**：
        // 引擎 `runSkillHistoryScan` 返回的就是完整的 `SkillHistoryScanResult`（累计值 +
        // 本批值），与 `historyStatus` 读的是同一份落库状态。写进暂存后，组件靠
        // `workshopHistoryCache.subscribe` 跟上，下次进工坊第一帧也是这个新数字。
        if (response.data) commitWorkshopHistoryStats(response.data);
        // 【2026-10-27 用户定案】原话：「我刚才在第一次的时候，来回在技能工坊，点击好几次了，
        // 我看到上面提示说扫描完成了，结果数据没更新你明白么？**要么你更新完了给我提示要么**」。
        //
        // 旧版这里是 `notify('扫描完成', 'success')` **无条件弹** —— 它读的是「接口没报错」，
        // 不是「真的有产出」，于是**在骗人**。因为**空转是常态**：游标已经推到最新时，引擎
        // 130ms 就返回 success、`lastScanReviewed = 0`、一条提案都不会有。用户来回点几次工坊，
        // 就被这句假提示骗几次 —— 正是他要的那个「要么」。
        //
        // 现在按**引擎返回的真实计数**分档说人话。数字取自 `SkillHistoryScanResult`：
        // `lastScanReviewed` = 本次这一枪审阅的会话数、`lastScanIdeas` = 本次这一枪产出的
        // 提案数（引擎侧 `history-scan.ts` 的 `toStoredState` 写的是**本批**的量，不是累计值 ——
        // 别拿 `reviewedSessions` / `ideasFound` 那对累计值来显示，那会越报越离谱）。
        //
        // 空转（`reviewed === 0`）**故意一条都不弹**：用户抱怨的正是「来回点好几次每次都提示」，
        // 而什么都没扫到这件事本身没有播报价值，顶栏那个「扫描中」角标闪一下就够了。
        if (!silent) {
          const reviewed = response.data?.lastScanReviewed ?? 0;
          const ideas = response.data?.lastScanIdeas ?? 0;
          if (ideas > 0) {
            // 二十多个字，2 秒读不完 —— 显式给 4 秒。
            notify(`扫描完成：审阅 ${reviewed} 个会话，新增 ${ideas} 条提案`, 'success', 4000);
          } else if (reviewed > 0) {
            notify(`扫描完成：审阅 ${reviewed} 个会话，暂无新提案`, 'info', 4000);
          }
        }
        return true;
      }
      // 只有「引擎还没就绪」值得让调用方再等（重启刚起来、网关还没连上）；其余是真失败，
      // 再转下去就是死循环。
      if (response?.engineNotReady) return false;
      if (!silent) notify(explainFailure(response), 'error');
      // 扫描失败但引擎侧可能已经推进了状态（扫到一半被掐）⇒ 重新取一次写暂存。
      void prefetchWorkshopHistory();
      return true;
    } catch (error) {
      console.warn('[workshop:scan] history scan threw:', error);
      if (!silent) notify('扫描失败，稍后可重试', 'error');
      void prefetchWorkshopHistory();
      return true;
    } finally {
      scanInFlightRef.current = false;
      setScanning(false);
    }
  };

  /**
   * 「首次开启自主进化」补的那一枪（2026-10-26 用户定案）。
   *
   * 用户原话：「**大白话就是说首次开启立马加载，后面是按照这块的开启时间来**」——
   * 首次那一枪必须**在点击开启的那一刻立刻打**，之后交给引擎侧的周期任务
   * （`skill-history-scan`，周期就是顶栏那个「1天/3天/7天」）。
   *
   * 【为什么非补不可】周期任务的首次触发时刻是 `hash(seed:agentId) % 周期` ——
   * 0~一个周期内的随机点，1 天周期最坏等 24h。2026-10-26 真机实测：`skill-history-scan:main`
   * 的锚点落在**凌晨 2:15**，而任务当天 16:42 才排上 ⇒ **当天根本不会跑**，用户看到的就是
   * 「开了也永远没数据」（cron_run_receipts 里 0 条回执是铁证）。
   *
   * 【2026-10-26 时序定案 + 实测】上一版是轮询等引擎回到 running 才发。现在改成**直接发，
   * 只有真没就绪才退回轮询**，但**发的位置不能挪** —— 调用点在
   * `await window.electron.skillWorkshop.setSettings(...)` **返回之后**（见 commitAutonomous），
   * 也就是这次配置同步（含引擎重启）已经走完之后。
   *
   * ⚠️ **不能挪到 setSettings 之前去抢**：重启让不让路的判定是
   * `hasActiveConfigRestartWorkloads()`（main.ts:3351 → openclawRuntimeAdapter.ts:7639-7653），
   * 它只认两类 —— 客户端 cowork 的 `activeTurns`、以及 IM 渠道 run。而 historyScan 跑在
   * **引擎自己的 lane** 上（sessionKey=`agent:main:skill-workshop-history-scan:incognito-*`，
   * 客户端连 sessionId 都解析不出来，日志里是
   * `dropping terminal agent lifecycle event because no sessionId resolved`）—— **两类都不占，
   * 所以「有活跃任务就推迟」这条护栏对扫描是失效的**，抢跑只会被紧随的重启掐死。
   * ⇒ 顺序只能是「先同步、后扫描」。
   *
   * 【实测口径（2026-10-26 15:52 那次真实拨开）】开关变更走的是**硬重启**：
   *     `15:52:20.913 [skillWorkshop:setSettings] patch received {"autonomousEnabled":true}`
   *     `15:53:09.535 [skillWorkshop:setSettings] engine sync+restart done in 48620ms`  ← 48.6 秒
   *     `15:53:11     扫描开始`（`skills.proposals.historyScan` 于 15:53:49.907 返回，耗时 38587ms）
   * ⇒ 用户感知是**点完约 50 秒才开始扫**。这 50 秒是引擎硬重启的固有代价，客户端改不了；
   *   本轮改动只是把「重启完成 → 发扫描」之间那个窗口（实测约 1.8 秒，旧版靠轮询兜住）收掉，
   *   并保证引擎确实没就绪时仍然等得到。
   */
  // 连点开关（关→开→关→开）会重复进这里，只留一个等待循环。
  const initialScanLoopRef = useRef(false);

  const runInitialScanWhenReady = async () => {
    if (initialScanLoopRef.current) {
      // 【1130 诊断留痕】连点开关时第二次「开」会走到这里被静默丢弃 —— 上一枪还在飞
      // （含「引擎没就绪 → 5s 轮询」那条路），这一枪就不发了。是否合理另议，先留痕。
      try {
        window.electron?.log?.fromRenderer?.(
          'warn',
          'WorkshopView',
          'toggle-trace step=initial-scan-skipped-loop-busy',
        );
      } catch {
        // 日志通道缺失不该影响主流程
      }
      return;
    }
    initialScanLoopRef.current = true;
    try {
      // ① 立刻发。
      // 【2026-10-26 方向定案】这条路**固定走 `'newer'`**，不再跟着引擎三态自算。
      // 用户原话：「我就要点击扫描能触发我这块之前对话，你说的技能，现在没显示」「为啥我的
      // docx 出不出来啊」。根因是引擎三态在 `hasMore=true` 时给 `'older'`，而 older 的取窗是
      // 「**只取比 oldestCursor 更旧**的会话」（history-scan-candidates.ts 的
      // `candidateOlderThanCursor`）—— 真机上 oldestCursor ≈ 10-22 11:20，用户刚聊的会话在
      // `newestCursor`（≈10-26 14:55）**之后**，older 窗口永远够不着 ⇒ 开了也扫不到刚聊的。
      // `'newer'` 取的是「比 newestCursor 更新」的会话 = 刚聊的那批，正是他要的。
      // 旧历史仍由引擎的周期任务按三态继续往更旧挖，两边不冲突、不会互相吃掉。
      if (await runHistoryScanOnce('newer')) return;
      // ② 引擎确实没就绪：退回轮询等。5 分钟与配置同步那边「有活跃任务就推迟」的硬上限
      //    同量级；到点放弃，交给周期任务。
      const deadline = Date.now() + 5 * 60_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => {
          window.setTimeout(resolve, 5000);
        });
        const phase = coworkService.getOpenClawEngineStatusSnapshot()?.phase;
        if (phase !== OpenClawEnginePhase.Running) {
          continue;
        }
        if (await runHistoryScanOnce('newer')) return;
      }
      console.warn('[workshop:scan] gave up waiting for a ready engine to run the initial scan');
    } finally {
      initialScanLoopRef.current = false;
    }
  };

  /**
   * 【2026-11-01 用户定案（终版）】**扫描触发点只有两个**：
   *   ① 拨开自主进化开关那一刻（`commitAutonomous` 成功返回后补一枪，`'newer'`）；
   *   ② 引擎侧定时 cron（`historyScanIntervalDays`，见 skill-history-scan-monitor.ts）。
   *
   * 此前这里还有一个「带开关启动 / 重新进工坊页就补一枪」的 effect —— **已整段删除**。
   * 删除理由（用户原话）：「没有进工坊页的条件，触发扫描只有打开自进化开关和定时扫描」。
   * 连带行为变化（**刻意接受**）：带着开关重启客户端后，客户端不再补枪，扫描由引擎
   * cron 接管 —— 分钟档下几秒内就会触发；1 天档下要等哈希锚点相位（最坏接近一个周期）。
   * 同一天更早的「进工坊页就触发」口径（见 `App.tsx` 顶部的定案注释）同步作废。
   */

  // `autonomousSyncedRef`：引擎真正确认过的开关值，是 commitAutonomous「拨回原值零请求」
  // 的判据（loadSettings 启动时写一次、setSettings 成功后写一次）。
  // 历史包袱说明：它曾经还兼着「乐观窗口让路」闸——switch-on effect 已于 2026-11-01 删除后
  // 这个用途没了，但「拨来拨去拨回原值 = 零请求零重启」这个用途仍在，ref 保留。
  const autonomousSyncedRef = useRef<boolean | null>(null);
  const toggleDebounceRef = useRef<number | null>(null);

  // 【2026-11-01 已删】这里曾是「带开关启动 / 重新进工坊页就补一枪」的 effect
  // （连 `lastInitialScanAttemptRef` / `runInitialScanWhenReadyRef` 一起删了）。
  // 触发点现只剩两个：拨开开关（commitAutonomous）+ 引擎 cron。见上方定案注释。

  // 【2026-11-01 已删】这里曾是「1 天档实时循环」的注释位（描述也已过时：App.tsx 的
  // 常驻定时器 2026-10-27 就删了）。扫描触发点只剩：拨开开关 + 引擎 cron。
  // 已装技能表就绪后再算一次：技能名与描述的中文**头一层都从这张表取**（nameZh /
  // descriptionZh，见 proposalView 那两条 display 函数），表没加载完时两处都会退成英文。
  // loadSkills 内部有 promise 去重，这里重复调用不产生多余请求；译名/描述落地另有
  // onNameTranslationsUpdated 订阅 bump，两条路互不替代。
  // ⚠️ 必须声明在下面那个补译 effect **之前**：它的值要被写进那个 effect 的 deps。
  const [installedSkillsTick, bumpInstalledSkillsTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void skillService.loadSkills().then(() => {
      if (!cancelled) bumpInstalledSkillsTick((t) => t + 1);
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const names = proposals.map((p) => p.skillName);
    if (names.length > 0) void skillService.ensureNameTranslationsForNames(names);
    // 描述同批补译（2026-10-26 用户：「这块里面的内容没翻译」——看板卡片的描述一直是
    // 引擎给的英文）。与技能名同一条链，只是落地缓存不同（llmDescZhBySkillId）：
    // 入参 id 按**已装技能记录**建键，与渲染侧 displayProposalDescription 同一口径
    // （proposalDescriptionTranslationEntry 里抽好了，别在两边各写一套键）。
    const descriptions = proposals
      .filter((p) => p.description)
      .map((p) => proposalDescriptionTranslationEntry(p));
    if (descriptions.length > 0) void skillService.ensureDescriptionTranslationsForEntries(descriptions);
  }, [proposals, loginReady, installedSkillsTick]);

  // 译名落地（dict 或 LLM 异步批次返回）后强制重渲染一次，否则界面停在英文初值上。
  const [, bumpNameTranslationTick] = useState(0);
  useEffect(
    () => skillService.onNameTranslationsUpdated(() => bumpNameTranslationTick((t) => t + 1)),
    [],
  );

  /** 详情缺失时先补，拿不到就返回 null——调用方据此放弃写操作。 */
  const ensureDetail = async (proposalId: string): Promise<SkillProposalInspectResult | null> =>
    detailsRef.current[proposalId] ?? (await loadDetail(proposalId));

  /**
   * 写动作的统一错误翻译。engineNotReady 和乐观锁冲突要分开说；其余先查
   * `ENGINE_ERROR_MESSAGES_ZH`（引擎内部失败消息的中文对照），再按「消息里有没有汉字」
   * 决定原样透传还是中文兜底 —— 两个常量的注释里写了口径和理由。
   *
   * ⚠️ **2026-10-28 起，提案三个动作（采纳 / 不采纳 / 修改）已经不用它了** ——
   *   用户定案「这块 message 只有那几种状态、按动作写死、失败一律不弹」，于是
   *   `runWriteAction` / `handleSubmitRevision` 失败时只走 `logProposalFailure` 留痕。
   *   现在还在用的只有顶栏自主进化开关（`commitAutonomous` / `handleSelectPeriod`）
   *   与扫描失败 —— 这两类没被收口（用户选的是「只收口提案三个动作」）。
   *   要动它先看 `runWriteAction` 上方那段注释。
   */
  const explainFailure = (response: { error?: string; code?: string; engineNotReady?: boolean } | undefined): string => {
    if (!response) return '操作失败';
    if (response.engineNotReady) return ENGINE_NOT_READY_MESSAGE;
    if (response.code === SKILL_PROPOSAL_REVISION_CHANGED_CODE) return REVISION_CHANGED_MESSAGE;
    return translateEngineErrorMessage(response.error, response.code) || '操作失败';
  };

  /**
   * 处理完一条之后自动往前走：设计稿的行为是跳到下一条待处理，没有就停在原地。
   * 传进来的 list 必须**只含待处理提案**（调用方负责过滤）。
   * 引擎按 updatedAt 倒序给列表，刚处理的那条已经不在 pending 里了，所以从它原本的
   * 位置往后找起、绕回来再找一圈。
   */
  const advanceToNextPending = (list: SkillProposalManifestEntry[], handledId: string) => {
    const from = list.findIndex((p) => p.id === handledId);
    const start = from >= 0 ? from + 1 : 0;
    for (let i = start; i < list.length; i += 1) {
      if (list[i].status === 'pending') {
        setBoardIndex(i);
        return;
      }
    }
    for (let i = 0; i < start; i += 1) {
      if (list[i].status === 'pending') {
        setBoardIndex(i);
        return;
      }
    }
  };

  /** 写动作成功后列表与详情都可能变（状态跃迁、reconcile），一起刷新，并把新列表交回调用方。 */
  // 【2026-12-01】这里不再刷「已审阅」统计：采纳 / 不采纳 / 修改只改提案状态，
  // 「审阅了多少个会话」是扫描的累计量，不随写动作变 —— 原来那一发 historyStatus 是白发的。
  const refreshAfterMutation = async (proposalId: string): Promise<SkillProposalManifestEntry[]> => {
    setDetails((prev) => {
      const next = { ...prev };
      delete next[proposalId];
      return next;
    });
    const [next] = await Promise.all([loadList(), loadDetail(proposalId, true)]);
    return next;
  };

  /**
   * 提案写动作的统一执行体（采纳 / 不采纳 / 修改三个动作共用）。
   *
   * 【2026-10-28 用户定案】**这块 message 只有几种状态，按动作写死，没有别的。**
   * 原话：「按道理我们这块只有这几种状态，只要他点击编辑，那么就是编辑的 message，
   * 修改了，就是已修改，没有其他的懂么？…不要直接把 error，或者成功的消息展示，
   * 需要判定状态，然后写死返回内容」。
   * ⇒ 两条硬规矩：
   *   ① **点下去就弹**（不等引擎回话，也不看它回什么），文案 = 调用方写死的这一句；
   *   ② **失败一条都不弹** —— 引擎原文、兜底句、「尚未取到哈希」之类全部退出界面，
   *      只走 `logProposalFailure` 留痕。这条路与顶栏自主进化开关同款（那边也是
   *      「每次掰立即弹，不等提交完成」）。
   * ⚠️ 别再往这里加 `notify(..., 'error')`：用户要的就是「界面上永远只有那三句」。
   *    真出问题时靠 `main-*.log` 里的 `[WorkshopView]` 记录定位。
   */
  const runWriteAction = async (
    proposalId: string,
    action: (revisionHash: string) => Promise<{ success: boolean; error?: string; code?: string; engineNotReady?: boolean }>,
    /** 这个动作**写死**的提示文案。只有这三种：技能已进化！/ 技能未采纳！/ 技能已修改！ */
    successMessage: string,
    /** 成功后是否往前跳一条待处理（待处理页的「采纳 / 不采纳」要跳，看板里点的不用）。 */
    advance = false,
    /**
     * 提示的样式。设计稿（25）里「采纳 / 修改」是绿勾（success），
     * 「不采纳」是灰色信息图标（info）——不采纳不是失败，别用红色，也别用绿勾。
     */
    successType: 'success' | 'info' = 'success',
  ) => {
    if (busy) return;
    setBusy(true);
    // ①「点下去就弹」：先播报，再干活。
    notify(successMessage, successType);
    try {
      const detail = await ensureDetail(proposalId);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        logProposalFailure('write-action:missing-revision-hash', {
          error: `no revisionHash for ${proposalId}`,
        });
        return;
      }
      const response = await action(revisionHash);
      if (!response?.success) {
        // ② 失败不弹（见上面的定案）。但界面要追上引擎——失败也可能是状态真的变了
        // （例如 apply 撞上隔离），刷新后按钮就按新状态消失，而不是让用户反复点。
        logProposalFailure('write-action', response);
        await refreshAfterMutation(proposalId);
        return;
      }
      const next = await refreshAfterMutation(proposalId);
      if (advance) advanceToNextPending(next.filter((p) => p.status === 'pending'), proposalId);
    } finally {
      setBusy(false);
    }
  };

  /** 采纳：真正写盘并被引擎接管。 */
  const handleApply = (entry: SkillProposalManifestEntry, advance = false) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) => window.electron.skillWorkshop.apply({ proposalId: entry.id, expectedRevisionHash }),
      // 文案对齐设计稿（25）：「技能已进化！」是采纳后的提示，**带感叹号**。
      // 【2026-10-28 更新】「技能未采纳」按新设计稿（20.png）**也补上了感叹号** ——
      // 那张稿子上三行分别是「技能已修改！」「技能已进化！」「技能未采纳！」，
      // 三条都带。旧注释说「那条设计稿里不带」，是上一版稿子的事，已作废。
      // 图标：20.png 里前两条共用同一颗绿勾（`icon-NC_icon_tianjiawancheng`），
      // 第三颗是深灰感叹号 —— 那正是 `success` / `info` 两档各自现在用的图标，不用改。
      '技能已进化！',
      advance,
    );

  /** 看板列表里的「拒绝」。 */
  const handleReject = (entry: SkillProposalManifestEntry) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) =>
        window.electron.skillWorkshop.reject({ proposalId: entry.id, expectedRevisionHash, reason: '已拒绝' }),
      // 【2026-10-28】20.png 设计稿写的是「技能未采纳！」，**带感叹号**（旧版无）。
      // 图标 = `info` 档那颗深灰感叹号 `icon-NC_icon_tishiS`，与稿子一致，不用动。
      '技能未采纳！',
      false,
      // 「不采纳」在设计稿里是灰色信息图标，不是绿勾。
      'info',
    );

  /** 待处理页的「不采纳」。引擎侧同样是 reject，只是理由与提示文案不同。 */
  const handleSkip = (entry: SkillProposalManifestEntry, advance = false) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) =>
        window.electron.skillWorkshop.reject({ proposalId: entry.id, expectedRevisionHash, reason: '不适合我' }),
      // 文案与图标同 `handleReject`（2026-10-28：补感叹号，见那里的注释）。
      '技能未采纳！',
      advance,
      'info',
    );

  /**
   * 【2026-11-18 自进化 S4】回退上一版：磁盘恢复到活跃链版本 apply 之前的内容。
   *
   * 【2026-11-25 回退口径】（用户拍板）：
   * - 已进化过（恢复的是上一条提案的产出）⇒ 引擎带 `restoredVersion`（如 'v2'），
   *   弹「已经回退至 V2.0 版本」—— 版本号与看板卡片外显同口径同格式；
   * - 未被进化过 / 首次进化被回退 ⇒ 引擎带 `revoked: true`（撤销这次进化）：
   *   create 删技能 / update 恢复进化前内容，**提案状态落 rejected（不采纳）**
   *   —— 与「不采纳」按钮同一终态（toast 同口径）；
   * - 都没有（理论兜底）⇒ 沿用「已回退到上一版！」。
   * 版本标签格式化与 `ProposalDetail` 的 `proposedVersionLabel` 同款（v2→V2.0、
   * 已带点原样）—— 两处口径必须一致，改一处记得同步另一处。
   *
   * 提示策略沿用 `runWriteAction` 的两条硬规矩做一处**有依据的偏离**：
   * - 成功 → 直接报结果（点下去就弹那一套这里没有——回退是已应用态的
   *   低频操作，直接报结果比预弹更诚实）；
   * - skipped → **要弹**（info）。这不是引擎故障，是算法定下的安全闸（超 30 天
   *   月窗口 / 无快照 / 无链），用户点下去没有效果时必须知道为什么——与「失败
   *   一条都不弹」的规矩不冲突：那条针对引擎报错（自有 main-*.log 留痕），这条
   *   是产品语义的正常分支。reason 原文是英文机器串（如 "active version is older
   *   than the 30-day rollback window"），不透传，映射成用户话；未识别的归一到
   *   一句兜底（真因留日志）。
   *
   * 【2026-11-25c 产品口径】撤销/不采纳线已删除：最后一个版本（链空/无快照）
   * 回退维持原版行为——skipped 弹原灰提示（「该技能还没有可回退的历史版本」/
   * 「上一版本没有保存快照，无法回退」等），不弹确认框、不动提案状态。
   * ok 带 restoredVersion 时弹「已经回退至 V1.0 版本」，否则「已回退到上一版！」。
   */
  const executeRollback = async (entry: SkillProposalManifestEntry): Promise<void> => {
    // 强制重取：revisionHash 是乐观锁，确认窗开着期间提案可能被改过；
    // 缓存里的旧哈希会撞乐观锁报错。这里永远用最新详情。
    const detail = await loadDetail(entry.id, true);
    const revisionHash = detail?.revisionHash;
    if (!revisionHash) {
      logProposalFailure('rollback:missing-revision-hash', {
        error: `no revisionHash for ${entry.id}`,
      });
      return;
    }
    const response = await window.electron.skillWorkshop.rollback({
      proposalId: entry.id,
      expectedRevisionHash: revisionHash,
    });
    console.warn('[workshop:rollback] 引擎返回', {
      id: entry.id,
      success: response?.success,
      error: response?.error,
      code: response?.code,
      outcome: response?.data,
    });
    if (!response?.success) {
      logProposalFailure('rollback', response);
      return;
    }
    const outcome = response.data;
    if (outcome?.status === 'ok') {
      const successMessage = outcome.restoredVersion
        ? `已经回退至 ${rollbackVersionLabel(outcome.restoredVersion)} 版本`
        : '已回退到上一版！';
      console.warn('[workshop:rollback] 回退成功 ⇒ 弹成功提示', {
        id: entry.id,
        restoredVersion: outcome.restoredVersion ?? '(无：退回的是初始版本)',
        successMessage,
        确认窗是否还开着: rollbackConfirm !== null,
        当前toast: toast ?? '(空)',
      });
      notify(successMessage, 'success', 3000);
    } else {
      const reason = outcome?.reason ?? '';
      // 1125d：初始版本（链空 / 无快照）改弹设计稿提示框（插画 +「知道了」），
      // 其余 skipped 理由（30 天窗口 / 文件缺失）仍走 toast 灰提示。
      // 1127：补上「all versions already rolled back」—— 链上所有版本都被退过
      // （逐级退到最后一级再点）时引擎给的是这个原因，同样是「最后一版、退不了」，
      // 此前漏在这里、落到兜底 toast「当前版本无法回退」。
      const isLastVersion =
        reason.includes('no rollback chain') ||
        reason.includes('no content snapshot') ||
        reason.includes('all versions already rolled back');
      console.warn('[workshop:rollback] 结果分支', {
        id: entry.id,
        status: outcome?.status,
        reason,
        isLastVersion,
      });
      if (isLastVersion) {
        setRollbackNotice('该技能暂无可回退的版本');
        return;
      }
      const copy = reason.includes('30-day')
        ? '距上次应用已超过 30 天，无法回退'
        : reason.includes('missing')
          ? '技能文件不存在，无法回退'
          : '当前版本无法回退';
      notify(copy, 'info', 3000);
    }
    await refreshAfterMutation(entry.id);
  };

  /**
   * 版本号标签：v4 → V4.0（与 ProposalDetail 的 proposedVersionLabel 同款）。
   * 1127 回退确认框用；成功提示里同格式的那段表达式是同一口径。
   */
  const rollbackVersionLabel = (raw: string): string => {
    const bare = raw.replace(/^v/i, '');
    return `V${/^\d+$/.test(bare) ? `${bare}.0` : bare}`;
  };

  /**
   * 【2026-11-27 回退确认窗】判据**只来自引擎的回退链摘要**（detail.rollbackChain）。
   *
   * 两条规则（用户口径，别再改）：
   * 1) 链里有 previous（活跃版本不是第一条）⇒ 弹确认窗，文案的版本号取
   *    active.version / previous.version —— 都是引擎从提案记录里读出来的真实值，
   *    不做任何推算（v0.34 减一没有意义）；
   * 2) 没有 previous（已是最后一版）⇒ 不弹确认窗，直接交给引擎 ⇒ 插画提示
   *    「该技能暂无可回退的版本」。
   *
   * ⚠️ 为什么不能从界面清单推断：清单做过 dedupeProposals（每技能只留最新一条
   * 已采纳提案），旧版本不在清单里。1127 现场：docx 有 v3、v4，清单里只有 v4
   * ⇒ 前端误判「最后一版」⇒ 绕过确认窗直接调引擎 ⇒ 引擎按完整的链把 v4 真退了。
   * 界面清单 ≠ 回退链，两边数据源不同，不能互相推断。
   *
   * 拿不到链摘要（旧引擎 / 读取失败）：按「没有上一版」处理并留痕 —— 不弹确认窗、
   * 交给引擎判定。宁可少弹一次确认窗，也不能凭猜测把版本退掉。
   */
  const resolveRollbackChain = async (
    entry: SkillProposalManifestEntry,
  ): Promise<{
    detail: SkillProposalInspectResult | null;
    canRollback: boolean;
    targetVersion: string;
    targetIsInitial: boolean;
  }> => {
    // 强制重取、不走缓存：回退链是会变的状态（上一次回退、别的窗口的操作都会改它）。
    // 详情缓存里可能还是回退前的链摘要 —— 拿过期的链判断会弹错窗 / 退错版本。
    // refreshAfterMutation 回退后也只刷新被退那一条提案的详情，同技能其它提案
    // （如 v3）的缓存不会更新，所以这里不能信缓存。
    const detail = await loadDetail(entry.id, true);
    const chain = detail?.rollbackChain;
    console.warn('[workshop:rollback] 引擎回退链摘要', {
      id: entry.id,
      skillKey: entry.skillKey,
      有摘要: Boolean(chain),
      canRollback: chain?.canRollback ?? null,
      active: chain?.active ?? null,
      previous: chain?.previous ?? null,
      target: chain?.target ?? null,
      entries: chain?.entries ?? null,
    });
    if (!chain) {
      console.warn('[workshop:rollback] 拿不到链摘要（旧引擎 / 读取失败）⇒ 按「不能退」处理', {
        id: entry.id,
      });
      return { detail, canRollback: false, targetVersion: '', targetIsInitial: false };
    }
    // 1128（产品口径）：**只认引擎的 canRollback**，前端不再自己判断能不能退。
    // 回退只有两种表现：能退 ⇒ 弹确认窗；不能退 ⇒ 弹插画。不允许「直接回退」。
    return {
      detail,
      canRollback: chain.canRollback === true,
      targetVersion: chain.target?.version ?? '',
      targetIsInitial: chain.target?.isInitial === true,
    };
  };

  const handleRollback = (entry: SkillProposalManifestEntry) => {
    console.warn('[workshop:rollback] 点击「回退上一版」', {
      id: entry.id,
      skillKey: entry.skillKey,
      status: entry.status,
      busy,
    });
    if (busy) {
      console.warn('[workshop:rollback] 被忽略：busy=true（上一个动作还没结束）', { id: entry.id });
      return;
    }
    void (async () => {
      setBusy(true);
      try {
        // 1128（产品口径，只有这两种表现，别再改）：
        // 1) 引擎说能退（chain.canRollback）⇒ 弹确认窗；
        // 2) 引擎说不能退 ⇒ 直接弹插画「该技能暂无可回退的版本」。
        //    ⚠️ 这里**不调引擎的 rollback**：此前这一支是「调引擎、指望它 skipped」，
        //    但只要前后端判断有一点不一致（1128 现场：pdf 的 v1 链上只有一条、
        //    却带着快照），引擎就会真把版本退掉 —— 正是不允许出现的第三种表现。
        const { detail, canRollback, targetVersion, targetIsInitial } = await resolveRollbackChain(entry);
        if (!canRollback) {
          console.warn('[workshop:rollback] 分支：不能退 ⇒ 直接弹插画（不调引擎）', {
            id: entry.id,
            skillKey: entry.skillKey,
          });
          setRollbackNotice('该技能暂无可回退的版本');
          return;
        }
        // 引擎的 canRollback / target 说的是**链上活跃版本**能不能退、退到哪。
        // 用户点的必须就是活跃版本，文案和实际退的才对得上；点的是已被回退的
        // 旧提案时，引擎退的会是活跃版本而不是点的那条 ⇒ 按不能退处理，别退错。
        const activeProposalId = detail?.rollbackChain?.active?.proposalId ?? '';
        if (activeProposalId !== entry.id) {
          console.warn('[workshop:rollback] 分支：点的提案不是链上活跃版本 ⇒ 按不能退处理（不调引擎）', {
            点的提案: entry.id,
            链上活跃版本: activeProposalId || '(无)',
          });
          setRollbackNotice('该技能暂无可回退的版本');
          return;
        }
        // 当前版本 = 引擎链上活跃版本的版本号（引擎从提案记录里读出的真实值）；
        // 目标版本 = chain.target.version（真实值）；退回初始内容时 targetIsInitial。
        const currentVersion = detail?.rollbackChain?.active?.version ?? '';
        console.warn('[workshop:rollback] 分支：能退 ⇒ 弹确认窗', {
          id: entry.id,
          skillKey: entry.skillKey,
          当前版本: currentVersion,
          目标版本: targetVersion || '(初始版本)',
        });
        setRollbackConfirm({
          entry,
          targetVersion,
          targetIsInitial,
          currentVersion,
        });
      } finally {
        setBusy(false);
      }
    })();
  };

  /** 确认框「确定」：关弹窗并真正执行回退。 */
  const confirmRollback = () => {
    const pending = rollbackConfirm;
    setRollbackConfirm(null);
    console.warn('[workshop:rollback] 确认窗点了「确定」', pending ? {
      id: pending.entry.id,
      skillKey: pending.entry.skillKey,
      当前版本: pending.currentVersion,
      目标版本: pending.targetIsInitial ? '(初始版本)' : pending.targetVersion,
      busy,
    } : { 弹窗状态: '空（异常）' });
    if (!pending || busy) return;
    void (async () => {
      setBusy(true);
      try {
        await executeRollback(pending.entry);
      } finally {
        setBusy(false);
      }
    })();
  };

  /** 修改：提交修订请求，引擎起一个 agent run 生成新版本。 */
  const handleSubmitRevision = async (note: string) => {
    const target = adjustTarget;
    if (!target || submittingRevision) return;
    // 【2026-10-29】兜底：弹窗开着的这段时间里这条提案可能已经被另一次修订锁上
    // （比如用户从看板进来、弹窗没关、另一条路上又发起过一次）。界面已把「修改」灰掉，
    // 但弹窗的提交按钮在弹窗内部，那道闸拦不到这里 ⇒ 再挡一次，别排第二个 run。
    if (revisionRunsRef.current[target.id]) {
      notify('当前修改任务正在执行中，请等修改完成后再操作', 'info', 3000);
      return;
    }
    // 【2026-10-28 用户定案】「点下去就弹『技能已修改！』，失败不再弹第二条」
    // —— 与 `runWriteAction` 同一口径（那边注释写了完整理由）。所以这句必须放在
    // **任何 await 之前**：一旦等 `ensureDetail` / 建会话回来，就成了「有时弹有时不弹」。
    notify('技能已修改！', 'success');
    setSubmittingRevision(true);
    try {
      const detail = await ensureDetail(target.id);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        logProposalFailure('revision:missing-revision-hash', {
          error: `no revisionHash for ${target.id}`,
        });
        return;
      }
      const sessionId = await resolveRevisionSession(target.title);
      if (!sessionId) {
        // 这条以前会弹「无法创建用于执行修订的会话…」。按新定案失败不弹，只留痕；
        // 真出现时去 `main-*.log` 搜 `[WorkshopView]` + `revision:no-session`。
        logProposalFailure('revision:no-session', { error: 'resolveRevisionSession returned null' });
        return;
      }
      const response = await window.electron.skillWorkshop.requestRevision({
        coworkSessionId: sessionId,
        proposalId: target.id,
        expectedRevisionHash: revisionHash,
        instructions: note,
        // 幂等键按提案 + 时间生成，避免重复点击产生两次修订 run。
        idempotencyKey: `skill-workshop-revision:${target.id}:${Date.now()}`,
      });
      if (!response?.success) {
        logProposalFailure('revision', response);
        return;
      }
      // 【2026-10-29】登记这颗修订 run，把「修改 / 采纳 / 不采纳」锁到它跑完为止
      // （理由见 `revisionRuns` 的注释）。**必须在 ACK 成功之后登记**：失败的话引擎
      // 根本没起 run，锁上就没人会来解。
      // ACK 的 `status` 恒为 `"started"`，拿不到「排在第几位」，所以不区分。
      setRevisionRuns((prev) => ({ ...prev, [target.id]: { sessionId, startedAt: Date.now() } }));
      // 修订意见落本地缓存：引擎不存 instructions，下次打开弹窗要靠它回显。
      revisionNoteCache.set(target.id, note);
      setAdjustTarget(null);
      // 修订也是写操作（2026-10-25 补）：引擎起 run 产出新版本后，record 的
      // content/description 已变，detail 必须强刷，列表也照「写操作后校准」的
      // 既有口径走一次——之前只关弹窗弹 toast，看板和下次弹窗都停在旧快照上。
      void loadDetail(target.id, true);
      void loadList();
      // 【2026-10-28 修】上一版这里写着「若 resolveRevisionSession 新建了会话，它内部会
      // 自己切到 cowork」—— 那正是 bug：`App.tsx` 对工坊是条件渲染，
      // 一 `setMainView('cowork')` 本组件当场卸载，那个 toast 连渲染的机会都没有。
      // 用户原话：「我这块 message，弹出人家看不到」。现在 `handleResolveRevisionSession`
      // 只建会话、只 `setCurrentSession`，**不动 mainView**。
    } catch (error) {
      // 【2026-10-29 补】此前这一段只有 try/finally —— `resolveRevisionSession` 或
      // `requestRevision` 抛异常时会**静默穿过**：不弹提示（合口径）、不关弹窗、
      // 也不落一条日志，事后只在 DevTools 里看到一条 Uncaught。补 catch 只为留痕，
      // 用户可见行为不变（失败仍然一条 toast 都不弹）。
      logProposalFailure('revision:threw', { error: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmittingRevision(false);
    }
  };

  /**
   * 顶栏的自主进化开关。乐观更新 + 失败回滚，别让界面停在没生效的值上。
   * 只有「自动发现提案」一项可配——其余字段引擎不支持，见文件头的说明。
   *
   * ⚠️ **成功 toast 于 2026-10-23 删过一次、当天又加回来了**：
   * · 删：用户先说「自进化不要弹出这个 message，状态就这几个」，理由是开关本身就是状态显示；
   * · 加回：用户随后「**自进化开启关闭的消息弹窗加回来**」+ 一张截图（绿勾 + 文案）。
   *   **原话是「加回来」，所以文案与结构都按原版恢复**，没顺手改成别的样子。
   *   ⚠️ **截图里那句是「自主进化已开启!」，代码原版是「已开启自主进化」**（词序不同、带感叹号）
   *   —— 全仓（含历史）**从来没有过截图那句**，它多半来自别处的旧包或他手写示意。
   *   我按**原版**文案恢复；**要改成截图那版说一声，一行的事**。
   * · ⚠️ **播报位置跟原版不同：挪到了成功分支**。原版在乐观更新后**立刻**播报，
   *   于是失败时会**先弹绿勾再弹红字**（「已开启自主进化」紧跟「保存失败…」）。
   *   现在只有真存住了才播报，失败只剩下面那条 `explainFailure` ——
   *   **用户能看到的成功提示没变**，只是不再出现自相矛盾的两连弹。
   * · **失败那条必须留着**（`explainFailure`）：乐观更新已经先把 UI 拨过去了，
   *   不报错的话失败会静默回滚，用户看到开关自己弹回来却不知道为什么。
   */
  /**
   * 【2026-10-25 重做】自进化开关的提交策略——用户拍板的三条：
   *   ① UI **立即拨动**（乐观更新，不被 IPC 锁死）：setSettings 本地落盘后要
   *      syncOpenClawConfig → 引擎网关硬重启，一次 20~40s，之前 `disabled={savingSettings}`
   *      把这段等待伪装成「开关卡住打不动」。
   *   ② **1 秒防抖取终值**：快速连点只提交最后一次的值——每次提交都触发一次引擎重启，
   *      连点几下就是连环重启（真机日志实锤：两次开关各触发一次 HARD RESTART）。
   *   ③ 防抖窗口结束后，**终值与引擎已同步值相同就不发**（拨来拨去拨回原值 = 零请求）。
   * 失败不回滚 UI（本地设置是权威值，既有哲学见 IPC handler 注释），只报错 toast；
   * 成功也**不用 response.data 回填 UI**——40s 的往返期间用户可能又拨了，回填会把
   * 用户刚拨的新值拉回旧值，只更新 syncedRef 记账即可。
   *
   * 【2026-12-01 修】第 ③ 条「终值与已同步值相同就不发」原来只比一句
   * `next === autonomousSyncedRef.current`，没考虑**上一次同步还在飞**：
   * 「关」的 setSettings 没返回时用户点了「开」，已同步值仍是「开」⇒ 误判成「拨回原值」
   * ⇒ 跳过、不发扫描；随后「关」返回把已同步值写成「关」⇒ 终态「界面开、引擎关」。
   * （Windows 测试机 2026-12-01：`config.set acked elapsedMs=31146`，整个早上零条 historyScan。）
   * 现在提交/跳过/挂起的决定交给 `autonomousToggleCommitter`：有同步在飞时绝不拿旧值比，
   * 而是等它返回后重新决定。规则见 `autonomousToggle.ts`，顺序见 `autonomousToggleCommitter.ts`。
   *
   * 三条用户口径一条没变：① 乐观更新 ② 1 秒防抖取终值 ③ 拨回原值（在**没有同步在飞**时）零请求。
   */
  const toggleTrace = (step: string, extra?: Record<string, unknown>) => {
    try {
      window.electron?.log?.fromRenderer?.(
        'info',
        'WorkshopView',
        `toggle-trace step=${step} synced=${autonomousSyncedRef.current} loopBusy=${initialScanLoopRef.current} scanBusy=${scanInFlightRef.current}${
          extra ? ' ' + Object.entries(extra).map(([k, v]) => `${k}=${String(v)}`).join(' ') : ''
        }`,
      );
    } catch {
      // 日志通道缺失不该影响主流程
    }
  };
  // `runInitialScanWhenReady` 每次渲染都是新函数，内部（经 runHistoryScanOnce）会读 state
  // （`history`，用来算失败后兜底重试的方向 threeState）。而下面的 committer **只建一次**，
  // 直接把函数传进去会捕获首次渲染那一份 ⇒ 里面的 `history` 永远是初始值。
  // 所以用「最新引用」写法：每次渲染把最新函数放进 ref，committer 调用时再从 ref 取。
  const runInitialScanWhenReadyRef = useRef<() => Promise<void>>(async () => {});
  runInitialScanWhenReadyRef.current = runInitialScanWhenReady;
  // 用 ref 持有：committer 内部有「在飞 / 挂起」状态，不能随组件重渲染被重建。
  const toggleCommitterRef = useRef<ReturnType<typeof createAutonomousToggleCommitter> | null>(null);
  if (toggleCommitterRef.current === null) {
    toggleCommitterRef.current = createAutonomousToggleCommitter({
      setSettings: async (next) => {
        const response = await window.electron.skillWorkshop.setSettings({ autonomousEnabled: next });
        if (!response?.success) {
          toggleTrace('commit-failed', { next, err: response?.error ?? '(none)', code: response?.code ?? '(none)' });
          notify(explainFailure(response), 'error');
          return false;
        }
        return true;
      },
      getSynced: () => autonomousSyncedRef.current,
      setSynced: (next) => {
        autonomousSyncedRef.current = next;
      },
      // 刚打开：补一次「首次立即加载」（2026-10-26 用户定案「首次开启立马加载，后面按周期」）。
      // 在 setSettings **成功返回之后**才调（committer 保证）：那一刻这次配置同步已经走完，
      // 此刻发扫描才不会被重启掐死 —— 引擎内部的扫描 run 不算「活跃任务」，重启不会为它
      // 让路（详见 runInitialScanWhenReady 的注释）。
      // 【2026-10-26 方向定案】固定 `'newer'` —— 用户要的是「点开启就扫到我刚才那段对话」，
      // 理由见 runInitialScanWhenReady 里那段注释。【2026-11-01 起】这是客户端**唯一**的
      // 扫描发起点（switch-on effect 已删），删掉这枪拨开开关就没人扫了。
      scheduleScan: () => {
        toggleTrace('commit-ok-scheduling-scan');
        void runInitialScanWhenReadyRef.current();
      },
      trace: toggleTrace,
    });
  }
  const commitAutonomous = async (next: boolean) => {
    try {
      // 渲染期已惰性建好；这里再兜一次 null，是为了不让类型收窄跨闭包（而不是用 `!` 把检查关掉）。
      const committer = toggleCommitterRef.current;
      if (!committer) {
        throw new Error('autonomous toggle committer is not initialized');
      }
      await committer.commit(next);
      // 成功不再弹：提示已经在点击那一刻弹过了（见 handleToggleAutonomous）。
      // 失败的 toast 在 committer 的 setSettings 里已经弹过（乐观提示 + 失败报错并存，
      // 好过静默失败）。
    } catch (error) {
      // committer 自身不抛；走到这里只可能是 deps 之外的异常（例如 IPC 通道整个断掉）。
      console.warn('[workshop:toggle] commit threw:', error);
      toggleTrace('commit-threw', { next, err: error instanceof Error ? error.message : String(error) });
      notify('保存失败，稍后配置同步会再尝试', 'error');
    }
  };

  /**
   * 【2026-11-30 用户口径】「一键拷贝扫描日志」。
   * 原话：「这块调试费劲，我想这块能加一个一键拷贝的功能，拿到这块的扫描日志」。
   *
   * 做什么：让主进程把「与自进化扫描有关」的日志行筛成一段纯文本（只读，见
   * `libs/workshopScanLogExport.ts`），写进剪贴板。用户直接粘到聊天窗口就能发。
   *
   * 动机：当天排查「技能过杆却扫不出提案」，测试同事打了 5 次日志压缩包
   * （每份 280~330KB）才补齐证据链，真正用得上的只有每份里的几十行。
   * 当天实测：2.3MB 原始日志 → 17KB / 89 行，关键行（扫描耗时、判定落库、开关变更）全在。
   *
   * 提示走 `info` 档 —— 这不是提案动作的结果，不受 10-28「三个动作只有三句死文案」约束。
   *
   * 【2026-12-01 修】写剪贴板改走 `copyTextToClipboardDetailed`（services/clipboard.ts，
   * 主进程剪贴板 → navigator.clipboard → execCommand 三级兜底）。第一版直接用了
   * `navigator.clipboard.writeText`：它在窗口失焦 / 渲染进程无权限时会抛，一抛就报
   * 「拷贝失败，请稍后重试」且**把原因吞了** —— 测试机现场就是这样，只剩一句没有线索的
   * 提示。项目里早就有带原因的三级兜底，当时没去搜，自己写了最不稳的那个。
   *
   * 现在失败时：原因进提示（一句能看懂的）+ 落主进程日志（`[WorkshopView] copy-failed`）。
   */
  const [copyingScanLog, setCopyingScanLog] = useState(false);
  const handleCopyScanLog = async () => {
    if (copyingScanLog) return;
    setCopyingScanLog(true);
    try {
      const response = await window.electron.log.exportWorkshopScanText();
      if (!response?.success || !response.text) {
        notify(response?.error ? `拷贝失败：${response.error}` : '拷贝失败，请稍后重试', 'error', 3000);
        return;
      }
      const totalLines = response.hits.reduce((sum, hit) => sum + hit.lines, 0);
      const outcome = await copyTextToClipboardDetailed(response.text);
      if (!outcome.ok) {
        // 三级都失败。原因留给下次排查：渲染层 console 不进 main-*.log，必须走 fromRenderer。
        console.warn('[workshop:scanLog] copy failed:', outcome.detail);
        try {
          window.electron?.log?.fromRenderer?.(
            'warn',
            'WorkshopView',
            `copy-failed bytes=${response.text.length} lines=${totalLines} detail=${outcome.detail}`,
          );
        } catch {
          // 日志通道缺失不该影响主流程
        }
        notify('拷贝失败：剪贴板不可用，请重试或手动导出日志', 'error', 4000);
        return;
      }
      notify(
        totalLines > 0
          ? `扫描日志已拷贝（${totalLines} 行），可直接粘贴发送`
          : '已拷贝：最近没有扫描相关的记录',
        'success',
        3000,
      );
    } catch (error) {
      // IPC 抛错（通道不存在 / 主进程异常）。别静默 —— 留痕后给一句能照做的话。
      const detail = error instanceof Error ? error.message : String(error);
      console.warn('[workshop:scanLog] copy threw:', error);
      try {
        window.electron?.log?.fromRenderer?.('warn', 'WorkshopView', `copy-threw detail=${detail}`);
      } catch {
        // 同上
      }
      notify('拷贝失败，请稍后重试', 'error', 3000);
    } finally {
      setCopyingScanLog(false);
    }
  };

  /**
   * 选「进化周期」。跟开关走同一条提交路径（setSettings → 配置同步 → 引擎侧重新 converge
   * 那个 skill-history-scan 的 cron job），差别只是**不走防抖** —— 下拉是一次点击选定，
   * 没有连点。
   * 失败不回滚 UI：本地配置是权威值，下次任意一次同步都会把它再带过去（与开关同一理由）。
   */
  const handleSelectPeriod = async (days: number) => {
    // 【2026-11-07】判据改成容差比较，与下拉里那处选中判据同一口径（原来这里是 `===`）。
    // 浮点值来自「库里字符串 → Number()」这条路径，`1 / 1440 * 1440` 这类换算在
    // IEEE754 下不是整数；用 `===` 会出现「勾显示在 1 天、点的也是 1 天、却仍然发了一次
    // 多余的 setSettings（跟着一次配置同步）」。
    if (!settings || Math.abs(settings.scanIntervalDays - days) < 1e-9) return;
    setSettings({ ...settings, scanIntervalDays: days });
    try {
      const response = await window.electron.skillWorkshop.setSettings({ scanIntervalDays: days });
      if (!response?.success) notify(explainFailure(response), 'error');
    } catch (error) {
      console.warn('[workshop:period] commit threw:', error);
      notify('保存失败，稍后配置同步会再尝试', 'error');
    }
  };

  const handleToggleAutonomous = () => {
    if (!settings) return;
    // UI 立刻拨动（防抖窗口内连点 = 视觉上自由切换），真正提交的永远是最后一次的值。
    const next = !settings.autonomousEnabled;
    setSettings({ ...settings, autonomousEnabled: next });
    // 【2026-10-25 用户要求】每次掰**立即**弹提示——不等提交完成、也不是「值变了才弹」。
    // 提交要 20~40s（引擎重启），等成功再弹就成了「过半天才响一次」。
    notify(next ? '已开启自主进化' : '已关闭自主进化', 'success');
    if (toggleDebounceRef.current !== null) window.clearTimeout(toggleDebounceRef.current);
    toggleDebounceRef.current = window.setTimeout(() => {
      toggleDebounceRef.current = null;
      void commitAutonomous(next);
    }, 1000);
  };

  // 组件卸载时清掉还没到点的防抖（工坊切走即卸载，别在背后发提交）。
  useEffect(() => () => {
    if (toggleDebounceRef.current !== null) window.clearTimeout(toggleDebounceRef.current);
  }, []);

  // 键盘切换提案。输入框聚焦时不抢左右键，否则在搜索框里没法移动光标。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeTab !== 'pending' || adjustTarget) return;
      const tag = (document.activeElement?.tagName ?? '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // Home/End 只在光标落在缩略卡上时接管，否则会跟内容区的滚动打架。
      const onThumb = (document.activeElement as HTMLElement | null)?.dataset?.workshopThumb === 'true';
      if (e.key === 'Home' && onThumb) {
        e.preventDefault();
        setBoardIndex(0);
        return;
      }
      if (e.key === 'End' && onThumb) {
        e.preventDefault();
        setBoardIndex(Math.max(0, pendingProposals.length - 1));
        return;
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      setBoardIndex((prev) => {
        const next = e.key === 'ArrowRight' ? prev + 1 : prev - 1;
        return next < 0 || next >= pendingProposals.length ? prev : next;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, adjustTarget, pendingProposals.length]);

  const activeDetail = activeProposalId ? details[activeProposalId] ?? null : null;
  const safeBoardIndex =
    pendingProposals.length === 0 ? 0 : Math.min(Math.max(boardIndex, 0), pendingProposals.length - 1);
  const autonomousOn = settings?.autonomousEnabled ?? false;
  /**
   * 顶栏「扫描中 / 尚未扫描」角标的**进行中**判据（2026-10-28）。
   *
   * 必须与 `autonomousOn` 取与：`hasScanned` / `hasMore` 都是引擎侧**累计量**，不是「此刻在不在扫」。
   * `hasScanned` 扫过一次就永久 true，`hasMore` 只要还有更旧的会话没审完也永久 true（分批扫描下
   * 实际恒真）⇒ 单看它们的话，关掉自主进化之后角标照样亮着「扫描中」（用户截图打回的那个 bug）。
   * 开关才是「扫不扫」的权威：关 = 引擎 `mode:off` + `historyScanIntervalDays:0`，连 cron 都不排。
   * 关态下这颗角标**不消失，退回「尚未扫描」的灰态**（2026-10-28 用户口径：「只改这块的状态」）。
   */
  const scanBadgeActive = autonomousOn && (scanning || Boolean(history?.hasScanned));
  // 调整弹窗的第二段。evidence 在 inspect 里，manifest 上只有 description——
  // 详情还没加载完时就是空串，不要从别处拼一段假的顶上。
  const adjustRecord = adjustTarget ? details[adjustTarget.id]?.record : undefined;
  const adjustEvidence = adjustRecord?.evidence?.trim() || adjustRecord?.goal?.trim() || '';
  // 弹窗描述与 evidence 同口径（2026-10-25）：优先用 inspect 出来的 record——manifest
  // 是列表快照，修订产出新版本后它不会自己变，之前弹窗一直显示 v1 旧描述就是这个洞。
  const adjustDescription = adjustRecord?.description?.trim() || adjustTarget?.description || '';

  return (
    <>
      {/* 主视图铺满内容区，不再是浮层：没有遮罩、没有固定宽高，左侧边栏始终可见。
          设计稿 23（有数据）与 26（未开启引导）都是这个形态。
          ⚠️ **本层的 `px-6` 当天撤掉、又加了回来、最后改成「按 tab 分」**（2026-10-23，三条消息）：
          · 先「`flex h-full min-h-0 flex-col overflow-hidden px-6`，这块的 padding」⇒ 我删了；
          · 紧接着「这块左右padding改回来」⇒ **加回 `px-6`**（原样恢复，数值没变）；
          · 再「**切换到看板界面的时候**……隐藏左右padding」⇒ **看板 tab 下不挂 `px-6`**。
          ⇒ 最终 `px-6` 跟氛围光**同一支条件**：`看板 ? '' : 'px-6 + 渐变'`。
          **看板是左右分栏的实底工作区**（跟那段渐变不挂是同一个理由），
          左右留白交给**左栏自己的 `px-5`**（这也是他给左栏那 20px 的用处）。
          · ⚠️ **纵向没跟着分**：同一批删掉的 `pt-4`（内容容器那处）他**没提**，保持删除状态
            —— 看板那屏的上边留白靠左栏自己的 `py-4` 顶。
          · ⚠️ **「待处理」屏下的左边界仍是两层叠加的 44px**（本层 24 + 左栏 20）；
            看板屏下则是**单层 20px**。**两屏口径不同是刻意的，别去「统一」它们。**
          · 连带：`ProposalBoard` 缩略条那对 `-mx-6 px-6` 的理由**依旧成立** ——
            它只出现在「待处理」屏（`看板` 分支下根本不渲染），而那屏本层带着 `px-6`。 */}
      {/* 主色氛围光（根容器这一层）—— 中部那段：蓝色 30% → 白色 0%。
          2026-10-23 用户连着给了**六句**，拼起来才定住这两段光的形态：
          ①「这块咱之前不是说了么？**背景色去掉**」→ 删的是 `bg-background`（纯色底），
            **渐变保留**；
          ② 指着卡片列那层（只有渐变、没有 `bg-background`）又说「这块背景色去掉」
            → 我判成「那段 20% 渐变是多余的」**给删了 —— 判错了**；
          ③「**按照设计这块定位的，这里是一个径向渐变 蓝色30% 到白色0%**」
            → 该句说的是**它当时正指着的那一处**（本层），不是「全设计只有一段」；
          ④ 用户补了 **Figma 截图**（红箭头指内容区底部中间，色标 `294AFB 20% → 0%`）
            → 卡片列那段**加回来**；
          ⑤⑥ 是本层圆心位置的两次调整（见下方）。
          ⚠️ **「背景色」在两层上指的不是同一个东西**（本层 = `bg-background`；
            卡片列那层 = 我当时**误判**成多余的渐变）。**别拿一句去套另一句**，
            也别把 ③ 的「**一个**」当成全局量词 —— 我这两步都套错过，
            结果是**两段渐变被我删了两轮**（第一轮两段全删、第二轮删卡片列那段），
            每次都要用户再补一句/一张图才回滚。**涉及删东西时，话没说全就先不删。**
          · **设计里一共两段**：本层 `40% 43% at 50% 53%`（30%）+
            卡片列那层 `47% 25% at 50% 110%`（20%，贴底、界面底部中间）。
            **两段都要有** —— 我一度把卡片列那段删了，用户随后用 Figma 截图把它要了回来。
          · 几何基数取 `40% 43% at 50% 53%`（用户先前给的 CSS 导出第二段），
            但 **2026-10-23 用户看真机截图后要求整体平移**：
            「**中间这部分背景，我感觉应该整体向下，整体向左 60px**」
            ⇒ `at calc(50% - 60px) calc(53% + 60px)`，圆心**左 60px、下 60px**。
            · 用 `calc()` 而不是换算成百分比：**他要的是固定像素位移**，
              而百分比是宽度的函数 —— 换算成 `≈45.2%` 之类，窗口一宽就又不准了。
            · **向下那一份是我按同量补的**（他只对「向左」给了 60px，
              另半句「**或者减少这么多**」读着像「这个量可以小一点」）。
              **两个方向都是 60px，他要减就说个数**；只减一个方向也行
              （`calc(50% - 60px) calc(53% + 20px)` 这种）。
            · ⚠️ Tailwind 的 arbitrary value 里**空格必须写成 `_`**，且
              `calc()` 内运算符**两侧的空格不能省**（CSS 语法要求）⇒ 落成
              `at_calc(50%_-_60px)_calc(53%_+_60px)`；探针验过生成的 CSS 是
              `at calc(50% - 60px) calc(53% + 60px)`。
          · 收尾按用户原话写 `#ffffff00`（白色 0 alpha），不写 `transparent`：
            两者按预乘 alpha 插值其实等价，但用户点名了「白色」，
            写同色透明也跟本文件另一处渐隐（`to-[#ffffff00]`）的口径一致。
          · 起点走 `color-mix(in_srgb,var(--lobster-primary)_30%,transparent)`
            而不是写死 `#294afb4d`：`--lobster-primary` 浅色下就是 `#294afb`，
            渲染结果一样，但换主题时这层雾会跟着主色走。
          · `bg-background` **已删**（①）：它整块不透明、会把外层盖住，而且与渐变叠着没有意义。
          ⚠️ **`看板` tab 下整层渐变都不挂**（2026-10-23 用户：「切换到看板 tab 的时候，
            这块底下咱刚才加的两个背景渐变去掉」）—— 看板是左右分栏的实底工作区，
            要干净的白底；氛围光是 `待处理` 那屏（hero 卡 + 大卡列）的装饰。
            **两段要一起去掉**（本层这段 + 卡片列那层那段），别只关一处、留下半张脸。
          ⚠️ **后来 `px-6` 也并进了同一支条件**（用户：「切换到看板界面的时候……
            隐藏左右 padding」）⇒ 看板那屏本层**什么都不加**（没 padding、没渐变），
            左右留白交给左栏自己的 `px-5`。
            · 这两条并成一支**不是为了省代码**，是因为理由相同：看板是自成一体的分栏工作区，
              外层那些「整屏铺开」的装饰都该让位。
            · ⚠️ **顶栏（标题 / 分段控件 / 开关）跟着一起贴到窗口左右边缘** —— 他知道，
              看板那屏的左边线本来就由左栏的 `px-5` 定，顶栏不再跟内容对齐。
          ⚠️ **2026-10-26 本层的氛围光删掉后没有恢复**（当天先删，随后按设计稿重做的只有**内容区那一层**）。
            删的是 `bg-[radial-gradient(40%_43%_at_calc(50%_-_60px)_calc(53%_+_60px),color-mix(in_srgb,var(--lobster-primary)_30%,transparent)_0%,#ffffff00_100%)]`
            （主色 30% 那段），`px-6` 保留 ⇒ 这支条件现在只剩「看板不给 padding」一件事。
            · **依据**：用户后来在 Figma 里选中设计稿的那一层，标注里这块背景只有**一个盒子的一处**
              `radial-gradient(...) + #FFFFFF`（见内容区那层的注释）。设计里**没有**根容器这一层
              ⇒ 它是多余的，别再"顺手加回来"。
            · 上面「两段要一起去掉」说的是 2026-10-23「切到看板时才关」那一轮，跟这次不是一回事。 */}
      {/* ⚠️ **本屏只认「经典浅色 / 经典深色」，其余主题与 AI 换肤一律按浅色**。
            用户两句口径合起来才是完整的：① 2026-10-28「这块不做环境变量的主题切换了，固定使用
            原本默认的样式设置」；② 同日「这块现在写死的是浅色模式，还需要适配深色模式，**只有这两种**，
            其他的 ai 换肤、或者其他的主题都不适配，如果是其他主题默认按照浅色来」。
            · 做法：根节点挂 `workshop-fixed-classic-light`（`index.css` 里把整组 `--lobster-*`
              重绑成 `classic-light` 那套值，并另有一支 `html[data-theme="classic-dark"]` 整组盖成深色）
              ⇒ 里面的 `bg-surface` / `text-foreground` / `text-secondary` 一个字不用改，
              15 套主题里的其余 13 套、以及任何皮肤都影响不到它。
              **判据全在 CSS**（`html[data-theme="classic-dark"]`），组件里不读任何主题 state
              —— 别在这儿加 `useSelector(config.theme)`：`'system'` 会随 OS 变，不是「用户选了经典深色」。
            · ⚠️ **原来的 `data-skin-management-page="true"` 已摘掉**（2026-10-26 挂的那个皮肤接管挂点）：
              `skinPresentation.css` 里那批规则特异性比本类高，留着就会被皮肤改写回深色。
              别再挂回来 —— 挂着就是「跟着皮肤走」。
            · ⚠️ **「调整SKILL」弹窗不在本子树里**（它走公共 `Modal` → `createPortal(..., document.body)`），
              所以 `AdjustProposalDialog` 自己挂了 `workshop-adjust-dialog`，`index.css` 里浅色/深色
              两组规则都是 `:is(.workshop-fixed-classic-light, .workshop-adjust-dialog)` 并排列出。
              新增工坊弹窗时**要么用同一个挂点，要么在两个 CSS 组里都加上自己的类**。
            · ⚠️ 同时也**别把 `classic-light` 的变量写回组件里**：色值只留在 `index.css` 那一处，
              组件继续只用语义类名（`bg-surface` 等），将来要换口径只改那一格。
            · ⚠️ **整屏底色由本类自己给**（`index.css` 里那条 `background-color: #fff !important`，
              深色那支盖成 `#0F1117`），别在这儿加 `bg-background` / `bg-surface`：摘掉皮肤挂点后
              这层一点底都没有，会直接露出皮肤的花海底图（2026-10-28 用户已撞到：
              「切皮肤导致后面变成透明的了」）。写回来就成了两处值打架，将来又不知道哪处在生效。
            · ⚠️ **`relative` 是必须的、且不要换成 `z-*`**（2026-10-28 第二次撞到，DevTools 实拍坐实）：
              皮肤那边在 `data-skin-management-frame` 里塞了一层
              `<div data-skin-backdrop="management" class="absolute inset-0 z-0">`（花海图 + 压暗 overlay），
              它是**定位元素**（层叠第 6 步），而本 div 原来是 **static**（第 3 步）
              ⇒ 本层就算 `background-color` 算出来是 `rgb(248,249,251)`，照样被花海盖住，
              在 DevTools 里看 Computed 一切正常、画面上却是透的。
              `position: relative` + `z-index: auto` **不建立层叠上下文**，但会把本层拉进第 6 步，
              又因为它在 DOM 里排在 backdrop **之后** ⇒ 按顺序画在上面，正好盖住。
              **别改成 `z-[1]` / `z-10`**：那会建立层叠上下文，里面那个 `fixed inset-0 z-10`
              的「点外面关下拉」遮罩会被关进本层的层叠上下文里，行为和现在不一样。 */}
      <div
        onScrollCapture={handleScrollCapture}
        data-workshop-tab={activeTab}
        className={`workshop-fixed-classic-light relative flex h-full min-h-0 flex-col overflow-hidden ${
          activeTab === 'board' ? '' : 'px-6'
        }`}
      >
        {/* 顶栏：左标题 / 中分段切换 / 右状态与开关。左右都用 flex-1 才能让 tab 落在正中。 */}
        {/* ⚠️ **顶栏自己的 `px-6` 已去掉**（2026-10-23 按看板设计稿）：它跟根容器的 `px-6`
            会叠成 48px，而设计稿里「进化工坊」标题、状态 tab 胶囊、内容块**共用同一条左边的留白线**。
            整条链路的左右留白**由根容器的 `px-6` 统一给 —— 但只在非看板 tab 下**
            （`px-6` 被撤过、加回来、最后跟渐变并成按 tab 分的一支，见上）。
            · ⚠️ **所以看板那屏顶栏是贴窗口左右边缘的**（本层没 padding 了），
              而内容区左边界由左栏的 `px-5` 给 ⇒ **顶栏与内容不对齐，是刻意的**。
            · `待处理` 那屏的顶栏则与内容对齐（都吃本层的 `px-6`）。
            · `ProposalList` 早先去掉的 `px-8` 不用加回来（就是为消除叠加去的）；
              `ProposalBoard` 缩略条的 `-mx-6 px-6` 照旧抵消本层的 24px，
              **它只在 `待处理` 那屏渲染，那屏本层有 `px-6` ⇒ 理由依旧成立**。 */}
        {/* 顶栏 pb-3(12px)：下面那个内容容器距上面 12px。
            ⚠️ **看板 tab 下这里自己补 `px-6`（24px）**（2026-10-23 用户：「tab 是看板界面的时候：
            `flex shrink-0 items-center gap-3 pb-3 pt-4`……左右 padding 24px」）——
            因为根容器那 `px-6` 在看板下**不挂**，顶栏会一直贴到窗口边；这一条把它补回来。
            · **待处理那屏不加**（根容器已经给了 24px，加了会叠成 48px）。
            · ⚠️ **跟左栏内容对齐**：左栏自己的 padding 当天从 `px-5`(20) 改成了 `px-6`(24)
              ⇒ **两边都是 24px**，「进化工坊」标题与下面左栏第一张卡片对得齐
              （曾差 4px，已消解 —— **别再单独动其中一处**）。 */}
        <header
          // ⚠️ **2026-10-26 顶栏发浅的事，试过挂 `data-skin-management-toolbar="true"`，当天回退**。
          //   那条规则（KitsManager / McpManager / SkillsManager / LibraryView 共用）给的是
          //   `--lobster-skin-canvas` 18% 渐变 + `backdrop-filter: blur(14px) saturate(0.82)`。
          //   那 4 个管理页背后是**纯色底**，糊了看不出来；工坊这屏背后铺着**整幅花海图**，
          //   一 blur 就把花糊成一坨灰（用户原话：「怎么冒出一个灰色的透明」）。
          //   ⇒ **工坊顶栏不要用那套模糊口径，别再挂这个属性。**
          //   顶栏发浅的根因：本行 className 里**一个 `bg-*` 都没有**，皮肤态下直接透出背后的
          //   花海，而它那块背后正好是花海最亮的花盘（采样：顶栏 `#5d4833`/`#685442` vs
          //   内容区背后 `#3a2813`/`#2e2011`）。要治得给它一个**不模糊**的底（`bg-*` 走 token），
          //   不是靠 backdrop-filter。
          //   ⇒ **定案（2026-10-26 用户）：「这块能改成透明么？完全透明，如果是非浅色模式」**
          //     —— 顶栏**不加任何底**：本行本来就没有 `bg-*`，非浅色模式下也维持这样，
          //     让背后的花海原原本本透出来。
          //     （同日先试过管理页那套 `blur` 口径 → 糊成灰被否；又试过半透明面板 → 也被否。
          //      两次都别再走：**顶栏保持无底**。真要压背后的花盘，只能从花海底图那边想办法。）
          //     ⚠️ 浅色模式下顶栏本来就是透明的，这条口径对它没有影响。
          //   ⚠️ **2026-10-28 起上面整段变成历史注记**：工坊固定经典浅色后，背后不再有花海，
          //     「透出花盘发浅」的现场没了；结论不变 —— 顶栏依旧**不加底、不挂 `blur` 那套**。
          //     别因为"现在背景是干净的"就顺手补个 `bg-*`：设计稿里顶栏与内容区同底，补了反而多一道色差。
          // ⚠️ **`draggable` 必须挂（2026-11-07 用户真机反馈「此区域无法拖动客户端」）**：
          //   主窗口在 Mac 上是 `titleBarStyle: 'hidden'`（main.ts:18258）—— 没有系统标题栏，
          //   窗口拖动区**全靠各主视图自己的 header 提供**（`CoworkView.homeHeader` /
          //   `ScheduledTasksView` / `LibraryView` / `AgentsView` / `SkillsView` 都是 `draggable`）。
          //   工坊这一屏此前**一个拖拽区都没有**：侧边栏收起后 `Sidebar` 的
          //   `.sidebar-header-drag` 也跟着宽度归 0 ⇒ 整窗无处可拖（Windows 还有常驻的
          //   `WindowsAppTitleBar` 兜底，Mac 没有，所以只有 Mac/收起态暴露）。
          //   ⚠️ **2026-11-07 当晚改口径：顶栏本层不再挂 `draggable`**。
          //   第一版是「整条 header 挂 `draggable`，内部控件各自挖 `non-draggable` 洞」
          //   （与 `CoworkView.homeHeader` 同一写法）。Mac 真机反馈**洞里没兜住**：
          //   收起态那两颗「展开侧边栏 / 新建任务」点击依然被吞成拖窗口，而 Windows 正常
          //   （Windows 的那两颗在 `WindowsAppTitleBar` 里，压根不在这条 drag 带内）。
          //   ⇒ 改成**不依赖挖洞**：header 自己静默，只在左右两段空白里各放一条
          //   **独立**的 `draggable` 块（见下面两处 `aria-hidden` 的 div），
          //   控件从头到尾不在任何 drag 区域内 ⇒ 不需要 `non-draggable` 也能点。
          //   拖拽能力不丢：左右那两块仍占满剩余宽度，整条顶栏照旧能拖着窗口走。
          //   ⚠️ 别顺手把 `draggable` 挂回本层 —— 那是这次坏掉的形态本身
          //   （同类事故见 memory `top-banner-needs-non-draggable`）。
          className={`workshop-header flex h-16 shrink-0 items-center gap-3 ${activeTab === 'board' ? 'px-6' : ''}`}
        >
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {/* 侧边栏收起态的「展开 + 新建任务」按钮组（2026-10-29 补）。
                ⚠️ 别删：侧边栏收起后宽度归 0，`Sidebar` 里那个 `onToggleCollapse` 按钮
                跟着一起没了，而工坊此前**没有任何替代入口** ⇒ Mac 上收起来就再也展不回去。
                写法与 `CoworkView` 的 `homeHeader` / `AgentsView` 的 `data-employee-toolbar`
                完全一致：只在「收起 且 非 Windows」时出现，`pl-[68px]` 躲 Mac 红绿灯。
                Windows 由常驻的 `WindowsAppTitleBar` 负责，别在这儿补第二份。
                **放在这个 flex-1 容器内部**（不是在它前面另起一个兄弟）：外面是
                「左 flex-1 / tab / 右 flex-1」的三段式，多一个定宽兄弟会把中间的 tab
                顶偏、不再居中。 */}
            {isSidebarCollapsed && !isWindows && (
              // `non-draggable` 现在**只是双保险**：顶栏本层已不再挂 `draggable`（见上），
              // 这组按钮本来就不在任何 drag 区域内。留着是因为它正是「收起后唯一能展开
              // 侧边栏」的入口 —— 万一将来有人往祖先上补 drag，这一层能兜住。
              <div className="non-draggable flex shrink-0 items-center gap-1 pl-[68px]">
                <button
                  type="button"
                  onClick={onToggleSidebar}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
                  aria-label="展开侧边栏"
                >
                  <SidebarToggleIcon className="h-4 w-4" isCollapsed={true} />
                </button>
                <button
                  type="button"
                  onClick={onNewChat}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary transition-colors hover:bg-surface-raised"
                  aria-label="新建任务"
                >
                  <SidebarMenuIcon name={SidebarMenuIconName.NewTask} className="h-4 w-4" />
                </button>
                {updateBadge}
              </div>
            )}
            <h1 className="min-w-0 truncate text-[16px] font-medium leading-[22px] text-foreground">进化工坊</h1>
            {/* 左侧拖拽块（2026-11-07 第二版）：整条顶栏不再挂 `draggable` 之后，
                窗口拖动能力改由**这一条和右侧那条独立的 div** 提供 —— 它们只铺空白，
                绝不覆盖任何控件，所以不存在「drag 带吞点击」这回事。
                `self-stretch` 让它吃满顶栏高度（顶栏是 `items-center`，默认只吃到内容高）。 */}
            <div className="draggable min-w-0 flex-1 self-stretch" aria-hidden="true" />
          </div>

          {/* 分段控件按设计给的规格：外层 h40 / 圆角 99 / padding 4 / gap 4，
              按钮 h32 / 圆角 99 / padding 0 18 0 16 / gap 4。宽度**不写死**，由左右 padding 撑开。
              底色：#F3F4F6 落不到任何 token 的精确值上，取最近的 surface-raised(#F0F1F4)；
              选中白正好是 surface(#FFFFFF)，精确命中。 */}
          {/* `non-draggable` 同样降级为双保险（顶栏本层已不挂 `draggable`，见上）。
              留着是为了将来有人在祖先补 drag 时，tab 还能点。 */}
          <div className="non-draggable flex h-10 shrink-0 items-center gap-1 rounded-full border border-[#DEDEDE] bg-surface-raised p-1">
            {WORKSHOP_TABS.map(({ key, label, iconClass }) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                aria-pressed={activeTab === key}
                className={`flex h-8 items-center gap-1 rounded-full pl-4 pr-[18px] text-[14px] font-medium transition-colors ${
                  activeTab === key ? 'bg-surface text-foreground' : 'text-[#585858] hover:text-foreground'
                }`}
              >
                <i
                  className={`iconfont ${iconClass} text-[16px] leading-none`}
                  aria-hidden="true"
                />
                {label}
              </button>
            ))}
          </div>

          <div className="workshop-header-controls flex min-w-0 flex-1 items-center justify-end gap-3">
            {/* 右侧拖拽块（2026-11-07 第二版）：与左侧那条同理，只是这一段是 `justify-end`，
                空白在控件左边 ⇒ 本块排在最前、`flex-1` 把剩下的宽度全吃掉。 */}
            <div className="draggable min-w-0 flex-1 self-stretch" aria-hidden="true" />
            {/* 扫描状态角标：只有两种状态要说话 —— 尚未扫描、扫描中。
                都扫完了（开态下）就整个不渲染。
                ⚠️ **开关关着时这块也要在，只是退回灰态「尚未扫描」**（2026-10-28 用户口径：
                「开关的时候，**只改这块的状态**」）。即拨开关时这里的文案与配色跟着切，
                **整块不消失** —— 别再用 `autonomousOn` 把它整块摘掉（那是上一版的错解法）。
                为什么必须读开关：`hasScanned` / `hasMore` 都是引擎侧**累计量**，不是「此刻在不在扫」。
                `hasScanned` 扫过一次就永久 true，`hasMore` 只要还有更旧的会话没审完也永久 true
                ⇒ 单看它们，关掉自主进化之后角标照样亮着蓝色的「扫描中」（用户截图打回的那个 bug）。
                判据统一收在 `scanBadgeActive`（见组件上方那段注释）。
                外层条件：关态恒渲染；开态沿用原设计「扫完全部就不显示」。 */}
            {(
              <span
                aria-label={i18nService.t(!autonomousOn ? 'workshopDisabled' : scanBadgeActive ? 'workshopScanning' : 'workshopPending')}
                className={`workshop-scan-status flex shrink-0 items-center gap-1.5 text-[12px] font-normal leading-[20px] ${
                  scanBadgeActive ? 'text-primary' : 'text-[#868686]'
                }`}
              >
                {/* 这颗点**两种状态各一套色**（设计稿 2026-10-23 分两次给的）：
                      · 扫描中（`hasScanned && hasMore`）→ 文字 `#294AFB`（主色），
                        圆点 6×6 / `background: #294AFB` / `border: 1px solid #FFFFFF` /
                        `box-shadow: 0px 0px 4px 2px rgba(41,74,251,0.15)` —— 一颗主色发光点；
                      · 尚未扫描（`!hasScanned`）→ 文字 `#868686`，圆点 `background: #B5B5B5`，
                        **没有描边也没有光晕**（就是原来那颗素色灰点，没被改掉）。
                    ⚠️ 别把两套色合并成一套：主色那套只属于「正在扫」。
                    底色走 `bg-primary`（`--lobster-primary` 就是 `#294AFB`，精确命中，且跟主题走）；
                    描边走 `border-surface`（浅色下 = `#FFFFFF`，跟设计稿一致；深色下会翻成深色，
                    写死白圈在深色主题上会变成一道突兀的白边）。
                    尺寸走 **border-box**：`h-1.5 w-1.5` 是**含边框**的总尺寸 6px，内容盒自动让出 1px 白圈，
                    别改成 `h-[4px] w-[4px]`。灰点不带边框，同样是 6px 实心。
                    灰 `#868686` / `#B5B5B5` 写精确值：主题里的中性灰一律偏蓝（最近的 `text-muted` 是
                    `#9CA3AF`），跟设计稿的 T3/T5 中性灰对不上。 */}
                {/* 【2026-10-26 用户口径】拨开自主进化那一刻这一枪就在飞（`scanning`）—— 角标要
                    立刻变「扫描中」，而不是停在「尚未扫描」干等引擎把结果报回来。
                    状态就落在这块角标上，**不加按钮**。
                    【2026-10-28】这里的判据从 `scanning || history.hasScanned` 改成
                    `scanBadgeActive`（= 开关开着 且 上述两者之一）：关掉开关时文案与配色
                    **一起退回灰态「尚未扫描」**，而不是整块摘掉。三处（文字色 / 圆点 / 文案）
                    必须同源，别再各写一份表达式。 */}
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    scanBadgeActive
                      ? 'workshop-scanning-dot bg-primary shadow-[0px_0px_4px_2px_rgba(41,74,251,0.15)]'
                      : 'bg-[#B5B5B5]'
                  }`}
                  aria-hidden="true"
                />
                <span className="workshop-scan-status-label">{i18nService.t(!autonomousOn ? 'workshopDisabled' : scanBadgeActive ? 'workshopScanning' : 'workshopPending')}</span>
              </span>
            )}
            {/* 「自主进化」这块离左侧 20px。外层容器已有 gap-3(12px)，这里补 ml-2(8px) 凑够 20。
                2026-10-26：它左边是「扫描中/尚未扫描」角标。
                ⚠️ 2026-10-28 更正：**开关关着时角标不消失，会退回灰态「尚未扫描」一直占位**
                （用户口径「只改这块的状态」）—— 所以这 8px 的左边永远是这个角标，别按旧注释当它会消失。
                这 8px 挂在 label 上跟着「自主进化」走，间距口径不变。
                2026-10-27：【需求方】门槛小字挂在开关正下方（见下），所以这里多包一层 `flex-col`，
                **`ml-2` 从 label 挪到本层** —— 好让「自主进化」和下面那行灰字左对齐；
                label 自己仍是 `flex + items-center + gap-2`，文字与开关的横向间距口径没变。
                2026-11-07：`non-draggable` 降级为**双保险** —— 顶栏本层已不再挂 `draggable`
                （见 header 上方那段注释），这块本来就不在任何 drag 区域内。 */}
            <div className="non-draggable ml-2 flex shrink-0 flex-col items-start">
              <label className="flex shrink-0 cursor-pointer items-center gap-2">
              <span className="workshop-autonomous-label text-[14px] leading-[22px] text-foreground">自主进化</span>
              <button
                type="button"
                role="switch"
                aria-checked={autonomousOn}
                aria-label="自主进化"
                // 【2026-10-25】只挡「设置还没加载」，不再挡提交中：提交要 20~40s
                // （引擎硬重启），锁住开关就是「打不动」。提交中允许继续拨，
                // 防抖会取最后一次的值；连点的视觉反馈始终即时。
                disabled={!settings}
                onClick={() => void handleToggleAutonomous()}
                // 尺寸按设计给：轨道 26×16 / padding 2 / 圆角 999，滑块 12×12，
                // 所以滑块位移 = 26 − 2×2 − 12 = 10px（translate-x-2.5）。
                // 用 flex 摆滑块而不是 absolute：按钮有默认内边距，absolute 不带 left 时
                // 会按「静态位置」落位，再加上 translate 就顶出轨道右沿了（踩过）。
                // 设计稿给的是 justify-content: flex-end，那没法过渡动画，所以仍用 translate 摆位。
                // ⚠️ **2026-10-26 这颗开关的颜色一律走主题 token，不许写死**。
                //   这次的经过值得留一笔，别再走一遍：测试反馈「皮肤下开启态发灰、不明显」，
                //   先按他给的值把开启态写死成 `#000000` —— **深色皮肤下当场翻车**：
                //   黑色轨道糊在深色顶栏上，压根看不见（他截图打回）。他又补了一句口径：
                //   「这块不能写死，得按照系统的环境变量来……原来咱的设置按照浅色的默认」。
                //   ⇒ 结论：**浅色默认下 token 本来就是近黑**，皮肤/深色主题各自取自己那套
                //   （`foreground` 深色下自动翻白），写死任何一种颜色都只对一种皮肤成立。
                //   三处全部保持 token：轨道开启 `bg-foreground` / 关闭 `bg-border`、
                //   滑块 `bg-background` —— **别再提「写死成某个 hex」**。
                //   ⚠️ 也别把这几处换成 `#000000` + `dark:` 之类的分档写法：主题有 10 套、
                //   皮肤还能各自绑主题，分档口径对不上（见 memory: 设计稿 vs 主题 token）。
                className={`inline-flex h-4 w-[26px] shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-50 ${
                  autonomousOn ? 'bg-foreground' : 'bg-border'
                }`}
              >
                <span
                  className={`h-3 w-3 rounded-full bg-background shadow transition-transform ${
                    autonomousOn ? 'translate-x-2.5' : 'translate-x-0'
                  }`}
                />
              </button>
              </label>
            </div>
            {/* switch 与「天数」之间一条 1px 竖线（#EBEBEB / 高 14）。左边距 12 由容器 gap-3 给，
                右边距要 14，补 mr-0.5(2px)。跟着「天数」一起只在开关开着时出现。 */}
            {autonomousOn && (
              <span className="h-3.5 w-px shrink-0 bg-black/[0.08]" aria-hidden="true" />
            )}
            {/* 进化周期下拉：设计稿（29）里**只有开关开着时才出现**，关态不显示。
                展开态是「进化周期设置」1天/3天/7天，当前项带勾。 */}
            {autonomousOn && (
              // `non-draggable`：2026-11-07 起同样降级为**双保险**（顶栏本层已不挂 `draggable`，
              // 见 header 上方注释）。留着防将来有人在祖先补 drag 时，下拉与它的选项还能点。
              <div className="non-draggable relative -ml-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setPeriodMenuOpen((open) => !open)}
                  aria-haspopup="listbox"
                  aria-expanded={periodMenuOpen}
                  aria-label="进化周期"
                  // 设计稿（2026-10-23 用户给）：`height 32px` / `border-radius 8px` / `padding 0 10px` /
                  // `gap 8px` / hover `background: rgba(225,227,232,0.5)`，并且**选中（展开）时也有一层底色**。
                  // · `h-8`（32px）+ 去掉原来的 `py-1`：设计给的纵向 padding 就是 **0**，
                  //   高度全靠 32px 撑；那行 22px 的文字由 `items-center` 居中。
                  //   （原来 `leading-[22px] + py-1` 算出来只有 30px，矮 2px。）
                  // · `px-2.5` = 10px（原 `px-1.5` = 6px）。宽度**不写死**：设计那个 55px 是
                  //   自动布局算出来的结果（标签 + gap + 箭头 + padding），三个标签都是「N天」等宽，
                  //   写死反而会在换文案时截断。
                  // · hover **保留 `bg-surface-raised` 不写死那个半透明灰**：
                  //   `rgba(225,227,232,0.5)` 叠在白底上正好是 `(240,241,244)` = **`#F0F1F4`**，
                  //   而 `--lobster-surface-raised` 浅色下就是 `#F0F1F4` —— 渲染结果一模一样，
                  //   但 token 会跟着深色主题翻；写死半透明灰在深色主题下会糊上一块浅色。
                  // · 展开态按 repo 既有写法（`CoworkPromptInput` 的 `isOpen`）落成**同款底色**。
                  //   ⚠️ 设计只给了 hover 那个值，**没给选中态的具体色号** —— 如果设计另有值，改这一处即可。
                  className={`flex h-8 items-center gap-2 rounded-lg px-2.5 text-[12px] font-normal leading-[22px] text-[#181818] transition-colors hover:bg-surface-raised ${
                    periodMenuOpen ? 'bg-surface-raised' : ''
                  }`}
                >
                  {/* 显示格式化后的周期：天档原样、分钟档换成「N分钟」（见 formatEvolutionPeriod）。
                      **不反查 EVOLUTION_PERIODS**：配置里若出现 1/3/7 之外的档位
                      （引擎侧合法范围是 0-30 的任意数），反查会落成空字符串。 */}
                  {formatEvolutionPeriod(evolutionPeriodDays)}
                  {/* 设计稿（2026-10-23）：这颗 chevron「宽度 6.5px」，量的是**字形本身**
                      （矢量节点的边界就是图形，约 6.5 × 3.25，正好 2:1）。
                      我们的图标是 24 网格、chevrondown 的 path 只占 x 4.5→19.5 = **62.5%**，
                      所以盒子要 `6.5 ÷ 0.625 ≈ 10.4px` —— **不能直接把盒子写成 6.5px**，
                      那样字形只剩 4px 宽，在 12px 文字旁边就是个点。
                      颜色不用管：按钮上是 `text-[#181818]`，图标走 `stroke="currentColor"`，本来就是它。 */}
                  <ChevronDownIcon
                      className={`h-[10.4px] w-[10.4px] transition-transform ${periodMenuOpen ? 'rotate-180' : ''}`}
                    />
                </button>
                {periodMenuOpen && (
                  <>
                    {/* 点外部关掉。铺一层透明层比挂全局 click 监听简单，也不会漏掉 iframe 之类。 */}
                    <div
                      className="fixed inset-0 z-10"
                      onClick={() => setPeriodMenuOpen(false)}
                      aria-hidden="true"
                    />
                    {/* 设计稿（2026-10-23 用户给）：宽 140px（原 124px）、圆角 12px（`rounded-xl` 已是）、
                        `border: 0.5px solid #EBEBEB`、`box-shadow: 0px 4px 12px 0px rgba(0,0,0,0.08)`。
                        边框与投影都写精确值：主题的 `border` 是另一档灰、`shadow-popover` 也不是这一条。 */}
                    <div
                      role="listbox"
                      aria-label="进化周期设置"
                      className="absolute right-0 top-full z-20 mt-1.5 w-[140px] animate-fade-in-down rounded-xl border-[0.5px] border-black/[0.08] bg-surface p-3 shadow-[0_0_12px_rgba(0,0,0,0.08)]"
                    >
                      {/* 分组标签。设计稿（2026-10-23 用户给）：14px / 常规字重 / 行高 24px / 字距 0 /
                            `display:flex + align-items:center` / 颜色 = 文字/T3 `#585858`。
                            原来是 11px/16px/`text-muted`。颜色写精确值（不是 `text-muted`）——
                            与 ProposalBoard 那张卡的状态行同一个理由：主题的 secondary/muted 偏蓝灰，
                            跟设计稿这条中性灰对不上。 */}
                      <div className="mb-2 flex items-center text-[14px] leading-6 tracking-normal text-[#585858]">进化周期设置</div>
                      <div className="mb-2 border-t border-black/[0.08] dark:border-border" role="separator" />
                      {/* 标题下的分隔线（设计稿 2026-10-23）：`border-top: 1px solid #EBEBEB`，
                          与标题、与下面的周期列表各隔 8px（`my-2`）。标题那边刻意只留 `pt-1`：
                          它原来的 `py-1` 下内边距会把这 8px 顶成 12px，量出来就不对了。
                          颜色写精确值，主题的 `border` 是另一档灰。 */}
                      {EVOLUTION_PERIODS.map((period) => {
                        // 用容差比较而不是 `===`：分钟档是 `分钟数 / 1440`，这条值在
                        // 「设置里读回来的字符串 → Number()」与「这里现算」两条路径上
                        // 理论上同值，但浮点比较不值得赌（差了就是「勾不见了」）。
                        const selected = Math.abs(period.days - evolutionPeriodDays) < 1e-9;
                        return (
                          <button
                            key={period.days}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => {
                              setPeriodMenuOpen(false);
                              void handleSelectPeriod(period.days);
                            }}
                            // hover 值设计给的是 `rgba(225,227,232,0.5)`，**不用改**：
                            // 它叠在选项底色 `bg-surface`(#FFFFFF) 上 = `(240,241,244)` = `#F0F1F4`，
                            // 而默认主题的 `--lobster-surface-raised` **就是 `#F0F1F4`**（themes.css:15）
                            // ⇒ 现有的 `hover:bg-surface-raised` 渲染结果与设计稿一致，
                            // 且深色主题会自动翻成 `#242830`（写死那个半透明灰在深色下会糊一块浅色）。
                            // 同一个等价关系也用在上面那个周期按钮上。
                            // 设计稿（2026-10-23 用户给）：字体 `14px / normal / 行高 24px / 字距 0`，
                            // 颜色 = **文字/T1 `#000000`**，**每个选项都是 T1** ——
                            // 「选中」只靠**末尾那个对勾**表达，文字颜色不参与区分。
                            // ⇒ 原来的 `selected ? 'text-foreground' : 'text-secondary'` **已去掉**，
                            //   统一走 `text-foreground`（浅色下 `#0D0D0D`，与 T1 同属近黑；深色下翻白，
                            //   写死 `#000000` 会把深色主题的选项变成黑字看不见）。
                            // `font-normal` 显式写上：设计给的是 normal(400)，别再靠继承。
                            // ⚠️ 行高 20→24 之后**选项高度变成 36px**（24 + `py-1.5` 的 12px），
                            //   比上面那个 32px 的触发按钮高一档；设计没给选项的 padding，
                            //   要压回 32px 就把 `py-1.5` 改成 `py-1`（24+8）—— 等你确认。
                            className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-left text-[14px] font-normal leading-6 tracking-normal text-foreground transition-colors hover:bg-surface-raised"
                          >
                            {period.label}
                            {selected && <i className="iconfont icon-NC_icon_wancheng inline-flex h-3 w-3 shrink-0 items-center justify-center leading-none text-foreground" style={{ fontSize: 12 }} aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}
            {/* 【1130】一键拷贝扫描日志（用户：「这块调试费劲……加一个一键拷贝的功能」）。
                放在周期下拉右边、顶栏这排的最右。三点说明：
                · **不受 `autonomousOn` 约束**：「开着开关却扫不出来」和「关着开关想看之前的扫描」
                  都要能拷，所以它常驻。
                · 样式对齐左边的周期按钮（32px 高 / 8px 圆角 / 12px 字号），视觉上同一排。
                · 这**不是扫描触发点**（2026-11-01 定案：触发点只有「拨开开关」+ 引擎 cron），
                  它只读日志，不触发任何扫描 —— 别把它当成第三个入口删掉。
                · `non-draggable`：与周期下拉同理，防将来祖先补 drag 时点不动。 */}
            <button
              type="button"
              onClick={() => void handleCopyScanLog()}
              disabled={copyingScanLog}
              aria-label="拷贝扫描日志"
              title="把与自进化扫描有关的日志拷贝到剪贴板，可直接粘贴发送给开发排查"
              className="non-draggable flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-normal leading-[22px] text-[#585858] transition-colors hover:bg-surface-raised disabled:cursor-not-allowed disabled:opacity-50"
            >
              {/* 只有图标、没有文字（2026-11-30 用户：「删除这个文本：拷贝扫描日志」）。
                  含义靠 `title`（悬停）和 `aria-label`（读屏）给。拷贝中换成转圈，
                  图标盒子同尺寸，按钮宽度不跳。 */}
              {copyingScanLog ? (
                <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
              ) : (
                <ClipboardDocumentIcon className="h-4 w-4 shrink-0" />
              )}
            </button>
            {/* 设计稿（23）顶栏没有关闭按钮——这是主视图，切走靠左侧边栏。
                这里原本的 ✕ 是弹窗形态的遗留，已去掉。 */}
          </div>
        </header>

        {/* 【2026-11-28】调试条（WorkshopDebugPanel）与 1/5/10 分钟调试档位已再次删除
            —— 与 2026-11-01 c4cfcc743 同口径（11-02、11-22 两度恢复用于测试，测试完毕）。
            引擎侧「0-30 任意数 + 只有 0 = 关闭」的放宽保留不回滚，天档行为不变。 */}

        {/* 内容区列容器：`flex-1` 吃掉剩余高度。
            **2026-10-23 去掉了左右内边距（原 `px-6 max-[960px]:px-4`）**：左右那 24px
            现在由各块自己管（大卡的列容器、底部缩略条的 `px-6`），两层叠起来会变成 48px，
            卡条会离内容区边界远一截。
            **`mx-auto` 也一并去掉**（用户明确要求「左右 margin 去掉」）：所以宽屏下整块
            从**靠左**开始排，不再居中。要还原居中就把 `mx-auto` 加回来。

            ⚠️ **宽度按 tab 分**（2026-10-23 用户要求：「这块右侧要能根据客户端的屏幕，
            宽度剩余 100%」）。原来是无条件 `max-w-[1020px]`，宽屏下整个内容区被封在
            1020，看板详情栏的 `flex-1` 就**永远吃不到屏幕右边**、右边空一大片。
            · **看板**：不封顶 —— 详情要跟着窗口宽到底。
            · ⚠️ **待处理原本保留 `max-w-[1020px]`，当天又被用户放开了**（他指着这一层的类串问
              「**这块宽度为啥没 100%**」，我答了原委（设计稿写的是内容区固定 972：
              972 + 左右 24×2 = 1020），他选**「放开成 100%」**）⇒ 现在**两屏都不封顶**。
              · ⇒ 条件分支里**只剩渐变一支**了（`max-w` 已删），别再把 `max-w-[1020px]` 加回去。
              · ⚠️ **文件头那句「内容区固定 972 宽，窗口再宽也不跟着变」就此作废** ——
                设计稿是那么画的，但**用户当前要的是跟随窗口**（跟看板那条同一个诉求）。
              · ⚠️ **连带**：hero 卡（`w-full`）、计数行、底部缩略条**都会跟着变宽**；
                大卡列不受影响（`BOARD_CARD_COLUMN_CLASS` 自带 `mx-auto w-[min(100%,max(540px,52.94%))]`
                —— 内容区 <1020 恒 540、更宽才按比例）；
                **这层底部那道氛围光的半径是相对本层宽度算的（`32%`）**，
                层变宽 ⇒ 绝对半径跟着变大，圆心仍居中贴底（是宽度的函数，不是 bug）。
                · **hero 底纹不会变形**：它是 `object-cover` 的 `img`（**只裁不拉**），
                  卡片变宽后底纹跟着放大、上下被裁掉一些。
                  （我先前写过「一起放开会让 hero 底纹被拉变形」——**那句是错的**，
                  `object-cover` 不会拉伸；插画是固定 `h-[122px] w-auto`，文字有 `520px` 下限，都不受影响。）

            ⚠️ **卡片底部那道氛围光在这一层**（2026-10-23 用户给 Figma 渐变面板佐证）：
            面板色标 **`0% → 294AFB 20%`、`100% → 294AFB 0%`**，位置是「**界面底部中间**」。
            几何取 `32% 16% at 50% 100%` —— 圆心**水平居中、正好落在底边上**，
            所以可见的是半圆形的上半，贴着内容区下沿往上晕开。
            这跟根容器那段（`calc(50% - 60px) calc(53% + 60px)`，30%）**不是同一处**。
            ⚠️ **半径与 alpha 被连降三档**（2026-10-23 用户看了真机、在 DevTools 里选中本层后）：
            · 第一档：「**这块底下的部分浅一点，范围小一点**」（相对描述、没给数）
              ⇒ `47% 25%` → `40% 20%`、`20%` → `15%`；
            · 第二档：「**继续，底部减少 20%**」⇒ 在**上一档的值上**各项 ×0.8
              ⇒ `40% 20%` → `32% 16%`、`15%` → `12%`；
            · 第三档：「**底部颜色跟右侧一样，颜色浅一点**」⇒ alpha `12%` → **`8%`**
              （「右侧」= **内容区右侧那片雾**，即根容器那段铺到右边的部分，用户已确认）。
            · ⚠️ **第三档的 `8%` 是算出来的、不是量出来的**：根容器那段是
              `40% 43% at (50% - 60px, 53% + 60px)`、起点 30%、线性衰减到椭圆边缘。
              按内容区 ≈1204×780 估，界面右侧那片（x≈900、y≈450 一带）归一化距离 t≈0.75
              ⇒ 该处 alpha ≈ 30% × (1−0.75) ≈ **7~8%**。所以取 `8%`「跟右侧一样」。
              **估算值，没在真机取样**；还偏浓就 `6%`，或者反过来。
            · ⚠️ **第二档的基准是我的读法**：「继续」+「减少 20%」我读成
              「在刚改的那版上再减 20%」。若他其实指「相对**设计稿导出值**减 20%」
              （= `38% 20%` / `16%`），说一声就改回来。
            · 现在这些**全都不是导出值了**（导出是 `47% 25%` / 20%）
              —— 别拿导出稿来「纠正」这里；要对齐得用户开口。
            · **圆心 `100%` 全程没跟上强度/范围那三档**（位置和浓淡是两回事）。
            ⚠️ **纵向圆心：`110%` ↔ `100%` 来回三次，最后落在 `100%`**（2026-10-23）。
            几何含义：**圆心从「底边下方 10%」抬到「正好落在底边上」**，可见弧整体上移。
            · 三次的原话依次是：①「**底部好像还偏下**」→ 我收到 `100%`；
              ②「这块底部的位置**还要偏下**」→ 我读成「要更靠下」，**放回 `110%`**；
              ③「我们界面底部有个背景色**太下了，往上去**」→ 再收到 `100%`。
            · ⚠️ **我中间那次回 `110%` 是多余的**：②里的「还要偏下」大概率**不是**「再往下」，
              而是接着①在说同一件事（**太靠下**）。同一个人连着两次表达同一个不满、
              措辞还都带「偏下」，我却第二次读反成了相反方向 —— **白绕一轮**。
            · **教训**：**同一个元素连着来两条同向的抱怨时，先假设他在重复、别假设他改了方向**；
              真要换方向，多半会带上「反过来 / 现在太靠上」这类明确转折词。
            · ⚠️ **这层的导出版就是 `110%`** —— 也就是说**设计稿这里是比自己想要的更低**的，
              **别拿导出值当准绳**（我②就是拿它当理由把人说服回 `110%` 的，理由不成立）。
            · 还要更上就往 `90%` / `80%` 走（圆心升到容器内，可见弧变宽、往上爬）。
            ⚠️ **本层一度被我删掉过，已回滚**：中间我把它连同根容器那段一起读了「背景色」，
            判成「设计里只有一段」——**错的，设计里是两段**。用户随后补了这张 Figma 截图，
            红箭头指着内容区底部中间，色标正是 `294AFB 20% → 0%`。
            · **为什么必须在**这**层而不是根**：`47%` 是相对**本层宽度**算的
              （对 1020 宽 ≈ 470px 半径），挂到根上会按整窗宽度放大。
              ⚠️ 半径现在已经改成 `32%` 了（见上），**「相对本层宽度」这条理由仍然成立** ——
              只是换成「`32%` 是相对本层宽度算的」。**别因为数值变了就把这条删掉**。
            · 收尾写 `#294afb00`（主色 0 alpha，用户给的原值）；跟 CSS 的 `transparent`
              等价（预乘 alpha 插值），写同色是为了跟根容器那层的 `#ffffff00` 一个口径。
            · **别把根容器那段挪到这儿**（圆心 `50% 53%` vs `50% 100%`、alpha 30% vs 8% 都不同），
              也**别再加第三段** —— 设计里就这两段。
            ⚠️ **`看板` tab 下本层渐变也不挂**（跟根容器那层一起去掉，见那边的注释）：
              看板要干净白底。两段是**联动**的 —— 只关一处会留下半张脸。
            ⚠️ **2026-10-26 删掉原来的 `pb-5`（20px）**（用户：「这块下 padding 直接去掉」）。
              它和缩略条自己的 `padding-bottom` 是**两层叠加**，窗口矮时缩略卡下方会空出一大块。
              下方留白现在**只由** `index.css` 的 `.workshop-board-strip` 一处管，别在这儿再加回来。
            ⚠️ **2026-10-26 本层氛围光当天走了三步，别只看注释里的"删了"就以为它没了**：
              ① 先按用户要求把两处旧氛围光删掉（根容器那层 + 本层）；
              ② 用户在 Figma 里选中本层给了标注 `radial-gradient(51% 51% at 50% 50%, #294afb1a 0%, #294afb00 100%), #FFFFFF`
                 （该元素 972×548 / flex-grow 1 / align-self stretch / left 24 ⇒ 就是本层）⇒ 按它重建；
              ③ 用户拿设计稿比对后说「**颜色还是浅**」，并直接给出本层**真正的两段**（= 当前值）。
              ⚠️ **当前值 = 用户最后给的那两段，逐字照抄，别自己换算错**：
                `radial-gradient(47% 25% at 50% 110%, #294afb33 0%, #294afb00 100%),`
                `radial-gradient(40% 43% at 50% 53%, #294afb4d 0%, #ffffff00 100%)`
                · `#294afb33` → `0x33` = 51 ⇒ **20%**；`#294afb4d` → `0x4d` = 77 ⇒ **30%**。
                  主色一律走 `color-mix(in srgb, var(--lobster-primary) N%, transparent)`，
                  **不写死 `#294afb`** —— 深色主题要跟着 token 走。
                · 第 1 段圆心 `at 50% 110%`（在容器底边**再往下 10%**）= 贴底的扁半圆，
                  专门给底部加深 —— 就是用户说的「**人家底部的这块阴影**」。
                · 第 2 段圆心 `at 50% 53%`（略低于正中）= 整层的主紫。
                · 收尾色**照抄原值、不要统一**：第 1 段 `#294afb00`、第 2 段 `#ffffff00`。
                · 写在前面的段**在上面**（CSS 多层背景先写的盖后写的），顺序别调。
                · ⚠️ **别再加第三段，也别把两段合并** —— 这组是用户逐段比出来的。
              ⚠️ **`#FFFFFF` 那层底色没落**：本层下面本来就是主题的 surface 白，写了也只多一层；
                深色主题下写死白反而会糊一块。只取渐变（②那版标注里的 `+ #FFFFFF` 同理）。
              ⚠️ **看板 tab 不挂**（2026-10-23 用户要求：看板要干净白底）—— 这个条件保留。
              ⚠️ **根容器那层不恢复**：本层这两段已经把「整层 + 贴底」都包了，根容器那段是多余的。
              ⚠️ **本层一度加过「只在空态挂」的状态判断，当天回退** ——
                那段判断是为了避让它跟卡片外阴影叠加（用户提的"通过阴影实现"），
                但阴影方案整体被否掉了（原因见 `index.css` 那段），阴影一撤就没有可叠的东西。
                ⇒ **本层无条件挂（非看板 tab 都挂）**，有数据没数据都在。
                挂点判据就是 `activeTab === 'board' ? '' : ...`。
              ⚠️ **2026-10-28 新增一个例外：扫描舞台不挂**。
                用户原话：「加载这个动画的时候，去掉周围的渐变背景色，是白色」
                —— 空态那屏只有文案卡 + 扫描动画，两段紫往外铺成了整屏的"雾"，
                跟动画本身抢视觉；去掉后露出的是工坊整屏底色（`#fff`，见 `index.css` 里本类的
                `background-color` —— **必须是纯白**，扫描视频本身就是白底，浅灰白会压出一个白方框）。
                · 判据必须与 `ProposalBoard` 里那支三元**逐字一致**（现在是
                  `autonomousEnabled`，Props 就是从这里的 `autonomousOn` 传下去的）：两处一旦不同步，
                  就会出现「动画出来了、紫雾还在」或者「动画没了、紫雾也没了」。
                · ⚠️ **2026-10-29 判据从 `autonomousOn && proposals.length === 0` 改成
                  `autonomousOn && pendingProposals.length === 0`** —— 同一天产品把
                  「待处理的提案都看完了」那套空态整个删了，`ProposalBoard` 现在只要
                  **没有待处理提案**（库里一条都没有，或者全处理完了）就停在扫描舞台。
                  这里若还按「库里一条都没有」判，就会出现「提案全处理完了 ⇒ 舞台出来了、紫雾还挂着」。
                · ⚠️ 上面那句「别再往里面加 pendingProposals 之类」说的是**当年**为了避让卡片外阴影
                  （阴影方案已被否掉）；这次是产品点名要的例外，不冲突 —— 但**别再往里加第三种条件**。 */}
        <div
          className={`workshop-body workshop-scrollbar flex min-h-0 w-full flex-1 flex-col ${activeTab === 'pending' ? 'overflow-y-auto overflow-x-hidden' : ''} ${
            activeTab === 'board' || pendingProposals.length === 0
              ? ''
              : 'bg-[radial-gradient(47%_25%_at_50%_110%,color-mix(in_srgb,var(--lobster-primary)_20%,transparent)_0%,#294afb00_100%),radial-gradient(40%_43%_at_50%_53%,color-mix(in_srgb,var(--lobster-primary)_30%,transparent)_0%,#ffffff00_100%)]'
          }`}
        >
          {activeTab === 'pending' && (
            <>
              {/* Hero：底纹与插画都是设计给的两倍图，按逻辑尺寸摆，别按原始像素。
                  **卡片底色不能省**：baniner.webp 是设计稿里那张装饰图层**单独导出**的，
                  它自带 alpha=102（=40% 不透明），本身不含卡片底色。直接铺在白卡片上，
                  那 40% 的淡紫会被白色冲掉六成，左侧淡成近乎纯白——实测比设计稿差 15 个色阶。
                  底色 #EDEEFF 是从设计稿反推的：按「设计 = 0.4×图 + 0.6×底」解出的六个
                  采样点收敛在 #EDEEFF±4，收敛就说明图和摆放位置都没错，缺的正是这一层。
                  不用 bg-primary-muted：它在默认主题下算出来是 #EAEDFF、数值上够近，
                  但它跟着主题换色，而这张底纹图的紫是写死的，换主题后两者会各走各的。

                  【深色：换图，不换「处理」】用户 2026-10-28 给了第二张底纹 `baninerBlack.webp`
                  并明确否掉了上一版「把 #EDEEFF 用 color-mix 调成深靛」的做法：
                  「不需要用你这块的处理，直接替换深色模式的图片就行」。
                  所以这里放**两张 `<img>`，靠 CSS 显隐**（跟工坊其它深色适配同一个手法：
                  判据全在 `index.css`，组件不读主题 state —— 见下面 `.workshop-fixed-classic-light` 那段注释）。
                  ⚠️ 深色那张也是**半透明的**（一半像素 alpha=51 的深蓝），所以底色还是得垫，
                  只是垫的不再是 #EDEEFF —— `.bg-[#EDEEFF]` 在经典深色下被重绑成 `--lobster-surface`，
                  让那层深蓝压出卡片的暗蓝调，而不是压在白底上糊成浅紫。 */}
              <section className="relative mt-1 h-[136px] w-full shrink-0 overflow-hidden rounded-2xl bg-[#EDEEFF] p-6">
                <img
                  src={BANNER_IMAGE}
                  alt=""
                  aria-hidden="true"
                  className="workshop-hero-banner workshop-hero-banner--light pointer-events-none absolute inset-0 h-full w-full select-none object-cover"
                />
                <img
                  src={BANNER_DARK_IMAGE}
                  alt=""
                  aria-hidden="true"
                  className="workshop-hero-banner workshop-hero-banner--dark pointer-events-none absolute inset-0 hidden h-full w-full select-none object-cover"
                />
                <img
                  src={ILLUSTRATION_IMAGE}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute right-5 top-1/2 hidden h-[160px] w-[320px] -translate-y-1/2 select-none min-[961px]:block"
                />
                {/* ⚠️ **2026-10-29 文字区从 `max-w-[520px]` 改成宽度百分比 `w-[50.98%]`**
                    （用户：「max-width 改成 width 百分比」）。
                    50.98% = 520 / 1020（设计稿内容区宽），**在 1020 宽的内容区上仍是 520**，
                    窗口变宽就按同一比例跟着放宽；窄屏（<961）不挂这个类、仍是满宽。
                    作用没变：只是给右侧那张插画让出位置，别让标题压到画上。
                    ⚠️ **2026-10-31 补 520px 下限**（用户：「客户端很小的时候按道理是原来的固定宽度，
                    大于多少才是百分比」）：纯百分比在 961~1100 这段会缩到 520 以下，
                    文案折行变多、还会蹭到右侧插画；`min(100%,max(520px,50.98%))` 让
                    内容盒 <1020 时恒 520（= 改前行为）、>1020 才按比例放大。 */}
                <div className="relative min-[961px]:w-[min(100%,max(520px,50.98%))]">
                  <h2 className="text-[18px] font-semibold leading-[24px] tracking-[0.06em] text-foreground">
                    让每一次对话，沉淀为新的能力
                  </h2>
                  <p className="mt-1 text-[12px] font-normal leading-[20px] text-[#585858]">
                    从会话中发现可复用的工作方法，让技能持续进化！
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {/* 文字与数字之间**不写空格**：胶囊是 flex 容器，间距由 gap-1(4px) 给，
                        手写空格会变成第四段匿名 flex item，把它撑歪。 */}
                    <span className={STAT_PILL_CLASS}>
                      已审阅
                      {/* 【2026-11-07】`history === null`（状态没读到）显示 `--`，不显示 `0` ——
                          原来兜底成 0，于是「引擎没就绪」和「真的审阅了 0 个」在界面上
                          完全一样，用户切个 tab 回来就以为统计被清零了。 */}
                      <b className={STAT_VALUE_CLASS}>
                        {history ? history.reviewedSessions : '--'}
                      </b>
                      个会话
                    </span>
                    <span className={STAT_PILL_CLASS}>
                      已进化
                      <b className={STAT_VALUE_CLASS}>{evolvedCount}</b>
                      个 SKILLS
                    </span>
                  </div>
                </div>
              </section>

              {/* 计数行。**0 个时整行不渲染**：设计稿（26，未开启引导）里 hero 下方直接就是
                  引导版式，没有「0 个 SKILLS 等待中」这一行；只有设计稿（23，有数据）才有。
                  两层：外层走 BOARD_CARD_COLUMN_CLASS，跟下面的大卡同一列宽，左右边界才对得齐；
                  里层再收 12px——设计稿（23）里这行文字就是从卡片边缘往里缩约 12px 摆的。
                  ⚠️ **2026-10-26：上间距 `mt-[30px]` 已由 `index.css` 的 `.workshop-board-count` 接管** ——
                  **窗口高 < 800px 时**才收紧（连续收到约 9px），≥800 保持这 30px 不动。
                  类名留在这儿、`mt-[30px]` 也留着不删：它是设计值、也是样式没加载时的兜底。 */}
              {pendingCount > 0 && (
                <div className={`workshop-board-count mt-[30px] shrink-0 ${BOARD_CARD_COLUMN_CLASS}`}>
                  <div className="workshop-board-count-row mb-5 flex items-center justify-between px-3 leading-6">
                    {/* ⚠️ 上面这个 `mb-5` **已经不参与排版了**：2026-10-26 用户要求把「计数行→内容区」
                        的两道 margin（这里 20 + 内容区 `mt-3` 12）**合并成一档 28**，落在
                        `index.css` 的 `.workshop-board-content` 上，这一处的 `margin-bottom` 被
                        显式归零。类名留着当设计记录 —— **别删、别改值、别在别处补间距**，
                        否则又变成两个来源互相打架（用户原话：「两个来回调整，费劲不准」）。 */}
                    {/* 「SKILLS 等待中」14/500/24，T2 色。设计稿导出的 font-family、
                        text-align:justify、font-variation-settings 都是 Figma 噪音，不落代码。
                        「个」在设计稿里是**独立的文本节点、字重 400**，比后面那截细一档，所以单独包一层。 */}
                    <div className="text-[14px] font-medium leading-[24px] tracking-[0.05em] text-[#181818]">
                      {/* 数字 16/500/24 + 主色 #294AFB（正好是 --lobster-primary，精确命中）。
                          右侧 4px 用 mr-1，别再和文字之间写空格。 */}
                      <b className="mr-1 text-[16px] font-medium leading-[24px] tracking-[0.05em] text-primary">
                        {pendingCount}
                      </b>
                      <span className="font-normal">个</span>
                      SKILLS 等待中
                    </div>
                    {pendingProposals.length > 0 && (
                      // 「当前第」14/400 + #585858（比 T3 再深一点，主题里没有对得上的 token）；
                      // 中间的序号是主色，左右各 4px 由 mx-1 给。
                      <div className="text-[14px] font-normal text-[#585858]">
                        当前第
                        <b className="mx-1 font-medium text-primary">{safeBoardIndex + 1}</b>
                        个
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}

          {/* 内容区（看板/列表都在里面）。`mt-3`(12px) 是计数行到它的距离。
              ⚠️ **2026-10-26：上间距交给 `index.css` 的 `.workshop-board-content` 接管** ——
              那里是**无条件**的 28px（用户把计数行的 `mb-5` 20 与这里的 `mt-3` 12 合并成一档），
              **窗口高 < 800 时**再收到约 9px。`mt-3` 留着不删 —— 它是设计记录，
              也是样式没加载时的兜底；改值去 index.css，别在这里写变体。
              ⚠️ **0 条数据时额外挂 `workshop-board-content-empty` 把这 28px 归零**（2026-10-26）：
              上面那行计数是 `pendingCount > 0` 才渲染的，空态时它不在，这道间距就成了凭空
              往下推 —— 空态整块是 `justify-center` 的，被推下去 28px 后插画看着偏下 14px
              （用户报「上下没居中」）。**只有有数据、计数行在的时候才需要这段距离。** */}
          <div
            className={`workshop-board-content mt-3 min-h-0 flex-1${
              activeTab === 'pending' && pendingProposals.length === 0 ? ' workshop-board-content-empty' : ''
            }`}
          >
            {listError && proposals.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-16">
                <div className="text-[13px] text-destructive">{listError}</div>
                <button
                  type="button"
                  onClick={() => void loadList({ allowEmpty: true })}
                  className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
                >
                  重试
                </button>
              </div>
            ) : activeTab === 'pending' ? (
              // 【2026-12-01】原先这里还有一条 `listLoading && proposals.length === 0` 的分支，
              // 给 ProposalBoard 传 `listLoading` 显示「正在加载提案… / 稍候」—— 按用户口径
              // 「只有开启扫描、扫描中两种状态」已删。设置还没读到的这段时间主区按扫描舞台
              // 显示（`settingsUnknown`），渲染与常规分支完全一致，所以不再单列分支。
              <ProposalBoard
                proposals={pendingProposals}
                currentIndex={boardIndex}
                onIndexChange={setBoardIndex}
                detail={activeDetail}
                detailLoading={detailLoadingId === activeProposalId}
                busy={busy}
                engineStarting={engineStarting}
                revisionRunning={isRevisionRunning(boardCurrent?.id)}
                onAdjustBlocked={handleAdjustBlocked}
                onActionBlocked={handleActionBlocked}
                autonomousEnabled={autonomousOn}
                settingsUnknown={settings === null}
                onEnableAutonomous={handleToggleAutonomous}
                onUse={(entry) => void handleApply(entry, true)}
                onAdjust={setAdjustTarget}
                onSkip={(entry) => void handleSkip(entry, true)}
              />
            ) : (
              <ProposalList
                proposals={proposals}
                selectedId={selectedId}
                onSelect={setSelectedId}
                detail={activeDetail}
                detailLoading={detailLoadingId === activeProposalId}
                detailError={detailError}
                busy={busy}
                engineStarting={engineStarting}
                revisionRunning={isRevisionRunning(activeProposalId)}
                onAdjustBlocked={handleAdjustBlocked}
                onActionBlocked={handleActionBlocked}
                onApply={(entry) => void handleApply(entry)}
                onAdjust={setAdjustTarget}
                onReject={(entry) => void handleReject(entry)}
                onRollback={handleRollback}
              />
            )}
          </div>
        </div>
      </div>

      {adjustTarget && (
        <AdjustProposalDialog
          // 2026-10-30 用户：「这块面的 update，删除」——引擎 title 是 `Create X` / `Update X`
          // 机器串（见引擎 service-propose.ts:135/288），弹窗原来直接透传原文，标题行就顶着
          // 一个「Update 」。工坊其它三处（看板卡 / 详情 / 列表）走的都是 `displayProposalHeading`，
          // 只有这个弹窗漏了 ⇒ 这里补剥前缀（同 `displayProposalTitle` 的口径，别另写正则）。
          proposalTitle={displayProposalTitle(adjustTarget.title)}
          proposalSubtitle={displayProposalSkillName(adjustTarget)}
          proposalDescription={adjustDescription}
          proposalEvidence={adjustEvidence}
          initialNote={revisionNoteCache.get(adjustTarget.id)}
          submitting={submittingRevision}
          onClose={() => setAdjustTarget(null)}
          onSubmit={(note) => void handleSubmitRevision(note)}
        />
      )}

      {/* 回退确认弹窗：结构与样式按提交 450a0db37（设计稿 2026-11-25）原样找回
          （.workshop-revoke-* 系列，index.css）。1127 修订：触发条件与文案换成
          「有上一版可退时确认」（判据见 findPreviousAppliedProposal）——
          标题「是否确定回退至上一个版本」，描述里的当前版本 / 目标版本号
          都是真实数据、不写死。取消 / 关闭 = 什么都不发生，磁盘与提案不动。 */}
      {rollbackConfirm && (
        <Modal
          onClose={() => setRollbackConfirm(null)}
          overlayClassName="fixed inset-0 z-[9999] flex items-center justify-center modal-backdrop px-4"
          className="modal-content non-draggable relative w-full max-w-sm rounded-2xl border border-border bg-surface shadow-modal overflow-hidden"
        >
          <div className="workshop-revoke-dialog">
            {/* 右上角关闭：XMark 20×20、#6B6B6B 灰（深色翻白由挂点类管）。
                -mr-1 -mt-1 吃掉图标自身的视觉留白，让它贴住弹窗 padding 的右上角。 */}
            <button
              type="button"
              onClick={() => {
                console.warn('[workshop:rollback] 确认窗点了「关闭」', { id: rollbackConfirm.entry.id });
                setRollbackConfirm(null);
              }}
              aria-label="关闭"
              className="workshop-revoke-close absolute right-5 top-5 flex h-5 w-5 shrink-0 items-center justify-center rounded-lg text-[#6B6B6B] transition-colors hover:bg-surface-raised"
            >
              <XMarkIcon className="h-5 w-5" />
            </button>
            <h2 className="workshop-revoke-dialog-title">是否确定回退至上一个版本</h2>
            <p className="workshop-revoke-dialog-body">
              确定后将从{' '}
              <strong>{rollbackVersionLabel(rollbackConfirm.currentVersion)}</strong>{' '}
              回退至{' '}
              <strong>
                {rollbackConfirm.targetIsInitial
                  ? '初始版本'
                  : rollbackVersionLabel(rollbackConfirm.targetVersion)}
              </strong>
            </p>
            <div className="workshop-revoke-dialog-actions">
              <button
                type="button"
                onClick={() => {
                  console.warn('[workshop:rollback] 确认窗点了「取消」', { id: rollbackConfirm.entry.id });
                  setRollbackConfirm(null);
                }}
                className="workshop-revoke-cancel-button"
              >
                取消
              </button>
              <button
                type="button"
                onClick={confirmRollback}
                className="workshop-revoke-confirm-button"
              >
                确定
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* 【2026-11-25d 初始版本提示】点回退时已是初始版本——设计稿提示框
          （.workshop-rollback-notice，index.css）：上下结构 = 插画
          （skill/versonRlback.webp，166×115、24px 圆角）+ 说明（15px/500/T2、
          上下 margin 16px 24px）+「知道了」按钮（32px/8px 圆角/左右 20px、
          #181818 底白字）；弹窗 300×255、16px 圆角、padding 16px、
          右上角 14×14 关闭。点「知道了」或关闭 = 只是关弹窗，磁盘与提案
          本来就没动（引擎 skipped）。 */}
      {rollbackNotice && (
        <Modal
          onClose={() => setRollbackNotice(null)}
          overlayClassName="fixed inset-0 z-[9999] flex items-center justify-center modal-backdrop px-4"
          className="non-draggable"
        >
          <div className="workshop-rollback-notice">
            <button
              type="button"
              onClick={() => setRollbackNotice(null)}
              aria-label="关闭"
              className="workshop-rollback-notice-close"
            >
              <XMarkIcon className="h-3.5 w-3.5" />
            </button>
            <img
              src={`${import.meta.env.BASE_URL}skill/versonRlback.webp`}
              className="workshop-rollback-notice-image"
              alt=""
              aria-hidden="true"
            />
            <p className="workshop-rollback-notice-text">{rollbackNotice}</p>
            <button
              type="button"
              onClick={() => setRollbackNotice(null)}
              className="workshop-rollback-notice-button"
            >
              知道了
            </button>
          </div>
        </Modal>
      )}

      {/* 设计稿（25）：操作反馈在**顶部居中**，不在右侧。 */}
      {toast && (
        <Toast
          message={toast}
          type={toastType}
          duration={toastDuration}
          onClose={() => setToast(null)}
          position="top-center"
        />
      )}
    </>
  );
};

export default WorkshopView;
