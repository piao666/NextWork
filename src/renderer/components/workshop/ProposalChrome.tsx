/**
 * 进化工坊两处「详情」共用的小零件。
 *
 * 背景：进化工坊有两个详情视图 —— 「待处理」那张大卡（`ProposalBoard.tsx`）和
 * 「看板」的右栏（`ProposalDetail.tsx`）。它们是**同一套设计语言的两副壳**：
 * 徽章、等待时长、版本圆标、起草者、动作按钮**逐项相同**，只有外壳（卡片 vs 平铺）
 * 和正文块不一样。
 *
 * 2026-10-23 用户点名：「有的样式之前我们都开发好了，组件封装复用就行，比如这个
 * `flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground
 * text-[10px] font-medium uppercase leading-4 text-background`」—— 就是这枚版本圆标。
 * 那之前它在两个文件里各写了一遍（连那个 `translate-y-[1px]` 的补偿都是抄的）。
 *
 * **凡是两处都会出现的片段都放这里**，调用点只给「数据 + 差异」，不要再拼一遍类名：
 * 类名抄第二遍的那一刻，两处就开始各自漂移了。
 */
import React from 'react';

import type { SkillProposalKind, SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import {
  boardStatusDotClass,
  boardStatusLabel,
  PROPOSAL_KIND_BADGE_CLASS,
  proposalKindLabel,
  proposalStatusBadgeClass,
  SKILL_PROPOSAL_STATUS_LABEL,
} from './proposalView';

/**
 * 详情底部动作按钮的**共同规格**（设计稿 2026-10-23）：上下 padding 5px、左右 16px、
 * 圆角 8px、字号 14px / 字重 400 / 行高 22px。
 * 底色/边框/悬停留给调用点 —— 主按钮（采纳）走的是 `bg-foreground` + `text-background`
 * 那对**随主题翻转**的反色，不写死。
 */
export const PROPOSAL_ACTION_BUTTON_CLASS =
  'rounded-lg px-4 py-[5px] text-sm font-normal leading-[22px] disabled:opacity-50';

/** 引擎侧没有「人」的概念，起草者统一写产品名，别造一个假作者。 */
export const PROPOSAL_AUTHOR = 'Nextwork';

/**
 * 提案版本圆标（设计稿里那个黑底白字的「V2」，24×24）。
 *
 * 引擎给的是 `v1`/`v2`，设计稿里圆内是大写「V2」，所以加 `uppercase` 而**不改数据本身**；
 * 这里也**不要**再拼 v 前缀。
 * ⚠️ `translate-y-[1px]` 不是随手加的：无头像素台实测（`d:/tmp/dotlab/measure-center.cjs`）——
 * **1 倍缩放下这行 10px 大写文字在 24px 圆里偏上 1.5px**（字顶留白 7 / 字底 10），
 * 推 1px 后降到 0.5px 偏差；2 倍缩放下是 0.5px 上下互换，两种缩放都不亏。
 * 换成行高 24px 或 1 **量出来一模一样** ⇒ **不是行高的问题**，是字体 ascent/descent 不对称，
 * 想靠调行高修居中方向就是错的。删掉这行位移，文字在 1x 屏上会明显偏上。
 */
export const VersionBadge: React.FC<{ version?: string | null }> = ({ version }) => (
  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground text-[10px] font-medium uppercase leading-4 text-background">
    <span className="translate-y-[1px]">{version ?? 'v1'}</span>
  </span>
);

/** 左上角那颗 kind 胶囊（SKILL CREATE / SKILL UPDATE）。规格在 `PROPOSAL_KIND_BADGE_CLASS`。 */
export const KindBadge: React.FC<{ kind: SkillProposalKind }> = ({ kind }) => (
  <span className={PROPOSAL_KIND_BADGE_CLASS}>{proposalKindLabel(kind)}</span>
);

/**
 * 右上角的状态。**两种状态两种形态**（设计稿 2026-10-23 的两张图正好各给了一种）：
 *
 * - **待处理**：橙点 + 「已等待 2小时35分钟」，**不带胶囊底**。这时用户关心的是「等了多久」，
 *   一颗带底的胶囊反而把注意力从时长上引开。
 * - **终态**：**走 `proposalStatusBadgeClass` 那颗已有胶囊**（灰底 / 灰字 / 描边，圆点在前）。
 *   用户原话「比如这块的已拒绝 —— 之前我们都开发好了，复用就行」说的就是它；
 *   `.rejected` 那档的配色本来就在 `proposalView.ts` 里，别在这边另写一套。
 *
 * ⚠️ 终态文案走 `SKILL_PROPOSAL_STATUS_LABEL`（「已拒绝」），**不是** `boardStatusLabel`
 * （那个把 rejected 说成「已跳过」，是看板卡片的说法）。胶囊里要跟列表徽标一致。
 */
export const ProposalStatusIndicator: React.FC<{ entry: SkillProposalManifestEntry }> = ({ entry }) => {
  if (entry.status !== 'pending') {
    return (
      <span className={proposalStatusBadgeClass(entry.status, 'sm')}>
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${boardStatusDotClass(entry.status) ?? 'bg-[#B5B5B5]'}`} />
        {SKILL_PROPOSAL_STATUS_LABEL[entry.status]}
      </span>
    );
  }
  // 待处理那支左右各留 8px（`px-2`）：设计稿里这行文字不贴着卡片右边缘。
  // 那是「待处理」大卡的规格；看板右栏的容器本身已有 24px 留白，多这 8px 也无妨，
  // 两处用同一个数比各写一个更好维护。
  return (
    <span className="flex shrink-0 items-center gap-1.5 px-2 text-[12px] font-normal leading-4 tracking-[0.05em] text-[#585858]">
      <span className="h-2 w-2 shrink-0 rounded-full border border-surface bg-gradient-to-b from-[#fc8c15cc] to-[#fc8c15] shadow-[0px_1px_4px_2px_rgba(252,140,21,0.15)]" />
      {boardStatusLabel(entry)}
    </span>
  );
};

/**
 * 「起草者 Nextwork」那一组（版本圆标 + 文案）。
 * · 圆标与文字块之间 8px（容器 `gap-2`）；
 * · 「起草者」是 文字/T3 `#585858`、「Nextwork」是 文字/T2 且字重 500；**两者间距 4px**
 *   （`gap-1`，不靠空格 —— 空格宽度随字体变，量不准）。
 * · `#585858` 写精确值：主题 `text-secondary` 是 `#6B7280`（偏蓝灰）对不上；
 *   「Nextwork」保留 `text-foreground`（浅色下 `#0D0D0D`，与设计稿 `#181818` 同属近黑、
 *   看不出差别，而它深色主题下会翻白，写死就坏了）。
 * 两处调用点的父级文字色不一样（大卡是卡片正文色、看板元信息行是 `#868686`），
 * 所以这里的颜色**必须写死**，不能靠继承。
 */
export const AuthorLine: React.FC<{ version?: string | null }> = ({ version }) => (
  <span className="flex items-center gap-2">
    <VersionBadge version={version} />
    <span className="flex items-center gap-1 text-[#585858]">
      起草者
      <span className="font-medium text-foreground">{PROPOSAL_AUTHOR}</span>
    </span>
  </span>
);

/** 元信息项之间的竖分隔线（1px / 高 14px）。 */
export const MetaSeparator: React.FC = () => (
  <span className="h-3.5 w-px shrink-0 bg-[#EBEBEB]" aria-hidden="true" />
);