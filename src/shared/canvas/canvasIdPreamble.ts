import { findBareCanvasRefs } from './constants';

/**
 * 最终正文开头漏出的「卡片 id 备忘」前言的展示侧剥离。
 *
 * 2026-12-02（诊断包 9f8daaf4「帮我做耳机选购筛选链路」）：几何校验打回两张图后重驱，
 * 路由升到 kimi-k3.1-pro（thinking=low，整轮没有 thinking 块，推理全写在 text 里）。
 * 重画完写最终正文时，模型先把重驱判词逐条核对了一遍，写在正文开头：
 *
 *     新 view.id：
 *     - 图1: cv_d926dbc3a1aa42bfb4a6aed835156d29，高度 420
 *     - 图2: cv_24b94e34fffd413794c23d952bb33ea4，高度 520
 *     - 图3: 复用 cv_010f1a7587714cfcb928b2de1d6b5768，高度 340
 *
 *     正文按上一轮结构输出，只换 embed ref，其余一致，不汇报修正过程。
 *     ## 一、先分形态，再谈参数
 *
 * 判据走结构不走措辞：正文第一个锚点（Markdown 标题，或 `[embed …]` / 裸 `[cv_…]` 卡片
 * 标记）之前的前言里出现了**裸的**卡片 id（不在 embed 标记里）。卡片 id 只该出现在
 * embed 标记里，给用户看的文字里不会有一串 `cv_` + 32 位十六进制 —— 出现了就是模型的
 * 自我备忘。
 *
 * 口径：
 *  1. 没有锚点不动（整条回复就是在讲 id，例如用户问「cv_… 是什么」）。
 *  2. 前言超过 PREAMBLE_MAX_CHARS 不动 —— 备忘都很短，长前言里大概率有正文。
 *  3. 前言里有代码围栏不动；id 写在行内代码里不算 —— 那是在讲解 id，是正常内容。
 *  4. 剥空了退回原文。
 *  5. 只改展示，不回写历史消息；幂等。
 */

const CANVAS_ID_RE = /cv_[0-9a-f]{32}/i;
const HEADING_LINE_RE = /^#{1,6}\s/m;
const FENCE_RE = /^\s*(?:`{3,}|~{3,})/m;
const INLINE_CODE_RE = /`[^`\n]*`/g;

/** 前言长度上限（字符）。现场那段备忘约 200 字。 */
export const CANVAS_ID_PREAMBLE_MAX_CHARS = 600;

/** 正文第一个锚点：Markdown 标题行、`[embed`、裸 `[cv_…]` 三者中最靠前的一个。 */
const findFirstAnchorIndex = (text: string): number => {
  const candidates = [
    HEADING_LINE_RE.exec(text)?.index ?? -1,
    text.toLowerCase().indexOf('[embed'),
    findBareCanvasRefs(text)[0]?.start ?? -1,
  ].filter((index) => index >= 0);
  return candidates.length ? Math.min(...candidates) : -1;
};

export const stripLeakedCanvasIdPreamble = (text: string): string => {
  if (!text || !CANVAS_ID_RE.test(text)) return text;
  const anchor = findFirstAnchorIndex(text);
  if (anchor <= 0) return text;
  const preamble = text.slice(0, anchor);
  if (preamble.length > CANVAS_ID_PREAMBLE_MAX_CHARS) return text;
  if (FENCE_RE.test(preamble)) return text;
  // 写在行内代码里的 id 是在讲解它（「`cv_…` 是卡片 id」），不算漏出的备忘。
  if (!CANVAS_ID_RE.test(preamble.replace(INLINE_CODE_RE, ''))) return text;
  const rest = text.slice(anchor).replace(/^\s+/, '');
  return rest ? rest : text;
};
