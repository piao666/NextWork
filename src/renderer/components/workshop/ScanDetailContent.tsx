/**
 * 「8维质量体检详情」弹层的**业务内容**（2026-12-03 建；2026-12-04 抽成独立文件）。
 *
 * 外壳（定位 / 打开关闭过渡 / 标题栏 / 关闭按钮）在通用组件 `common/AnchoredPopover`，
 * 这里只有标题栏以下的内容：上「本次优化的维度」列表，下「维持原有标准的维度」可展开列表。
 * 样式全部按用户给的设计标注。
 *
 * 两个地方在用：① 待处理页大卡的「查看详情」；② 看板详情元信息行末尾的「质检详情」。
 *
 * ⚠️ 下面的数值目前**全部写死**（用户：「这块数字你先写死」）—— 引擎没有
 *   「维度 / 权重 / 增减项数」这套数据，等后端给了字段再整体替换。
 */
import React, { useState } from 'react';

import { ANCHORED_POPOVER_TRANSITION_MS, CollapseTransition } from '../common/AnchoredPopover';

/**
 * 「8维质量体检详情」浮层里**本次优化的维度**（2026-12-03）。
 * ⚠️ 数值目前**全部写死**（用户：「这块数字你先写死」）—— 引擎没有「维度 / 权重 / 增减项数」
 *   这套数据，等后端给了字段再替换。别去 scan / evaluation 里凑。
 * `delta` 是右侧的「+N / −N 项」：正数显示绿色 `+N`，负数显示红色 `−N`。
 */
const SCAN_DETAIL_DIMENSIONS: ReadonlyArray<{ name: string; weight: number; delta: number }> = [
  { name: 'Frontmatter 质量', weight: 7, delta: 4 },
  { name: '工作流清晰度', weight: 12, delta: 1 },
  { name: '失败模式编码', weight: 12, delta: -2 },
];

/** 浮层里的绿色 / 红色（用户给定）。 */
const SCAN_DETAIL_UP_COLOR_CLASS = 'text-[#10B981]';
const SCAN_DETAIL_DOWN_COLOR_CLASS = 'text-[#F93643]';

/**
 * 「8维质量体检详情」浮层里**维持原有标准的维度**（2026-12-04）。
 * 展开后才显示；只有名称和权重，**没有右侧的增减**（设计稿如此）。
 * ⚠️ 数值同样**全部写死**（与上面 `SCAN_DETAIL_DIMENSIONS` 同一个口径），等后端给字段。
 */
const SCAN_DETAIL_KEPT_DIMENSIONS: ReadonlyArray<{ name: string; weight: number }> = [
  { name: '检查点设计', weight: 6 },
  { name: '可执行具体性', weight: 18 },
  { name: '资源整合度', weight: 4 },
  { name: '整体架构', weight: 12 },
  { name: '反例与黑名单', weight: 6 },
];

/**
 * 「权重」小标签（两处列表共用）：高 16 / 圆角 4 / 左右内边距 3 / 底色 #F3F4F6；
 * 文字 10px / 400 / #868686（均为用户给定）。
 *
 * 【2026-12-04 文字上下居中，第二版】
 * 第一版（行高 16 + 文字块撑满标签）在 Windows 上仍然偏上：那里没有苹方字体，中文回退到
 * 微软雅黑，它的字在行盒里**天然偏上**，「行高等于盒高」并不等于「字形居中」。
 * 第二版改成「紧包裹 + 居中」：行高压到 1，让文字块的高度 ≈ 字形本身的高度；
 * 再由标签（弹性容器）把这个小块在 16px 里垂直居中 ⇒ 位置不再取决于基线在行盒里的偏移。
 */
export const ScanWeightBadge: React.FC<{ weight: number }> = ({ weight }) => (
  <span className="inline-flex h-4 shrink-0 items-center rounded bg-[#F3F4F6] px-[3px] text-[10px] font-normal leading-none tracking-normal text-[#868686]">
    <span className="block">权重{weight}</span>
  </span>
);

/**
 * 「8维质量体检详情」浮层的**业务内容**（2026-12-03；2026-12-04 外壳抽成通用组件）。
 *
 * 外壳（定位 / 打开关闭过渡 / 标题栏 / 关闭按钮）在 `common/AnchoredPopover`，
 * 这里只负责标题栏以下的内容：上「本次优化的维度」列表，下「维持原有标准的维度」
 * 可展开列表。样式全部按用户给的设计标注。
 *
 * ⚠️ 数值目前**全部写死**（见上面两个常量）—— 引擎没有「维度 / 权重 / 增减项数」这套数据。
 */
export const ScanDetailContent: React.FC = () => {
  // 「维持原有标准的维度」展开 / 收起（2026-12-04）：点「展开」变「收起」，再点还原。
  const [keptOpen, setKeptOpen] = useState(false);

  return (
    <>
    {/* 中：小标题 + 维度列表。小标题 12px / 400 / 行高 20 / #868686，上间距 12px（用户给定）。 */}
    <p className="mt-3 flex items-center text-[12px] font-normal leading-5 tracking-normal text-[#868686]">本次优化的维度</p>
    <ul className="m-0 list-none p-0">
      {SCAN_DETAIL_DIMENSIONS.map((dimension, index) => (
        // 每条高 22px；条与条之间上间距 14px，**第一条是 9px**（用户给定）。
        // 行内各项之间的间距统一由 `gap-2`（8px）给（2026-12-03 用户：「gap 8px」），
        // 各项自己不再写 `ml-2`。
        <li key={dimension.name} className={`flex h-[22px] items-center gap-2 ${index === 0 ? 'mt-[9px]' : 'mt-3.5'}`}>
          {/* 圆点（2026-12-03 用户给定）：6×6 / 圆 / #10B981 / 不透明度 0.8。 */}
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#10B981] opacity-80" aria-hidden="true" />
          {/* 维度名：14px / 400 / 行高 22 / #000000。 */}
          <span className="min-w-0 truncate text-[14px] font-normal leading-[22px] tracking-normal text-[#000000]">
            {dimension.name}
          </span>
          {/* 权重标签：规格与样式见 `ScanWeightBadge`（两处列表共用）。 */}
          <ScanWeightBadge weight={dimension.weight} />
          {/* 右侧：增减数值 + 「项」，两者间距 8px（由这个小容器的 `gap-2` 给，用户给定）。
              数值 14px / 500 / 行高 22，增 = #10B981、减 = #F93643；「项」14px / 400 / #B5B5B5。
              `ml-auto` 把这一组推到行的最右端（它不占上面那个 `gap-2` 的固定节律）。 */}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            <span className={`text-[14px] font-medium leading-[22px] tracking-normal tabular-nums ${dimension.delta >= 0 ? SCAN_DETAIL_UP_COLOR_CLASS : SCAN_DETAIL_DOWN_COLOR_CLASS}`}>
              {dimension.delta >= 0 ? `+${dimension.delta}` : `−${Math.abs(dimension.delta)}`}
            </span>
            <span className="text-[14px] font-normal leading-[22px] tracking-normal text-[#B5B5B5]">项</span>
          </span>
        </li>
      ))}
    </ul>

    {/* 下：分隔线 + 「维持原有标准的维度 · 展开/收起」行 + 展开后的维度列表。
        分隔线（用户给定）：高 1px / `rgba(0, 0, 0, 0.08)`；**线上间距 15px、线下间距 10px**。
        左侧文字与右侧按钮同一规格（用户给定）：12px / 400 / 行高 20 / #868686。
        【2026-12-04】「展开 / 收起」已接上点击（此前只做样式）：点「展开」变「收起」、
          箭头翻向上，再点还原。 */}
    <div className="mt-[15px] h-px bg-black/[0.08]" role="separator" />
    <div className="mt-2.5 flex items-center justify-between">
      <span className="text-[12px] font-normal leading-5 tracking-normal text-[#868686]">维持原有标准的维度</span>
      <button
        type="button"
        onClick={() => setKeptOpen((open) => !open)}
        aria-expanded={keptOpen}
        className="flex items-center gap-1 text-[12px] font-normal leading-5 tracking-normal text-[#868686]"
      >
        {keptOpen ? '收起' : '展开'}
        {/* 与扫描结果条末尾那颗向右箭头共用 `workshop-scan-detail-arrow`（12×12）——
            尺寸规则在 `index.css`，两处保持一致。收起时箭头翻向上（`rotate-180`）。
            翻转带过渡（时长与列表的展开 / 收起一致，见 `ANCHORED_POPOVER_TRANSITION_MS`）。 */}
        <i
          className={`iconfont icon-NC_icon_jiantouxia workshop-scan-detail-arrow inline-flex items-center justify-center ${keptOpen ? 'rotate-180' : ''}`}
          style={{ transition: `transform ${ANCHORED_POPOVER_TRANSITION_MS}ms ease-out` }}
          aria-hidden="true"
        />
      </button>
    </div>

    {/* 展开后：维持原有标准的维度。每条高 32px（= 文字行高 22 + 上下内边距 5×2，用户给定）。
        圆点与上面那组同尺寸（6×6 / 不透明度 0.8），但颜色是灰的 #D0D0D0（用户给定）。
        维度名 14px / 400 / 行高 22 / #000000；右侧只有「权重」标签，没有增减（设计稿如此）。
        ⚠️ 这一行的三项是**从左依次紧挨着排**（圆点 → 名称 → 权重标签，间距都是 8px），
          「权重」标签**不靠右对齐**（2026-12-04 用户：「不是右侧对齐，是紧贴着前面就行」）。
          别给整行加 `justify-between`，也别让名称 `flex-1` —— 那两种都会把标签推到最右端。
        【2026-12-04 用户给定】**每一条**的上间距都是 4px（用户：「不是第一个，每个上margin都是4px」）
          —— 包括第一条（与上方「维持原有标准的维度」那一行的距离）。统一挂在每个 `li` 上。 */}
    <CollapseTransition open={keptOpen}>
      <ul className="m-0 list-none p-0">
        {SCAN_DETAIL_KEPT_DIMENSIONS.map((dimension) => (
          <li key={dimension.name} className="mt-1 flex h-8 items-center gap-2 py-[5px]">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#D0D0D0] opacity-80" aria-hidden="true" />
            <span className="min-w-0 truncate text-[14px] font-normal leading-[22px] tracking-normal text-[#000000]">
              {dimension.name}
            </span>
            <ScanWeightBadge weight={dimension.weight} />
          </li>
        ))}
      </ul>
    </CollapseTransition>
    </>
  );
};
