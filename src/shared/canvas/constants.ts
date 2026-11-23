export const CanvasIpc = {
  FetchDocumentHtml: 'cowork:canvas:fetchDocumentHtml',
  /** 把（已注入基线的）widget HTML 交给本地预览服务托管，返回 http URL。 */
  HostDocument: 'cowork:canvas:hostDocument',
  ReleaseDocument: 'cowork:canvas:releaseDocument',
} as const;

export type CanvasIpc = (typeof CanvasIpc)[keyof typeof CanvasIpc];

export interface CanvasDocumentFetchResult {
  success: boolean;
  html?: string;
  error?: string;
}

export interface CanvasDocumentHostResult {
  success: boolean;
  sessionId?: string;
  url?: string;
  error?: string;
}

/**
 * 「标签位置公式」的唯一数值来源（2026-11-16 规则统一）。
 *
 * 现场（会话 ca7155df）：提示词写「竖线标签 x = 线x + 8」，校验却按 12px 视觉安全
 * 距离判压线 —— 模型照公式画必然不过、照反馈（反馈里又写 +8）改还是不过，同一轮
 * 白白重驱 3 次。三处（常驻提示词 / 几何校验容差 / 给模型的修正反馈）必须同源，
 * 改数只改这里：
 *   - 竖线标签：x = 线x + 16（> 12px 容差），text-anchor="start"，y = 线段中点；
 *   - 横线标签：y = 线y − 20，dominant-baseline="central"（12px 字半高 ≈ 6.6px，
 *     底边落在 线y − 13.4，避开 12px 容差带），x = 线段中点，text-anchor="middle"。
 */
export const CanvasLabelGeometry = {
  /** 文字 bbox 与线段的最小视觉距离；小于它即判压线。 */
  LineClearancePx: 12,
  /** 竖线标签相对线 x 的右移量。 */
  VerticalLineLabelOffsetPx: 16,
  /** 横线标签相对线 y 的上移量（配 dominant-baseline="central"）。 */
  HorizontalLineLabelOffsetPx: 20,
} as const;

/**
 * 折线数据点标签位置公式的唯一数值来源（2026-11-23 柱线组合图「78元」「1.8万单」
 * 叠字现场）。常驻提示词、visualization-guide 技能、几何校验给模型的修正坐标三处同源：
 *   - 右侧线段上升（下一点更高）：左上方 x = 点x − SideGap、text-anchor="end"、y = 点y − SideRise；
 *   - 右侧线段下降：右上方 x = 点x + SideGap、text-anchor="start"、y = 点y − SideRise；
 *   - 峰值 / 末点：正上方 x = 点x、text-anchor="middle"、y = 点y − Above；
 *   - 谷值：正下方 x = 点x、text-anchor="middle"、y = 点y + Below。
 * y 都是默认基线（不写 dominant-baseline）。
 */
export const CanvasDataLabelGeometry = {
  SideGapPx: 6,
  SideRisePx: 8,
  AbovePx: 10,
  BelowPx: 18,
  /** 两段文字之间的最小间距（文字互相重叠检查的修正坐标用）。 */
  TextClearancePx: 4,
} as const;
