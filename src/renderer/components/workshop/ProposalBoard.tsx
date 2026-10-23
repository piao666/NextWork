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
import { ArrowUpRightIcon, ChevronLeftIcon, ChevronRightIcon } from '@heroicons/react/24/outline';
import React, { useEffect, useRef } from 'react';

import type { SkillProposalInspectResult, SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import {
  BOARD_CARD_COLUMN_CLASS,
  boardStatusDotClass,
  boardStatusLabel,
  displayProposalTitle,
  PROPOSAL_KIND_BADGE_CLASS,
  proposalKindLabel,
} from './proposalView';

interface ProposalBoardProps {
  /** **只含待处理提案**，按上层给的顺序（引擎按 updatedAt 倒序） */
  proposals: SkillProposalManifestEntry[];
  currentIndex: number;
  onIndexChange: (index: number) => void;
  detail: SkillProposalInspectResult | null;
  busy: boolean;
  /** 库里到底有没有提案——用来区分「还没扫出提案」和「待处理的都处理完了」两种空态 */
  hasAnyProposal: boolean;
  /** 顶栏「自主进化」开关是否开着。没开时的空态是设计稿 26 的缺省引导，版式完全不同。 */
  autonomousEnabled: boolean;
  onUse: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  onSkip: (entry: SkillProposalManifestEntry) => void;
}

// 引擎侧没有「人」的概念，起草者统一写产品名，别造一个假作者。
const AUTHOR = 'Nextwork';

/**
 * 底部缩略卡的两段文字规格。**选中态和未选中态只有颜色不同**（各降一档：
 * 标题 T1/T4、描述 T4/T5），字号字重行高字距完全一样，所以抽成常量共用——
 * 两处各写一遍，改一处漏一处是最容易出的错。
 */
const THUMB_TITLE_CLASS = 'truncate text-[14px] font-medium leading-[24px] tracking-[0.05em]';
const THUMB_DESC_CLASS = 'line-clamp-2 text-[12px] font-normal leading-[18px]';

/**
 * 详情卡底部三个操作按钮的**共同规格**（设计稿 2026-10-23）：
 * 上下 padding 5px、左右 16px、圆角 **8px**（原来是 `rounded-xl` 12px）、
 * 字号 14px / 字重 **400**（原来的 `font-medium` 是 500，要降）/ 行高 22px / 字距 0。
 * 三个按钮抽一份共用 —— 各写一遍必然改一处漏一处。
 * 按钮之间间距 12px，在按钮行的 `gap-3` 上，不在这里。
 * 底色/边框/悬停，以及 `transition-colors` 与 `transition-opacity` 的差别留给调用点：
 * 主按钮（采纳）设计稿给的是 `#181818` 底 + `#FFFFFF` 字，对应主题 `bg-foreground` + `text-background`
 * 这组反色对（浅色下 `#0D0D0D` / `#F8F9FB`），**不写死** —— 它俩要跟着深色主题一起翻转。
 */
const ACTION_BUTTON_CLASS =
  'rounded-lg px-4 py-[5px] text-sm font-normal leading-[22px] disabled:opacity-50';

/** 空态插画，两倍图（560x373），显示按逻辑尺寸 280x187 给。 */
const EMPTY_IMAGE = `${import.meta.env.BASE_URL}skill/normal.webp`;

/** 缩略卡右上角「选中」角标（2026-10-23 用户给的设计素材，逻辑尺寸 8×8）。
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
  hasAnyProposal,
  autonomousEnabled,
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

  if (!current) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 text-center">
        {/* 设计稿（26）：自进化没开时是指引，不说「没有数据」——因为「没有」正是开关关着造成的，
            光说没数据用户不知道下一步该干嘛。 */}
        {!autonomousEnabled ? (
          <>
            <div className="flex h-[146px] w-[176px] items-center justify-center rounded-2xl border border-dashed border-border max-[960px]:h-[110px] max-[960px]:w-[133px]">
              <img
                src={EMPTY_IMAGE}
                alt=""
                aria-hidden="true"
                className="pointer-events-none h-[118px] w-auto select-none max-[960px]:h-[88px]"
              />
            </div>
            <h3 className="mt-6 text-xl font-semibold text-foreground max-[960px]:text-lg">
              开启自主进化，让经验沉淀为 SKILL
            </h3>
            <p className="mt-2 max-w-[420px] text-[13px] leading-[20px] text-secondary">
              开启后，系统将自动分析会话，发现可复用的工作方法并生成 SKILL
            </p>
            {/* 这是**说明**不是按钮：开关在顶栏，点了这里没有可执行的动作，
                做成 button 就是个假按钮。所以用静态胶囊。 */}
            <div className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-foreground px-5 py-2.5 text-sm font-medium text-background">
              <ArrowUpRightIcon className="h-4 w-4 shrink-0" />
              打开右上角「自主进化」开关，即可开始
            </div>
            <p className="mt-3 text-[13px] text-muted">开启后由系统自动扫描，无需手动操作</p>
          </>
        ) : (
          <>
            <img
              src={EMPTY_IMAGE}
              alt=""
              aria-hidden="true"
              className="pointer-events-none h-[187px] w-[280px] select-none max-[960px]:h-[131px] max-[960px]:w-[196px]"
            />
            <div className="mt-3 text-lg font-semibold text-foreground">
              {hasAnyProposal ? '待处理的提案都看完了' : '还没有任何提案'}
            </div>
            <div className="mt-1.5 max-w-[360px] text-[13px] leading-[20px] text-secondary">
              {hasAnyProposal
                ? '新提案会在下一轮扫描后出现在这里，也可以切到「看板」回看已处理的记录。'
                : '系统会分析会话并把可复用的工作方法沉淀成提案，稍后再来看看。'}
            </div>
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
  const dotClass = boardStatusDotClass(current.status);
  // `extraText`（evidence/goal 那段补充说明）2026-10-23 已按用户要求**去掉**：
  // 卡片里不再有第二个文本段落，描述区自己固定高 + 滚动来兜长文案。

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 卡片区自己滚：高度不够时先滚卡片，底部缩略条始终留在原地。
          整条链路都是 flex 纵列，大卡走 flex-1 **拉伸填满可用高度**——
          2026-10-23 去掉了写死的 min-h-[355px]：窗口高时卡下方会空一截，
          把缩略条推得离卡片很远。 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* 详情大卡 + 左右箭头，只在有上/下一条时可用。
            卡片列宽走 BOARD_CARD_COLUMN_CLASS（`w-full max-w-[540px]`，跟 WorkshopView 的计数行共用同一个类，
            左右边界才始终对齐）。箭头挂在**卡片列自己的**左右外侧 96px 处——
            不能让它们贴外层容器边缘：卡片列是居中的，贴边缘会离卡片两百多像素远。
            列本身也走 flex-1，好让下面那张大卡把剩余高度吃满。 */}
        <div className={`relative flex min-h-0 flex-1 flex-col ${BOARD_CARD_COLUMN_CLASS}`}>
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
          // `relative z-10`：WORKSHOP 外层容器铺了一底主色氛围光（radial-gradient），大卡要压在它上面。
          // 卡片底色按设计稿：白底 + 两片极淡的角部雾（左下紫、右上蓝），
          // `bg-surface` 给 background-color、`bg-[radial-gradient(...)]` 给 background-image，两者叠加。
          // ⚠️ 紫色 `#8d34db` 主题里**没有对应 token**（primary 是 #294afb，对不上），
          // 只能写精确值；蓝色那片走 `--lobster-primary` + color-mix 取 8% alpha。
          // 阴影也用设计稿那条，不是 `shadow-elevated`（后者是 0 4px 12px rgba(0,0,0,.1)，重得多）。
          // padding 24px = p-6。**设计稿还给了 `gap: 24px`，没落** —— 卡片里每段本来就有
          // 自己的 mt（mt-5/mt-3/mt-auto pt-6），再加 gap-6 会变成双倍间距，要落得先把那些 mt 去掉。
          className="relative z-10 flex w-full min-h-0 flex-1 animate-fade-in flex-col rounded-3xl border-2 border-surface bg-surface bg-[radial-gradient(27%_58%_at_0%_99%,color-mix(in_srgb,#8d34db_5%,transparent)_0%,transparent_100%),radial-gradient(21%_59%_at_100%_0%,color-mix(in_srgb,var(--lobster-primary)_8%,transparent)_0%,transparent_100%)] p-6 shadow-[0px_2px_20px_10px_rgba(0,0,0,0.02)] max-[960px]:rounded-2xl max-[960px]:p-5"
          aria-live="polite"
        >
          {/* 头部一行：左 kind 胶囊（26px）、右状态行（16px 行高），两者高度不同，
              按设计稿**上下居中**对齐（原来是 items-start，两颗元素的顶边齐、
              视觉重心反而错开）。 */}
          <div className="flex items-center justify-between gap-3">
            <span className={PROPOSAL_KIND_BADGE_CLASS}>{proposalKindLabel(current.kind)}</span>
            {/* 右上角状态行：圆点 + 文案（「已等待 2小时35分钟」）。
                设计稿（2026-10-23）：点与文字间距 6px（= gap-1.5）、文字 12px/400/行高16px/字距 0.05em。
                ⚠️ 颜色写精确值 `#585858`（设计稿 文字/T3），**不是 `text-secondary`**——
                主题的 `--lobster-text-secondary` 是 `#6B7280`，偏蓝灰，跟这条中性灰对不上。
                左右内边距 8px（`px-2`）：加完之后文字不再贴着卡片右边缘，与右边留 8px 空。 */}
            <span className="flex shrink-0 items-center gap-1.5 px-2 text-[12px] font-normal leading-4 tracking-[0.05em] text-[#585858]">
              {dotClass && <span className={`h-2 w-2 rounded-full ${dotClass}`} />}
              {boardStatusLabel(current)}
            </span>
          </div>

          {/* 标题。设计稿（2026-10-23）：18px / 字重 500 / 行高 24px / 字距 0；
              与上方头部行 25px（`mt-[25px]`，原来写的 mt-5 是 20px）。
              颜色**保留 `text-foreground`**：设计稿标的是 文字/T1 `#000000`，主题 foreground 浅色下是
              `#0D0D0D`，差一档但都在近黑里、肉眼看不出；而它深色主题下会翻成白，是真正随主题变的
              语义色，不能写死成 `#000000`。
              ⚠️ 窄屏降级 `max-[960px]:text-lg`（18px）跟基础值同宽，**本次改动后已成 no-op**，
              先留着不动；要窄屏再小一档，得改成明确值。 */}
          <h2 className="mt-[25px] text-[18px] font-medium leading-6 text-foreground max-[960px]:text-lg">
            {displayProposalTitle(current.title)}
          </h2>
          {/* 描述区：**固定 128px 高（`h-32`），内容超出自己滚**，别让长描述把卡片撑变形。
              设计稿（2026-10-23）原话「固定高度是128px，有滚动条」。
              ⚠️ 行高是 `1.85 × 15px ≈ 27.75px`，所以 128px 里大约放得下 4 行半。
              原来的第二个段落（evidence/goal，`text-muted` 那个）已删，见上面 `extraText` 注。 */}
          <p className="mt-3 h-32 overflow-y-auto text-[15px] leading-[1.85] text-secondary max-[960px]:text-[14px] max-[960px]:leading-[1.7]">
            {current.description}
          </p>

          {record?.statusReason && !isPending && (
            <p className="mt-3 text-[13px] leading-[20px] text-muted">状态原因：{record.statusReason}</p>
          )}

          {/* 底部块：作者行 + 操作按钮行，**两行一起贴卡片底边**。
              贴底靠这一层的 `mt-auto` —— flex 纵列里它吃掉上方全部剩余空间，
              所以卡片被拉伸（大卡是 `flex-1`）时按钮行始终落在底部；
              **不是**用某个写死的 `mt-*` 把按钮行「推」到某个位置：
              那样卡片一拉高，按钮行就会浮在半空、下面空一截。
              块内两行间距走容器的 `gap-6`（**24px** —— 设计稿给的是作者行与下方按钮组 24px；
              一开始落成 `gap-5` 20px，是把原来按钮行那条 `mt-5` 的值照搬了，已按稿子纠正），
              与上方内容的 24px 间距走容器的 `pt-6`（原来是挂在作者行上的）。
              ⇒ 两个子项自己都不再带定位用的 margin。 */}
          <div className="mt-auto flex flex-col gap-6 pt-6">
            {/* 设计稿（23）这行只有「头像 + 起草者 Nextwork」——相对时间不在这里重复：
                等待时长在右上角那条状态里已经给过（「已等待 2小时35分钟」）。
                设计稿（2026-10-23）：整体 12px / 行高 16px；「起草者」是 文字/T3 `#585858`、
                「Nextwork」是 文字/T2 且字重 500；**两者间距 4px**（`gap-1`，不靠空格——空格宽度
                随字体变，量不准）；圆标与文字块之间仍是 8px（容器 `gap-x-2`）。
                ⚠️ `#585858` 写精确值：主题 `text-secondary` 是 `#6B7280`（偏蓝灰）对不上；
                「Nextwork」保留 `text-foreground`（浅色下 `#0D0D0D`，与设计稿 `#181818` 同属近黑、
                看不出差别，而它深色主题下会翻白，写死就坏了）。 */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-4">
              {/* 引擎给的是 `v1`/`v2`，设计稿（16/23）里这个圆内是大写「V2」，所以加 uppercase
                  而不改数据本身。这里**不要**再拼 v 前缀。
                  设计稿（2026-10-23）：24×24 / 圆 / 文字 10px-500-行高16px / 字距 0。
                  **颜色保留 `bg-foreground` + `text-background`**：设计稿标的是 `#181818` / `#FFFFFF`，
                  主题这组反色对浅色下是 `#0D0D0D` / `#F8F9FB`，各差一档但都在近黑/近白里看不出来；
                  而它俩是**成对随主题翻转**的（深色主题下会变成亮底暗字），写死就把主题弄坏了。
                  ⚠️ `translate-y-[1px]` 不是随手加的：无头像素台实测（`d:/tmp/dotlab/measure-center.cjs`）
                  —— **1 倍缩放下这行 10px 大写文字在 24px 圆里偏上 1.5px**（字顶留白 7 / 字底 10），
                  推 1px 后降到 0.5px 偏差（8 / 9）；2 倍缩放下是 0.5px 上下互换（16/18 → 18/16），
                  两种缩放都不亏。而且把行高换成 24px 或 1 **量出来一模一样** ⇒ **不是行高的问题**，
                  是字体 ascent/descent 不对称 —— 想靠调行高修居中，方向就是错的。删掉这行位移，
                  文字在 1x 屏上会明显偏上。 */}
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground text-[10px] font-medium uppercase leading-4 text-background">
                <span className="translate-y-[1px]">{record?.proposedVersion ?? 'v1'}</span>
              </span>
              <span className="flex items-center gap-1 text-[#585858]">
                起草者
                <span className="font-medium text-foreground">{AUTHOR}</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              {isPending ? (
                <>
                  <button
                    type="button"
                    onClick={() => onSkip(current)}
                    disabled={!canAct}
                    title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法不采纳'}
                    className={`${ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised`}
                  >
                    不采纳
                  </button>
                  <button
                    type="button"
                    onClick={() => onAdjust(current)}
                    disabled={busy}
                    className={`${ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised`}
                  >
                    修改
                  </button>
                  <button
                    type="button"
                    onClick={() => onUse(current)}
                    disabled={!canAct}
                    title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法采纳'}
                    className={`${ACTION_BUTTON_CLASS} bg-foreground text-background transition-opacity hover:opacity-90`}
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
          className="scrollbar-hidden -mx-6 flex cursor-grab snap-x snap-proximity gap-4 overflow-x-auto px-6 pb-[58px] pt-12 active:cursor-grabbing"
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
                className={`relative flex h-24 w-[200px] shrink-0 snap-center flex-col gap-1 rounded-2xl border-[0.5px] p-4 text-left transition-shadow max-[960px]:w-[180px] max-[960px]:p-3 ${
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
                        尺寸 8×8 = `h-2 w-2`（用户给的逻辑尺寸）；素材若是两倍图，
                        这里也按逻辑尺寸写，浏览器会自己缩。
                        `right-2 top-2`（8,8）沿用原值。 */}
                    <img
                      src={SUPERSCRIPT_IMAGE}
                      alt=""
                      aria-hidden="true"
                      draggable={false}
                      className="pointer-events-none absolute right-2 top-2 h-2 w-2"
                    />
                  </>
                )}
                {/* 选中/未选中只差颜色，字形走 THUMB_*_CLASS 共用常量。 */}
                <span className={`${THUMB_TITLE_CLASS} ${selected ? 'text-foreground' : 'text-[#868686]'}`}>
                  {displayProposalTitle(item.title)}
                </span>
                <span className={`${THUMB_DESC_CLASS} ${selected ? 'text-[#868686]' : 'text-[#B5B5B5]'}`}>
                  {item.description}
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