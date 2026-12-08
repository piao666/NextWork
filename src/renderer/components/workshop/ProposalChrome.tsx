/**
 * 进化工坊两处「详情」共用的小零件。
 *
 * 背景：进化工坊有两个详情视图 —— 「待处理」那张大卡（`ProposalBoard.tsx`）和
 * 「看板」的右栏（`ProposalDetail.tsx`）。它们是**同一套设计语言的两副壳**：
 * 徽章、等待时长、起草者头像、动作按钮**逐项相同**，只有外壳（卡片 vs 平铺）
 * 和正文块不一样。
 *
 * 起草者头像这块 2026-10-23 用过一个「版本圆标」，**2026-10-28 用户定案整块删掉**：
 * 「这块原来icon的样式删了，只有一个webp懂么」⇒ 现在这里**只有一个 `<img>`**
 * （`public/skill/logo.webp`，18×18，见下面 `AuthorLogo`），没有任何自绘图形、
 * 没有底色、没有文字、没有圆角容器。**别再往里加 span / 背景 / 文字。**
 *
 * **凡是两处都会出现的片段都放这里**，调用点只给「数据 + 差异」，不要再拼一遍类名：
 * 类名抄第二遍的那一刻，两处就开始各自漂移了。
 */
import React from 'react';

import { ProductBrand } from '../../../shared/branding/product';
import type { SkillProposalKind, SkillProposalManifestEntry } from '../../../shared/skills/workshop';
import {
  boardStatusDotClass,
  boardStatusLabel,
  PENDING_DOT_CLASS,
  PROPOSAL_KIND_BADGE_CLASS,
  proposalKindLabel,
  SKILL_PROPOSAL_STATUS_LABEL,
} from './proposalView';

/**
 * 详情底部动作按钮的**共同规格**（设计稿 2026-10-23）：上下 padding 5px、左右 16px、
 * 圆角 8px、字号 14px / 字重 400 / 行高 22px。
 * 底色/边框/悬停留给调用点 —— 主按钮（采纳）走的是 `bg-foreground` + `text-background`
 * 那对**随主题翻转**的反色，不写死。
 */
export const PROPOSAL_ACTION_BUTTON_CLASS =
  'h-8 rounded-lg px-4 text-sm font-normal leading-[22px] disabled:opacity-50';

/**
 * 【2026-11-30】「采纳 / 不采纳」置灰时**点下去**为什么不动作的原因。
 *
 * `canAct = isPending && !busy && !revisionRunning && Boolean(detail?.revisionHash)`
 * 里后三个条件任一为假就置灰。这里把「是哪一个」带回调给父组件，好按原因说话 ——
 * 用户原话：「置灰真的不能点，需要提示消息」。判定顺序 = 用户最能自己解决的原因优先：
 * 修改任务在跑（等它结束就好）> 读不到提案信息（稍后重试 / 翻卡重读）> 有操作在进行中。
 *
 * 回调的第二个参数是**被点的这条提案的 id**（2026-12-08 加）：同一个原因代号下，
 * 「读不到提案信息」还要按这条提案的重试状态细分成两种说法，工坊页需要知道是哪条。
 */
export type ProposalActionBlockedReason = 'revision-running' | 'revision-hash-missing' | 'busy';

/**
 * 【2026-12-08 测试机 1.2.3】读不到提案详情、且自动重试已用尽时的一句话。
 *
 * 「提案信息还没读取到，请稍后重试」适用于系统正在自动重试的情况（等一会儿按钮会自己亮）。
 * 重试到上限仍读不到时，等下去不会有变化，要告诉用户下一步怎么做。
 * 这句替换上面 `'revision-hash-missing'` 那条，由工坊页按提案的重试状态二选一播报。
 */
export const PROPOSAL_ACTION_BLOCKED_RETRY_EXHAUSTED_MESSAGE = '提案信息读取失败，请重新进入进化工坊后再试';

/**
 * 各原因对应的一句话。**只在这里写一遍**（`ProposalBoard` 与 `ProposalDetail` 两副壳共用）。
 * 口径：说「动作没被发起的原因」，用人话，不出现「哈希」「inspect」这类实现词。
 */
export const PROPOSAL_ACTION_BLOCKED_MESSAGE: Record<ProposalActionBlockedReason, string> = {
  'revision-running': '当前修改任务正在执行中，请等修改完成后再操作',
  'revision-hash-missing': '提案信息还没读取到，请稍后重试',
  busy: '上一个操作还没完成，请稍候',
};

/**
 * 置灰原因 → 灰化类名。`canAct` 为真返回空串（不灰）。
 * 与 `PROPOSAL_ACTION_BUTTON_CLASS` 里那条 `disabled:opacity-50` 视觉等价 ——
 * 现在按钮不再用原生 `disabled`，灰化改由这里显式给。
 */
export const proposalActionBlockedClass = (canAct: boolean): string =>
  canAct ? '' : ' cursor-not-allowed opacity-50';

/** 引擎侧没有「人」的概念，起草者统一写产品名，别造一个假作者。 */
export const PROPOSAL_AUTHOR = ProductBrand.Name;

/**
 * 起草者头像 = **一张 webp，仅此而已**（`public/skill/logo.webp`，36×36 的两倍图
 * ⇒ 逻辑尺寸 18×18，用户原话「logo.webp，18 * 18」）。
 *
 * ⚠️ **2026-10-28 用户第二次强调**：「这块原来icon的样式删了，只有一个webp懂么」
 * ⇒ 这里以前是黑底白字的 `V2` 圆标（圆形底 + 10px 大写文字 + 文字基线补偿），
 * **整套样式已经全部删掉**，不要恢复，也不要给它重新套底色 / 边框 / 圆角 / 文字。
 * 图片本来就有自己的样子，不跟主题翻反色。
 *
 * 路径用 `BASE_URL` 拼，别写死 `/skill/...`（生产 vite base 是 `./`，写死会 404）。
 *
 * ⚠️ **2026-10-28 加了深色版** `logoblack.webp`（用户给，1200B 一版的深色 logo）。
 * 与工坊其它插画同一个手法：**两张都渲染，显隐交给 `index.css` 的
 * `.workshop-author-logo--*`**（判据全在 CSS，组件不读主题 state）。
 * 只认 `classic-dark`，其余主题与 AI 换肤一律落回浅色那张。
 */
export const AuthorLogo: React.FC = () => (
  <>
    <img
      src={`${import.meta.env.BASE_URL}skill/logo.webp`}
      alt=""
      aria-hidden="true"
      className="workshop-author-logo--light h-[18px] w-[18px] shrink-0 select-none"
    />
    <img
      src={`${import.meta.env.BASE_URL}skill/logoblack.webp`}
      alt=""
      aria-hidden="true"
      className="workshop-author-logo--dark hidden h-[18px] w-[18px] shrink-0 select-none"
    />
  </>
);

/**
 * 左上角那颗 kind 胶囊。规格在 `PROPOSAL_KIND_BADGE_CLASS`。
 * ⚠️ **2026-10-29 起文案不随 kind 变**（两支统一「SKILL UPDATE」，见 `proposalKindLabel`），
 * 但 `kind` 参数照旧传 —— 要恢复区分只改那个函数即可。
 */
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
      <span className="inline-flex shrink-0 items-center gap-1.5 px-2 text-xs leading-4 text-[#585858]">
        <span className={`h-2 w-2 shrink-0 rounded-full ${boardStatusDotClass(entry.status) ?? 'border border-white bg-[#868686]'}`} />
        {SKILL_PROPOSAL_STATUS_LABEL[entry.status]}
      </span>
    );
  }
  // 待处理那支左右各留 8px（`px-2`）：设计稿里这行文字不贴着卡片右边缘。
  // 那是「待处理」大卡的规格；看板右栏的容器本身已有 24px 留白，多这 8px 也无妨，
  // 两处用同一个数比各写一个更好维护。
  //
  // ⚠️ **2026-10-28 这颗点的类串改成走 `PENDING_DOT_CLASS`**（原来是手抄的一份副本）：
  // 用户当天给了它的深色态精确值，改动落在 `proposalView.ts` 的那支常量上 ——
  // 这里再抄一遍就会两处漂移。**以后别再往这行里写死类名。**
  return (
    <span className="flex shrink-0 items-center gap-1.5 px-2 text-[12px] font-normal leading-4 tracking-[0.05em] text-[#585858]">
      <span className={`h-2 w-2 shrink-0 rounded-full ${PENDING_DOT_CLASS}`} />
      {boardStatusLabel(entry)}
    </span>
  );
};

/**
 * 「起草者 Konikoni」那一组（头像 + 文案）。
 * · 头像与文字块之间 8px（容器 `gap-2`）；
 * · 「起草者」是 文字/T3 `#585858`、「Konikoni」是 文字/T2 且字重 500；**两者间距 4px**
 *   （`gap-1`，不靠空格 —— 空格宽度随字体变，量不准）。
 * · `#585858` 写精确值：主题 `text-secondary` 是 `#6B7280`（偏蓝灰）对不上；
 *   「Konikoni」保留 `text-foreground`（浅色下 `#0D0D0D`，与设计稿 `#181818` 同属近黑、
 *   看不出差别，而它深色主题下会翻白，写死就坏了）。
 * 两处调用点的父级文字色不一样（大卡是卡片正文色、看板元信息行是 `#868686`），
 * 所以这里的颜色**必须写死**，不能靠继承。
 *
 * ⚠️ 这一组里**没有版本号**：2026-10-28 用户定案「这块版本号不要了」+「原来icon的样式
 * 删了，只有一个webp」⇒ 头像就是一张 webp，`AuthorLine` 也不收任何 `version` 参数。
 * 别再把提案版本号接进来 —— 引擎侧那个 `proposedVersion` 跟这个头像无关。
 */
export const AuthorLine: React.FC = () => (
  <span className="flex items-center gap-2">
    <AuthorLogo />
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
