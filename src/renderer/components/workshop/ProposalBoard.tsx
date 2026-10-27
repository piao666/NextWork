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
import { ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef } from 'react';

import type { SkillProposalInspectResult, SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import {
  AuthorLine,
  KindBadge,
  PROPOSAL_ACTION_BUTTON_CLASS,
  ProposalStatusIndicator,
} from './ProposalChrome';
import { BOARD_CARD_COLUMN_CLASS, displayProposalDescription, displayProposalSkillName, displayProposalTitle } from './proposalView';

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
  /** 库里到底有没有提案——用来区分「还没扫出提案」和「待处理的都处理完了」两种空态 */
  hasAnyProposal: boolean;
  /** 顶栏「自主进化」开关是否开着。没开时的空态是设计稿 26 的缺省引导，版式完全不同。 */
  autonomousEnabled: boolean;
  /** 空态里「开启」按钮的回调（设计稿 26）。**走的是顶栏开关同一个 handler**，
      点它跟拨顶栏那个开关完全等价 —— 所以空态这个按钮是**真 CTA 不是说明**。 */
  onEnableAutonomous?: () => void;
  /** 首次列表还在拉（引擎冷启动可达 20~40s）。此时空态不说「还没有提案」——
      那是拉完之后的结论，加载中说它就是误导。文案换成「正在加载」。 */
  listLoading?: boolean;
  onUse: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  onSkip: (entry: SkillProposalManifestEntry) => void;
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
const THUMB_TITLE_CLASS = 'truncate text-[14px] font-medium leading-[24px] tracking-[0.05em]';
const THUMB_NAME_CLASS = 'truncate text-[12px] font-normal leading-[18px]';
const THUMB_DESC_CLASS = 'line-clamp-2 text-[12px] font-normal leading-[18px]';

/**
 * 底部三个操作按钮的规格与「看板」详情共用（`ProposalChrome.tsx` 的
 * `PROPOSAL_ACTION_BUTTON_CLASS`）：上下 padding 5px、左右 16px、圆角 8px、
 * 字号 14px / 字重 400 / 行高 22px。按钮之间 12px 在按钮行的 `gap-3` 上。
 * 底色/边框/悬停留给调用点：主按钮（采纳）设计稿给的是 `#181818` 底 + `#FFFFFF` 字，
 * 对应主题 `bg-foreground` + `text-background` 这组反色对，**不写死**（要跟主题一起翻）。
 */

/** 空态插画，两倍图（560x373），显示按逻辑尺寸 280x187 给。 */
const EMPTY_IMAGE = `${import.meta.env.BASE_URL}skill/normal.webp`;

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
  hasAnyProposal,
  autonomousEnabled,
  onEnableAutonomous,
  listLoading,
  onUse,
  onAdjust,
  onSkip,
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

  // ⚠️ 临时调试探针（2026-10-26，排查「index.css 的 `.workshop-board-*` 为什么没生效」）
  // —— **排查完删**。它一次性把三件事的证据打出来，省得来回复盘：
  //   ① 当前样式表里**到底有没有** `.workshop-board-card` 这条规则 —— 一条都没有 = CSS 没进
  //      bundle（Vite 没热更/构建缓存），有 = 规则在，问题只在层叠或元素上没这个类名；
  //   ② 元素上**到底有没有**这个类名（`hasClass`）；
  //   ③ **计算值**是多少 —— 仍是 24px 说明规则没赢；落到 12~17px 说明生效了、只是幅度不够。
  // 走 `console.error` 是**故意**的：主进程那个 console-message 钩子只转发 error 级别到
  // main-*.log（见 src/main/main.ts 的「渲染进程 console.error 落盘转发」），
  // `console.log` 一关 DevTools 就没了。窗口缩放时会重打一次（resize + ResizeObserver）。
  const cardRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const report = () => {
      const el = cardRef.current;
      if (!el) return;
      const cs = getComputedStyle(el);
      const titleEl = el.querySelector('.workshop-board-card-title');
      const footerEl = el.querySelector('.workshop-board-card-footer');
      // 「描述底 → 底部块顶」那段才是用户绿框圈的地方：它 = footer 的 padding-top **加上**
      // 卡片被 `flex-1` 撑满后余下来的空白（`mt-auto` 把余量全堆在这儿）。
      // 分开量才能判断"看着没变小"到底赖哪一段。
      const descEl = el.querySelector('.workshop-board-card-desc');
      const cardRect = el.getBoundingClientRect();
      const descToFooterPx =
        footerEl && descEl
          ? Math.round(footerEl.getBoundingClientRect().top - descEl.getBoundingClientRect().bottom)
          : -1;
      // 卡片内容总高（含 padding）：> 卡片高就说明内容溢出、卡内必然出滚动条。
      const contentHeight = Math.round(
        Array.from(el.children).reduce((sum, child) => sum + child.getBoundingClientRect().height, 0),
      );
      let sheetRules: string[] = [];
      try {
        const rules = Array.from(document.styleSheets).flatMap((sheet) => {
          try {
            return Array.from(sheet.cssRules);
          } catch {
            return [];
          }
        });
        sheetRules = rules
          .filter((rule) => rule.cssText.includes('workshop-board-'))
          .map((rule) => rule.cssText.slice(0, 200));
      } catch {
        // 拿不到 cssRules 就算了，不是排查重点
      }
      // 缩略条与计数行不在卡片里，得从文档里捞（用户 2026-10-26 追问「这块空白很多」
      // 指的就是缩略条上下那两段 padding）。
      const stripEl = document.querySelector('.workshop-board-strip');
      const countEl = document.querySelector('.workshop-board-count');
      const countRowEl = document.querySelector('.workshop-board-count-row');
      const contentEl = document.querySelector('.workshop-board-content');
      console.error(
        '[workshop:card-metrics]',
        JSON.stringify({
          viewport: `${window.innerWidth}x${window.innerHeight}`,
          vminPx: Number((Math.min(window.innerWidth, window.innerHeight) / 100).toFixed(2)),
          dpr: window.devicePixelRatio,
          hasClass: el.matches('.workshop-board-card'),
          computedPaddingTop: cs.paddingTop,
          computedPaddingBottom: cs.paddingBottom,
          cardHeight: Math.round(cardRect.height),
          contentHeight,
          /** 卡片高 - 内容高 = 被 `mt-auto` 堆在描述与作者行之间的余量（负数=内容溢出） */
          slackPx: Math.round(cardRect.height - contentHeight),
          /** 用户绿框那段：描述底 → 底部块顶 */
          descToFooterPx,
          titleMarginTop: titleEl ? getComputedStyle(titleEl).marginTop : 'no-title-el',
          footerPaddingTop: footerEl ? getComputedStyle(footerEl).paddingTop : 'no-footer-el',
          footerRowGap: footerEl ? getComputedStyle(footerEl).rowGap : 'no-footer-el',
          /** 缩略条上下 padding（用户要收的就是这两段）+ 它离窗口底还有多远 */
          stripFound: Boolean(stripEl),
          stripPaddingTop: stripEl ? getComputedStyle(stripEl).paddingTop : '',
          stripPaddingBottom: stripEl ? getComputedStyle(stripEl).paddingBottom : '',
          stripBottomToViewportPx: stripEl
            ? Math.round(window.innerHeight - stripEl.getBoundingClientRect().bottom)
            : -1,
          countMarginTop: countEl ? getComputedStyle(countEl).marginTop : '',
          countRowMarginBottom: countRowEl ? getComputedStyle(countRowEl).marginBottom : '',
          contentMarginTop: contentEl ? getComputedStyle(contentEl).marginTop : '',
          /** 挂点类名在 DOM 里的**个数** —— 0 就说明 WorkshopView 的新代码没热更进渲染进程 */
          workshopClassCounts: [
            '.workshop-board-strip',
            '.workshop-board-count',
            '.workshop-board-count-row',
            '.workshop-board-content',
          ]
            .map((sel) => `${sel}=${document.querySelectorAll(sel).length}`)
            .join(' '),
          sheetRuleHits: sheetRules.length,
          sheetRules,
        }),
      );
    };
    report();
    window.addEventListener('resize', report);
    const observer = new ResizeObserver(report);
    if (cardRef.current) observer.observe(cardRef.current);
    return () => {
      window.removeEventListener('resize', report);
      observer.disconnect();
    };
  }, [current ? current.id : null]);

  if (!current) {
    // 首次加载中：版式照常（插画 + 标题 + 副文案），只换文案——
    // 「还没有任何提案」和「去开自主进化」都是**拉完之后**才成立的结论。
    if (listLoading) {
      return (
        <div className="flex h-full flex-col items-center justify-center px-8 text-center">
          <div className="flex h-[187px] w-[280px] items-center justify-center max-[960px]:h-[131px] max-[960px]:w-[196px]">
            <span className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-transparent" />
          </div>
          {/* ⚠️ 2026-10-26：**三套空态共用同一套排版骨架**（插画 → `mt-6` / 22px / 500 / 32px 标题
              → `mt-2` / 14px / 400 / 24px 副文案）。用户原话：「这个界面的样式也要同步，
              不然我切换的时候，感觉位置上下偏移了」—— 字号行高不一致时，`justify-center`
              的居中基准跟着变，切换就是一次上下跳。**改其中一套的 mt/字号/行高，回头必须同步另两套。**
              （三套 = 这里的「正在加载」、未开启的引导版式、已开启的「还没有任何提案」。） */}
          <div className="mt-6 text-[22px] font-medium leading-8 text-foreground max-[960px]:text-lg">正在加载提案…</div>
          <div className="mt-2 max-w-[420px] text-[14px] leading-6 text-[#585858]">
            稍候
          </div>
          {/* ⚠️ 2026-10-26 **透明占位**（三套空态都补了这一个）：未开启那套底下有「开启」按钮
              （36px 高 + 上面 24px 间距 = 60），这一套没有，`justify-center` 的基准就差 30px，
              开关一开一关整块会上下跳。补一个**尺寸完全对齐按钮那一组**的空标签顶掉这个差。
              ⚠️ 改按钮的 `mt-*` 或高度时，**这里必须一起改**，否则又对不上了。
              宽度只为跟按钮同宽好看，纵向不起作用。 */}
          <div className="mt-6 h-9 w-[92px] shrink-0 invisible" aria-hidden="true" />
        </div>
      );
    }
    // ⚠️ 2026-10-26 `-translate-y-[60px]`：**空态整块不在容器的正中，而是往上抬 60px**。
    // 用户原话：「这块并不是上下去居中的，整体向上偏移 60px」「直接按照我给你的 class，向上 60px」。
    // 跟设计稿对得上：稿子里这段内容的中心比可用区中心**高约 60~70px**（我从设计稿截图量的），
    // 即设计本来就是偏上的，`justify-center` 的严格居中是错的。
    // ⚠️ 加在**这个根 div**（三套空态共用它）上，所以「正在加载 / 开启自主进化 / 还没有任何提案」
    // 三套抬升量一致，切换时不会跳。用 transform 不用 padding：只想挪视觉位置，不想动 flex
    // 的居中基准，也不想让容器高度跟着变。**要撤掉直接删这个类即可。**
    return (
      <div className="flex h-full -translate-y-[60px] flex-col items-center justify-center px-8 text-center">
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
              className="pointer-events-none h-[187px] w-[280px] select-none max-[960px]:h-[131px] max-[960px]:w-[196px]"
            />
            {/* 标题规格（用户 2026-10-26 二次确认，来自设计稿标注）：
                PingFang SC / **22px** / 字重 **500** / 行高 **32px** / 字距 0 / 文字-T1。
                改前是 `text-xl font-semibold`（20px / 600）—— 设计稿比它**大一号、轻一档**。
                颜色仍走 `text-foreground` 不写死 `#000000`：设计稿标的就是「文字/T1」，
                本模块既定口径是「**T1 走 token、T2 以下写精确值**」（先例见本文件 :506 与
                `AdjustProposalDialog.tsx` 的对话框标题）。
                `max-[960px]:text-lg` 是原来的窄屏档，保留；它的行高（28px）会盖掉宽屏的
                `leading-8`，靠的是 Tailwind 把响应式变体统一排在 base utilities 之后。 */}
            <h3 className="mt-6 text-[22px] font-medium leading-8 text-foreground max-[960px]:text-lg">
              开启自主进化，让经验沉淀为SKILL
            </h3>
            {/* 副文案规格（用户 2026-10-26 二次确认）：PingFang SC / **14px** / 400 / 行高 **24px** / 字距 0 / 文字-T3。
                改前是 `text-[13px] leading-[20px] text-secondary`。
                颜色按本模块口径**写精确值**（T2 以下不套 token）：T3 = `#585858` —— 仓内已有先例
                （下方计数行的「当前第」就是 `text-[#585858]`）。
                上下间距：**上 8px**（`mt-2`，与改前一致）、**下 24px**（落在下面按钮的 `mt-6` 上，原 `mt-5` 是 20）。 */}
            <p className="mt-2 max-w-[420px] text-[14px] leading-6 text-[#585858]">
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
          <>
            <img
              src={EMPTY_IMAGE}
              alt=""
              aria-hidden="true"
              className="pointer-events-none h-[187px] w-[280px] select-none max-[960px]:h-[131px] max-[960px]:w-[196px]"
            />
            {/* ⚠️ 2026-10-26 排版骨架与上面两套**逐项对齐**（`mt-6` / 22px / 500 / 32px 标题，
                `mt-2` / 14px / 400 / 24px 副文案）—— 用户要求「这个界面的样式也要同步，
                不然我切换的时候，感觉位置上下偏移了」。
                改前是 `mt-3 text-lg font-semibold` + `mt-1.5 text-[13px] leading-[20px] text-secondary`，
                跟引导版式差一档字号、两处间距，切换时就跳。
                ⚠️ 唯一**必然**的差是：引导版式底部多一个 36px 按钮 + 24px 间距 = 60px，
                那一套的内容总高就是比别人高 60 —— 见下方注释。 */}
            <div className="mt-6 text-[22px] font-medium leading-8 text-foreground max-[960px]:text-lg">
              {hasAnyProposal ? '待处理的提案都看完了' : '还没有任何提案'}
            </div>
            <div className="mt-2 max-w-[420px] text-[14px] leading-6 text-[#585858]">
              {hasAnyProposal
                ? '新提案会在下一轮扫描后出现在这里，也可以切到「看板」回看已处理的记录。'
                : '系统会分析会话并把可复用的工作方法沉淀成提案，稍后再来看看。'}
            </div>
            {/* ⚠️ 2026-10-26 **透明占位** —— 用户原话：「这块开启自动进化的时候底下没有这个按钮，
                导致这块开启关闭的时候，高度上下偏移了。所以这块放一个空标签，这样两边的元素就对应上了」。
                高度/间距**必须与引导版式那个「开启」按钮逐项一致**（`mt-6` + `h-9`=36px）：
                按钮是 36 + 24 = 60，这里就是同一个 60。**改一处必须改另一处。** */}
            <div className="mt-6 h-9 w-[92px] shrink-0 invisible" aria-hidden="true" />
          </>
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
  const canAct = isPending && !busy && Boolean(detail?.revisionHash);
  // `extraText`（evidence/goal 那段补充说明）2026-10-23 已按用户要求**去掉**：
  // 卡片里不再有第二个文本段落，描述区自己固定高 + 滚动来兜长文案。

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 卡片区自己滚：高度不够时先滚卡片，底部缩略条始终留在原地。
          整条链路都是 flex 纵列，大卡走 flex-1 **拉伸填满可用高度**——
          2026-10-23 去掉了写死的 min-h-[355px]：窗口高时卡下方会空一截，
          把缩略条推得离卡片很远。
          ⚠️ **2026-10-23 补 `overflow-x-hidden`**（用户：「在 682 的时候有个横向滚动条去掉」）。
          · 成因：`overflow-y: auto` 会把 `overflow-x` 一起算成 `auto`，于是**任何**横向溢出
            都变成滚动条；本层里的横向溢出只有一处 —— 左右翻页箭头挂在卡片列外侧
            `-left/-right-[92px]`，而卡片列是 `max-w-[540px]` **居中**的
            ⇒ 窗口宽 682 时（内容区 682 − 根容器 `px-6` 48 = 634，卡片列两侧各约 47px）
            箭头探出约 **45px** ⇒ 冒出横向滚动条。**宽屏下箭头落在容器内，不溢出，所以看不见这问题。**
          · 缩略条那条 `-mx-6 px-6` **不是**成因：它的父级自带 `px-6`，负边距正好吃掉，不溢出。
          · ⚠️ **代价（已知，未处置）**：窄屏下箭头同样被裁掉 —— 它本来就已在容器外，
            裁了之后**彻底不可见也点不到**（宽屏不受影响）。要不要给窄屏另做处置
            （把箭头收进容器 / 改成上下按钮）**等他表态**，别自己动。
          · 别用 `overflow-hidden` 一把梭 —— `overflow-y` 还得是 `auto`，卡片区要高时能滚。 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
        {/* 详情大卡 + 左右箭头，只在有上/下一条时可用。
            卡片列宽走 BOARD_CARD_COLUMN_CLASS（`w-full max-w-[540px]`，跟 WorkshopView 的计数行共用同一个类，
            左右边界才始终对齐）。箭头挂在**卡片列自己的**左右外侧 96px 处——
            不能让它们贴外层容器边缘：卡片列是居中的，贴边缘会离卡片两百多像素远。
            列本身也走 flex-1，好让下面那张大卡把剩余高度吃满。
            ⚠️ **2026-10-26 这一层没有再挂 `min-h-0`**：截断问题最后是在**卡片自己身上**
            解决的（卡片 `min-h-0 + overflow-y-auto`，见 article 上的注释——那里记了绕过的三版）。
            本列保留 `flex-1` + 默认 `min-height: auto` 即可：卡片已经是滚动容器、高度不会
            超出容器，本列自然也不会溢出。**别再把 `min-h-0` 加回来**，那样卡片会被压到
            内容以下、内容重新溢出（第一版的老毛病）。 */}
        <div className={`relative flex flex-1 flex-col ${BOARD_CARD_COLUMN_CLASS}`}>
        <button
          type="button"
          onClick={() => move(-1)}
          disabled={safeIndex === 0}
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
          className="absolute -left-[92px] top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-surface text-[#868686] shadow-[0px_4px_12px_0px_rgba(18,33,112,0.08)] transition-colors hover:bg-surface-raised disabled:opacity-25 max-[960px]:hidden"
        >
          <ChevronLeftIcon className="h-5 w-5" />
        </button>

        <article
          // key 跟着提案走，切换时重放一次淡入，视觉上能看出换了一条。
          key={current.id}
          // ⚠️ 临时调试探针用的 ref（见上面 `cardRef` 那段，排查完跟那段一起删）。
          ref={cardRef}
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
          // ⚠️ **2026-10-26 最终形态：卡片自己滚（`min-h-0 overflow-y-auto`）**。
          // 这一格绕了三版，记住结论：**卡片高度被容器限制、内容超出时由卡片自己出滚动条**，
          // 这样卡片边框和**底部圆角永远完整可见**，按钮行再也不会被容器裁掉半截。
          //   · 第一版：两处 `min-h-0` 都在 ⇒ 卡片被压扁、内容溢出卡片，按钮跑到卡外；
          //   · 第二版：去掉 `min-h-0` ⇒ 卡片按内容高撑开、外层滚动 ⇒ 用户看到的是
          //     「按钮被截断、看不到卡片底部圆角」（他 2026-10-26 的原话），等于把截断
          //     从卡片挪到了外层容器，问题没解决；
          //   · 现在：`min-h-0` 回来 + 本卡 `overflow-y-auto`。内容超出时滚的是**卡片内部**，
          //     卡片自己的高度始终等于容器给的高度 ⇒ 圆角/按钮行都在卡内。
          //   · 由此**所有直接子项必须 `shrink-0`**（滚动容器 + flex 纵列时，子项默认
          //     `flex-shrink: 1` 会被压扁而不是溢出——压扁就没有滚动条了）。缺一个就会
          //     出现「这一块永远显示不全、也不滚」。
          //   · `overflow-x-hidden` 是因为 `overflow-y: auto` 会把 x 也算成 auto；
          //     卡内没有任何横向溢出的东西，留着防止窄屏冒出横向滚动条。
          // ⚠️ 「按钮行 → 卡片底边」那段就是本卡的 `padding-bottom`（矮屏 8），
          // **不是挂在底部块上的** —— 用户点名底部块时别改错地方。
          className="workshop-board-card relative z-10 flex min-h-0 w-full flex-1 animate-fade-in flex-col overflow-y-auto overflow-x-hidden rounded-3xl border-2 border-surface bg-surface bg-[radial-gradient(27%_58%_at_0%_99%,color-mix(in_srgb,#8d34db_5%,transparent)_0%,transparent_100%),radial-gradient(21%_59%_at_100%_0%,color-mix(in_srgb,var(--lobster-primary)_8%,transparent)_0%,transparent_100%)] p-6 shadow-[0px_2px_20px_10px_rgba(0,0,0,0.02)] max-[960px]:rounded-2xl max-[960px]:p-5"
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
              宽屏（高窗口）仍是设计稿的 25px。 */}
          <h2 className="workshop-board-card-title mt-[25px] shrink-0 text-[18px] font-medium leading-6 text-foreground max-[960px]:text-lg">
            {displayProposalTitle(current.title)}
          </h2>
          {/* 中文名（设计稿里英文标题**下面**那行，2026-10-23 用户：「标题都改成英文」+ 截图）。
              数据来源是 `skillName`：英文进了 `title`、中文留在 `skillName`（见 demoData 文件头）。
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
          <p className="h-6 shrink-0 truncate text-[15px] leading-6 text-[#585858]">{displayProposalSkillName(current)}</p>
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
                滚动出口全卡一个（卡片自身），免得出现内外两层滚动条。 */}
          <p className="workshop-board-card-desc mt-1 min-h-fit grow shrink-0 text-[15px] leading-[1.85] text-secondary max-[960px]:text-[14px] max-[960px]:leading-[1.7]">
            {displayProposalDescription(current)}
          </p>

          {record?.statusReason && !isPending && (
            <p className="mt-3 shrink-0 text-[13px] leading-[20px] text-muted">状态原因：{record.statusReason}</p>
          )}

          {/* 底部块：作者行 + 操作按钮行，**两行一起贴卡片底边**。
              贴底靠这一层的 `mt-auto` —— flex 纵列里它吃掉上方全部剩余空间，
              所以卡片被拉伸（大卡是 `flex-1`）时按钮行始终落在底部；
              **不是**用某个写死的 `mt-*` 把按钮行「推」到某个位置：
              那样卡片一拉高，按钮行就会浮在半空、下面空一截。
              ⚠️ **2026-10-26 起剩余空间先被描述区（`grow`）吃掉了** ⇒ 这里的
              `mt-auto` 正常情况拿到 0，成了纯兜底。
              **两个都留着**：删了 `mt-auto` 就只剩描述区一个贴底机制，它一出问题按钮行就浮空。
              ⚠️ `shrink-0`：本卡是滚动容器（见 article 注释），卡里每个直接子项都要写上。
              块内两行间距走容器的 `gap-6`（**24px** —— 设计稿给的是作者行与下方按钮组 24px；
              一开始落成 `gap-5` 20px，是把原来按钮行那条 `mt-5` 的值照搬了，已按稿子纠正），
              与上方内容的 24px 间距走容器的 `pt-6`（原来是挂在作者行上的）。
              ⇒ 两个子项自己都不再带定位用的 margin。
              ⚠️ **2026-10-26 矮屏跟着收一档**（用户连着点名这块的「上 margin」「下间距」）：
              `pt-6`(24)→**`pt-4`(16)**、`gap-6`(24)→**`gap-4`(16)**。判据是**窗口高度**
              （`index.css` 里 `.workshop-board-card-footer`），见 article 上的注释 ——
              **不是**宽度断点，别再往这里写 `max-[960px]:*`。
              宽屏（高窗口）不动，仍是设计稿的 24。
              ⚠️ 这块自己**没有下 padding**：「按钮行 → 卡片底边」那段是卡片的 `padding-bottom`。 */}
          <div className="workshop-board-card-footer mt-auto flex shrink-0 flex-col gap-6 pt-6">
            {/* 设计稿（23）这行只有「头像 + 起草者 Nextwork」——相对时间不在这里重复：
                等待时长在右上角那条状态里已经给过（「已等待 2小时35分钟」）。
                整组（版本圆标 + 文案）挂 `AuthorLine`，与「看板」详情**同一份实现**；
                「Nextwork」的字重、圆标里那个 1px 居中补偿都在那边，别在这边重写。
                容器 gap 8px（`gap-x-2`）是圆标与文字块之间那一档。 */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-4">
              <AuthorLine version={record?.proposedVersion} />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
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
                    onClick={() => onSkip(current)}
                    disabled={!canAct}
                    title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法不采纳'}
                    className={`${PROPOSAL_ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised`}
                  >
                    不采纳
                  </button>
                  <button
                    type="button"
                    onClick={() => onAdjust(current)}
                    disabled={busy}
                    className={`${PROPOSAL_ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised`}
                  >
                    修改
                  </button>
                  <button
                    type="button"
                    onClick={() => onUse(current)}
                    disabled={!canAct}
                    title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法采纳'}
                    className={`${PROPOSAL_ACTION_BUTTON_CLASS} bg-foreground text-background transition-opacity hover:opacity-90`}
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

        <button
          type="button"
          onClick={() => move(1)}
          disabled={safeIndex >= total - 1}
          aria-label="下一条提案"
          // 右侧这颗：与卡片间距 60px（`-right-[92px]` = 60 + 按钮 32）。
          // icon 用 `text-foreground`（设计稿的 `#000000`）：左侧那颗走的是设计稿的**未选中态**
          // 灰色 `#868686`，两边不同是刻意的，理由见左侧的长注释。
          // 阴影按用户 2026-10-23 单独给的「右侧的」规格：`0px 4px 16px 0px rgba(18,33,112,0.12)`
          // —— 比左侧那颗（12px/0.08）更散也更实，**左右不同是刻意的**，别「顺手对齐」成一边。
          className="absolute -right-[92px] top-1/2 z-10 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-surface text-foreground shadow-[0px_4px_16px_0px_rgba(18,33,112,0.12)] transition-colors hover:bg-surface-raised disabled:opacity-25 max-[960px]:hidden"
        >
          <ChevronRightIcon className="h-[14px] w-[14px]" />
        </button>
        </div>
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
          className="workshop-board-strip scrollbar-hidden -mx-6 flex cursor-grab snap-x snap-proximity gap-4 overflow-x-auto px-6 pb-[58px] pt-12 active:cursor-grabbing"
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
                className={`relative flex h-[120px] w-[200px] shrink-0 snap-center flex-col gap-1 rounded-2xl border-[0.5px] p-4 text-left transition-shadow max-[960px]:w-[180px] max-[960px]:p-3 ${
                  selected
                    ? 'border-border bg-surface shadow-[0px_2px_20px_10px_rgba(0,0,0,0.05)]'
                    : // 不要 hover 位移：卡片在可拖拽的条子里，悬停时上浮会跟拖拽手感打架。
                      'border-[#EBEBEB] bg-surface shadow-[0px_2px_20px_10px_rgba(0,0,0,0.02)]'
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
                <span className={`${THUMB_TITLE_CLASS} ${selected ? 'text-foreground' : 'text-[#868686]'}`}>
                  {displayProposalTitle(item.title)}
                </span>
                <span className={`${THUMB_NAME_CLASS} ${selected ? 'text-[#585858]' : 'text-[#868686]'}`}>
                  {displayProposalSkillName(item)}
                </span>
                <span className={`${THUMB_DESC_CLASS} ${selected ? 'text-[#868686]' : 'text-[#B5B5B5]'}`}>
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