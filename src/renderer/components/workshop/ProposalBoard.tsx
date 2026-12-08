/**
 * 进化工坊「待处理」—— 对应设计稿的「待处理」tab（引擎侧的 today 模式）。
 *
 * 形态：左右箭头 + 中间一张大详情卡 + 底部一条可横向滚动的缩略卡。
 * 展示**全部提案**（不只是待处理的），这样已应用/已拒绝的也能翻回来看；
 * 初始选中哪条由上层决定（上层默认落在第一条待处理上）。
 *
 * 几条引擎侧的硬约束，界面上必须如实反映，别自作主张补交互：
 * - 提案状态是**单向门**：pending 变成 applied/rejected 之后不可逆，引擎源码里是
 *   `Only pending proposals can be ...` 硬校验。所以终态卡片上**不给**「恢复待审核」，
 *   toast 上**不给**「撤销」——「采纳」是真的写了盘、改了技能文件，撤销等于回滚文件。
 * - 详情里的目标、证据、版本号都来自 inspect，列表接口不给（manifest 只有
 *   title/description）。拿不到就按缺省显示，别拿列表字段冒充详情。
 * - 「修改要求」不回显：requestRevision 的 instructions 只作为一条聊天消息进会话记录，
 *   提案上没有任何字段能读回来。与其编一段假回显，不如不显示。
 * - 卡片上**不预览正文**（设计稿如此）。正文在「看板」tab 的详情里看。
 */
// 空态的「开启」按钮箭头走项目图标字体（见下方 `icon-Nw_icon_youshangjiantou`），
// 所以这里不再需要 heroicons 的 ArrowUpRightIcon。
import React, { useEffect, useRef, useState } from 'react';

import type { SkillProposalInspectResult, SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import { ANCHORED_POPOVER_TRANSITION_MS, AnchoredPopover } from '../common/AnchoredPopover';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import {
  AuthorLine,
  KindBadge,
  PROPOSAL_ACTION_BUTTON_CLASS,
  proposalActionBlockedClass,
  type ProposalActionBlockedReason,
  ProposalStatusIndicator,
} from './ProposalChrome';
import {
  BOARD_CARD_COLUMN_CLASS,
  BOARD_CARD_GUTTER_CLASS,
  displayProposalChangeNote,
  displayProposalDescription,
  displayProposalHeading,
  displayProposalSkillName,
  optimizedDimensionCount,
  shouldShowScanBar,
} from './proposalView';
import { ScanDetailContent } from './ScanDetailContent';
import { WorkshopScanningStage } from './WorkshopScanningStage';

interface ProposalBoardProps {
  /** **只含待处理提案**，按上层给的顺序（引擎按 updatedAt 倒序） */
  proposals: SkillProposalManifestEntry[];
  currentIndex: number;
  onIndexChange: (index: number) => void;
  detail: SkillProposalInspectResult | null;
  busy: boolean;
  /** 引擎未 running：按钮组整组换成「扫描中…」加载行（写操作都要引擎）。
      running 后自动换回按钮组——按钮回来了本身就是「可以操作了」的提示，不另弹。
      【2026-10-26 文案】界面说「扫描中…」不说「引擎启动中…」——用户不知道啥叫引擎
      （他原话：「这块引擎启动中改成扫描中，合理。用户不知道啥叫引擎」）。
      技术侧仍是「等引擎 running」这件事，**只有写法变了，触发条件没变**。 */
  engineStarting?: boolean;
  /** 当前提案的 inspect 在飞：按钮点亮靠 revisionHash（只在 inspect 结果里），
      引擎侧 workshop lease 冷态串行时这能跑好几秒（2026-10-25 真机 8.4s），
      期间按钮全灰又没说法 —— 换成「正在读取提案…」加载行（与引擎启动同一方案）。 */
  detailLoading?: boolean;
  /** 顶栏「自主进化」开关是否开着。没开时的空态是设计稿 26 的缺省引导，版式完全不同。 */
  autonomousEnabled: boolean;
  /** 顶栏「自主进化」开关的值还没读到（设置与列表同一次才回来）。此时空态按
      「扫描中」显示，而不是引导版式 —— 理由见空态分支处那段注释（2026-12-01）。 */
  settingsUnknown?: boolean;
  /** 空态里「开启」按钮的回调（设计稿 26）。**走的是顶栏开关同一个 handler**，
      点它跟拨顶栏那个开关完全等价 —— 所以空态这个按钮是**真 CTA 不是说明**。 */
  onEnableAutonomous?: () => void;
  /** 【已停用，2026-12-01】列表首拉不再有独立的加载态（`settingsUnknown` 期间按扫描中显示）。
      prop 先留着不删：调用点传了它，删 prop 要同步改三处调用，且看板 tab 的 `ProposalList`
      仍在用同名 prop。工坊这边读都不读。 */
  listLoading?: boolean;
  /**
   * 当前这条提案的修订 run 正在执行（2026-10-29）。锁的范围与 `busy` 一致：
   * 修订 run 期间引擎持有 target lease，「采纳 / 不采纳」同样会撞，inspect 还会等满
   * 5 秒后抛（用户报的「这块数据没显示」就是这个）。详见 `ProposalDetail` 的同名 prop。
   */
  revisionRunning?: boolean;
  onUse: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  /** 「修改」被锁时点下去的回调（用户要求「禁用 + 点击时给消息」，见 ProposalDetail）。 */
  onAdjustBlocked?: () => void;
  /** 「采纳 / 不采纳」被锁时点下去的回调（1130 用户口径，与 ProposalDetail 同款，理由见那边）。 */
  onActionBlocked?: (reason: ProposalActionBlockedReason, proposalId: string) => void;
  onSkip: (entry: SkillProposalManifestEntry) => void;
  /**
   * 【2026-12-07 用户定方案】卡片**上方**的内容（现在放的是「N 个 SKILLS 等待中」计数行）。
   *
   * 背景：计数行原来在 `WorkshopView` 里、是网格的独立一行（第 3 行）。网格会把多出来的高度
   * 平分给每一行，计数行被撑高（一行文字 24px 被撑到 120px），窗口越高离卡片越远。
   *
   * 用户定的修法：「卡片层底下再整一个 div 盒子，把标题跟卡片都包住，这个 div flex 居中」，
   * 随后补充「这块整体得居中」。⇒ 计数行从这里传进来，与卡片在**同一个盒子**里：
   * 盒子在剩余高度里整体居中，计数行到卡片的距离固定 20px（由盒子内部给，不经过网格），
   * 计数行自身保持内容高度。不传时（0 条待处理）这里什么都不渲染，与改前一致。
   */
  header?: React.ReactNode;
}

// 引擎侧没有「人」的概念，起草者统一写产品名，别造一个假作者。
// （常量与组件都挪到了 `ProposalChrome.tsx`，与「看板」详情共用。）

/**
 * 底部缩略卡的三段文字规格。**选中态和未选中态只有颜色不同**（各降一档：
 * 标题 T1/T4、中文名 T3/T4、描述 T4/T5），字号字重行高字距完全一样，所以抽成常量共用——
 * 两处各写一遍，改一处漏一处是最容易出的错。
 *
 * ⚠️ 2026-10-23 多出中间**中文名**那行（用户要求「标题都改成英文」后，英文进了标题、
 * 中文名没地方去了 —— 设计稿里本来就是两行标题）。行高按截图量的是 18px、字号 12px，
 * **跟描述同档**（`d:/tmp/wsmeasure/thumb1.png`，原图 3 倍放大：四行文字行距均匀 ≈19px）。
 * 颜色比描述深一档：截图里中文名跟未选中态的标题几乎同深，描述明显更浅。
 * ⚠️ 三行行高加起来 24 + 18 + 36（描述 line-clamp-2）= 78，加 `gap-1`×2 = 8、
 * 再加 `p-4` 上下 32 = **118** ⇒ 卡片高度必须从 `h-24`（96）抬到 `h-[120px]`，
 * 否则第四行会被卡片底边切掉。**动其中任何一行的行高，都要回头核对这个 120。**
 */
const THUMB_TITLE_CLASS = 'truncate text-[14px] font-medium leading-[22px] tracking-[0.05em]';
const THUMB_NAME_CLASS = 'truncate text-[12px] font-normal leading-[18px]';
const THUMB_DESC_CLASS = 'line-clamp-2 text-[12px] font-normal leading-[18px]';

/**
 * 扫描结果条的**第一个文本**（2026-12-03 用户定案：**写死**，不随状态变化）。
 * 原话：「8维质量体检已通过！比如这个，代表本次审阅的梳理」「不是，写死的，这个文本」。
 * ⚠️ 「8 维」是这句话里的固定说法，不是从引擎数据算出来的 —— 别去接字段。
 */
const SCAN_OUTCOME_HEADLINE = '8维质量体检已通过！';


/**
 * 扫描结果条左侧的图标（2026-12-03 用户定案）：**只有成功一种**。
 * 原话：「这块前面的icon只有一个success，因为失败压根都不会扫描出来，另外两个状态不考虑了」
 * ⇒ 不按扫描结果分支，固定渲染全局 `EmployeeIcon` 的 `Success`
 *   （= `icon-NC_icon_tianjiawancheng1`），16×16，颜色 `#10B981`（用户给的）。
 * ⚠️ 别再加回「按 scanState 分错误 / 警告」的映射 —— 那两种状态不会出现在这张卡上。
 * ⚠️ 颜色只能走 `className` —— 全局 `EmployeeIcon` 是单色图标（`fill="currentColor"`），不收 `style`。
 */
const ScanOutcomeIcon: React.FC = () => (
  <EmployeeIcon name={EmployeeIconName.Success} className="h-4 w-4 shrink-0 text-[#10B981]" />
);

/**
 * 底部三个操作按钮的规格与「看板」详情共用（`ProposalChrome.tsx` 的
 * `PROPOSAL_ACTION_BUTTON_CLASS`）：上下 padding 5px、左右 16px、圆角 8px、
 * 字号 14px / 字重 400 / 行高 22px。按钮之间 12px 在按钮行的 `gap-3` 上。
 * 底色/边框/悬停留给调用点：主按钮（采纳）设计稿给的是 `#181818` 底 + `#FFFFFF` 字，
 * 对应主题 `bg-foreground` + `text-background` 这组反色对，**不写死**（要跟主题一起翻）。
 */

/** 空态插画，两倍图（560x373），显示按逻辑尺寸 280x187 给。
    ⚠️ 2026-10-28 加了**深色版** `normalBlack.webp`（用户给）。这两张是**同一个画板导出的
    深浅两版**，不是两张不同的画：整图比例 1.501 vs 1.500、内容 bbox 比例 1.623 vs 1.628，
    逐项对得上 ⇒ **尺寸类可以原样共用**（含 `max-[960px]` 那档 196×131），只换图源。
    与 hero 那两张不同（那两张比例差 2.6 倍、裁切轴相反），别把这一套推论搬过去。
    显隐由 `index.css` 里 `.workshop-empty-illustration--*` 的规则切，组件不读主题 state。 */
const EMPTY_IMAGE = `${import.meta.env.BASE_URL}skill/normal.webp`;
const EMPTY_DARK_IMAGE = `${import.meta.env.BASE_URL}skill/normalBlack.webp`;

/** 缩略卡右上角「选中」角标（2026-10-23 用户给的设计素材，逻辑尺寸 38×38）。
    同目录 `WorkshopView.tsx` 的 `BANNER_IMAGE` / `ILLUSTRATION_IMAGE` 一个写法：
    `public/` 下的资源用 `import.meta.env.BASE_URL` 拼，别写死 `/skill/...`
    （打包后 html 不在站点根目录时写死的路径会 404）。 */
const SUPERSCRIPT_IMAGE = `${import.meta.env.BASE_URL}skill/superscript.webp`;

const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const ProposalBoard: React.FC<ProposalBoardProps> = ({
  proposals,
  currentIndex,
  onIndexChange,
  detail,
  busy,
  engineStarting,
  detailLoading,
  autonomousEnabled,
  settingsUnknown,
  onEnableAutonomous,
  listLoading: _listLoading,
  revisionRunning,
  onUse,
  onAdjust,
  onAdjustBlocked,
  onActionBlocked,
  onSkip,
  header,
}) => {
  const total = proposals.length;
  const safeIndex = total === 0 ? 0 : Math.min(Math.max(currentIndex, 0), total - 1);
  const current = total === 0 ? null : proposals[safeIndex];

  const stripRef = useRef<HTMLDivElement | null>(null);
  const thumbRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // 卡条隐了滚动条，鼠标拖拽就是唯一的横向位移方式（滚轮/触控板照旧可用）。
  const stripDragRef = useRef<{ pointerId: number; startX: number; startScroll: number; moved: boolean } | null>(
    null,
  );
  // 拖完紧跟着触发的那次 click 要吃掉，否则一松手就顺手选中了一张卡。
  const suppressThumbClickRef = useRef(false);

  // 「8维质量体检详情」浮层开 / 关（2026-12-03）。
  const [scanDetailOpen, setScanDetailOpen] = useState(false);
  // 【2026-12-04】弹层外壳是通用组件 `common/AnchoredPopover`，位置测量在它内部完成，
  // 这里只需要给出三个引用：触发按钮、纵向基准（扫描结果条）、弹层挂载的容器。
  const scanDetailAnchorRef = useRef<HTMLButtonElement | null>(null);
  const scanDetailBarRef = useRef<HTMLDivElement | null>(null);
  // 挂载容器 = 卡片列**外面**不滚动的那一层。⚠️ 不能用卡片列本身：它会滚动，
  // 滚动区域会裁掉超出的内容，弹层右侧会被切掉一条（12-04 用户截图）。
  const scanDetailContainerRef = useRef<HTMLDivElement | null>(null);
  // 切到另一条提案时自动收起：浮层是盖在卡片上的，不收起的话它会一直挡着新卡片的内容。
  // 数据目前是写死的，但交互上应与「每条提案各有各的详情」保持一致。
  const currentId = current?.id;
  useEffect(() => {
    setScanDetailOpen(false);
  }, [currentId]);

  // 切换提案时把选中的缩略卡滚到中间，跟设计稿的 align() 一致。
  useEffect(() => {
    const strip = stripRef.current;
    const el = thumbRefs.current[safeIndex];
    if (!strip || !el) return;
    strip.scrollTo({
      left: el.offsetLeft - (strip.clientWidth - el.clientWidth) / 2,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [safeIndex, total]);

  /**
   * 列表 / 设置还在拉、且没有任何提案时，主区显示什么。
   *
   * 【2026-12-01 用户口径】**只有两种状态：未开启的引导版式、扫描中。**
   * 原话：「我们只有开启扫描，扫描中的情况没有这种状态」—— 原来那套
   * 「转圈 + 正在加载提案… / 稍候」的加载态整个删掉。
   *
   * ⚠️ 但**不能直接删分支了事**：`settings`（自主进化开没开）与列表是同一时刻才回来的，
   * 拉回来之前 `autonomousEnabled` 恒为 false。少了这道闸，已开启的用户每次进工坊都会
   * 先闪一帧「开启自主进化」引导版式、再跳成扫描舞台（引擎冷启动时能闪一两秒）。
   * 所以口径是：**还没读到开关值之前，按「扫描中」显示** —— 不替用户下「没开」的结论，
   * 也正好就是「扫描中」这一种状态本身。
   * 关着开关的用户：`settings` 一回来（引擎热时 ~50ms）就落到引导版式。
   */
  if (!current) {
    if (settingsUnknown) {
      return <WorkshopScanningStage />;
    }
    // ⚠️ 2026-10-26 `-translate-y-[60px]`：**空态整块不在容器的正中，而是往上抬 60px**。
    // 用户原话：「这块并不是上下去居中的，整体向上偏移 60px」「直接按照我给你的 class，向上 60px」。
    // 跟设计稿对得上：稿子里这段内容的中心比可用区中心**高约 60~70px**（我从设计稿截图量的），
    // 即设计本来就是偏上的，`justify-center` 的严格居中是错的。
    // ⚠️ 加在**这个根 div**（两套空态共用它）上，所以「正在加载 / 开启自主进化」
    // 两套抬升量一致，切换时不会跳。用 transform 不用 padding：只想挪视觉位置，不想动 flex
    // 的居中基准，也不想让容器高度跟着变。**要撤掉直接删这个类即可。**
    // ⚠️ **2026-10-27 起这条只对非扫描舞台生效**：已开启时主区是
    // 「文案轮播 + 扫描动画」，它自己按主区正中排（264×36 卡片 + 30px + 动画），
    // 再抬 60px 会整体偏上。
    // ⚠️ **2026-10-28：`px-8` 也归到同一支条件里**（扫描舞台时不加）。
    //   舞台自己要「左右各 150px」（用户原话），如果这里再叠 32，实际就成了 182，不是他要的数。
    //   另外这 32px 还会顺带改掉舞台的可用宽 ⇒ 盒子（视频）跟着缩小，与设计比例对不上。
    //   ⇒ 扫描舞台那支不挂 `px-8`，留白**只由舞台自己给**（`index.css` 的 `.workshop-scan-stage`）。
    return (
      <div
        className={`flex h-full flex-col items-center justify-center text-center${
          autonomousEnabled ? '' : ' -translate-y-[60px] px-8'
        }`}
      >
        {/* 设计稿（26）：自进化没开时是指引，不说「没有数据」——因为「没有」正是开关关着造成的，
            光说没数据用户不知道下一步该干嘛。
            ⚠️ 2026-10-26 照设计稿重做这一套，四处改动：
            ① **去掉虚线外框** —— 设计稿里插画直接悬空，没有那个 176×146 的框；
            ② 插图抬到与「已开启」空态同档的 280×187（去掉框后原来的 118 太小）；
            ③ 文案逐字照设计稿（标题尾「SKILL」前无空格、副文案尾写「Skill」）；
            ④ 按钮从「打开右上角…」的长句静态胶囊改成设计稿的**「开启」实心按钮**。
            另删掉设计稿里没有的那行灰字「开启后由系统自动扫描，无需手动操作」。 */}
        {!autonomousEnabled ? (
          <>
            <img
              src={EMPTY_IMAGE}
              alt=""
              aria-hidden="true"
              className="workshop-empty-illustration--light pointer-events-none h-auto w-[240px] shrink-0 select-none max-[960px]:w-[196px]"
            />
            <img
              src={EMPTY_DARK_IMAGE}
              alt=""
              aria-hidden="true"
              className="workshop-empty-illustration--dark pointer-events-none hidden h-auto w-[240px] shrink-0 select-none max-[960px]:w-[196px]"
            />
            {/* 标题规格（用户 2026-10-26 二次确认，来自设计稿标注）：
                PingFang SC / **22px** / 字重 **500** / 行高 **32px** / 字距 0 / 文字-T1。
                改前是 `text-xl font-semibold`（20px / 600）—— 设计稿比它**大一号、轻一档**。
                颜色仍走 `text-foreground` 不写死 `#000000`：设计稿标的就是「文字/T1」，
                本模块既定口径是「**T1 走 token、T2 以下写精确值**」（先例见本文件 :506 与
                `AdjustProposalDialog.tsx` 的对话框标题）。
                `max-[960px]:text-lg` 是原来的窄屏档，保留；它的行高（28px）会盖掉宽屏的
                `leading-8`，靠的是 Tailwind 把响应式变体统一排在 base utilities 之后。 */}
            <h3 className="text-[22px] font-medium leading-8 text-foreground max-[960px]:text-lg">
              开启自主进化，让经验沉淀为SKILL
            </h3>
            {/* 副文案规格（用户 2026-10-26 二次确认）：PingFang SC / **14px** / 400 / 行高 **24px** / 字距 0 / 文字-T3。
                改前是 `text-[13px] leading-[20px] text-secondary`。
                颜色按本模块口径**写精确值**（T2 以下不套 token）：T3 = `#585858` —— 仓内已有先例
                （下方计数行的「当前第」就是 `text-[#585858]`）。
                上下间距：**上 8px**（`mt-2`，与改前一致）、**下 24px**（落在下面按钮的 `mt-6` 上，原 `mt-5` 是 20）。 */}
            <p className="mt-2 w-[min(100%,max(420px,41.18%))] text-[14px] leading-6 text-[#585858]">
              开启后，系统将自动分析会话，发现可复用的工作方法并生成Skill
            </p>
            {/* ⚠️ 2026-10-26 这是个**真按钮**：设计稿给的是「开启」这个动作，不是说明文字。
                点了直接开自主进化（`onEnableAutonomous` = WorkshopView 的 `handleToggleAutonomous`，
                与顶栏那个开关同一条链路、同样有 1s 防抖和「已开启自主进化」提示）。
                **上一版注释里「做成 button 就是个假按钮」的前提已经不存在了** —— 那时它写的是
                「打开右上角开关，即可开始」，确实没有可执行的动作；现在文案就是动作本身。
                箭头图标按用户点名用项目图标字体 `Nw_icon_youshangjiantou`（public/iconfont，index.html 已引入）。 */}
            {/* 按钮规格（用户 2026-10-26 二次确认）：**92×36** / 圆角 99px / 内边距 **6px 20px** / gap **8px**。
                底色标「文字/T1」`#000000`、文字标「右侧/bg」`#FFFFFF` —— 这俩就是主题的反色对，
                走 `bg-foreground` + `text-background`，**不写死**（要跟主题一起翻）。
                文字 PingFang SC / 14px / 500 / 行高 24px / 字距 0 ⇒ `text-sm font-medium leading-6`。
                ⚠️ **高度和宽度是对得上的，别再单独动其中任何一个**：
                高 = 6 + 24 + 6 = **36** ✓；宽 = 20 + 16(icon) + 8(gap) + 28(「开启」两字) + 20 = **92** ✓。
                改前是 `gap-1.5 py-2.5`（6px / 10px ⇒ 高 44、gap 差 2px），两个都不对。 */}
            <button
              type="button"
              onClick={onEnableAutonomous}
              className="mt-6 inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-1.5 text-sm font-medium leading-6 text-background transition-opacity hover:opacity-90"
            >
              {/* 图标 16×16、与文字间距 8px（就是上面那个 `gap-2`）。
                  用 `h-4 w-4` 把方块钉死，别让图标字体的行高/基线去影响按钮高度
                  —— 侧边栏那批图标字体是同一写法。 */}
              <i
                className="iconfont icon-Nw_icon_youshangjiantou inline-flex h-4 w-4 shrink-0 items-center justify-center text-[16px] leading-none"
                aria-hidden="true"
              />
              开启
            </button>
          </>
        ) : (
          /* 【2026-10-27 产品口径】「点击开启的时候才切换，展示」——
             点开启 ⇒ `autonomousEnabled` 立刻变 true ⇒ 主区当场换成「文案轮播 + 扫描动画」，
             之后**一直保持**（系统开着就在扫），关掉开关才回到引导版式。
             ⚠️ 所以判据是「已开启」，**别看 `scanning`**：
             那一枪要等引擎硬重启（实测 ~50s）才发得出去，且扫完就落，动画会一闪就没。

             【2026-10-29 产品口径变更】**「待处理的提案都看完了」那一套整个删了**。
             用户原话：「如果扫描没数据就展示这个：加载扫描中的……不要显示这些：
             待处理的提案都看完了 / 新提案会在下一轮扫描后出现在这里，也可以切到「看板」回看已处理的记录。」
             ⇒ 已开启、但**没有待处理提案**（不管是库里一条都没有，还是全都处理完了）时，
               一律停在扫描舞台这一屏；扫到新提案自然被上层 `pendingProposals` 顶掉。
             ⚠️ 这条同时把 `hasAnyProposal` 这个 prop 的用处抹平了（原来它专门用来分
             「还没扫出提案」和「处理完了」两种空态），所以那个 prop 已从本组件删掉，
             `WorkshopView` 不再传。**别为了「以后可能要用」再把它加回来。** */
          <WorkshopScanningStage />
        )}
      </div>
    );
  }

  const move = (delta: number) => {
    const next = safeIndex + delta;
    if (next < 0 || next >= total) return;
    onIndexChange(next);
  };

  // 拖拽滚动用 pointer capture：指针滑出条子外也不会丢事件。
  // ⚠️ **capture 只能在「确认是拖动」之后设，绝不能在 pointerdown 里设**（2026-10-23 修）：
  // 一旦 pointerdown 就 `setPointerCapture`，**`click` 的目标会被定成捕获元素（= 条子本身）**，
  // 子按钮的 `onClick` 永远不会触发 —— 点缩略卡换不了卡就是这个原因，
  // 而且 `pointerup` 里再 release 也来不及（目标已经定了）。
  // 无头台实测（`d:/tmp/dotlab/clicktest.cjs`，真实输入事件）：
  //   pointerdown 设 capture → `click` 落在条子上，卡片 `onClick` 0 次命中（**跟条子有没有
  //   负边距无关，`-mx-6` 那版和没有负边距那版一样坏**，所以这不是版式改动引入的）；
  //   推迟到拖动那一步再设 → 纯点击的 `click` 正常落在按钮上。
  // 拖动那条路径本来就要吞掉 click（`suppressThumbClickRef`），捕获迟早都行。
  const handleStripPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const strip = stripRef.current;
    if (!strip) return;
    suppressThumbClickRef.current = false;
    stripDragRef.current = { pointerId: e.pointerId, startX: e.clientX, startScroll: strip.scrollLeft, moved: false };
    // 拖拽期间必须关掉 scroll-snap：snap 会在每次 scrollLeft 赋值后重新评估吸附点，
    // 跟拖拽打架，手感就是「拽不动 / 一顿一顿」。松手时恢复，让它自己吸到最近的卡。
    strip.style.scrollSnapType = 'none';
  };

  const handleStripPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const strip = stripRef.current;
    const drag = stripDragRef.current;
    if (!strip || !drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    // 4px 以内当点击，超了才算拖——不然手一抖就把点选吃掉了。
    if (Math.abs(dx) > 4 && !drag.moved) {
      drag.moved = true;
      // 越过阈值、确认真是在拖了，**这时候才捕获**。此刻 click 的归属已经注定被吞，
      // 捕获不会再多损失什么，但换来的是指针滑出条子外也不丢 move/up。
      strip.setPointerCapture(e.pointerId);
    }
    if (drag.moved) strip.scrollLeft = drag.startScroll - dx;
  };

  const handleStripPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const strip = stripRef.current;
    const drag = stripDragRef.current;
    if (!drag) return;
    if (strip?.hasPointerCapture(e.pointerId)) strip.releasePointerCapture(e.pointerId);
    // 恢复 snap：松手后自动吸到最近的一张卡。
    if (strip) strip.style.scrollSnapType = '';
    suppressThumbClickRef.current = drag.moved;
    stripDragRef.current = null;
  };

  const record = detail?.record ?? null;
  const isPending = current.status === 'pending';
  // 写动作要带乐观锁哈希，哈希只从 inspect 拿。拿不到就禁用，别硬发。
  // 2026-10-29：修订 run 执行中一并算作不可写（理由见 props 里 `revisionRunning` 的注释）。
  const canAct = isPending && !busy && !revisionRunning && Boolean(detail?.revisionHash);
  // 【1130】置灰时点了要说「为什么」，与 ProposalDetail 同款（判定顺序见 ProposalChrome）。
  const blockedReason: ProposalActionBlockedReason = revisionRunning
    ? 'revision-running'
    : !detail?.revisionHash
      ? 'revision-hash-missing'
      : 'busy';
  // `extraText`（evidence/goal 那段补充说明）2026-10-23 已按用户要求**去掉**：
  // 卡片里不再有第二个文本段落，描述区自己固定高 + 滚动来兜长文案。

  return (
    <div className="workshop-board flex min-h-0 flex-col">
      {/* 卡片区自己滚：高度不够时先滚卡片，底部缩略条始终留在原地。
          整条链路都是 flex 纵列，大卡走 flex-1 **拉伸填满可用高度**——
          2026-10-23 去掉了写死的 min-h-[355px]：窗口高时卡下方会空一截，
          把缩略条推得离卡片很远。
          ⚠️ **2026-10-23 补 `overflow-x-hidden`**（用户：「在 682 的时候有个横向滚动条去掉」）。
          · 成因：`overflow-y: auto` 会把 `overflow-x` 一起算成 `auto`，于是**任何**横向溢出
            都变成滚动条；本层里的横向溢出只有一处 —— 左右翻页箭头挂在卡片列外侧
            `-left/-right-[92px]`，而卡片列是 `w-[min(100%,max(540px,52.94%))]` **居中**的
            ⇒ 窗口宽 682 时（内容区 682 − 根容器 `px-6` 48 = 634，卡片列两侧各约 47px）
            箭头探出约 **45px** ⇒ 冒出横向滚动条。**宽屏下箭头落在容器内，不溢出，所以看不见这问题。**
          · 缩略条那条 `-mx-6 px-6` **不是**成因：它的父级自带 `px-6`，负边距正好吃掉，不溢出。
          · ⚠️ **代价（已知，未处置）**：窄屏下箭头同样被裁掉 —— 它本来就已在容器外，
            裁了之后**彻底不可见也点不到**（宽屏不受影响）。要不要给窄屏另做处置
            （把箭头收进容器 / 改成上下按钮）**等他表态**，别自己动。
          · 别用 `overflow-hidden` 一把梭 —— `overflow-y` 还得是 `auto`，卡片区要高时能滚。 */}
      {/* 【2026-12-04 重定】本层是网格卡片行的直接子项：那一行现在最小 100px
          （`index.css`），窗口矮时会被压到最低 100px —— 所以本层必须 `min-h-0`，否则它有
          内容最小高度下限、压不下去，整页就会出滚动条。它只负责把高度往里传，自己不滚动。
          【2026-12-08】本层**不需要层级**：「8维质量体检详情」弹层现在渲染到 `document.body`、
          用 `fixed` 定位（见 `AnchoredPopover` 文件头），不再挂在本层里面，
          所以这里不用为了弹层加 `z-*`。下面的 `AnchoredPopover` 只是在 JSX 里写在这里，
          实际渲染位置在页面最外层。 */}
      <div ref={scanDetailContainerRef} className="relative flex min-h-0 flex-1 flex-col">
        {/* 【2026-12-07 用户定方案】把「计数行 + 卡片」包进同一个盒子，在剩余高度里**整体纵向居中**。
            · 盒子吃满外层高度（`flex-1 min-h-0`），`justify-center` 让里面的内容整体居中；
            · 计数行与卡片之间的 20px 由盒子内部给（`header` 自带 `mb-5`），不再经过网格的间距行，
              所以窗口再高，计数行自身也不会被撑高；
            · 多出来的高度上下各半 —— 这是用户要的「整体居中」（上一版把内容顶到上面，被否）。
            【2026-12-08 用户定方案】**宽度、居中、左右留白只由这一个盒子管**（「按道理放到一个
              div 盒子里面，控制一个外面的 div 盒子就行了」）。此前计数行和卡片**各带一套**
              「列宽 + 内边距」，窗口缩小时两套收缩方式不同 ⇒ 左右边界对不齐。
            ⇒ 现在：本盒子 = 定宽（`BOARD_CARD_COLUMN_CLASS`）+ 居中（`mx-auto`）+ 左右留白 24px
              （`BOARD_CARD_GUTTER_CLASS`，给卡片阴影留的地方）；计数行与卡片**撑满盒子的内容宽**，
              自己不再定宽、不再留白。窗口怎么缩，两者永远同宽、同左右边界。
            ⚠️ 盒子左右各 24px 的留白是给**卡片阴影**的，计数行因此和**卡片本身**左右对齐 —— 这正是
              用户要的（「卡片里面有个内 padding，所以上面的标题也要加一个内 padding」）。
            ⚠️ 弹层（下面的 `AnchoredPopover`）挂点仍在这个 `relative` 外层上，**不在**盒子里 ——
              盒子会随内容移动，挂进去弹层位置会跟着跑。 */}
        <div
          data-workshop-board-stage="true"
          className={`flex min-h-0 flex-1 flex-col justify-center ${BOARD_CARD_COLUMN_CLASS} ${BOARD_CARD_GUTTER_CLASS}`}
        >
          {header}
        {/* 详情大卡 + 左右箭头，只在有上/下一条时可用。
            卡片列宽走 BOARD_CARD_COLUMN_CLASS（`min(100%,max(540px,52.94%))`，跟 WorkshopView 的计数行共用同一个类，
            左右边界才始终对齐）。箭头挂在**卡片列自己的**左右外侧 96px 处——
            不能让它们贴外层容器边缘：卡片列是居中的，贴边缘会离卡片两百多像素远。
            列本身也走 flex-1，好让下面那张大卡把剩余高度吃满。
            ⚠️ **2026-10-26 这一层没有再挂 `min-h-0`**：截断问题最后是在**卡片自己身上**
            解决的（卡片 `min-h-0 + overflow-y-auto`，见 article 上的注释——那里记了绕过的三版）。
            本列保留 `flex-1` + 默认 `min-height: auto` 即可：卡片已经是滚动容器、高度不会
            超出容器，本列自然也不会溢出。**别再把 `min-h-0` 加回来**，那样卡片会被压到
            内容以下、内容重新溢出（第一版的老毛病）。
            ⚠️ **2026-12-03 改口径**：卡片高度改为「上下拉伸」（用户要求），上面那条
            「别挂 `min-h-0`」不再适用 —— 本列必须 `min-h-0` 才允许被压到内容以下，
            卡片才能在矮窗口里跟着变矮（内容在卡内滚动），而不是把缩略条顶出屏幕。
            上一层的 `flex-1` 把网格行的高度传下来，本层再传给卡片。
            【2026-12-04 重定（用户口径）】卡片**固定 360px 高**，滚动发生在**本列**里：
            「给这块盒子设置一个最小高度 100、最大 360，里面的卡片固定 360px，只有里面的这部分
            滚动，外面的整个界面不滚动」。
            ⇒ 本列高度 = 网格卡片行（100 ~ 360px），`overflow-y-auto`：窗口矮时卡片露不全，
              在本列里上下滚动查看；整页不出滚动条。
            ⚠️ **不要给本列加 `justify-center`**：卡片比本列高时，居中会让卡片的顶部被推到
              可滚动区域之外、永远滚不到（12-04 试过）。卡片必须从本列顶部开始排。
            ⚠️ 弹层**不挂在这一列**（它比卡片宽，会被这一列的滚动裁剪），挂在外面那一层。 */}
        <div className="workshop-board-column workshop-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
        <button
          type="button"
          onClick={() => move(-1)}
          disabled={safeIndex === 0}
          hidden={safeIndex === 0}
          aria-label="上一条提案"
          // 设计稿（2026-10-23）：32×32 / 圆 / `background: #FFFFFF` /
          // `box-shadow: 0px 4px 12px 0px rgba(18,33,112,0.08)`（原来是 40×40 + `shadow-elevated`）。
          // 底色保留 `bg-surface`（浅色下 = `#FFFFFF`，深色下会翻成深色卡片色）——
          // 写死白底在深色主题上会变成一块刺眼的白圆。
          // 阴影写**精确值**：设计给的是**带蓝调**的 `rgba(18,33,112,…)`，主题的 `shadow-elevated`
          // 是黑色两层（`0 4px 12px rgba(0,0,0,.1), 0 1px 3px rgba(0,0,0,.04)`），又重又偏灰，不是这个。
          // `padding: 0` 不用写：Tailwind preflight 已经把 button 的 padding 归零了。
          //
          // 2026-10-23 用户补的两条：
          // ① **与卡片的间距 60px**（原来 `-left-24` = 96px，减去按钮自身 32px，实际间隙 64px）
          //    ⇒ `left = -(60 + 32) = -92px`。右侧那颗镜像同值。
          // ② **与卡片的翻页角色不同**：右侧贴的是「选中态」（16px/0.12 阴影 + icon `#000000`），
          //    左侧贴的是「未选中态」（12px/0.08 阴影 + icon `#868686`）。设计稿给的就是两套值，
          //    不是同一颗按钮的两种写法 —— 所以这两颗现在**底色同、阴影与 icon 色都不同**，
          //    别当成手滑去「对齐」成一样。
          //
          // icon 色：左侧写**精确值** `text-[#868686]`（中性灰，设计稿原值，在深浅两套主题上
          // 都可读）；右侧保持 `text-foreground` —— 那边设计稿给的是纯黑，写死黑在深色主题的
          // 深色卡面上直接看不见（与卡片标题同一个判断，见下方 h2 的注释）。
          // 因为底色已经是最深档，原来的 `hover:text-foreground` 成了 no-op，hover 反馈改走
          // `hover:bg-surface-raised`（全仓同类圆按钮的口径，见 CoworkView 的头部按钮）。
          className="workshop-card-arrow absolute -left-[92px] top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-surface text-[#868686] shadow-[0px_4px_12px_0px_rgba(18,33,112,0.08)] transition-colors hover:bg-surface-raised disabled:opacity-25 max-[960px]:hidden"
        >
          <i className="iconfont icon-NC_icon_jiantouzuo text-[16px] leading-none" aria-hidden="true" />
        </button>

        {/* 【2026-12-04 重定】大卡的**留白层**：只负责左右各留 24px（`px-6`）给卡片的外阴影 ——
            外面那一列会滚动、会裁掉溢出的内容，不留边的话阴影会被切成直边。
            ⚠️ 它**不再决定高度、也不滚动**（上一版把高度范围和滚动放在这里，已按用户口径挪到
              外面那一列 `.workshop-board-column`）。不写 `shrink-0`：窗口矮时它要跟着外面
              一起被压，卡片才能正常滚动。 */}
        {/* 【2026-12-08】左右留白（24px）与定宽**已上移到居中盒子**（`data-workshop-board-stage`），
            计数行与卡片共用那一处 ⇒ 这里不再带 `BOARD_CARD_GUTTER_CLASS`，卡片直接撑满盒子的内容宽。
            下面关于「留白给阴影」的说明仍然成立，只是落点换到了外面那一层。 */}
        <div className="workshop-board-card-viewport flex flex-col">
        <article
          // key 跟着提案走，切换时重放一次淡入，视觉上能看出换了一条。
          key={current.id}
          // `relative z-10`：`relative` **必须留**（选中角标 `absolute` 的包含块就是这张卡），
          // `z-10` 现在其实**没有对照物了** —— 它原本是为了压住 WORKSHOP 外层那层主色氛围光，
          // 而那两层氛围光 2026-10-23 已按用户要求删掉（见 WorkshopView 顶部的注释）。
          // 留着不是为了好看，是**万一氛围光回来**不用再想起来加一次。别当成多余类删掉。
          // 卡片底色按设计稿：白底 + 两片极淡的角部雾（左下紫、右上蓝），
          // `bg-surface` 给 background-color、`bg-[radial-gradient(...)]` 给 background-image，两者叠加。
          // ⚠️ 紫色 `#8d34db` 主题里**没有对应 token**（primary 是 #294afb，对不上），
          // 只能写精确值；蓝色那片走 `--lobster-primary` + color-mix 取 8% alpha。
          // 阴影也用设计稿那条，不是 `shadow-elevated`（后者是 0 4px 12px rgba(0,0,0,.1)，重得多）。
          // ⚠️ **2026-10-26 曾把这两片搬到外阴影（`box-shadow`），当天回退** —— 用户提过
          //    「也可以通过阴影实现」，但试出来「上方被裁切/遮挡 + 左右范围对不上设计」。
          //    结构性原因（不是调参能救的）写在 `index.css` 那段的注释里。**别再改回去了。**
          // padding 24px = p-6。**设计稿还给了 `gap: 24px`，没落** —— 卡片里每段本来就有
          // 自己的 mt（mt-5/mt-3/mt-auto pt-6），再加 gap-6 会变成双倍间距，要落得先把那些 mt 去掉。
          //
          // ⚠️ **2026-10-26 纵向留白收口 —— 值全在 `index.css`，不在这里写变体**。
          // **最终口径（用户亲口定的）**：「我们这块的改动点，都是在 **800 以下**的时候生效」
          // —— 即 `@media (max-height: 800px)`；**≥800 一律保持设计值**。
          // 这一格当天翻了四次，别再走回头路：
          //   · 按宽度断点 `max-[960px]` —— 他窗口宽约 1024，压根不命中；
          //   · 只用 `vh` —— 缩**宽度**时纹丝不动；
          //   · 全局 `vmin` 连续收缩 —— 大窗口（vmin≈1000）跟着一起缩，**把设计值也改小了**，
          //     他放大窗口时当场抓到。**「只在 800 以下」是硬要求，别再把它"连续化"。**
          // 覆盖的值（卡片上下内边距 / 标题上间距 / 底部块 pt 与 row-gap / 缩略条上下 padding /
          // 计数行上间距 / 内容区上间距）全在 `index.css` 的 `.workshop-board-*` 段里，
          // **要调值去那边调**。这里只留挂点类名 `workshop-board-card`：
          //   · 大窗口：走 Tailwind 原设计值；只有「内容区 mt（合并后的 28）」与
          //     「缩略条 pb 上限 42」是无条件覆盖 —— 那两条跟窗口高度无关
          //   · 窄屏（≤960）那个 `p-5` 是**宽度**那套、照旧生效（左右 20），与这套不冲突
          //
          // ⚠️ **2026-10-26 最终形态：卡片自己滚（`min-h` + `overflow-y-auto`）**。
          // 这一格绕了三版，记住结论：**卡片高度被容器限制、内容超出时由卡片自己出滚动条**，
          // 这样卡片边框和**底部圆角永远完整可见**，按钮行再也不会被容器裁掉半截。
          //   · 第一版：两处 `min-h-0` 都在 ⇒ 卡片被压扁、内容溢出卡片，按钮跑到卡外；
          //   · 第二版：去掉 `min-h-0` ⇒ 卡片按内容高撑开、外层滚动 ⇒ 用户看到的是
          //     「按钮被截断、看不到卡片底部圆角」（他 2026-10-26 的原话），等于把截断
          //     从卡片挪到了外层容器，问题没解决；
          //   · 现在：`min-h-[330px]` + 本卡 `overflow-y-auto`。内容超出时滚的是**卡片内部**，
          //     卡片自己的高度始终等于容器给的高度 ⇒ 圆角/按钮行都在卡内。
          //   · ⚠️ **2026-10-29 用户定案：`min-h-0` → `min-h-[330px]`**（原话：「这块
          //     min-height 330」）。起因是截图里卡片被压得比内容还矮、卡内出现滚动条，
          //     整屏高度不统一（有的长有的短）。330 是**高度下限**：容器够高时仍由
          //     `flex-1` 拉满，不够高时卡片保底 330、由外层滚动容器兜（外层是 `overflow-y-auto`）。
          //     **别再改回 `min-h-0`** —— 那等于把下限交还给内容，矮屏又会被压扁。
          //   · 由此**所有直接子项必须 `shrink-0`**（滚动容器 + flex 纵列时，子项默认
          //     `flex-shrink: 1` 会被压扁而不是溢出——压扁就没有滚动条了）。缺一个就会
          //     出现「这一块永远显示不全、也不滚」。
          //   · `overflow-x-hidden` 是因为 `overflow-y: auto` 会把 x 也算成 auto；
          //     卡内没有任何横向溢出的东西，留着防止窄屏冒出横向滚动条。
          // ⚠️ 「按钮行 → 卡片底边」那段就是本卡的 `padding-bottom`（矮屏 8），
          // **不是挂在底部块上的** —— 用户点名底部块时别改错地方。
          // 【2026-12-04 用户口径（终版）】卡片高度**有下限、自己不滚动**，滚动只发生在卡片列里。
          //   原话：「给这块盒子设置一个最小高度 100、最大 360，里面的卡片固定 360px，
          //   只有里面的这部分滚动，外面的整个界面不滚动」。
          //   · **不要跟外面一起被压**（`shrink-0`）—— 外面那一列（`.workshop-board-column`）在窗口矮时
          //     只有 100px 以上，卡片保持自己的高度才能靠它滚动。
          //   · 滚动：只发生在卡片列里；本卡不带任何 `overflow-y-auto`。
          //   ⚠️ 12-03 ~ 12-04 之间改过很多轮（拉伸到底 / 卡内滚动 / 外层滚动盒 360~520 / 居中），
          //      都已被这一版取代，别照旧注释加回去。
          // 【2026-12-08 用户】**大屏幕上卡片适当变高**（「大屏，大于 1920 的时候……上下的间距太大了，
          //   卡片的高度我们适当大一点」）。原来写死 360px，屏幕越高、卡片上方下方的留白越多。
          //   ⇒ 高度改成 `clamp(360px, 360px + (屏幕高 − 1080px) × 0.7, 900px)`：
          //     · 屏幕高 ≤1080：恒为 360，**与改前完全一致**（普通屏幕上看不出任何变化）；
          //     · 屏幕高 >1080：每多 100px 屏幕高度，卡片高 70px，吃掉多出来留白的大部分；
          //     · 上限 900px：卡片不再无限长，4K（2160）屏上仍各留约 370px 上下留白。
          //   复现实测（卡片高 / 单侧留白）：1920×1080 → 360 / 100；2560×1440 → 546 / 187；
          //   2560×1600 → 658 / 211；3840×2160 → 900 / 370。
          //   ⚠️ 卡片内部不用改：描述与底部操作区之间本来就有一个吃掉余量的占位块（下面的
          //      `min-h-0 flex-1`），多出来的高度都落在那里，底部按钮仍贴着卡片底边。
          //   ⚠️ 这是**屏幕高度**的函数（`vh`），与窗口宽度无关；窗口拖矮时卡片列照样出滚动条。
          //   要调节奏只改两个数：系数 `0.7`（越大卡片长得越快）与上限 `900px`。 */
          className="workshop-board-card relative z-10 flex w-full shrink-0 flex-col rounded-3xl border-2 border-surface bg-surface bg-[radial-gradient(27%_58%_at_0%_99%,color-mix(in_srgb,#8d34db_5%,transparent)_0%,transparent_100%),radial-gradient(21%_59%_at_100%_0%,color-mix(in_srgb,var(--lobster-primary)_8%,transparent)_0%,transparent_100%)] p-6 shadow-[0px_2px_20px_10px_rgba(0,0,0,0.02)] max-[960px]:rounded-2xl max-[960px]:p-5"
          aria-live="polite"
        >
          {/* 头部一行：左 kind 胶囊（26px）、右状态（待处理给等待时长、终态给状态胶囊）。
              两者高度不同，按设计稿**上下居中**对齐（原来是 items-start，两颗元素的顶边齐、
              视觉重心反而错开）。
              状态那块的两种形态都在 `ProposalChrome.tsx` 的 `ProposalStatusIndicator` 里，
              与本页「看板」详情共用 —— 2026-10-23 用户点名要求复用，别在这边另写一遍。
              ⚠️ `shrink-0`：本卡是滚动容器（见 article 注释），卡里每个直接子项都要写上。 */}
          <div className="flex shrink-0 items-center justify-between gap-3">
            <KindBadge kind={current.kind} />
            <ProposalStatusIndicator entry={current} />
          </div>

          {/* 标题。设计稿（2026-10-23）：18px / 字重 500 / 行高 24px / 字距 0；
              与上方头部行 25px（`mt-[25px]`，原来写的 mt-5 是 20px）。
              颜色**保留 `text-foreground`**：设计稿标的是 文字/T1 `#000000`，主题 foreground 浅色下是
              `#0D0D0D`，差一档但都在近黑里、肉眼看不出；而它深色主题下会翻成白，是真正随主题变的
              语义色，不能写死成 `#000000`。
              ⚠️ 窄屏降级 `max-[960px]:text-lg`（18px）跟基础值同宽，**本次改动后已成 no-op**，
              先留着不动；要窄屏再小一档，得改成明确值。
              ⚠️ **2026-10-26 矮屏补收**：25px → **16px**，判据是**窗口高度**不是宽度
              （`index.css` 里 `.workshop-board-card-title` 覆盖，见 article 上的注释）。
              宽屏（高窗口）仍是设计稿的 25px。
              【2026-12-03】标题首字母大写由 `displayProposalHeading` 统一负责（用户：「建议用一个
              公共大写的方法」）—— 大卡 / 缩略条 / 看板列表 / 看板详情四处标题都取自它，
              别在某一处再单独加 `first-letter:uppercase`。
              【2026-12-03】下间距 2px（用户：「这块下margin2px」）⇒ `mb-0.5`，落在标题上。
              它下面的中文名那行**不写 `mt-*`**（见下），所以这 2px 就是两行之间唯一的间距。
              【2026-12-03】上间距 20px（用户：「这块上margin20」）。**值写在 `index.css` 的
              `.workshop-board-card-title` 里**（`margin-top: 20px`）—— 那条规则会盖掉这里的
              `mt-*`，所以本行不写 `mt-5`；要改数值去 `index.css` 改。 */}
          {/* 【2026-12-03】本层**不再是滚动容器**（用户：「这块去掉滚动条」，滚动条出在
              描述段 `workshop-board-card-desc` 附近）：原来带着 `flex-1`（吃掉卡片剩余高度）+
              `overflow-y-auto`，卡片里加了扫描结果条之后剩余高度变小，文字一超出就在这里
              冒出一条内层滚动条。现在改成 `shrink-0` 按内容自然撑高 ——
              内容超高时的滚动出口只有**卡片自己**一个（见 article 上的注释）。 */}
          <div className="workshop-board-description shrink-0">
          <h2 className="workshop-board-card-title mb-0.5 shrink-0 text-[18px] font-medium leading-6 text-foreground max-[960px]:text-lg">
            {displayProposalHeading(current)}
          </h2>
          {/* 中文名（设计稿里英文标题**下面**那行，2026-10-23 用户：「标题都改成英文」+ 截图）。
              数据来源是 `skillName`：英文进了 `title`、中文留在 `skillName`
              （口径出处见已删除的 demoData 文件头，2026-11-01 随假数据一起清掉）。
              规格是**从截图量的**（`d:/tmp/wsmeasure/cardtitle.png`，原图 3 倍放大）：
              字号 15px（中文字面高 ≈ 15px）、行高 24px、颜色比标题浅一档、比描述深一档
              ⇒ 取 文字/T3 `#585858`。**不写 `mt-*`**：量下来它紧贴标题行（标题行高 24px 已经把
              两行自然分开了），中间再加 margin 会明显比设计稿松。
              `truncate`：中文名也可能很长，别让它把卡片顶宽。
              ⚠️ **2026-10-26 补固定高度 `h-6` + `shrink-0`**（用户：「这块是不是得加个固定高度，
              跟行高一样的」「折叠结果高度没了」）：
              · `h-6` = 24px，**跟 `leading-6` 那个行高同值** ⇒ 高度不再由内容决定（中文名取不到
                时不再塌成 0，永远占住这一行）。他给的数就是这个，别改成 `min-h-6` 或别的值。
              · `shrink-0`：`truncate` 会把 `overflow` 设成 `hidden`，flex 纵列里这种子项的
                `min-height: auto` **不兜底**（按 0 算）⇒ 卡片挤压时这一行最先被压扁。
              · 本卡现在**自己就是滚动容器**（`overflow-y-auto`），所以 `shrink-0` 更是必需：
                卡里每个直接子项都得写，不然超长时被压扁而不是出滚动条。 */}
          <p className="h-6 shrink-0 truncate text-[14px] leading-6 text-[#181818]">{displayProposalSkillName(current)}</p>
          {/* 描述区：**吃满卡片剩余高度**（`grow`），长文案超出时撑开卡片内容、
              由**卡片自己**出滚动条（2026-10-26 定案，见 article 上的三版注释）。
              ⚠️ **2026-10-26 用户推翻「固定 128px（`h-32`）」**（截图 + 「下面还有很多空间，
              结果内容折叠了」）：卡片本身是 `flex-1` 拉满可用高度的，`h-32` 写死 128 之后
              卡片里多出来的高度**没人接**，全留在描述区与底部块之间 ⇒ 描述只有 4 行半就出
              滚动条，下面却空一大块。改成可伸展之后这段余量归描述，能显示多少显示多少。
              ⚠️ 设计稿（2026-10-23）原话「固定高度是128px，有滚动条」**已作废**，别再改回去。
              ⚠️ 行高 `1.85 × 15px ≈ 27.75px` 没动。
              原来的第二个段落（evidence/goal，`text-muted` 那个）已删，见上面 `extraText` 注。
              ⚠️ 间距从 `mt-3`（12px）收到 `mt-1`（4px）：插进中文名那行之后重量的 ——
              截图里标题 / 中文名 / 描述三行是**紧排**的（中文名盒底到描述盒顶只有 1~4px），
              留着原来那 12px 会把描述整体往下推、跟设计稿对不上。
              ⚠️ **三个类各管一件事，别动**：`grow`(吃余量) + `shrink-0`(不许被压扁——
              压扁就没有滚动条了) + `min-h-fit`(最小高度=内容高，长文案才撑得开卡片内容)。
              · 原来那套 `min-h-0 flex-1 overflow-y-auto` 已去掉：**描述不再自己滚**了，
                滚动出口全卡一个（卡片自身），免得出现内外两层滚动条。
              【2026-12-03】描述**不分段、直接整段显示**（用户看到一句话被切开后的口径：
              「这块一句话，为啥分段啊？不要分段，直接显示」）。
              · 行高 22px、上间距 8px（`mt-2`）、高度自适应 —— 有几行就多高，不写死、不封顶；
              · 描述块自身不出滚动条；内容超高时仍由**卡片自己**滚（见 article 上的注释）。
              ⚠️ 别再按「每 2 行一段」去切：描述是**一句话**，按行数硬切会把一句话从中间
                断开（踩过，当天即撤）。
              【2026-12-03 技能进化描述文案优化】这里读的是 `displayProposalChangeNote`：
              有 `goal` 显示「这次改了什么」，没有则回退技能功能介绍（`goal` 只在 inspect 的
              record 上有，见 proposalView.ts 该函数的注释）。缩略卡仍读技能介绍。*/}
          <p className="workshop-board-card-desc mt-2 shrink-0 text-[13px] leading-[22px] text-[#868686]">
            {displayProposalChangeNote(record, current)}
          </p>
          </div>

          {record?.statusReason && !isPending && (
            <p className="mt-3 shrink-0 text-[13px] leading-[20px] text-muted">状态原因：{record.statusReason}</p>
          )}

          {/* 【2026-12-03】扫描结果条：位于底部块上方，上间距 20px（用户给定：先说 24，随后
              改口「这个卡片上margin20px」⇒ 以 20 为准，`mt-5`）。
              规格（用户给的设计标注）：高 40 / 圆角 8 / 横向两端对齐 / 内边距 10 16 10 12 /
              底色 linear-gradient(87deg, #8324ff0f 4%, #025eff0f 104%) / 1px 白边。
              内容从左到右：状态图标 · 第一个文本 · 第二个文本（带数值）· 「查看详情」 · 展开按钮。
              ⚠️ 状态图标按**安全扫描结果**判断（用户选定），不是提案状态 ——
                本页只有待处理提案，按提案状态判会永远是同一个图标。
              【2026-12-04 算法定案】「N 个维度」的数值改读 `record.optimizedDimensions.count`
                （见 `optimizedDimensionCount`）：引擎对提案正文和磁盘上的技能各评一次 8 维分，
                前后分数有变化的维度个数就是 N，一个都没变则为 3。
                ⚠️ 12-03 的取法是「安全扫描里 info 级问题的条数」—— 那只是当时没有维度数据时的
                临时替代，与「优化了几个维度」无关，**已作废**。
              ⚠️ 本条**按需显示**（见 `shouldShowScanBar`）：提案详情加载完却算不出维度数时
                （「新建技能」类提案没有旧版本可比、评分出错），本条与详情浮层都不渲染。
                详情还没加载回来时先照常显示（数字位置为 `--`），避免先藏后现让卡片跳动。
              ⚠️ 「查看详情」与展开按钮**暂不接点击**（用户选定）：先出样式，交互等后续指定。
              ⚠️ 上下间距**都挂在本条上**：上 20px（`mt-5`）、下 24px（`mb-6`，2026-12-03 用户给定）。
                下面底部块的上内边距已去掉，所以两块之间的距离只由这里的 `mb-6` 决定，
                别再往底部块上加 `pt-*`（会叠成双倍）。
              ⚠️ **不写固定高度**（2026-12-03，用户：「小卡片里面的文字、icon 没有上下居中」）：
                设计标注的 40px 与 `10px 16px 10px 12px` 的内边距本身对不上 —— 40 − 10×2 = 20px
                可用高度，而 14px 文字的行高就接近 20px，内容顶满了，图标和文字没有居中的余量。
                ⇒ 去掉 `h-10`，高度由「上下内边距 10px + 内容」自然撑开（约 40px），
                `items-center` 才真正生效。别把 `h-10` 加回来。
              【2026-12-03】贴底（用户：「这个在卡片里面没有底部对齐」）：卡片改成上下拉伸后，
                多出来的高度原本全留在了本条与底部块之间。现在在**本条上方**放一个弹性空隙
                （下面那个 `flex-1` 的空 div）：卡片够高时它吃掉全部余量，把「扫描结果条 +
                底部行」整体推到底部；卡片不够高时它缩为 0，内容照常排下来、由卡片自己滚动。
                ⚠️ 空隙必须 `min-h-0`，否则它有内容最小高度下限、缩不到 0。
                ⚠️ 底部块上的 `mt-auto` **必须去掉**（2026-12-03 踩过）：两个机制同时存在时，
                  `mt-auto` 会抢到余量，把空白挤到「扫描结果条 → 底部行」之间，
                  那段距离就远大于给定的 24px（用户：「这块上margin咋变成那么多了」）。
                  ⇒ 余量只由上面这一处空隙吃。 */}
          {/* 弹性空隙：见上方注释。
              【2026-12-04】扫描结果条按需显示（见 `shouldShowScanBar`）。结果条自带上间距
              `mt-5`（20px）；它不显示时，这 20px 就没了 ⇒ 在底部行上补 `mt-5`，
              保证「上方内容 → 底部行」的距离在两种情况下一致，不会贴到一起。 */}
          <div className="min-h-0 flex-1" aria-hidden="true" />
          {shouldShowScanBar(detail) && (
          <div ref={scanDetailBarRef} className="workshop-scan-bar mb-6 mt-5 flex shrink-0 items-center justify-between gap-3 rounded-lg border border-white py-2.5 pl-3 pr-4 bg-[linear-gradient(87deg,#8324ff0f_4%,#025eff0f_104%)]">
            {/* 左侧一组：图标 + 两段文字。文字行高统一成 20px（`leading-5`，= 14px 字号的 normal 行高），
                每一项都是「自身在交叉轴上居中」—— 图标盒 16px、文字盒 20px，都以各自的中线对齐。 */}
            <span className="flex min-w-0 items-center">
              <ScanOutcomeIcon />
              {/* 第一个文本：14px / 500 / #181818，前 8px、后 4px（用户给定）。 */}
              <span className="ml-2 mr-1 shrink-0 text-[14px] font-medium leading-5 text-[#181818]">{SCAN_OUTCOME_HEADLINE}</span>
              {/* 第二个文本：14px / 400；数值用主色 #294AFB（= `text-primary`，深色下随主题走）。
                  数值取 `optimizedDimensionCount`：详情未回来时是 `--`，回来后是真实数字。 */}
              <span className="truncate text-[14px] font-normal leading-5 text-[#181818]">
                本次已优化 <b className="font-normal text-primary">{optimizedDimensionCount(detail)}</b> 个维度。
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {/* 「查看详情」靠右；它与展开按钮之间 4px（用户给定）—— 由本容器的 `gap-1` 给。
                  展开按钮：12×12、颜色 #868686（2026-12-03 用户给定）。
                  12×12 落在**图标 `<i>` 自己身上**，尺寸与字号由 `index.css` 的
                  `.iconfont.workshop-scan-detail-arrow`（两个类名，压过基类 `.iconfont` 的 16px）给
                  —— 用户定案：「不要改全局，你改成多类名，在调用的地方加个 class」。
                  宽高必须定死：字体图标的宽度由字形决定，这颗箭头比高度窄，只靠字号不成正方形。
                  `inline-flex + items-center justify-center` 是仓内 iconfont 的通用写法，把字形收进正方形盒里。
                  ⚠️ 间距**不要**用 `ml-1` 挂在按钮或图标上：图标在 12px 的盒里是居中的，
                  再加左间距会把图标挤偏（2026-12-03 试过，用户：「左margin没用改成gap」）。 */}
              <button
                ref={scanDetailAnchorRef}
                type="button"
                onClick={() => setScanDetailOpen((open) => !open)}
                className="text-[14px] font-normal leading-5 text-primary"
              >
                查看详情
              </button>
              <button
                type="button"
                aria-label={scanDetailOpen ? '收起详情' : '展开详情'}
                aria-expanded={scanDetailOpen}
                onClick={() => setScanDetailOpen((open) => !open)}
                // 【2026-12-04 用户给定】展开按钮颜色 #294AFB（原为灰 #868686）。
                // 打开时箭头转成向上（`-rotate-90`：右箭头逆时针转 90°），翻转带过渡，
                // 时长与浮层的打开 / 关闭一致（见 `ANCHORED_POPOVER_TRANSITION_MS`）。
                className="flex h-3 w-3 shrink-0 items-center justify-center text-[#294AFB]"
              >
                <i
                  className={`iconfont icon-NC_icon_jiantouyou workshop-scan-detail-arrow inline-flex items-center justify-center ${scanDetailOpen ? '-rotate-90' : ''}`}
                  style={{ transition: `transform ${ANCHORED_POPOVER_TRANSITION_MS}ms ease-out` }}
                  aria-hidden="true"
                />
              </button>
            </span>
          </div>
          )}

          {/* 底部块：【2026-12-03 改成一行左右结构】（用户：「flex items-center gap-2，把这个跟
              底下的 flex flex-wrap items-center justify-end gap-3，一行显示，左右结构」）
              · 左 = 起草者行（`AuthorLine`），右 = 操作按钮组，同一行、`justify-between`。
              · 贴底：靠上方扫描结果条之前那个弹性空隙把「扫描结果条 + 本块」整体推到底部。
                **本块不挂 `mt-auto`**（2026-12-03 去掉）：它会抢走余量，把空白挤到
                「扫描结果条 → 本块」之间，那段距离就不再是给定的 24px。
              ⚠️ 10-26 那版「上下两行 + `gap-1.5`」的纵向排布、以及它那段间距说明**已作废**。
              ⚠️ 这块**上下都没有 padding**（2026-12-03 用户：「这块上padding去掉」）：
                与上方扫描结果条的距离由那条的 `mb-6`（24px）给；「这一行 → 卡片底边」是卡片的
                `padding-bottom`。两段都不挂在本块上，别往这里补 `pt-*`。
              【2026-12-04】扫描结果条不显示时（这条提案算不出维度数），上面那个 24px 也随之
                消失 ⇒ 那种情况下给本块补 `mt-5`（20px），别让它贴着上方内容。 */}
          <div className={`workshop-board-card-footer flex shrink-0 items-center justify-between gap-3 ${shouldShowScanBar(detail) ? '' : 'mt-5'}`}>
            {/* 设计稿（23）这行只有「头像 + 起草者 Konikoni」——相对时间不在这里重复：
                等待时长在右上角那条状态里已经给过（「已等待 2小时35分钟」）。
                整组（logo + 文案）挂 `AuthorLine`，与「看板」详情**同一份实现**；
                「Konikoni」的字重、头像的 18×18 都在那边，别在这边重写。
                容器 gap 8px（`gap-x-2`）是头像与文字块之间那一档。
                ⚠️ **2026-10-28 起这块只有一个 webp 头像**（用户：「原来icon的样式删了，
                只有一个webp懂么」）：圆标 / 版本号 / 底色那一套全删了，`AuthorLine` 无参。
                【2026-12-03】`shrink-0`：左右结构里左边这块不许被右侧按钮组压窄。 */}
            <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-4">
              <AuthorLine />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {/* 修订 run 执行中的说明（2026-10-29，与 ProposalDetail 同一句同一挂点）。
                  这里管「不用点也知道为什么是灰的」，`onAdjustBlocked` 管「点了要有一句话」。 */}
              {revisionRunning && !engineStarting && (
                <span
                  data-workshop-revision-lock="true"
                  className="mr-auto flex items-center gap-2 text-[13px] text-muted"
                >
                  <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  修改任务执行中，完成后才能继续
                </span>
              )}
              {engineStarting ? (
                /* 引擎未 running：按钮组整组让位给这一行（2026-10-25 用户方案）。
                   loading 态对齐模块里通用的转圈口径（13px 文字 + 3.5 转圈），
                   右对齐占位——按钮组回来时位置不跳。
                   【2026-10-26 文案】对用户说「扫描中…」，不说「引擎启动中…」——
                   用户不知道啥叫引擎（他原话：「这块引擎启动中改成扫描中，合理。
                   用户不知道啥叫引擎」）。技术原因留在注释里，别写上界面。 */
                <span className="flex items-center gap-2 text-[13px] text-muted">
                  <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  扫描中…
                </span>
              ) : detailLoading && !detail?.revisionHash ? (
                /* inspect 在飞（引擎侧 workshop lease 冷态串行，真机能到 8s+）：
                   按钮点亮靠 revisionHash，拿不到就是全灰一片 —— 同一方案换加载行，
                   别让用户对着一排灰按钮猜。 */
                <span className="flex items-center gap-2 text-[13px] text-muted">
                  <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  正在读取提案…
                </span>
              ) : isPending ? (
                <>
                  <button
                    type="button"
                    onClick={() => (canAct ? onSkip(current) : onActionBlocked?.(blockedReason, current.id))}
                    // 【1130 修】与 ProposalDetail 同一口径：不用原生 `disabled`，用 aria-disabled +
                    // 灰化 + onClick 拦一道 —— 置灰后点了要有一句话。理由见 ProposalDetail。
                    aria-disabled={!canAct}
                    className={`${PROPOSAL_ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised${proposalActionBlockedClass(canAct)}`}
                  >
                    不采纳
                  </button>
                  <button
                    type="button"
                    onClick={() => (revisionRunning ? onAdjustBlocked?.() : onAdjust(current))}
                    // 与 ProposalDetail 同一口径：**不用原生 `disabled`**，用 aria-disabled +
                    // 灰化 + onClick 拦一道 —— 用户同时要「禁用」和「点了有提示」，
                    // 而原生 disabled 不触发 click。详细理由见 ProposalDetail 的同名 prop。
                    aria-disabled={busy || Boolean(revisionRunning)}
                    title={revisionRunning ? '修改任务执行中，完成后才能继续修改' : undefined}
                    className={`${PROPOSAL_ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised${
                      busy || revisionRunning ? ' cursor-not-allowed opacity-50' : ''
                    }`}
                  >
                    修改
                  </button>
                  <button
                    type="button"
                    onClick={() => (canAct ? onUse(current) : onActionBlocked?.(blockedReason, current.id))}
                    // 同「不采纳」：aria-disabled + onClick 拦一道，见上。
                    aria-disabled={!canAct}
                    className={`${PROPOSAL_ACTION_BUTTON_CLASS} bg-foreground text-background transition-opacity hover:opacity-90${proposalActionBlockedClass(canAct)}`}
                  >
                    采纳
                  </button>
                </>
              ) : (
                <span className="text-[13px] text-muted">该提案已处理，不能撤销</span>
              )}
            </div>
          </div>
        </article>
        </div>


        <button
          type="button"
          onClick={() => move(1)}
          disabled={safeIndex >= total - 1}
          hidden={safeIndex >= total - 1}
          aria-label="下一条提案"
          // 右侧这颗：与卡片间距 60px（`-right-[92px]` = 60 + 按钮 32）。
          // icon 用 `text-foreground`（设计稿的 `#000000`）：左侧那颗走的是设计稿的**未选中态**
          // 灰色 `#868686`，两边不同是刻意的，理由见左侧的长注释。
          // 阴影按用户 2026-10-23 单独给的「右侧的」规格：`0px 4px 16px 0px rgba(18,33,112,0.12)`
          // —— 比左侧那颗（12px/0.08）更散也更实，**左右不同是刻意的**，别「顺手对齐」成一边。
          // 【2026-12-03】底色改成**写死白** `bg-[#FFFFFF]`（用户给的规格 `background: #FFFFFF`）。
          //   此前是 `bg-surface`（深色主题下会翻成深色卡片色）。写死后深色主题下它是一颗白圆 ——
          //   这是用户规格的直接结果，不是遗漏；左侧那颗没提，仍走 `bg-surface`。
          className="workshop-card-arrow absolute -right-[92px] top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-[#FFFFFF] text-foreground shadow-[0px_4px_16px_0px_rgba(18,33,112,0.12)] transition-colors hover:bg-surface-raised disabled:opacity-25 max-[960px]:hidden"
        >
          <i className="iconfont icon-NC_icon_jiantouyou text-[16px] leading-none" aria-hidden="true" />
        </button>
        </div>
        </div>
      {/* 「8维质量体检详情」弹层（2026-12-03）。【2026-12-04 挪到这里】它挂在**滚动区域之外**：
          上一轮把卡片列改成了可滚动（窗口矮时上下滚动），而滚动区域会裁掉所有超出它边界的内容，
          弹层比卡片宽，右侧超出的部分被裁成一条直边（用户截图：「一部分被遮盖了」）。
          ⇒ 改挂在卡片列的**外层**（不滚动、带 `relative`）上，位置仍以「查看详情」按钮为准，不会被裁。
          ⚠️ 别把它挪回卡片列里面；也别指望调 z-index —— 那是被裁剪，不是被盖住。
          ⚠️ 层级 `z-20` 高于翻页箭头的 `z-10`：按设计稿，弹层打开时盖住箭头的上半截。
          扫描结果条不显示时弹层也一并不渲染：它的两个定位 ref 都挂在结果条里的元素上。 */}
        {shouldShowScanBar(detail) && (
          <AnchoredPopover
            open={scanDetailOpen}
            onClose={() => setScanDetailOpen(false)}
            anchorRef={scanDetailAnchorRef}
            alignBottomToRef={scanDetailBarRef}
            containerRef={scanDetailContainerRef}
            title="8维质量体检详情"
          >
            <ScanDetailContent />
          </AnchoredPopover>
        )}
      </div>

      {/* 底部缩略卡条。滚动条隐掉，改鼠标拖拽来位移；右端压一道白色渐隐暗示后面还有卡片。
          离上面那张大卡固定 48px（量的就是这 48px，全在条子自己的 pt-12 上给）。 */}
      <div className="relative shrink-0">
        <div
          ref={stripRef}
          role="tablist"
          aria-label="提案列表"
          onPointerDown={handleStripPointerDown}
          onPointerMove={handleStripPointerMove}
          onPointerUp={handleStripPointerUp}
          onPointerCancel={handleStripPointerUp}
          // 拖拽时不希望浏览器把卡片当成可拖元素（会变成 ghost 图并打断 pointer 事件）。
          onDragStart={(e) => e.preventDefault()}
          onClickCapture={(e) => {
            if (!suppressThumbClickRef.current) return;
            suppressThumbClickRef.current = false;
            e.stopPropagation();
            e.preventDefault();
          }}
          // padding 必须加在**滚动容器自己**身上：overflow-x-auto 会把 overflow-y 一起
          // 算成 auto，盒子两轴都裁剪 —— 第一张卡贴左边缘时，左侧那圈阴影会被切掉
          // （2026-10-23 用户真机看到「左侧的阴影感觉被切掉了」就是这个）。加在外层无效。
          //
          // ⚠️ `-mx-6 px-6` 是**成对**的，缺一不可，也别拆开理解：
          //   `-mx-6` 把盒子左右各外扩 24px（负外边距把 padding 那 24px 吃回去），
          //   于是**内容盒左右边界仍落在原处** —— 卡片跟上面的大卡列、计数行照样对齐；
          //   而**边框盒**多出来的左右各 24px 就是阴影的容身之地。
          //   只留 `px-6`（用户让去掉的那一版）：卡片整体右移 24px，跟上面的大卡错位；
          //   只留 `-mx-6`：卡片直接顶到根容器边框上，阴影照样切。
          // 24px vs 阴影外延（`0 2px 20px 10px`：blur 20 + spread 10 ≈ 20px 起、30px 见底）：
          // 最外面那圈已经近乎全透明，24px 兜得住，跟 pt-12 的纵向口径一致。
          // ⚠️ **不要再加 `w-full`**：`box-sizing` 是 border-box，`w-full` 会把它钉成父级内容宽，
          // `-mx-6` 就退化成**整体左移 24px**（右边反而空 24px），左右不对称。
          // `width:auto` 才走得通「负外边距把内容盒撑回原宽」这条规则。
          // ⚠️ 这 24px 是跟 WORKSHOP 根容器的 `px-6` **配死**的 —— 根容器那道留白一改，这里要同改。
          // pt-12（48px）同时担两件事：① 跟上面大卡的 48px 间距；② 纵向阴影一样得有地方放。
          // ⚠️ **2026-10-26：pt 与 pb 都交给 `index.css` 的 `.workshop-board-strip` 响应式接管**
          // （用户点名「这块的上下 padding 也改成响应式的」）。口径 `clamp(设计值/2, 系数×vmin, 设计值)`：
          // 设计值 pt 48 / pb 58，系数 = 设计值/1200 ⇒ 窗口缩任一边都跟着收。
          // 下限 24px 是留给那圈阴影的（跟左右方向用的 24px 同一口径，见上一条注释），再小会切阴影。
          // 【2026-12-03】上内边距改成**固定 36px**（用户：「这块上padding改成36px」）⇒ `pt-9`。
          //   取代了原来「跟大卡 48px 间距」的设计值；下面的注释里凡提 48 的都以 36 为准。
          className="workshop-board-strip scrollbar-hidden -mx-6 flex cursor-grab snap-x snap-proximity gap-4 overflow-x-auto px-6 pb-6 pt-9 active:cursor-grabbing"
        >
          {proposals.map((item, idx) => {
            const selected = idx === safeIndex;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  thumbRefs.current[idx] = el;
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                // WorkshopView 的键盘处理靠这个属性判断焦点是不是在缩略卡上
                // （Home/End 只在这种情况下接管，否则会抢内容区的滚动）。
                data-workshop-thumb="true"
                onClick={() => onIndexChange(idx)}
                className={`group relative flex h-[112px] w-[200px] shrink-0 snap-center flex-col rounded-2xl border-[0.5px] border-black/[0.08] p-4 text-left transition-[transform,box-shadow] hover:-translate-y-[5px] hover:shadow-[0_2px_20px_10px_rgba(0,0,0,0.05)] ${
                  selected
                    ? 'bg-surface shadow-[0px_2px_20px_10px_rgba(0,0,0,0.05)]'
                    : 'bg-surface shadow-[0px_2px_20px_10px_rgba(0,0,0,0.02)]'
                }`}
              >
                {selected && (
                  <>
                    {/* 选中角标：**图片素材 `superscript.webp`**（2026-10-23 用户给）。
                        替换掉原来那两颗 CSS 圆点 ——「一颗 bg-primary + blur-[10px] 做光晕、
                        一颗 bg-primary 做实心」，设计上就是这颗 8×8 的角标。
                        那次 CSS 画法查过形状但没被采纳，别再改回去（见
                        memory: dot-glow-blur10-trap）。
                        ⚠️ **`draggable={false}` 必须写**：`<img>` 在 Chromium 里默认就是
                        可拖拽元素（native HTML5 drag），按下再移会起一次原生拖拽、
                        把条子自己的指针拖拽滚动顶掉 —— 这颗角标正好长在卡片右上角，
                        是拖拽起手最常见的落点之一。
                        ⚠️ `pointer-events-none` 同理：角标不吃指针，点选/拖拽一律穿透到卡上。
                        **尺寸 38×38 = `h-[38px] w-[38px]`**（用户念了三回：先 8×8，再
                        「这块选中项的右上角图标，也就是图片大一点，14 * 14」，最后给定值
                        「superscript.webp，这块尺寸 38 * 38」）。
                        **38 跟素材本身对得上**：那张 webp 是 76×76 的位图，按 2 倍图出的话
                        逻辑尺寸就是 38 —— 14×14 是他当时目测「大一点」的中间值，38 才是原值。
                        Tailwind 里没有 38 这档间距（`h-9`=36 / `h-10`=40），所以走任意值。
                        ⚠️ **位置：上/右各 −8px = `-top-2 -right-2`（最终值）**。这个值用户**改了四次**：
                        8px（原值）→「上右 5px」→「top- 13，right -13」→「改成负数 -13」→
                        「**改成 -8**」。⇒ **以 `-8` 为准**，前三个全作废。
                        角标**骑在卡片的右上角上、一半探出卡片外**，这正是素材名 `superscript.webp`
                        （上标）的语义；中间那两版正值是「往卡片内部收」，**方向相反**，别混。
                        负号走 Tailwind 的**前缀写法**（`-right-2`，与全仓 `-left-[92px]` / `-mx-6`
                        一个口径），不是 `right-[-8px]`；8 有默认档位（`2` = 0.5rem），不用任意值。
                        ⚠️ 探出去会不会被裁：卡片自己**没有 `overflow-hidden`**，能探出；
                        条子是 `overflow-x-auto`（会把 overflow-y 一起算成 auto、两轴都裁），
                        但卡片上方有 `pt-12`（48px）内边距 —— 探出的 8px 落在**内边距区**里，
                        **裁的是 padding box 之外**，所以安全。右侧探出 8px 落在 `gap-4`（16px）里，
                        离下一张卡还有 8px，不会叠上。
                        **包含块 = 下面这颗缩略卡**（用户专门点名了整条父级串：「父级是他：
                        `relative flex h-24 w-[200px] … p-4 … border-border bg-surface
                        shadow-[0px_2px_20px_10px_rgba(0,0,0,0.05)]`」）—— 它是 `relative`，
                        所以这 8px 是相对**它**算的，跟条子、跟大卡都无关。三点值得对上：
                        · 那条串就是**选中态**那支（`border-border` + .05 阴影），而角标**也只在
                          `selected` 时渲染** —— 两者同进同出，不会出现「角标跟着未选中的卡」；
                        · 卡片有 `p-4`（16px），但**绝对定位不吃 padding**，这 8px 只跟卡片边有关；
                        · 卡片还有 `border-[0.5px]`，而绝对定位的包含块边界在 **border 内侧**
                          ⇒ 视觉上探出卡片**外沿** 8.5px（0.5px，可忽略，别为它加偏移）。 */}
                    <img
                      src={SUPERSCRIPT_IMAGE}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      className="pointer-events-none absolute -right-2 -top-2 h-[38px] w-[38px]"
                    />
                  </>
                )}
                {/* 三行：英文标题 / 中文名 / 描述。选中与未选中只差颜色，字形走 THUMB_*_CLASS 常量。 */}
                <span className={`${THUMB_TITLE_CLASS} group-hover:text-foreground ${selected ? 'text-foreground' : 'text-[#868686]'}`}>
                  {displayProposalHeading(item)}
                </span>
                <span className={`${THUMB_NAME_CLASS} group-hover:text-[#181818] ${selected ? 'text-[#181818]' : 'text-[#868686]'}`}>
                  {displayProposalSkillName(item)}
                </span>
                <span className={`${THUMB_DESC_CLASS} mt-1 group-hover:text-[#868686] ${selected ? 'text-[#868686]' : 'text-[#B5B5B5]'}`}>
                  {displayProposalDescription(item)}
                </span>
              </button>
            );
          })}
        </div>
        {/* 右端渐隐：linear-gradient(270deg, #ffffff 0%, #ffffff00 100%)。
            末端必须写**同色透明**的 #ffffff00，不能图省事用 to-transparent——
            transparent 是 rgba(0,0,0,0)，RGB 也会被一起插值，中间会透出一层灰。
            top-12 是跳过条子自身 pt-12 那 48px 空白，只盖卡片本身。
            `-right-6`：条子靠 `-mx-6` 往右多占了 24px（见上），渐隐要跟着铺到那儿，
            否则卡片会从渐隐右边探出去 24px、露出一条没被盖住的边。
            pointer-events-none：否则它会压住拖拽和点选。 */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-6 bottom-0 top-12 w-28 bg-gradient-to-l from-surface to-[#ffffff00]"
        />
      </div>
    </div>
  );
};

export default ProposalBoard;
