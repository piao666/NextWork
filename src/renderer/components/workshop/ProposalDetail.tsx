/**
 * 进化工坊「看板」右侧的提案详情（设计稿 2026-10-23 的宽屏右栏 / 窄屏全宽）。
 *
 * 版式跟「待处理」tab 那张大卡**同源不同壳**：徽章、等待时长、起草者头像、起草者这些
 * 与 `ProposalBoard` 是同一套设计语言（类名也共用 `proposalView.ts` 里的常量），
 * 但这边**没有卡片外壳**——设计稿里它是直接铺在内容区上的（无边框、无圆角底、无阴影），
 * 下面接一个浅灰圆角正文块，正文块底部渐隐。
 * 别「顺手」把它也套进 `rounded-3xl border-2 border-surface` 那层里。
 *
 * 两条与设计稿不一致、**刻意**的地方：
 * - ~~设计稿元信息行里有一项「V1.0」（技能当前版本），没渲染~~ —— **2026-10-28 已补上**，
 *   用户点名「这块前面要加个一个版本号」。⚠️ 补的是 **`record.proposedVersion`（提案版本）**，
 *   不是「技能当前安装的版本」：后者引擎侧至今没有字段（`SkillProposalTarget` 只有
 *   skillName / skillKey / skillDir / skillFile / source / currentContentHash）。
 * - 底部按钮只有「不采纳 / 修改 / 采纳」三个。旧版这里还有一个「评测」按钮
 *   （`skills.proposals.evaluate`），**设计稿没有它的入口**，已按稿移除。
 */
import React, { useRef, useState } from 'react';

import { SKILL_PROPOSAL_STATUS_LABEL, type SkillProposalInspectResult, type SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import { AnchoredPopover } from '../common/AnchoredPopover';
import {
  AuthorLine,
  KindBadge,
  MetaSeparator,
  PROPOSAL_ACTION_BUTTON_CLASS,
  proposalActionBlockedClass,
  type ProposalActionBlockedReason,
  ProposalStatusIndicator,
} from './ProposalChrome';
import {
  activeSkillVersionLabel,
  canShowRollbackAction,
  displayProposalChangeNote,
  displayProposalDetailContent,
  displayProposalHeading,
  displayProposalSkillName,
  formatEditedAt,
  proposalVersionLabel,
} from './proposalView';
import { ScanDetailContent } from './ScanDetailContent';

interface ProposalDetailProps {
  entry: SkillProposalManifestEntry;
  /** inspect 结果；未加载完为 null */
  detail: SkillProposalInspectResult | null;
  detailLoading: boolean;
  detailError: string | null;
  /** 有请求在飞时禁用动作按钮，避免乐观锁连撞 */
  busy: boolean;
  /**
   * 这条提案**正在被修订执行中**（2026-10-29）。
   *
   * 与 `busy` 的区别是时间尺度：`busy` 只覆盖一次 IPC 往返，而修订是引擎侧一个
   * 完整的 agent run（`queueMode:"followup"` 异步跑，几十秒到几分钟）。此前没人追踪它，
   * 于是 run 还在跑时「修改」照样可点 —— 用户连点三次，三个修订 run 排进同一个会话的
   * 队列（`followup`），第三次自然「没生效」。
   *
   * 锁的范围与 `busy` 一致（采纳 / 不采纳 / 修改全锁）：引擎侧修订 run 期间持有
   * target lease（`skill-workshop-target`），这时候 apply / reject 同样会撞，且
   * inspect 会等满 5 秒后抛 —— 也就是用户报的「这块数据没显示」。
   */
  revisionRunning?: boolean;
  /** 引擎未 running：按钮组整组换「扫描中…」加载行（写操作都要引擎）。
      【2026-10-26 文案】界面说「扫描中…」不说「引擎启动中…」（用户：「用户不知道啥叫引擎」）。 */
  engineStarting?: boolean;
  onApply: (entry: SkillProposalManifestEntry) => void;
  onAdjust: (entry: SkillProposalManifestEntry) => void;
  /**
   * 「修改」被锁住时**点下去**的回调（2026-10-29）。
   *
   * 用户要求「修改要加禁用，**并且点击的时候有个消息提示**」—— 两条同时要。
   * 原生 `disabled` 的按钮**不触发 click**，两个要求在同一个按钮上互斥
   * ⇒ 「修改」不用 `disabled`，改用 `aria-disabled` + 灰化样式 + 这里拦一道，
   * 视觉上是禁用的，点得动、点了就提示。
   */
  onAdjustBlocked?: () => void;
  /**
   * 「采纳 / 不采纳」被锁住时**点下去**的回调（2026-11-30）。
   *
   * 口径变更：10-29 这里写的是「采纳 / 不采纳保持原生 disabled（用户没要求它们可点，
   * 弹提示会更吵）」。**1130 用户推翻**：「置灰真的不能点，需要提示消息」。
   * 现场（生产 1.2.0）：提案「待处理中」但采纳置灰，原生 disabled 不触发 click，
   * 用户去点**没有任何反应**，只有悬停才有一句技术用语「尚未取到提案版本哈希」。
   * ⇒ 改成与「修改」同款：`aria-disabled` + 灰化样式 + 这里拦一道。
   *
   * ⚠️ 它提示的是「动作**没被发起**的原因」，与 10-28「三个动作只有三句死文案、
   * 失败一条不弹」不冲突 —— 那条管的是动作的**结果**，这里不碰结果。
   * 参数 = 具体是哪个条件把 `canAct` 压成 false（判定在本组件里，见 `blockedReason`）。
   */
  onActionBlocked?: (reason: ProposalActionBlockedReason, proposalId: string) => void;
  onReject: (entry: SkillProposalManifestEntry) => void;
  /**
   * 【2026-11-18 自进化 S4】「回退」：已应用提案退回上一版本（V4→V3→…逐级，
   * 30 天月窗口，超窗/无快照由引擎 skipped+reason）。只在 applied 状态的详情
   * 按钮行显示；乐观锁哈希与采纳同源（inspect 的 revisionHash）。
   */
  onRollback?: (entry: SkillProposalManifestEntry) => void;
}

const ProposalDetail: React.FC<ProposalDetailProps> = ({
  entry,
  detail,
  detailLoading,
  detailError,
  busy,
  revisionRunning,
  engineStarting,
  onApply,
  onAdjust,
  onAdjustBlocked,
  onActionBlocked,
  onReject,
  onRollback,
}) => {
  const record = detail?.record ?? null;
  // 【2026-12-04】「质检详情」弹层（通用组件 `AnchoredPopover`）的开 / 关。
  const [scanDetailOpen, setScanDetailOpen] = useState(false);
  // 触发元素：元信息行末尾那个「质检详情」标签。
  const scanDetailAnchorRef = useRef<HTMLButtonElement | null>(null);
  // 弹层挂载的容器：必须是**不滚动**的一层（滚动容器会把绝对定位的弹层裁掉半截）。
  // 本组件原来的根节点自己会滚动，所以外面新包了一层专门给它挂（见 return 处的注释）。
  const scanDetailContainerRef = useRef<HTMLDivElement | null>(null);
  const isPending = entry.status === 'pending';
  // 【2026-11-26 用户点名】「待处理」右下角不显示「回退上一版」——回退只属于已应用态
  // 的事后反悔。判据收敛到 `canShowRollbackAction`（唯一口径），下面 canRollback 与
  // 回退按钮行、以及 `ProposalList` 的 onRollback 透传全走它；`pending` 恒 false。
  const isApplied = canShowRollbackAction(entry);
  // 「N 个支持文件」已于 2026-12-03 整块删除（见下方元信息行处的注释），这里不再有相关判据。
  // 写动作要带乐观锁哈希，哈希只从 inspect 拿。拿不到就禁用，别硬发。
  // 2026-10-29：修订 run 执行中一并算作不可写（理由见 props 里 `revisionRunning` 的注释）。
  const canAct = isPending && !busy && !revisionRunning && Boolean(detail?.revisionHash);
  // 【1130】置灰时点了要说「为什么」：这里算出是哪一个条件压的 `canAct`。
  // 顺序与 ProposalChrome 里 `ProposalActionBlockedReason` 的注释一致。
  // pending 态才可能走到按钮（非 pending 渲染的是「该提案已处理」文案），所以这里只需拆后三个条件。
  const blockedReason: ProposalActionBlockedReason = revisionRunning
    ? 'revision-running'
    : !detail?.revisionHash
      ? 'revision-hash-missing'
      : 'busy';
  // 1118（S4）：回退只在已应用态可点，闸与写动作同款（引擎网关要求哈希必填）。
  const canRollback = isApplied && !busy && !revisionRunning && Boolean(detail?.revisionHash);
  // 修订依据（2026-10-28）：`goal` / `evidence` 是 record 上的**独立字段**，
  // 引擎的 `renderProposalMarkdown` 早期只渲染 name/description/content/version/date，
  // **这两个字段不进 PROPOSAL.md** ⇒ `detail.content` 里一个字都看不到。
  // 现场：用户在「修改」里写 test1，模型把 test1 追加进 `evidence`，看板详情毫无变化，
  // 用户判「我修了内容看板没更新」。所以正文块下面单开一段把它们亮出来。
  // ⚠️ 两个都要显示，别学 `WorkshopView` 那处 adjust 面板的 `evidence || goal` 二选一 ——
  // 那里是「给模型的上下文」，这里是「改了什么」，少一个就少一份证据。
  const revisionContext = (() => {
    const goal = record?.goal?.trim();
    const evidence = record?.evidence?.trim();
    if (!goal && !evidence) return '';
    return [goal ? `目标：${goal}` : '', evidence ? `依据：${evidence}` : '']
      .filter(Boolean)
      .join('\n\n');
  })();
  // 引擎侧从 2026-10-28 起也把这两个字段渲染进 draft 正文末尾（`## 修订依据`），
  // 并随 apply 原样写进 SKILL.md。**新 runtime 下 `detail.content` 自带这一段** ——
  // 这里再补一遍就显示两遍。所以按 content 是否已含该标题决定补不补：
  // 旧 runtime（引擎补丁还没重建）时补上，新 runtime 时让正文那一段自己说话。
  // 用的是 `includes` 而非行首匹配：正文里若出现同名标题，宁可少补一次也别重复。
  const contentHasRevisionContext = (detail?.content ?? '').includes('## 修订依据');
  const showRevisionContext = Boolean(revisionContext) && !contentHasRevisionContext;
  // 元信息行里那个版本号（2026-10-28 用户：「这块前面要加个一个版本号」，指「N 个支持文件」
  // 之前、截图里那个 `V1.0` 的位置）。
  // 数据源 = `record.proposedVersion`，引擎给的形如 `v1` / `v2` / `v3`（见
  // openclaw/src/skills/workshop/service-propose.ts:143 与 service.test.ts:623 那串断言）。
  // ⇒ 展示层补成 `V1.0` 这种两位写法（大写的 V + 一位小数），只做格式化、不改语义。
  // ⚠️ 这是**提案版本**（这条提案改到第几版），不是「技能当前安装的版本」——
  // 后者引擎侧仍然没有字段（见文件头那条「刻意不一致」）。名字上别写成 skillVersion。
  // 已经是 `1.0.0` 这类带点的值就原样保留，别硬补成 `V1.0.0.0`。
  // 【2026-12-07 产品口径】这一版**已被回退**时，标签改成当前生效的版本号（与正文里的
  // version 行同源，见 `displayProposalDetailContent`）；否则仍显示提案自己的版本。
  // 回退不改提案记录，照 record 显示的话回退后这里仍是「V2.0」，与技能实际状态不符。
  const currentSkill = detail?.currentSkill;
  const isRolledBack = currentSkill?.rolledBack === true;
  const proposedVersionLabel = isRolledBack
    ? activeSkillVersionLabel(currentSkill)
    : (() => {
        const raw = record?.proposedVersion?.trim();
        if (!raw) return null;
        return proposalVersionLabel(raw);
      })();

  return (
    // `w-full` + `min-w-0 flex-1`（2026-10-23 用户点名这条类串：「这块右侧要能根据客户端的
    // 屏幕，宽度剩余 100%」）。`flex-1` 管的是**在父 flex 行里分到剩余空间**，`w-full` 管的是
    // **这个盒子自己的基准宽度就是 100%** —— 两个都得在：只写 `flex-1` 时它的 flex-basis 是
    // `0%`，内容越窄越容易被压成一条；`w-full` 让它先按整行宽度要地，再被左栏挤掉。
    // `min-w-0` 保留：正文块里有 `<pre>`，不加这个下限，长行会把整列顶宽、把左栏挤变形。
    //
    // ⚠️ **2026-10-23 加了内边距 `py-4 px-5`（上下 16 / 左右 20）**（用户：「这块 padding
    // 改成 16px 20px」）—— 跟左栏那处**同一天、同一个手法**（外层不留白，各栏自己给）。
    // · 左右 20 跟左栏的 24 **不是一个数**，**别顺手拉平**：他这两处是分两条消息给的。
    // · 左边界：左栏那条 `border-r` 紧贴本栏（父级 `gap-6` 当天已去掉），
    //   所以分割线到正文的实际间距 = 20px；左栏内容到线的间距 = 24px（左栏自己的 `px-6`）。
    // · ⚠️ **`pt-4` 顶的是「tab 行下面」那道留白**：内容容器那个 `pt-4` 当天被删且没恢复，
    //   所以右栏顶部的 16px 现在由**这里**给（它跟左栏的 `py-4` 是同一天补的一对）。
    // · ⚠️ **底边当天先收窄成 `pb-1`（4px），2026-10-29 又改回 `pb-6`（24px）**
    //   （用户：「这块下 padding 改成 24px」）—— 现在**下比上还宽**：`pt-4`(16) / `pb-6`(24)。
    //   正文块 `flex-1` 会把多出来的高度自己吃掉，所以正文块只会变矮，不会留空档。
    //
    // ⚠️ **2026-10-23 同一天又给本栏加了封顶 `max-w-[972px]`**（用户：「这块做大的宽度 972px，
    // 如果大于那么左右留白」）—— **这是把「放开 100%」补上另一半**：放开的是下限（不再被压窄），
    // 这里封的是上限（宽屏下不再无限拉长）。
    // · 「左右留白」按**两侧都留**落 ⇒ `mx-auto`（多出来的宽度平分到左右）。
    //   ⚠️ 若他要的其实是**贴着分割线、只在右侧留白**，把 `mx-auto` 去掉即可（一个类的事）。
    // · ⚠️ **972 跟他之前否掉的那个数不是一回事，别记混**：文件头 / `WorkshopView` 里那个
    //   `max-w-[1020px]` 是**待处理那屏的内容区**（≈ 972 + 24×2 的根容器 padding，早作废）；
    //   这 972 是**看板右栏这一栏自己**的总宽，**含本栏的 `px-5`**。
    // · `w-full` 仍在：`max-w` 只管上限，没有 `w-full` 时它在 flex 行里会被内容顶宽而不是先要满。
    // · ⚠️ **`mx-auto` 在 flex item 上是有效的**（父级是 flex 行）—— 自动外边距会吃掉剩余空间并居中，
    //   不需要给父级加 `justify-center`（那会把左栏也一起推走）。
    //
    // ⚠️ **2026-10-29 封顶从 `max-w-[972px]` 换成宽度百分比 `w-[95.29%]`**（用户：
    //   「max-width 改成 width 百分比」）。理由跟待处理那张卡同一个：
    //   2K/高 DPI 机器上 972 的硬上限让右栏只占一小条，两侧留白几百像素，跟他本机比例对不上。
    //   95.29% = 972 / 1020（设计稿内容区），**在 1020 宽的内容区上仍是 972，跟改前完全一致**，
    //   窗口变宽就按同一比例跟着放大。
    //   · ⚠️ **别再加回 `max-w-[972px]`**，那是他明确要换掉的写法。
    //   · ⚠️ 也**别把 `w-full` 留在这儿**：`w-full` 与 `w-[…]` 都是 width utilities，
    //     同时存在时要靠生成顺序决定谁赢，等于埋了个随机数。只留一个 width 类。
    //
    // ⚠️ **2026-10-31 补「窄窗口固定、宽窗口百分比」的下限**（跟 `BOARD_CARD_COLUMN_CLASS`
    //   同一次、同一个诉求）：纯 `95.29%` 在窄窗口下跟着一起缩，两侧多出了原来没有的留白。
    //   现写 `min(100%, max(972px, 95.29%))`：内容盒 <1020 恒 972（= 原 `max-w-[972px]`
    //   在窄窗口下的实际行为），>1020 按比例放大；极窄时外层 `min(100%,…)` 兜底成满宽。
    // 【2026-12-04】外面多包了一层（下面这个 `relative` 的 div）：「质检详情」弹层要挂在
    //   **不滚动**的一层上，而本组件原来的根节点自己会滚动（`overflow-y-auto`）——
    //   弹层放进去会被裁掉半截。新外层只在父级里占位，宽度和伸缩都沿用原来那一组类；
    //   里面的滚动、内边距等全部不变。
    <div ref={scanDetailContainerRef} className="relative mx-auto flex min-h-0 min-w-0 w-[min(100%,max(972px,95.29%))] flex-1 flex-col">
    <div className="workshop-detail workshop-scrollbar flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto pt-4 pb-6 px-5">
      {/* 头部一行：左 kind 胶囊、右状态（待处理给等待时长、终态给胶囊）。
          两样都在 `ProposalChrome.tsx` 里，与「待处理」那张大卡共用同一份实现。 */}
      <div className="flex shrink-0 items-center justify-between gap-3">
        <KindBadge kind={entry.kind} />
        {/* 【2026-12-07 产品口径】这一版已被回退 ⇒ 状态显示「已回退」（回退不改提案状态，
            记录仍是 applied；判定来自引擎的 currentSkill.rolledBack）。其余状态照旧。 */}
        {isRolledBack ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 px-2 text-xs leading-4 text-[#585858]">
            <span className="h-2 w-2 shrink-0 rounded-full border border-white bg-[#868686]" />
            已回退
          </span>
        ) : (
          <ProposalStatusIndicator entry={entry} />
        )}
      </div>

      {/* 标题：设计稿（2026-10-23）是「<英文标识> / <中文名>」**两段**。
          · **最初只渲染了第一段** —— 当时判「第二段在数据里没有干净来源」：
            `skillName` 与 `title` 在**引擎给的记录**里是同一个值，拼起来会重复。
          · **2026-10-23 用户明确要求把右边那段补上**（「这块右侧还有一个中文的符号，
            符号左右间距……**8px**」）⇒ 两段都渲染，中间一个 `/`，**斜杠左右各 8px**（`mx-2`）。
          · 分隔符与两段**同一字阶**（16px / 500 / 24px、T1 `text-foreground`）：
            用户给的样式只有这一套，**没给斜杠单独的颜色** ⇒ 不另设色。
          · ⚠️ **两段之间的空白全靠 `mx-2`**：JSX 会把**只含空白的整行**去掉，
            所以下面三行**不会**额外插空格 —— **别把这三行并成一行写**，
            并了就会多出一个空格（间距变成 8 + 一个空格宽）。
          · ⚠️ **真实引擎数据下这两段可能撞车**：demo 里 `title` 是英文
            （`Office-output-verification`）、`skillName` 是中文，拼起来正好是设计稿那样；
            但**引擎**给的 title 是 `Create X` / `Update X`，剥掉前缀后**就是中文名**，
            会显示成「办公文档输出验证 / 办公文档输出验证」。**已向用户点出** ——
            要避免得先定第一段读哪个字段（`skillKey` 是现成的英文标识）。
          · 颜色保留 `text-foreground`（设计稿标 T1 `#000000`，主题浅色下 `#0D0D0D`，同属近黑；
            而它深色主题下会翻白，写死就把主题弄坏了）。
          · **2026-10-23 用户给了这个标题的完整字阶：16px / 500 / 24px / 字距 0**
          ⇒ 原来是 `text-[22px] font-semibold leading-[30px]`，**三个值全改了**
          （22→16、semibold(600)→**medium(500)**、30→24）。**这是设计稿的更新，不是笔误** ——
          他给的就是 16px，比原来小一档。 */}
      <h3 className="mt-3 shrink-0 text-[16px] font-medium leading-6 tracking-normal text-foreground">
        {displayProposalHeading(entry)}
        <span className="mx-2">/</span>
        {displayProposalSkillName(entry)}
      </h3>
      {/* 描述：设计稿给它 T4 那档中性灰，主题里最近的 `text-secondary` 偏蓝（#6B7280），
          所以写精确值。与详情卡那边同一口径。
          ⚠️ **2026-10-23 用户给了字阶 + 上间距**：13px / normal / 22px / T4 `#868686`，
          **上间距 4px** ⇒ 字号 `text-[14px]`→**`text-[13px]`**（行高 22 不变）、
          `mt-3`(12px)→**`mt-1`(4px)**。**两个值都改了，别只改一个。** */}
      <p className="mt-1 shrink-0 text-[13px] font-normal leading-[22px] tracking-normal text-[#868686]">
        {displayProposalChangeNote(record, entry)}
      </p>

      {/* 元信息行：起草者头像 + 起草者 | 编辑于… | V1.0 | N 个支持文件。
          「头像 + 起草者」这一组直接挂 `AuthorLine`，与「待处理」那张大卡**同一份实现**。
          ⚠️ **2026-10-28 这个位置只有一张 18×18 的 webp 头像**（用户：「原来icon的样式
          删了，只有一个webp懂么」）—— 原先的版本圆标及其所有样式已全部删除，
          `AuthorLine` 无参调用，行内也不再有任何版本号。
          ⚠️ **2026-10-23 用户给了上间距 12px** ⇒ `mt-4`(16px)→**`mt-3`(12px)**。
          ⚠️ **同一天又给了行内文字的完整样式**：12px / normal / **18px** / Flex + `align-items:center`
          / 字距 0 / T4 `#868686`，并点名「**这块 gap 12px**」。
          · **`leading-5`(20px) → `leading-[18px]`**：行高是这次唯一要改的值。
          · **`gap-x-3` 本来就等于 12px，没动**（他念的 12 跟现值同数，别「顺手」再调一档）。
          · `gap-y-1.5`（换行后的行距 6px）**他没提，没动**；`flex-wrap` 同理。
          · 每段自己的 `flex items-center gap-1` 就是样式里那个 `display:flex / align-items:center`。
          · ⚠️ 设计稿里这行还有一项 **`V1.0`（技能当前版本）**，**仍然没渲染**：
            引擎侧没有这个字段（`SkillProposalTarget` / manifest / record 都没版本号），
            编一个不如不显示 —— **这是已知缺口，等他给数据源**。
          ⚠️ 支持文件那段（「N 个支持文件」）**2026-12-03 整块删除**（用户：「把这部分直接
            去掉，前端也不要显示」）。它推翻了 12-01「0 个不显示、≥1 个显示」那条口径，
            10-28「0 也显示」更早已作废。原因：自进化从现在起只改 SKILL.md、不动依赖文件
            （回退只还原 SKILL.md，依赖文件回不去），这个数字对用户已经没有意义。
            **别照旧注释把这段加回来。** */}
      <div className="workshop-detail-meta mt-3 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-[12px] leading-[18px] text-[#868686]">
        <AuthorLine />
        <MetaSeparator />
        <span className="flex items-center gap-1">
          <img src={`${import.meta.env.BASE_URL}skill/workshop-clock.svg`} className="h-3.5 w-3.5 shrink-0" alt="" aria-hidden="true" />
          {formatEditedAt(record?.updatedAt ?? entry.updatedAt)}
        </span>
        {proposedVersionLabel && (
          <>
            <MetaSeparator />
            {/* 版本号（2026-10-28 用户）：位置照截图，「编辑于…」之后（后面的「N 个支持文件」已删）。
                文字样式跟随父级（12px / 18px / T4 `#868686`），不单独再写一套字阶。
                数据源是 `record.proposedVersion` ⇒ 只在 inspect 回来之后出现，
                没拿到 record 时整项不渲染，别先闪一个假版本。
                【2026-12-07 用户给定】外面加一圈边框：`padding: 3px 6px` + `border: 1px solid #DEDEDE`
                + `height: 18px` + `border-radius: 4px`（box-sizing 用 Tailwind 默认的 border-box）。
                ⚠️ 高度写死 18px 后上下内边距不再起作用（18 − 上下边框 2 = 16 < 3 + 18 + 3），
                文字靠 `items-center` 纵向居中，所以只保留左右 6px。
                【2026-12-07 用户给定文字样式】12px / normal / 行高 12px / 字距 0 / T3 `#585858`
                —— 原来跟随父级的 18px 行高与 T4 `#868686`，现在这一项自己给。
                字体族那行 `PingFang SC` 是导出附带的，沿用本模块惯例不写、继续吃继承的 `font-sans`。
                ⚠️ **行高实际落成 18px、不是给定的 12px**（同日用户：「这块里面的文字上下居中」）：
                标签高 18px、行高只有 12px ⇒ 行盒比 12px 的字还矮，字形上下被裁 ⇒ 看着不居中。
                行高与标签等高后，`items-center` 才有完整的 16px（扣掉上下边框）可居中。 */}
            <span className="flex h-[18px] items-center gap-1 rounded border border-[#DEDEDE] px-1.5 text-[12px] font-normal leading-[18px] tracking-normal text-[#585858]">{proposedVersionLabel}</span>
          </>
        )}
        {/* 【2026-12-04 用户给定】这一行末尾加一个「质检详情」标签：前面先复用一条竖线。
            规格：宽 74 / 高 22 / 圆角 22 / 内边距 6px 8px / 文字与图片间距 4px /
            底色 linear-gradient(250deg, #294afb29 15%, #902eff29 100%)。
            ⚠️ 高度写 22px（`h-[22px]`），**不靠内边距撑**：6px + 文字行高 18px + 6px = 30px，
              比给定的高度高。所以纵向内边距交给 `items-center` 居中，只保留左右 8px。
            ⚠️ 宽度不写死：`px-2`（8px×2）+ 文字 + `gap-1`（4px）+ 图片自然撑开；
              写死的话文字长度一变就会被裁。
            【2026-12-04】整块是**按钮**：点击打开 / 收起「8维质量体检详情」弹层（通用组件
              `AnchoredPopover`，见本组件 return 末尾）。打开时右侧箭头图旋转 90°（向右 → 向上），
              带过渡 —— 用户：「点击的时候，右侧的图片，会旋转，展开收起一样的效果」。 */}
        <>
          <MetaSeparator />
          <button
            ref={scanDetailAnchorRef}
            type="button"
            onClick={() => setScanDetailOpen((open) => !open)}
            aria-expanded={scanDetailOpen}
            className="flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-[linear-gradient(250deg,#294afb29_15%,#902eff29_100%)] px-2"
          >
            {/* 【2026-12-04 用户给定】文字 = 渐变字：12px / 500 / 蓝紫渐变（256deg，#294afb → #902eff）。
                做法是把渐变画在文字元素自己的背景上，再裁成字的形状（`bg-clip-text` + 文字透明）。
                ⚠️ 渐变必须挂在**文字单独的一层**上：外层标签已有浅色底，两者不能叠在同一个元素上。
                ⚠️ 行高不用设计标注的 10px（比 12px 的字还小，会把字压扁 / 裁掉）——
                  改用正常行高，由标签的 `items-center` 负责上下居中。 */}
            <span className="bg-[linear-gradient(256deg,#294afb_15%,#902eff_100%)] bg-clip-text text-[12px] font-medium leading-normal tracking-normal text-transparent [-webkit-text-fill-color:transparent]">
              质检详情
            </span>
            {/* 箭头图：宽度 = 原图一半（10 → 5px），高度按图片比例自适应。
                打开时逆时针转 90°（向右 → 向上），过渡时长与弹层开关一致。 */}
            <img
              src={`${import.meta.env.BASE_URL}skill/arrow.webp`}
              className={`w-[5px] shrink-0 transition-transform duration-[220ms] ease-out ${scanDetailOpen ? '-rotate-90' : ''}`}
              alt=""
              aria-hidden="true"
            />
          </button>
        </>
      </div>
      {/* 正文块：浅灰圆角、**吃满剩余高度**（`flex-1`），内容自己滚。
          底部那道渐隐是**遮罩**不是装饰：滚动到底时最后一行会被冲淡，暗示「下面还有」。
          ⚠️ 渐隐色必须跟正文块底色一致（`#F3F4F6` → 同色 0 alpha），
          写 `to-transparent` 会插值出黑色、中间透出一层灰。
          ⚠️ **2026-10-23 上间距 20px→16px**（用户：「这块上间距 16px」）⇒ `mt-5`→**`mt-4`**。
          ⚠️ **高度他不给固定值**（「这块的高度直接剩余拉伸就行了」）⇒ 保持 `flex-1`，
          别改成 `h-[Npx]`：上面按钮行那 8px（`mt-6`→`mt-4`）和根容器底部收掉的 12px
          都由这里消化 —— 固定高会把这些留成空档。
          ⚠️ **底色当天从 `#F7F7F7` 换成 `#F3F4F6`**：用户给的 `#F3F4F6` 是**内层滚动容器**的，
          但内层 `h-full` 铺满整块 ⇒ 两层不同色的话，下面这层只会在 loading / 报错态露出来，
          而底部那道渐隐是照着本层底色画的 ⇒ 不一起换就会在滚动到底时透出一条 `#F7F7F7` 的带子。
          **渐隐色永远跟着本层底色走，改一个必须改另一个**（含 `to-` 那端的 0 alpha 同色）。 */}
      {/* ⚠️ **2026-10-26 补皮肤/深色主题挂点**（`data-workshop-detail-code` / `-fade`）。
          下面这层 + 内层滚动容器 + 底部那道渐隐，**三处原本都是写死的 `#F3F4F6`**，
          而皮肤态下只有 `bg-[#F3F4F6]` 这个类被翻成皮肤 raised 档、`from-[#F3F4F6]` 没跟
          ⇒ 滚到底透出一条**浅灰白的带子**（用户：「底下是白色的，是不是得改成完全透明啊？」）。
          实测证据：皮肤「浪漫花海」下采样 `#65545b` = `#3d2630`(panelRaised) 与 `#F3F4F6`
          按 **22%** 混合，RGB 三通道都是 22% —— 那条白就是渐隐本身。
          ⇒ 挂点交给 CSS：**底色与渐隐永远走同一支变量**（规则在 skinPresentation.css）。
          ⚠️ **2026-10-28 起这两个挂点不再起作用**：用户定案「工坊这块固定经典浅色、不跟主题/皮肤」
          ⇒ `WorkshopView` 根节点摘掉了 `data-skin-management-page`，而 skinPresentation.css 里
          那两条工坊规则的**前缀正是它**，于是整条链自然不命中。
          ⇒ 挂点与那两条 CSS **都留着**（成本为零、能说明原委），别因为"没生效"就删；
          万一哪天又要跟皮肤，重新挂上根节点那一个属性就恢复。 */}
      <div
        data-workshop-detail-code="true"
        className="relative mt-4 min-h-[186px] flex-1 overflow-hidden rounded-2xl bg-[#F3F4F6]"
      >
        {detailLoading && !detail ? (
          <div className="py-10 text-center text-[13px] text-[#868686]">正在读取提案内容…</div>
        ) : detailError ? (
          // 【2026-11-25 用户定案】详情读取失败**一律不出红字**：本身还在加载或审核中，
          // 本质是状态、不是错误。主现场（11-25 11:41 网关日志实锤）：引擎侧评估/修订
          // run 持有 target lease（`skill-workshop-target`），inspect 等锁 5s 超时，英文
          // 原文 "timed out waiting for Skill Workshop target lease" 被
          // `translateEngineErrorMessage` 兜底成「操作未完成，请稍后重试」。此时提案
          // 还在处理流程里，正解就是一行灰色状态文案。
          // 字阶沿用上面 loading 行同款中性灰（不新造样式）；文案跟状态口径对齐：
          // pending =「待处理中」（用户原话，带进行时）；终态复用 shared 的
          // `SKILL_PROPOSAL_STATUS_LABEL`（已应用/已拒绝/已隔离/已过时）——与 tab
          // 胶囊同词，头部状态指示器也标着同一状态，界面上一个口径。
          <div className="py-10 text-center text-[13px] text-[#868686]">
            {isPending ? '待处理中' : SKILL_PROPOSAL_STATUS_LABEL[entry.status]}
          </div>
        ) : (
          // ⚠️ **2026-10-23 用户给了这一层的底色与内边距**：背景 `#F3F4F6`、
          // `padding: 12px 16px 0`（上 12 / 左右 16 / **下 0** —— 底部留白由那道渐隐遮罩顶掉）。
          // 原来是 `px-5 py-4`（20/16 全对称）。
          // ⚠️ **下面那个 `<pre>` 必须显式清样式** —— `index.css` 里有一条全局
          // `pre { background-color: var(--lobster-surface-raised); padding: 1em !important;
          //  margin: 1em 0 !important; }`，也就是它一直自带浅灰底 + 13px 内边距 + 上下 13px 外距。
          // 不清掉的话，这层的 12px 上方留白会叠成 `12 + 13(margin) + 13(padding) = 38px`。
          // · `bg-transparent`（普通类就够：类选择器特异性高于 `pre` 元素选择器）；
          // · `!m-0 !p-0` **必须带 `!`**：全局那条是 `!important`，普通工具类打不过
          //   （Tailwind 3.4 的写法是**前缀** `!`，不是后缀）。
          // · ⚠️ **正文字阶当天又改了一版**（用户：「里面字体样式……」）：12px / normal / 22px /
          //   字距 0 / `#3D3D3D` ⇒ 原来是 13px / 26px / `#585858`，**三个值全改**
          //   （13→12、26→22、`#585858`→`#3D3D3D`）。`font-sans` 保留（设计稿那行 `PingFang SC`
          //   是导出时附带的字体族，本模块一贯不动这个类）。
          <div
            data-workshop-detail-code="true"
            className="workshop-scrollbar h-full overflow-y-auto bg-[#F3F4F6] pt-3 px-4 pb-5"
          >
            <pre className="whitespace-pre-wrap bg-transparent !m-0 !p-0 font-sans text-[12px] leading-[22px] tracking-normal text-[#3D3D3D]">
              {displayProposalDetailContent(detail)}
            </pre>
            {/* 修订依据段（2026-10-28）：早期 `goal` / `evidence` 只写 record、不进 PROPOSAL.md，
                现场「改了 test1 看板没变化」就是这段没出口。引擎侧现在也会把它们渲染进
                draft 正文末尾（`## 修订依据`）；**那段已经在正文里时这里不再补**，
                否则同一条改动显示两遍（判据见上面 `showRevisionContext`）。
                ⚠️ 样式跟上面 `<pre>` 同一套字阶（12/22/`#3D3D3D`），只是标题和字段名加深一档。
                不要用 `prose` 类——工坊固定经典浅色、不吃 markdown 渲染管线。 */}
            {showRevisionContext && (
              <div className="mt-4 border-t border-[#E5E7EB] pt-3" data-workshop-detail-revision-context="true">
                <p className="!m-0 text-[12px] font-medium leading-[22px] tracking-normal text-[#1F2329]">
                  修订依据
                </p>
                <pre className="mt-1 whitespace-pre-wrap bg-transparent !m-0 !p-0 font-sans text-[12px] leading-[22px] tracking-normal text-[#3D3D3D]">
                  {revisionContext}
                </pre>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 按钮行。按设计稿靠右排（`justify-end`），左边**不留状态原因文字**（旧版在那儿写过 statusReason，
          设计稿这版没有；状态原因仍可由右上角状态行与「已隔离 / 已过时」本身看出）。
          ⚠️ **2026-10-23 上间距 24px→16px**（用户：「这块上间距 16px」）⇒ `mt-6`→**`mt-4`**。
          「底部对齐」不靠本行自己 —— 它排在根容器的 `pb-1` 之上，上面正文块 `flex-1`
          把剩余高度全吃掉 ⇒ 这一行自然停在底部（**别给根容器换回居中/两端对齐**）。 */}
      {isPending && <div className="mt-4 flex shrink-0 items-center justify-end gap-3">
        {/* 修订 run 执行中的说明（2026-10-29）。**这一行与「修改」按钮的点击提示是两回事**：
            这里管「不用点也能知道为什么是灰的」，`onAdjustBlocked` 管「点了要有一句话」。
            用户要的是后者（「点击的时候有个消息提示」），前者是既有的「扫描中…」同款惯例。 */}
        {revisionRunning && !engineStarting && (
          <span
            data-workshop-revision-lock="true"
            className="mr-auto flex items-center gap-2 text-[13px] text-[#868686]"
          >
            <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
            修改任务执行中，完成后才能继续
          </span>
        )}
        {engineStarting ? (
          /* 引擎未 running：按钮组整组让位给这一行（2026-10-25 用户方案）。running 后
             自动换回按钮组——按钮回来了本身就是「可以操作了」，不另弹提示。
             【2026-10-26 文案】对用户说「扫描中…」，不说「引擎启动中…」——用户不知道
             啥叫引擎（他原话：「这块引擎启动中改成扫描中，合理。用户不知道啥叫引擎」）。 */
          <span className="flex items-center gap-2 text-[13px] text-muted">
            <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
            扫描中…
          </span>
        ) : detailLoading && !detail?.revisionHash ? (
          /* inspect 在飞：按钮点亮靠 revisionHash，引擎侧 lease 冷态串行时能等 8s+，
             全灰一片没说法 —— 换加载行（上面正文区已有「正在读取提案内容…」，
             这一行管按钮组自己的位置）。 */
          <span className="flex items-center gap-2 text-[13px] text-muted">
            <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
            正在读取提案…
          </span>
        ) : (
          <>
            <button
              type="button"
              onClick={() => (canAct ? onReject(entry) : onActionBlocked?.(blockedReason, entry.id))}
              // 【1130 修】「采纳 / 不采纳」从原生 disabled 改成 aria-disabled + onClick 里拦一道，
              // 与「修改」同一写法。理由（生产 1.2.0 现场）：原生 disabled 的按钮不触发 click，
              // 置灰后用户去点**没有任何反应**，只有悬停才有一句技术用语
              // 「尚未取到提案版本哈希」。现在点了会有一句人话（`onActionBlocked`）。
              // 注意：`onActionBlocked` 提示的是「动作没被发起的原因」，不是动作结果 ——
              // 10-28「三个动作只有三句死文案、失败不弹」那条口径管的是结果，这里不碰它。
              aria-disabled={!canAct}
              className={`${PROPOSAL_ACTION_BUTTON_CLASS} border border-border bg-surface text-foreground transition-colors hover:bg-surface-raised${proposalActionBlockedClass(canAct)}`}
            >
              不采纳
            </button>
            <button
              type="button"
              onClick={() => (revisionRunning ? onAdjustBlocked?.() : onAdjust(entry))}
              // ⚠️ 「修改」**刻意不用原生 `disabled`**：用户同时要求「加禁用」和
              // 「点击的时候有个消息提示」，而原生 disabled 的按钮不触发 click，
              // 两条要求在同一个按钮上互斥。这里用 aria-disabled + 灰化样式 + onClick 里拦一道：
              // 视觉上是禁用的、点得动、点了会有一句话（`onAdjustBlocked`）。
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
              onClick={() => (canAct ? onApply(entry) : onActionBlocked?.(blockedReason, entry.id))}
              // 同「不采纳」：aria-disabled + onClick 拦一道，见上。
              aria-disabled={!canAct}
              className={`${PROPOSAL_ACTION_BUTTON_CLASS} bg-foreground text-background transition-opacity hover:opacity-90${proposalActionBlockedClass(canAct)}`}
            >
              采纳
            </button>
          </>
        )}
      </div>}

      {/* 1118（自进化 S4）：已应用提案的操作行——「回退」。
          与 pending 态的操作行分开渲染：语义不同（这不是审批，是事后反悔），
          且引擎侧回退链有 30 天月窗口/快照闸，skipped 的 reason 由调用方
          （WorkshopView.handleRollback）转成用户可读的提示，这里只管按钮。
          ⚠️ **2026-11-26 用户点名「待处理右下角不要显示回退」**：闸就是
          `isApplied`（= `canShowRollbackAction`，只认 applied），pending 恒 false。
          别放宽成「非终态」或「有 onRollback 就显示」——那正好是用户要的这个 bug。 */}
      {isApplied && onRollback && (
        <div className="mt-4 flex shrink-0 items-center justify-end gap-3">
          {engineStarting ? (
            <span className="flex items-center gap-2 text-[13px] text-muted">
              <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" />
              扫描中…
            </span>
          ) : (
            <button
              type="button"
              onClick={() => onRollback(entry)}
              disabled={!canRollback}
              title={detail?.revisionHash ? undefined : '尚未取到提案版本哈希，无法回退'}
              // 1125（用户给的设计稿）：黑底白字主按钮（#181818 底白字，主题变量
              // 落地见 index.css 的 .workshop-rollback-primary-button 注释）；
              // 基础规格（32px 高 / 8px 圆角 / 左右 16px / 14px 字）仍由
              // PROPOSAL_ACTION_BUTTON_CLASS 提供，别重复写。
              className={`${PROPOSAL_ACTION_BUTTON_CLASS} workshop-rollback-primary-button`}
            >
              回退上一版
            </button>
          )}
        </div>
      )}
    </div>

    {/* 「质检详情」弹层（2026-12-04）：复用通用组件 `AnchoredPopover`。
        挂在上面那个**不滚动**的外层里（是滚动区的兄弟，不在它里面），以「质检详情」标签为锚点。
        `placement="bottom"`：**朝下**展开 —— 标签在详情区域的顶部，朝上弹会超出可见范围。
        点弹层外面会关闭（组件默认行为）。内容与「待处理」大卡上那个弹层是同一份。 */}
    <AnchoredPopover
      open={scanDetailOpen}
      onClose={() => setScanDetailOpen(false)}
      anchorRef={scanDetailAnchorRef}
      containerRef={scanDetailContainerRef}
      placement="bottom"
      title="8维质量体检详情"
    >
      <ScanDetailContent />
    </AnchoredPopover>
    </div>
  );
};

export default ProposalDetail;
