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
 * - 内容区**固定 972 宽**，窗口再宽也不跟着变，只在内容区里居中留白；
 *   所以内层容器是 972 + 左右各 24 内边距 = `max-w-[1020px] mx-auto`。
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
 * - **自主进化开关直接放顶栏**，没有独立的设置弹窗：设计稿顶栏右侧就是这个开关，而引擎侧
 *   skills.workshop 只有 autonomous.mode 等五个字段，没有周期/回溯天数可配，做成弹窗只会
 *   是个空壳。开关语义见 shared/skills/workshop.ts（开 → propose，关 → off）。
 * - 设计稿顶栏还有一个「1天 ⌄」进化周期下拉（展开是 1/3/7 天，设计稿 29 给了展开态）。
 *   它**已经做出来了，但只是个不落盘的视觉件**（可选值见下面的 EVOLUTION_PERIODS）。
 *   为什么不生效：引擎的扫描周期硬编码 7 天（skill-collection-review-monitor.ts:11）且锚点由
 *   心跳相位派生（heartbeat-schedule.ts:35-43）。为什么不能先接上：skills.workshop 是
 *   strictObject 只有五个字段（zod-schema.root-shape.ts:471-483），多下发一个未知字段会让
 *   整份 config 校验失败，所以引擎支持周期字段之前，前端**连占位字段都不能塞进 CoworkConfig**。
 *   **只在开关开着时才显示**（设计稿 29：关态顶栏没有这个控件）。
 * - **开关打开 ≠ 会回头扫描历史会话**（引擎侧的已知缺口，已提单，见
 *   docs/2026-10-22-技能自进化-后端接口需求.md 的「后续需求」一节）：后台的 7 天周期扫描
 *   启用条件写死成 `autonomous.mode === "auto"`（skill-collection-review-monitor.ts:37），
 *   而本产品有审核队列、必须下发 propose。所以现在开关的真实效果只是「会话内的经验捕获」
 *   （experience-review 只在 off 时跳过）+「手动点扫描」。顶栏「上次扫描」在无人手点的情况下
 *   不会自己更新——别把这条当成界面 bug 去查，是引擎侧门控口径不一致。
 *   手动扫描本身不受门控（history-scan.ts 里没有 mode 引用），所以那个按钮是好用的。
 */
import {
  CheckIcon,
  ChevronDownIcon,
} from '@heroicons/react/24/outline';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  SKILL_PROPOSAL_REVISION_CHANGED_CODE,
  type SkillHistoryScanResult,
  type SkillProposalInspectResult,
  type SkillProposalManifestEntry,
  type SkillProposalStatus,
  type SkillWorkshopSettings,
} from '../../../shared/skills/workshop';
import Toast from '../common/Toast';
import AdjustProposalDialog from './AdjustProposalDialog';
import { DEMO_DETAILS, DEMO_HISTORY, DEMO_PROPOSALS, DEMO_SETTINGS } from './demoData';
import ProposalBoard from './ProposalBoard';
import ProposalList from './ProposalList';
import { BOARD_CARD_COLUMN_CLASS, countEvolvedSkills, countPending } from './proposalView';

interface WorkshopViewProps {
  /**
   * 取一个能承载修订 run 的 cowork 会话 id：有当前会话就复用，没有就新建并切过去。
   * 返回 null 表示建不出来（此时不要发 requestRevision）。
   */
  resolveRevisionSession: (proposalTitle: string) => Promise<string | null>;
}

/** 引擎没就绪时的统一说法，别让用户以为是操作失败。 */
const ENGINE_NOT_READY_MESSAGE = '引擎尚未就绪，请稍后再试';
const REVISION_CHANGED_MESSAGE = '该提案已被修改，已为你刷新，请重新操作';

/**
 * hero 的两张图来自 public/skill/，是**两倍图**（1944x715 与 640x320），
 * 显示尺寸要按逻辑尺寸给，别按原始像素。走 BASE_URL 是因为生产环境 vite base 是 './'。
 */
const BANNER_IMAGE = `${import.meta.env.BASE_URL}skill/baniner.webp`;
const ILLUSTRATION_IMAGE = `${import.meta.env.BASE_URL}skill/IdentIficon.webp`;

/** 「待处理」是卡片流（引擎 today），「看板」是列表详情（引擎 board）。 */
type WorkshopTabKey = 'pending' | 'board';

/**
 * 【设计走查开关】true 时全部走本地演示数据（demoData.ts），一次 IPC 都不发。
 *
 * 为什么要有它：引擎侧 skills.proposals.* 已经接好了，但真实环境里还没扫出提案，
 * 界面空着没法跟设计稿比对。设计定稿、引擎里真有提案之后，把这个常量改成 false
 * 并删掉 demoData.ts —— 别让它变成常态化兜底，真列表为空时应该老实显示空态，
 * 否则「采纳」会变成一个用户以为生效、实际什么都没发生的假动作。
 */
const DEMO_MODE = true;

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
 * 【待接引擎·视觉件】顶栏「1天 ⌄」的可选项。
 *
 * **现在它不落盘、也不生效**：引擎侧 `skills.workshop` 是 strictObject、只有五个字段，
 * 没有任何周期字段（zod-schema.root-shape.ts:471-483），周期硬编码 7 天且锚点由心跳相位
 * 派生（heartbeat-schedule.ts:35-43）。所以这里选了什么，实际扫描周期都不变。
 *
 * 之所以还是做出来：设计走查阶段要先把界面画全（设计稿 29 给了展开态）。
 * 等引擎补上周期字段再接真实配置——清单见 docs/2026-10-22-技能自进化-后端接口需求.md。
 * **接引擎之前别把它写进 CoworkConfig**，否则会让人以为它已经生效。
 */
const EVOLUTION_PERIODS = [
  { key: '1d', label: '1天' },
  { key: '3d', label: '3天' },
  { key: '7d', label: '7天' },
] as const;

type EvolutionPeriodKey = (typeof EVOLUTION_PERIODS)[number]['key'];

const WorkshopView: React.FC<WorkshopViewProps> = ({ resolveRevisionSession }) => {
  const [proposals, setProposals] = useState<SkillProposalManifestEntry[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [details, setDetails] = useState<Record<string, SkillProposalInspectResult>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [history, setHistory] = useState<SkillHistoryScanResult | null>(null);
  const [settings, setSettings] = useState<SkillWorkshopSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkshopTabKey>('pending');
  const [boardIndex, setBoardIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<SkillProposalManifestEntry | null>(null);
  const [submittingRevision, setSubmittingRevision] = useState(false);
  const [busy, setBusy] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const [toastType, setToastType] = useState<'success' | 'info' | 'error'>('success');
  // 进化周期下拉。纯视觉件，见 EVOLUTION_PERIODS 的说明——不落盘。
  const [evolutionPeriod, setEvolutionPeriod] = useState<EvolutionPeriodKey>('1d');
  const [periodMenuOpen, setPeriodMenuOpen] = useState(false);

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

  // details 的读取要用 ref，避免把 loadDetail 变成 details 的依赖而无限重建。
  const detailsRef = useRef(details);
  detailsRef.current = details;

  const notify = (message: string, type: 'success' | 'info' | 'error' = 'success') => {
    setToastType(type);
    setToast(message);
  };

  const loadList = useCallback(async (): Promise<SkillProposalManifestEntry[]> => {
    if (DEMO_MODE) {
      setProposals(DEMO_PROPOSALS);
      return DEMO_PROPOSALS;
    }
    setListLoading(true);
    setListError(null);
    try {
      const response = await window.electron.skillWorkshop.list();
      if (!response?.success) {
        setListError(response?.engineNotReady ? ENGINE_NOT_READY_MESSAGE : response?.error ?? '加载提案失败');
        return [];
      }
      const next = response.data?.proposals ?? [];
      setProposals(next);
      return next;
    } catch (error) {
      setListError(error instanceof Error ? error.message : '加载提案失败');
      return [];
    } finally {
      setListLoading(false);
    }
  }, []);

  const loadDetail = useCallback(
    async (proposalId: string, force = false): Promise<SkillProposalInspectResult | null> => {
      if (DEMO_MODE) {
        const demo = DEMO_DETAILS[proposalId] ?? null;
        if (demo) setDetails((prev) => ({ ...prev, [proposalId]: demo }));
        return demo;
      }
      if (!force && detailsRef.current[proposalId]) return detailsRef.current[proposalId];
      setDetailLoadingId(proposalId);
      setDetailError(null);
      try {
        const response = await window.electron.skillWorkshop.inspect({ proposalId });
        if (!response?.success || !response.data) {
          setDetailError(response?.engineNotReady ? ENGINE_NOT_READY_MESSAGE : response?.error ?? '读取提案失败');
          return null;
        }
        const detail = response.data;
        setDetails((prev) => ({ ...prev, [proposalId]: detail }));
        return detail;
      } catch (error) {
        setDetailError(error instanceof Error ? error.message : '读取提案失败');
        return null;
      } finally {
        setDetailLoadingId((current) => (current === proposalId ? null : current));
      }
    },
    [],
  );

  const loadHistory = useCallback(async () => {
    if (DEMO_MODE) {
      setHistory(DEMO_HISTORY);
      return;
    }
    try {
      const response = await window.electron.skillWorkshop.historyStatus();
      if (response?.success && response.data) setHistory(response.data);
    } catch {
      // 历史扫描状态是辅助信息，拿不到就不显示统计，不阻断主流程。
    }
  }, []);

  const loadSettings = useCallback(async () => {
    if (DEMO_MODE) {
      setSettings(DEMO_SETTINGS);
      return;
    }
    try {
      const response = await window.electron.skillWorkshop.getSettings();
      if (response?.success && response.data) setSettings(response.data);
    } catch {
      // 同上，开关读不到就保持未加载态。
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
      // 待处理默认落在第一条待处理上，没有待处理就停在第一条。
      const firstPending = next.findIndex((p) => p.status === 'pending');
      setBoardIndex(firstPending >= 0 ? firstPending : 0);
      setSelectedId(next[0]?.id ?? null);
    });
    void loadHistory();
    void loadSettings();
  }, [loadList, loadHistory, loadSettings]);

  // 选中项变化就补一次详情（已缓存的直接命中，不重复请求）。
  useEffect(() => {
    if (!activeProposalId) return;
    if (detailsRef.current[activeProposalId]) return;
    void loadDetail(activeProposalId);
  }, [activeProposalId, loadDetail]);

  /** 详情缺失时先补，拿不到就返回 null——调用方据此放弃写操作。 */
  const ensureDetail = async (proposalId: string): Promise<SkillProposalInspectResult | null> =>
    detailsRef.current[proposalId] ?? (await loadDetail(proposalId));

  /**
   * 写动作的统一错误翻译。engineNotReady 和乐观锁冲突要分开说，其余原样透传引擎消息
   * （引擎那侧的消息比我们编的更准，比如「Target skill changed after proposal creation.」）。
   */
  const explainFailure = (response: { error?: string; code?: string; engineNotReady?: boolean } | undefined): string => {
    if (!response) return '操作失败';
    if (response.engineNotReady) return ENGINE_NOT_READY_MESSAGE;
    if (response.code === SKILL_PROPOSAL_REVISION_CHANGED_CODE) return REVISION_CHANGED_MESSAGE;
    return response.error ?? '操作失败';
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
  const refreshAfterMutation = async (proposalId: string): Promise<SkillProposalManifestEntry[]> => {
    setDetails((prev) => {
      const next = { ...prev };
      delete next[proposalId];
      return next;
    });
    const [next] = await Promise.all([loadList(), loadDetail(proposalId, true), loadHistory()]);
    return next;
  };

  const runWriteAction = async (
    proposalId: string,
    action: (revisionHash: string) => Promise<{ success: boolean; error?: string; code?: string; engineNotReady?: boolean }>,
    /**
     * 成功提示。传 null 表示这次动作自己已经在 action 里给过更具体的提示了
     * （评测就是这种，它的结论比一句「评测完成」有用得多），别再补一条盖掉它。
     */
    successMessage: string | null,
    /** 成功后是否往前跳一条待处理（待处理页的「采纳 / 不采纳」要跳，看板里点的不用）。 */
    advance = false,
    /** 演示模式下把这条提案置成的终态。真数据下用不上——状态由引擎给。 */
    demoStatus: SkillProposalStatus = 'applied',
    /**
     * 成功提示的样式。设计稿（25）里「采纳 / 修改」是绿勾（success），
     * 「不采纳」是灰色信息图标（info）——不采纳不是失败，别用红色，也别用绿勾。
     */
    successType: 'success' | 'info' = 'success',
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      if (DEMO_MODE) {
        // 演示数据上的动作只改本地 state：引擎里根本没有这些 proposalId，
        // 真发 IPC 只会一律失败，界面上看起来就是坏的。
        const demoDetail = await ensureDetail(proposalId);
        if (!demoDetail?.revisionHash) {
          notify('尚未取到提案版本哈希，请刷新后重试', 'error');
          return;
        }
        const next = proposals.map((p) => (p.id === proposalId ? { ...p, status: demoStatus } : p));
        setProposals(next);
        setDetails((prev) => {
          const current = prev[proposalId];
          if (!current) return prev;
          return { ...prev, [proposalId]: { ...current, record: { ...current.record, status: demoStatus } } };
        });
        if (successMessage) notify(successMessage, successType);
        if (advance) advanceToNextPending(next.filter((p) => p.status === 'pending'), proposalId);
        return;
      }
      const detail = await ensureDetail(proposalId);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        notify('尚未取到提案版本哈希，请刷新后重试', 'error');
        return;
      }
      const response = await action(revisionHash);
      if (!response?.success) {
        notify(explainFailure(response), 'error');
        // 失败也可能是状态真的变了（例如 apply 被隔离），刷新让界面追上引擎。
        await refreshAfterMutation(proposalId);
        return;
      }
      if (successMessage) notify(successMessage, successType);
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
      // 文案对齐设计稿（25）：「技能已进化！」是采纳后的提示，**带感叹号**；
      // 「技能未采纳」那条设计稿里不带，别为了统一硬加。
      '技能已进化！',
      advance,
      'applied',
    );

  /** 看板列表里的「拒绝」。 */
  const handleReject = (entry: SkillProposalManifestEntry) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) =>
        window.electron.skillWorkshop.reject({ proposalId: entry.id, expectedRevisionHash, reason: '已拒绝' }),
      '技能未采纳',
      false,
      'rejected',
      // 「不采纳」在设计稿里是灰色信息图标，不是绿勾。
      'info',
    );

  /** 待处理页的「不采纳」。引擎侧同样是 reject，只是理由与提示文案不同。 */
  const handleSkip = (entry: SkillProposalManifestEntry, advance = false) =>
    runWriteAction(
      entry.id,
      (expectedRevisionHash) =>
        window.electron.skillWorkshop.reject({ proposalId: entry.id, expectedRevisionHash, reason: '不适合我' }),
      '技能未采纳',
      advance,
      'rejected',
      'info',
    );

  /** 评测：跑引擎侧评测器，结果直接告诉用户能不能采纳。 */
  const handleEvaluate = (entry: SkillProposalManifestEntry) => {
    if (DEMO_MODE) {
      // 演示数据没有真评测器可跑。给一个代表性结论，别让按钮点下去毫无反应。
      notify('评测通过，可以应用', 'success');
      return Promise.resolve();
    }
    return runWriteAction(
      entry.id,
      async (expectedRevisionHash) => {
        const response = await window.electron.skillWorkshop.evaluate({ proposalId: entry.id, expectedRevisionHash });
        if (response?.success && response.data) {
          const outcomes = response.data.evaluation.outcomes;
          const blocking = outcomes.find((o) => o.result?.decision === 'block');
          const needsRevision = outcomes.find((o) => o.result?.decision === 'revise');
          if (blocking) {
            notify(`评测未通过：${blocking.result?.decisionReason ?? blocking.evaluatorId}`, 'error');
          } else if (needsRevision) {
            notify(`评测建议修订：${needsRevision.result?.decisionReason ?? needsRevision.evaluatorId}`, 'info');
          } else if (outcomes.length > 0) {
            notify('评测通过，可以应用', 'success');
          } else {
            // 引擎没配评测器时 outcomes 为空。不能报「通过」——那等于替引擎打了包票。
            notify('没有可用的评测器，未产出评测结论', 'info');
          }
        }
        return response;
      },
      // 结论已在上面给过，别再补一条「评测完成」盖掉它。
      null,
    );
  };

  /** 修改：提交修订请求，引擎起一个 agent run 生成新版本。 */
  const handleSubmitRevision = async (note: string) => {
    const target = adjustTarget;
    if (!target || submittingRevision) return;
    setSubmittingRevision(true);
    try {
      if (DEMO_MODE) {
        // 演示数据没有真会话可投递，别假装跳进会话——只提示一句就关掉弹窗。
        // 文案跟真实分支保持一致（设计稿 25：成功提示带感叹号）。
        setAdjustTarget(null);
        notify('技能已修改！', 'success');
        return;
      }
      const detail = await ensureDetail(target.id);
      const revisionHash = detail?.revisionHash;
      if (!revisionHash) {
        notify('尚未取到提案版本哈希，请刷新后重试', 'error');
        return;
      }
      const sessionId = await resolveRevisionSession(target.title);
      if (!sessionId) {
        notify('无法创建用于执行修订的会话，请先在对话里发起一次会话再试', 'error');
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
        notify(explainFailure(response), 'error');
        return;
      }
      setAdjustTarget(null);
      // 设计稿（25）是**留在工坊**弹「技能已修改！」，不切走。若 resolveRevisionSession
      // 新建了会话，它内部会自己切到 cowork，那种情况下用户能直接看到 agent 在跑。
      notify('技能已修改！', 'success');
    } finally {
      setSubmittingRevision(false);
    }
  };

  /**
   * 【已移除】2026-10-22 按设计稿去掉了顶栏的「立即扫描」按钮（设计稿 23 顶栏没有它），
   * 这里原本挂着 handleScan：调 skills.proposals.historyScan，方向由引擎侧状态决定
   * （没扫过从最旧开始 / 有更多继续往旧 / 否则往新扫一遍），失败要回读一次 historyStatus。
   *
   * **要恢复的话照上面这段重写即可**，注意别丢掉两个细节：方向要读 history 而不是本地记录；
   * 失败时中断的扫描会在引擎侧留下 pending，必须 loadHistory() 回读。
   *
   * 另外「上次扫描」的时间只会被扫描刷新，去掉入口后它就不会自己走了。
   */

  /**
   * 顶栏的自主进化开关。乐观更新 + 失败回滚，别让界面停在没生效的值上。
   * 只有「自动发现提案」一项可配——其余字段引擎不支持，见文件头的说明。
   */
  const handleToggleAutonomous = async () => {
    if (!settings || savingSettings) return;
    const next = !settings.autonomousEnabled;
    const previous = settings;
    if (DEMO_MODE) {
      // 引擎里没有真配置可写，只改本地值把两种视觉状态都走查一遍。
      setSettings({ ...settings, autonomousEnabled: next });
      notify(next ? '已开启自主进化' : '已关闭自主进化', 'success');
      return;
    }
    setSavingSettings(true);
    setSettings({ ...settings, autonomousEnabled: next });
    try {
      const response = await window.electron.skillWorkshop.setSettings({ autonomousEnabled: next });
      if (!response?.success) {
        setSettings(previous);
        notify(explainFailure(response), 'error');
        return;
      }
      if (response.data) setSettings(response.data);
      notify(next ? '已开启自主进化' : '已关闭自主进化', 'success');
    } finally {
      setSavingSettings(false);
    }
  };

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
  // 调整弹窗的第二段。evidence 在 inspect 里，manifest 上只有 description——
  // 详情还没加载完时就是空串，不要从别处拼一段假的顶上。
  const adjustRecord = adjustTarget ? details[adjustTarget.id]?.record : undefined;
  const adjustEvidence = adjustRecord?.evidence?.trim() || adjustRecord?.goal?.trim() || '';

  return (
    <>
      {/* 主视图铺满内容区，不再是浮层：没有遮罩、没有固定宽高，左侧边栏始终可见。
          设计稿 23（有数据）与 26（未开启引导）都是这个形态。
          左右 24px（`px-6`）加在**这一层**：让顶栏和内容区共用同一道留白，
          不用各自算（2026-10-23 用户要求）。
          ⚠️ 但内层还有各自的左右留白，会**叠加**：顶栏 header 自己的 `px-6`、
          看板列表的 `px-8` —— 加起来是 48/56px。缩略条那层已按用户要求去掉。
          要彻底统一到这一层，还得把顶栏和看板列表那两处也去掉。 */}
      {/* 主色氛围光（根容器这一层）：**只有一段**径向渐变 —— 蓝色 30% → 白色 0%
          （2026-10-23 用户更正：「这里是一个径向渐变 蓝色30% 到白色0%」）。
          几何取他先前给的 CSS 导出的第二段 `40% 43% at 50% 53%`；
          第一次落地时我**把导出里的两段都铺在了根上**，用户指出其中一段（贴底那圈
          `47% 25% at 50% 110%`）不属于这里 —— 它是「卡片底部」那道，已挪回下面的
          `max-w-[1020px]` 卡片列容器（见那处的注释）。
          · 收尾按用户原话写 `#ffffff00`（白色 0 alpha），不写 `transparent`：
            两者在 CSS 里按预乘 alpha 插值其实等价，但用户点名了「白色」，
            写同色透明也跟本文件另一处渐隐（`to-[#ffffff00]`）的口径一致。
          · 起点走 `color-mix(in_srgb,var(--lobster-primary)_30%,transparent)`
            而不是写死 `#294afb4d`：`--lobster-primary` 浅色下就是 `#294afb`，
            渲染结果一样，但换主题时这层雾会跟着主色走。
          · `bg-background` 给 background-color、`bg-[radial-gradient(...)]` 给 background-image，
            两者叠加，不冲突。 */}
      <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background bg-[radial-gradient(40%_43%_at_50%_53%,color-mix(in_srgb,var(--lobster-primary)_30%,transparent)_0%,#ffffff00_100%)] px-6">
        {/* 顶栏：左标题 / 中分段切换 / 右状态与开关。左右都用 flex-1 才能让 tab 落在正中。 */}
        {/* 顶栏 pb-3(12px)：下面那个内容容器距上面 12px。 */}
        <header className="flex shrink-0 items-center gap-3 px-6 pb-3 pt-4 max-[960px]:px-4">
          <div className="flex min-w-0 flex-1 items-center">
            <h1 className="truncate text-[16px] font-medium leading-[22px] text-foreground">进化工坊</h1>
          </div>

          {/* 分段控件按设计给的规格：外层 h40 / 圆角 99 / padding 4 / gap 4，
              按钮 h32 / 圆角 99 / padding 0 18 0 16 / gap 4。宽度**不写死**，由左右 padding 撑开。
              底色：#F3F4F6 落不到任何 token 的精确值上，取最近的 surface-raised(#F0F1F4)；
              选中白正好是 surface(#FFFFFF)，精确命中。 */}
          <div className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-surface-raised p-1">
            {WORKSHOP_TABS.map(({ key, label, iconClass }) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                aria-pressed={activeTab === key}
                className={`flex h-8 items-center gap-1 rounded-full pl-4 pr-[18px] text-[13px] font-medium transition-colors ${
                  activeTab === key ? 'bg-surface text-foreground' : 'text-secondary hover:text-foreground'
                }`}
              >
                <i
                  className={`iconfont ${iconClass} text-[16px] leading-none max-[960px]:hidden`}
                  aria-hidden="true"
                />
                {label}
              </button>
            ))}
          </div>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-3">
            {/* 扫描状态角标：只有两种状态要说话 —— 引擎从没扫过（尚未扫描）、
                扫了但还有会话没审完（扫描中）。都扫完了就整个不渲染。
                判据走引擎侧字段：`hasScanned=false` → 尚未扫描；`hasMore=true` → 扫描中。 */}
            {history && (!history.hasScanned || history.hasMore) && (
              <span
                className={`flex shrink-0 items-center gap-1.5 text-[12px] font-normal leading-[20px] max-[960px]:hidden ${
                  history.hasScanned ? 'text-primary' : 'text-[#868686]'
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
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    history.hasScanned
                      ? 'border border-surface bg-primary shadow-[0px_0px_4px_2px_rgba(41,74,251,0.15)]'
                      : 'bg-[#B5B5B5]'
                  }`}
                  aria-hidden="true"
                />
                {history.hasScanned ? '扫描中' : '尚未扫描'}
              </span>
            )}
            {/* 2026-10-22：按设计稿去掉顶栏的「立即扫描」刷新按钮（设计稿 23 顶栏没有它）。 */}
            {/* 「自主进化」这块离左侧 20px。外层容器已有 gap-3(12px)，这里补 ml-2(8px) 凑够 20。 */}
            <label className="ml-2 flex shrink-0 cursor-pointer items-center gap-2">
              <span className="text-[13px] text-foreground max-[960px]:hidden">自主进化</span>
              <button
                type="button"
                role="switch"
                aria-checked={autonomousOn}
                aria-label="自主进化"
                disabled={!settings || savingSettings}
                onClick={() => void handleToggleAutonomous()}
                // 尺寸按设计给：轨道 26×16 / padding 2 / 圆角 999，滑块 12×12，
                // 所以滑块位移 = 26 − 2×2 − 12 = 10px（translate-x-2.5）。
                // 用 flex 摆滑块而不是 absolute：按钮有默认内边距，absolute 不带 left 时
                // 会按「静态位置」落位，再加上 translate 就顶出轨道右沿了（踩过）。
                // 设计稿给的是 justify-content: flex-end，那没法过渡动画，所以仍用 translate 摆位。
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
            {/* switch 与「天数」之间一条 1px 竖线（#EBEBEB / 高 14）。左边距 12 由容器 gap-3 给，
                右边距要 14，补 mr-0.5(2px)。跟着「天数」一起只在开关开着时出现。 */}
            {autonomousOn && (
              <span className="mr-0.5 h-3.5 w-px shrink-0 bg-[#EBEBEB]" aria-hidden="true" />
            )}
            {/* 进化周期下拉：设计稿（29）里**只有开关开着时才出现**，关态不显示。
                展开态是「进化周期设置」1天/3天/7天，当前项带勾。 */}
            {autonomousOn && (
              <div className="relative shrink-0">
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
                  {EVOLUTION_PERIODS.find((p) => p.key === evolutionPeriod)?.label}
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
                      className="absolute right-0 top-full z-20 mt-1.5 w-[140px] animate-fade-in-down rounded-xl border-[0.5px] border-[#EBEBEB] bg-surface p-1.5 shadow-[0px_4px_12px_0px_rgba(0,0,0,0.08)]"
                    >
                      {/* 分组标签。设计稿（2026-10-23 用户给）：14px / 常规字重 / 行高 24px / 字距 0 /
                            `display:flex + align-items:center` / 颜色 = 文字/T3 `#585858`。
                            原来是 11px/16px/`text-muted`。颜色写精确值（不是 `text-muted`）——
                            与 ProposalBoard 那张卡的状态行同一个理由：主题的 secondary/muted 偏蓝灰，
                            跟设计稿这条中性灰对不上。 */}
                      <div className="flex items-center px-2 pt-1 text-[14px] leading-6 tracking-normal text-[#585858]">进化周期设置</div>
                      {/* 标题下的分隔线（设计稿 2026-10-23）：`border-top: 1px solid #EBEBEB`，
                          与标题、与下面的周期列表各隔 8px（`my-2`）。标题那边刻意只留 `pt-1`：
                          它原来的 `py-1` 下内边距会把这 8px 顶成 12px，量出来就不对了。
                          颜色写精确值，主题的 `border` 是另一档灰。 */}
                      <div className="my-2 border-t border-[#EBEBEB]" aria-hidden="true" />
                      {EVOLUTION_PERIODS.map((period) => {
                        const selected = period.key === evolutionPeriod;
                        return (
                          <button
                            key={period.key}
                            type="button"
                            role="option"
                            aria-selected={selected}
                            onClick={() => {
                              setEvolutionPeriod(period.key);
                              setPeriodMenuOpen(false);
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
                            className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[14px] font-normal leading-6 tracking-normal text-foreground transition-colors hover:bg-surface-raised"
                          >
                            {period.label}
                            {selected && <CheckIcon className="h-3.5 w-3.5 shrink-0 text-foreground" />}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}
            {/* 设计稿（23）顶栏没有关闭按钮——这是主视图，切走靠左侧边栏。
                这里原本的 ✕ 是弹窗形态的遗留，已去掉。 */}
          </div>
        </header>

        {/* 内容区列容器：`max-w-[1020px]` 封顶宽度、`flex-1` 吃掉剩余高度。
            **2026-10-23 去掉了左右内边距（原 `px-6 max-[960px]:px-4`）**：左右那 24px
            现在由各块自己管（大卡的列容器、底部缩略条的 `px-6`），两层叠起来会变成 48px，
            卡条会离内容区边界远一截。
            **`mx-auto` 也一并去掉**（用户明确要求「左右 margin 去掉」）：所以宽屏下整块
            从**靠左**开始排，不再居中——`max-w-[1020px]` 保留，它只封顶宽度。
            要还原居中就把 `mx-auto` 加回来。

            ⚠️ **底色已不在这层了**：这里原本自己铺着一底主色氛围光，是我按
            `进化工坊_设计稿确认/23.png` 逐点采样反推出来的（当时还据此把第二段判成「设计稿里
            不存在」而删掉）。**同一天稍后用户直接给了设计稿的 CSS 导出**，两段 radial-gradient
            都挂在**根帧**上，位置/尺寸/alpha 跟我反推的不是一套（导出是 `47% 25% at 50% 110%`
            20% + `40% 43% at 50% 53%` 30%，我采样那版是 `32% 10% at 50% 100%` 11%）。
            **以导出为准**：氛围光整体上移到根容器（见上面的长注释），这一层的背景类已删。
            采样错在哪：我只采了**内容区**这一块的剖面，而那段中部底光铺的是**整帧**，
            范围一大就摊薄到看不出来了；「采不到」不等于「不存在」。
            现在这层是透明的，别再把氛围光加回来 —— 会和根上那两段叠成双份。 */}
        <div className="flex min-h-0 w-full max-w-[1020px] flex-1 flex-col pb-5">
          {activeTab === 'pending' && (
            <>
              {/* Hero：底纹与插画都是设计给的两倍图，按逻辑尺寸摆，别按原始像素。
                  **卡片底色不能省**：baniner.webp 是设计稿里那张装饰图层**单独导出**的，
                  它自带 alpha=102（=40% 不透明），本身不含卡片底色。直接铺在白卡片上，
                  那 40% 的淡紫会被白色冲掉六成，左侧淡成近乎纯白——实测比设计稿差 15 个色阶。
                  底色 #EDEEFF 是从设计稿反推的：按「设计 = 0.4×图 + 0.6×底」解出的六个
                  采样点收敛在 #EDEEFF±4，收敛就说明图和摆放位置都没错，缺的正是这一层。
                  不用 bg-primary-muted：它在默认主题下算出来是 #EAEDFF、数值上够近，
                  但它跟着主题换色，而这张底纹图的紫是写死的，换主题后两者会各走各的。 */}
              <section className="relative w-full shrink-0 overflow-hidden rounded-2xl bg-[#EDEEFF] px-7 py-6 max-[960px]:px-5 max-[960px]:py-5">
                <img
                  src={BANNER_IMAGE}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full select-none object-cover"
                />
                <img
                  src={ILLUSTRATION_IMAGE}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute right-7 top-1/2 hidden h-[122px] w-auto -translate-y-1/2 select-none min-[961px]:block"
                />
                <div className="relative min-[961px]:max-w-[520px]">
                  <h2 className="text-[18px] font-semibold leading-[24px] tracking-[0.06em] text-foreground">
                    让每一次对话，沉淀为新的能力
                  </h2>
                  <p className="mt-1 text-[12px] font-normal leading-[20px] text-[#585858]">
                    从会话中发现可复用的工作方法，让技能持续进化！
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {/* 文字与数字之间**不写空格**：胶囊是 flex 容器，间距由 gap-1(4px) 给，
                        手写空格会变成第四段匿名 flex item，把它撑歪。 */}
                    <span className={STAT_PILL_CLASS}>
                      已审阅
                      <b className={STAT_VALUE_CLASS}>{history?.reviewedSessions ?? 0}</b>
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
                  里层再收 12px——设计稿（23）里这行文字就是从卡片边缘往里缩约 12px 摆的。 */}
              {pendingCount > 0 && (
                <div className={`mt-[30px] shrink-0 ${BOARD_CARD_COLUMN_CLASS}`}>
                  <div className="mb-5 flex items-center justify-between px-3 leading-6">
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

          <div className="mt-3 min-h-0 flex-1">
            {listError && proposals.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 py-16">
                <div className="text-[13px] text-destructive">{listError}</div>
                <button
                  type="button"
                  onClick={() => void loadList()}
                  className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-surface-raised"
                >
                  重试
                </button>
              </div>
            ) : listLoading && proposals.length === 0 ? (
              // 首次加载时先占位：不然会闪一下空态。
              <div className="py-16 text-center text-[13px] text-secondary">正在加载提案…</div>
            ) : activeTab === 'pending' ? (
              <ProposalBoard
                proposals={pendingProposals}
                currentIndex={boardIndex}
                onIndexChange={setBoardIndex}
                detail={activeDetail}
                busy={busy}
                hasAnyProposal={proposals.length > 0}
                autonomousEnabled={autonomousOn}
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
                onApply={(entry) => void handleApply(entry)}
                onAdjust={setAdjustTarget}
                onReject={(entry) => void handleReject(entry)}
                onEvaluate={(entry) => void handleEvaluate(entry)}
              />
            )}
          </div>
        </div>
      </div>

      {adjustTarget && (
        <AdjustProposalDialog
          proposalTitle={adjustTarget.title}
          proposalDescription={adjustTarget.description}
          proposalEvidence={adjustEvidence}
          submitting={submittingRevision}
          onClose={() => setAdjustTarget(null)}
          onSubmit={(note) => void handleSubmitRevision(note)}
        />
      )}

      {/* 设计稿（25）：操作反馈在**顶部居中**，不在右侧。 */}
      {toast && <Toast message={toast} type={toastType} onClose={() => setToast(null)} position="top-center" />}
    </>
  );
};

export default WorkshopView;