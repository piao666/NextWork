/**
 * Widget 产物形态判定（2026-12-03 P0）。
 *
 * 出图后有一整条 SVG 专用管线：几何校验（字压框 / 线穿字 / 节点重叠 …）+ 30 多个程序修正
 * （柱高比例尺、双轴刻度、饼图分段、连线吸附 …）。2026-12-03 引入 mockup / interactive
 * 两个 HTML 模块后，这条管线必须按产物形态分流，否则：
 *
 *  - `findBriefCoverageIssues` 会把 HTML 卡片判成「流程图一个节点都没画」：它的判据是
 *    `isPlainFlowBrief`（说明书图型是流程图）+ 图上没有任何 `<text>`。步进器恰好用于循环
 *    流程，说明书图型写「流程图」，HTML 里又没有 `<text>` → 直接 severe 打回重画。
 *  - 修正模块虽多按 `<svg>…</svg>` 切块、对 HTML 多半空转，但每张图白跑 30 遍正则，
 *    且 `applyChartColors` 之类的兜底分支在无 `data-chart` 时行为未定义。
 *
 * 判定顺序：**说明书点名了模块就以模块为准**（格式是写说明书一方的业务判断），否则退回看
 * 代码形态。正文里直接写完整代码（主模型自己画）时没有说明书，只能看代码。
 */

import { isHtmlWidgetModule, type WidgetModule } from './widgetRenderRouting';

export type WidgetSurface = 'svg' | 'html';

/**
 * **按开头的第一个标签**判形态，不看正文里有没有 `<svg>`。
 *
 * 2026-12-03 实测：资讯卡片里内联一个 12px 小图标（`<div><svg width="12">…</svg>标题</div>`）
 * 时，按「400 字符内出现 `<svg>` 就算 SVG」会把整张卡片判成 SVG 产物，交给几何校验 ——
 * 这正是要避免的误判。开头的标签才是产物的根。
 */
const HTML_ROOT_TAG_RE = /^<(?:!doctype\s+html|html|div|section|main|article|aside|header|footer|nav|ul|ol|form|table|h[1-6])\b/i;
const SVG_ROOT_TAG_RE = /^<svg\b/i;

const hasTopLevelSvg = (code: string): boolean => {
  const head = code.trim();
  if (HTML_ROOT_TAG_RE.test(head)) return false;
  if (SVG_ROOT_TAG_RE.test(head)) return true;
  // 前面有 `<style>` 之类的前置块时，看其后第一个块级标签。
  const afterStyle = head.replace(/^(?:<style\b[\s\S]*?<\/style>\s*)+/i, '');
  return SVG_ROOT_TAG_RE.test(afterStyle) || !HTML_ROOT_TAG_RE.test(afterStyle);
};

/**
 * 这张图的产物形态。
 *
 * - `module` 为 mockup / interactive → html（不看代码：出图模型可能违规写了 SVG，但规范要求
 *   的是 HTML，按 HTML 校验才会暴露问题，而不是让 SVG 管线悄悄放行）；
 * - 其余模块 → svg；
 * - 没有模块（主模型直接写代码、老会话重画）→ 按代码形态推断。
 */
export const resolveWidgetSurface = (
  code: string,
  module: WidgetModule | null | undefined,
): WidgetSurface => {
  if (module) return isHtmlWidgetModule(module) ? 'html' : 'svg';
  return hasTopLevelSvg(code) ? 'svg' : 'html';
};
