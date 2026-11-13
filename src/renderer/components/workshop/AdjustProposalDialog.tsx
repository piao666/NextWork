/**
 * 【进化工坊】「调整SKILL」弹窗 —— 设计稿 24。
 *
 * 提交后由 WorkshopView 调引擎 skills.proposals.requestRevision：提案保持 pending，
 * 引擎起一个完整的 agent run 去产出修订版本。本组件只管收集这段说明文字。
 *
 * 说明文字引擎不落盘——它把 instructions 当一条聊天消息投给会话，提案记录上没有
 * 存它的字段（见 server-methods/skills.ts 的 forwardSkillWorkshopRevisionToChatSend）。
 * 所以回显走**客户端本地缓存**：WorkshopView 提交成功时按 proposalId 存进
 * localStorage（revisionNoteCache），打开时通过 initialNote 带回来。
 * ⚠️ 只存最新一次、且是单机记录（换机器/清缓存就没了）——引擎没有权威数据源，
 * 这是尽力而为的回显，不是历史记录。
 *
 * 外壳用公共 Modal —— 它带 Esc 层级管理，弹在工坊之上时 Esc 只会关掉本弹窗。
 */
import { XMarkIcon } from '@heroicons/react/24/outline';
import React, { useState } from 'react';

import { i18nService } from '../../services/i18n';
import { useAutoHideScrollbar } from '../agent/useAutoHideScrollbar';
import Modal from '../common/Modal';

interface AdjustProposalDialogProps {
  proposalTitle: string;
  /** 提案描述，按设计稿回显在标题下方——用户得知道自己正在改哪一条。 */
  proposalDescription: string;
  proposalSubtitle?: string;
  /** 第二段（证据 / 进化目标）。设计稿里跟描述放在同一块信息面板内。 */
  proposalEvidence?: string;
  /** 上次提交的修订意见（客户端本地缓存）。打开弹窗时回显到输入框，方便接着上次的改。 */
  initialNote?: string;
  submitting: boolean;
  onClose: () => void;
  onSubmit: (note: string) => void;
}

/** 设计稿右下角那个「0/500」的上限。和 textarea 的 maxLength 必须一致。 */
const NOTE_MAX_LENGTH = 500;

const AdjustProposalDialog: React.FC<AdjustProposalDialogProps> = ({
  proposalTitle,
  proposalDescription,
  proposalSubtitle,
  proposalEvidence,
  initialNote,
  submitting,
  onClose,
  onSubmit,
}) => {
  // 回显上次提交的意见（截到上限，缓存里的旧数据不该把计数顶爆）。
  const [note, setNote] = useState(initialNote?.slice(0, NOTE_MAX_LENGTH) ?? '');
  const handleScroll = useAutoHideScrollbar();

  return (
    <Modal
      onClose={onClose}
      onEscape={onClose}
      onScroll={handleScroll}
      overlayClassName="non-draggable fixed inset-0 z-[80] flex items-center justify-center modal-backdrop"
      // `workshop-adjust-dialog` 是**深色适配的挂点**，别删：本弹窗走公共 Modal，
      // 被 `createPortal(..., document.body)` 挪到 body 下（Modal.tsx:106），DOM 上
      // **不在工坊子树里** —— `index.css` 里那批「工坊只认经典浅色/经典深色」的规则
      // 全是 `html[data-theme] .workshop-fixed-classic-light ...` 的子选择器，一条都命中不了它。
      // 所以给弹窗单独一个挂点，CSS 那边浅色与深色两组都把 `:is(..., .workshop-adjust-dialog)` 并排列出。
      className="workshop-adjust-dialog workshop-scrollbar flex max-h-[calc(100vh-48px)] w-[600px] max-w-[90vw] flex-col overflow-y-auto rounded-2xl bg-surface p-6 shadow-modal"
    >
      {/* 弹窗改成了**纵向 flex 容器**（2026-10-23 用户要求：「整个客户端的高度会缩，
          刚才设的固定高度也得跟着变成响应式的」）。
          设计稿给的两处固定高度（信息面板 160px、输入框 172px）在窗口变矮时会顶出视口
          —— 主窗口最小高度 `MIN_APP_WINDOW_HEIGHT = 600`（windowState.ts:8），
          这个弹窗按设计值算下来总高约 546px + 上下留白，正常能放下，但一旦窗口更矮
          或字体放大就会溢出，所以按 repo 既有写法兜一层（同 `PluginsSettings.tsx:654`、
          `ChatLoginExperienceModal.tsx:22`）：
          · `max-h-[calc(100vh-48px)]`：上下各留 24px，超了就靠**内部收缩**消化，
            不是整块溢出屏幕（`overflow-hidden` 是最后一道，正常路径用不上）。
          · 用 `flex-col` 才能让子项收缩：块级子元素之间的高度是「谁也别让」的，
            没有 flex 的话 `max-h` 只会把底部按钮裁掉。
          · 各处固定高度改成「设计值 + 下限」：
              信息面板 `h-40`(160) + `min-h-28`(112)
              输入框   `h-[172px]`    + `min-h-[120px]`
            正常窗口下**渲染结果与设计稿一模一样**（两个下限都够不着），
            只有空间不够时才会先压这两块。下限不能再低：再压计数胶囊和输入区就没法用了。
          · 标题行 / 说明文字 / 按钮行加 `shrink-0`：它们不能被压，压了就是文字截断。
          · 按 600px 窗口实算：可用 552px，固定部分（标题 32 + 各段间距与说明 80 +
            按钮 28 + 内边距 48）≈ 188px，两个可压块自然高 332px，合计 520px，
            **在最小窗口下也不会触发收缩**；只有窗口更矮时才会按上面两个下限让位。 */}
      <div className="flex shrink-0 items-start justify-between gap-4">
        {/* 标题（设计稿 2026-10-23 用户给）：`20px / normal(500) / 行高 24px / 字距 0`，
            颜色 = **文字/T2 `#181818`**。原来是 `text-lg font-semibold text-foreground`
            （18px / 600 即 `#0D0D0D`），三处都变了：字号、字重、颜色。
            · 设计稿那句 `font-family: PingFang SC` **不落**：全应用统一字体栈，
              单独给一个标题换字体会跟其它弹窗脱节（Figma 导出里这条几乎每个文本节点都带）。
            · `text-align: justify` **也不落**：它是 Figma 自动布局导出的噪声（导出自己都注明
              「浏览器可能不支持」），单行标题上 `justify` 与 `left` 渲染无差别。
            · 颜色写精确值而不是 `text-foreground`：`--lobster-foreground` 是 T1 档 `#0D0D0D`，
              跟设计稿的 T2 `#181818` 差一档；`text-secondary` 更是 `#6B7280`（偏蓝灰），
              都对不上。同一模块里 `#585858`(T3) / `#868686`(T5) 也是这么处理的。 */}
        <h2 className="text-[20px] font-medium leading-6 tracking-normal text-[#181818]">{i18nService.t('workshopModifySkill')}</h2>
        {/* 关闭按钮（设计稿 2026-10-23 用户给）：图标 **14×14**、颜色 `#6B6B6B`。
            ⚠️ 那个 14×14 量的是**图标**，不是按钮 —— 已问过用户（跟上面 chevron 那次同一口径，
            设计工具里量到的往往是图形节点）。按钮本身的 `h-8 w-8`（32×32）**保留**：
            14px 的点击区鼠标得瞄着点，且 hover 圆角底也会缩成一小坨。
            颜色写精确值：`text-secondary` 是 `#6B7280`（偏蓝灰），跟设计稿的中性 `#6B6B6B` 对不上
            —— 同模块 T3/T5 也是这么处理的。
            ⚠️ **2026-10-28 用户把尺寸改成 20×20、并要「白色」**：
            · **按钮和图标都是 20×20**（用户原话「这块icon颜色是白色。20 * 20」，
              紧接着补一句「大小都要改成20」⇒ 按钮的 `h-8 w-8`(32) 与图标的
              `h-3.5 w-3.5`(14) **两个都改成 `h-5 w-5`**）。
              于是点击区 = 图标本身 20×20，没有额外内边距 —— 这是用户点名的尺寸，
              别「顺手」把按钮放大回 32。
            · 白色**只限经典深色**（问过：浅色保持 `#6B6B6B`，否则白 × 压白弹窗等于消失）。
              所以这里**不写 `text-white`**，改成给按钮加挂点类 `workshop-adjust-close`，
              由 `index.css` 的深色组单独把图标翻白 —— 判据全在 CSS，组件不读主题 state。
            · ⚠️ 别指望上面那批 T3 重绑（`.text-[#6B6B6B]` → `--lobster-text-secondary`）够用：
              那是灰档，不是纯白。 */}
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭"
          className="workshop-adjust-close -mr-1 -mt-1 flex h-5 w-5 shrink-0 items-center justify-center rounded-lg text-[#6B6B6B] transition-colors hover:bg-surface-raised"
        >
          <XMarkIcon className="h-5 w-5" />
        </button>
      </div>

      {/* 正在改的是哪一条：设计稿把标题 + 描述 + 证据收在一整块浅色面板里，
          跟正文区分开，别做成裸文字。
          上边距 24px = `mt-6`、内边距四边 16px = `p-4`、**固定高度 160px = `h-40`**
          （2026-10-23 用户分三次给：先给上边距，原 `mt-5`=20px；再给内边距，原 `px-5 py-4`
          左右是 20px；最后给固定高度）。
          ⚠️ 固定高度是**写死的**，面板里是提案标题 + 描述 + 证据。
          · 原来配的是 `overflow-hidden`（= Figma 帧的默认裁剪语义，也就是设计稿看到的那样子），
            **2026-10-28 用户改成可滚动**：真机上证据/描述一长就被裁掉尾巴，
            他原话「这块右侧是不是应该加滚动条，底下内容被截断了看到了么」。
          · ⇒ `overflow-hidden` → **`overflow-x-hidden overflow-y-auto`**（内容超出时右侧出滚动条）。
            `overflow-x` 必须显式写 `hidden`：只写 `overflow-y-auto` 时另一轴按规范会算成 `auto`，
            证据里出现长 URL 就会多出一条横向滚动条。
          · 圆角裁剪不受影响（`overflow` 非 visible 仍会裁），`rounded-xl` 照旧生效。
          · `h-40`(160px) 与 `min-h-28`(112px) **都没动**：滚动解决的是「装不下」，不是「太小」。
            内容区实高 160-32 = 128px，标题 24px + 描述/证据各 13px/22px 行高。
          ⚠️ `min-h-28`(112px) 是**响应式下限**（2026-10-23 用户要求）：窗口变矮时
          这块和下面的输入框一起让位，正常窗口下够不着、渲染与设计稿一致。 */}
      <div onScroll={handleScroll} className="workshop-scrollbar mt-6 h-[186px] shrink-0 overflow-x-hidden overflow-y-auto rounded-lg bg-[#F3F4F6] p-4">
        {/* 面板里的提案标题（设计稿 2026-10-23 用户给）：`18px / normal(500) / 行高 24px /
            字距 0em`，颜色 = **文字/T1**。原来是 `17px font-semibold leading-[26px] text-foreground`
            （17px / 600 / 26px）。
            `font-family: PingFang SC` 与 `text-align: justify` 两句仍是 Figma 导出噪声，不落
            （理由同上面那个大标题）。
            颜色这一处**走 token `text-foreground`**，不写死 `#000000`：T1 就是 token 自己那一档
            （`--lobster-foreground` 浅色 = `#0D0D0D`，近黑），**深色主题下它会翻成浅色**，
            写死纯黑会变成黑字压深底看不见。对比上面大标题写精确值 `#181818`：那档 T2 主题里
            没有对应 token（最近的 `text-secondary` 是 `#6B7280`，偏蓝灰），只能写死。 */}
        <p className="text-[18px] font-medium leading-6 tracking-normal text-foreground">{proposalTitle}</p>
        {proposalSubtitle && <p className="mt-0.5 text-sm leading-6 text-[#181818]">{proposalSubtitle}</p>}
        {/* 描述与证据两段（设计稿 2026-10-23 用户给）：`13px / normal / 行高 22px / 字距 0em`，
            颜色 = **文字/T4 `#868686`**，块间距 **8px**。原来是 `text-[13px] leading-[22px]
            text-secondary`（字号行高本来就对，改的是颜色 + 显式写死字重字距）。
            · 颜色写精确值：`text-secondary` 是 `#6B7280`（偏蓝灰），
              设计稿的 T4 是**中性灰** `#868686` —— 同一模块 T3/T5 也是这么处理的。
              这是浅色主题下的观感值，在深色主题上会偏亮（本模块还没扫过深色）。
            · `font-normal` 显式写上（= 400）：设计给的是 normal，别靠继承；
              它跟上面标题的 `font-medium`(500) 拉开一档，正是设计稿的层级。
            · 「下间距 8px」就是现有的 `mt-2`：每段自带 8px 上边距，
              等价于自动布局里的 `gap: 8px`（标题→描述、描述→证据各 8px），
              **不要**再加 `mb-2`，会变成 16px。面板底部那 8px 由 `p-4` 兜着。 */}
        {proposalDescription && (
          <p className="mt-2 text-[13px] font-normal leading-[22px] tracking-normal text-[#868686]">{proposalDescription}</p>
        )}
        {proposalEvidence && (
          <p className="mt-2 text-[13px] font-normal leading-[22px] tracking-normal text-[#868686]">{proposalEvidence}</p>
        )}
      </div>

      <p className="mb-4 mt-4 shrink-0 text-[14px] font-normal leading-6 tracking-normal text-[#181818]">
        告诉智能体需要改什么。提案保持待处理状态，工作坊将创建一个修订版本。
      </p>
      {/* ⚠️ 注意这里只有一层盒子了（2026-10-23 用户给设计稿后重构）。
          用户把这块称作 `workshop-adjust-note`（那是 textarea 的 id），但设计稿给的
          `display:flex / flex-direction:column / align-items:flex-end / gap:8px /
          padding:12px 16px / border:1px solid #EBEBEB` —— **textarea 自己不可能有这些**
          （表单控件的子节点就是它的文字），所以那个节点是**外面这层框**：
          框里两个子节点（输入区 + 右下角计数）纵向排、间距 8px、计数靠右。
          于是把边框/圆角/底色/内边距/固定尺寸全部收到框上，textarea 变透明无边框：
          · 固定高度 172px = `h-[172px]`（用户原话「固定高度552px」应是笔误 ——
            他给的 CSS 里 `552px` 是 width、`172px` 才是 height，两者对得上：
            弹窗 600px 减去 `p-6` 左右各 24px 正好是 552px）。
          · **宽度不写死 552px，仍用 `w-full`**：数值上就是 552（框在 600px 弹窗的
            内容盒里），但弹窗有 `max-w-[90vw]`，写死会在窄窗口下横向溢出。
          · 圆角 `rounded-lg` = 8px（原 `rounded-xl` 是 12px）。
          · 边框 `#EBEBEB` 写精确值（设计稿的「边框/按钮边框」档）：主题的 `--lobster-border`
            是 `rgba(224,226,231,0.6)`，比它深一档且带透明度。
          · 内边距 `px-4 py-3` = 16px / 12px ✓ 与设计稿一致。
            **textarea 上原来的 `pb-9` 去掉了** —— 那是「计数压在输入区上」时的让位，
            现在计数是框里独立的 flex 子节点，不再覆盖文字。
          · 计数从 `absolute` 改成普通 flex 子节点（`items-end` 负责靠右），
            因此 `relative` / `pointer-events-none` / `bottom-3 right-3` 一并去掉。
          · 聚焦光圈从 textarea 挪到框上（`focus-within:`）：边框现在归框管。
          设计稿还有一句 `flex-grow:1 / align-self:stretch`，那是它在父级里的行为，
          这里对应 `w-full`，已满足。
          ⚠️ `min-h-[120px]` 是**响应式下限**（2026-10-23 用户要求）：窗口变矮时这块
          跟着缩，但不低于 120px（再低输入区 + 计数胶囊就放不下了）。
          正常窗口下够不着这个下限，渲染与设计稿的 172px 一致。 */}
      <div className="relative h-[146px] shrink-0 rounded-lg border border-black/[0.08] bg-surface focus-within:ring-2 focus-within:ring-primary">
        {/* placeholder（设计稿 2026-10-23 用户给）：`14px / normal / 行高 20px / 字距 0em`，
              颜色 = **文字/T5 `#B5B5B5`**。原来走 `placeholder-muted`（= `#9CA3AF`，偏蓝灰），
              设计稿的 T5 是**中性灰**，写精确值（同模块 T3/T4 一样处理）。
              ⚠️ 行高这里给的是 placeholder 的 20px，**textarea 自己的文字跟着一起变**
              （placeholder 不单独有行高，继承输入框的）—— 原先是 `leading-[22px]`。
              设计稿没单独给输入正文的行高，就按这一档落。 */}
          <textarea
            id="workshop-adjust-note"
            aria-label="修改要求"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={8}
            maxLength={NOTE_MAX_LENGTH}
            placeholder="示例：让其使用 Gmail 标签而不是未读搜索，并补充一个试运行步骤。"
            onScroll={handleScroll}
            className="workshop-scrollbar block h-full min-h-0 w-full resize-none bg-transparent px-4 pb-8 pt-3 text-sm font-normal leading-5 tracking-normal text-foreground placeholder-[#B5B5B5] focus:outline-none"
          />
        {/* 计数胶囊（设计稿 2026-10-23 用户给）：`57×28`、圆角 8px、内边距 `4px 8px`、
              底色 = **卡片-hover `#F7F7F7`**。原来是 `rounded-md bg-surface-raised
              px-1.5 py-0.5 text-xs text-muted`（圆角 6px / 内边距 6×2 / 底色 `#F0F1F4`）。
              · 底色写精确值：`#F7F7F7` 是**中性灰**，主题里最近的 `--lobster-gray-1` 是
                `#F8F9FB`、`surface-raised` 是 `#F0F1F4`（都偏蓝），对不上。
                深色主题下这块会偏亮，本模块还没扫过深色。
              · 高度 `h-7` = 28px。它比「文字 16px + 上下各 4px」算出来的 24px 高 4px，
                设计稿那句 `flex-direction: column` 不设 justify，照抄的话这 4px 会全落在底部；
                这里改成 `flex items-center` 让它上下居中 —— 观感更对，尺寸不变。
              · **宽度 57px 不写死**：那是自动布局量出来的结果（「0/500」5 个字），
                计数跳到 `500/500` 会多一个字，写死会截断。同上面周期按钮那 55px 一个道理。
              · 内边距落到 `px-2`（8px）就够了，`py` 由固定高度接管。
              · 文字（设计稿 2026-10-23 用户给）：`14px / normal / 行高 20px / 字距 0em`，
                颜色 = **文字/T5 `#B5B5B5`**（跟 placeholder 同一档）。原来是 `text-xs`(12px)
                + `text-muted`（`#9CA3AF`，偏蓝灰）。
                14px 正好解释了设计稿那个 57px 宽：「0/500」五个字符在 14px 下约 40px，
                加上左右各 8px ≈ 56-57px ✓（所以宽度更不该写死）。 */}
          <span className="pointer-events-none absolute bottom-2 right-3 rounded bg-[#F7F7F7] px-1 py-0.5 text-[12px] font-normal leading-4 text-[#868686]">
            {note.length}/{NOTE_MAX_LENGTH}
          </span>
      </div>

      {/* 底部按钮行（设计稿 2026-10-23 用户分两次给）：上边距 **24px = `mt-6`**（原 `mt-5`=20px）；
          两个按钮的内边距都是 **`5px 16px`** ⇒ `px-4 py-[5px]`（原 `py-2` = 8px）。
          `gap-2.5`（10px）设计没提，保持原样。
          · 「取消」的文字：`14px / normal / 行高 22px / 字距 0`，颜色 = **文字/T2 `#181818`**
            ⇒ `font-normal leading-[22px] tracking-normal text-[#181818]`
            （原来是 `font-medium`(500) + `text-foreground`=`#0D0D0D`）。
          · ⚠️ 「发送修改」的**字重/行高没动**（仍是 `text-sm font-medium`）：用户给字体规格时
            只点了「取消」那一个，而**共用 padding 时他明确说了「这块按钮都是」** ——
            没说「都是」就说明两个不一样（主按钮 500 / 次按钮 400 也是常见搭配）。
            如果设计稿其实两个一致，就是把这两处补齐的事，一句话即可。 */}
      <div className="mt-6 flex shrink-0 justify-end gap-2.5">
        <button
          type="button"
          onClick={onClose}
          className="h-8 rounded-lg border border-border bg-surface px-4 text-sm font-normal leading-[22px] tracking-normal text-[#181818] transition-colors hover:bg-surface-raised"
        >
          取消
        </button>
        {/* 「发送修改」的底色（设计稿：`background: #181818`，字白色）**不用改**，
            现有的 `bg-foreground text-background` 就是它，且**方向对**：
            · 浅色下 `--lobster-foreground` = `#0D0D0D`，与设计稿的 `#181818` 都是近黑，
              差 11/255，肉眼分不出；
            · 深色下它会翻成 `#E4E5E9`（浅底）+ `text-background` 深字 —— 是一个正常的
              「深色主题下的主按钮」。写死 `#181818` 会变成深底上的深按钮，看着像禁用态。
            · 文字设计只说「白色」，`--lobster-background` 浅色是 `#F8F9FB`（近白），
              同样看不出差别。
            这跟前面几处「精确值 vs token」的取舍不冲突：那几处是主题里**根本没有**那一档
            中性灰（T2/T3/T4/T5 都偏蓝），这里主题的语义色正好落在设计值上。 */}
        <button
          type="button"
          onClick={() => onSubmit(note.trim())}
          disabled={!note.trim() || submitting}
          className="h-8 rounded-lg bg-foreground px-4 text-sm font-normal leading-[22px] text-background transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {submitting ? '提交中…' : '发送修改'}
        </button>
      </div>
    </Modal>
  );
};

export default AdjustProposalDialog;
