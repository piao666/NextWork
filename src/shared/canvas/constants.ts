export const CanvasIpc = {
  FetchDocumentHtml: 'cowork:canvas:fetchDocumentHtml',
  /** 把（已注入基线的）widget HTML 交给本地预览服务托管，返回 http URL。 */
  HostDocument: 'cowork:canvas:hostDocument',
  ReleaseDocument: 'cowork:canvas:releaseDocument',
} as const;

export type CanvasIpc = (typeof CanvasIpc)[keyof typeof CanvasIpc];

/**
 * 引擎生成的 Canvas 文档 id 形态：`cv_` + 32 位十六进制（`openclaw/src/canvas/documents.ts`
 * 的 canvasDocumentId = `cv_${randomUUID().replaceAll("-", "")}`）。
 *
 * 2026-11-25（会话 5971c6c1「缅甸呢」）：模型本轮没调 show_widget，正文却写了
 * `[embed ref="cv_placeholder" …]`。旧判据 `/^cv_[0-9a-z]+$/` 只看前缀，把这个编造的
 * ref 当成真实文档去拉，界面出现「Canvas document HTTP 404」卡片。按真实形态收紧。
 */
export const CANVAS_DOCUMENT_ID_RE = /^cv_[0-9a-f]{32}$/i;

/**
 * 裸卡片标记 `[cv_…]`：模型丢了 `embed ref="…"` 外壳，只把 view.id 套在方括号里。
 *
 * 2026-11-27（诊断包 a61e84ae，qwen3.6-plus「四城 1-6 月销量柱状图」）：提示词明确要求
 * `[embed ref="<view_id>" … /]`，模型思考里也拿到了真实 view.id，正文却写成
 * `[cv_a6c6d42c09e6465cbadbdc25ab8d9ce6]`。解析只认 `[embed`，id 原文露在正文里、卡片退回
 * tool_result 路径；用户把这串 id 复制回来问「这是什么」。
 *
 * 只认真实 id 形态（32 位十六进制），不会误伤普通方括号文字；后面紧跟 `(` / `:` / `[`
 * 的是 Markdown 链接 / 引用定义，前面紧挨反引号的是行内代码示例，都不算。renderer 与 main
 * 的 embed 解析共用这一处判据。
 */
const BARE_CANVAS_REF_SOURCE = String.raw`(?<!\x60)\[(cv_[0-9a-f]{32})\](?![(:[])`;
const BARE_CANVAS_REF_TEST_RE = new RegExp(BARE_CANVAS_REF_SOURCE, 'i');

export interface BareCanvasRefMatch {
  start: number;
  end: number;
  ref: string;
}

export const findBareCanvasRefs = (text: string): BareCanvasRefMatch[] => {
  if (!text || !BARE_CANVAS_REF_TEST_RE.test(text)) return [];
  const re = new RegExp(BARE_CANVAS_REF_SOURCE, 'gi');
  const matches: BareCanvasRefMatch[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    matches.push({ start: match.index, end: match.index + match[0].length, ref: match[1] });
  }
  return matches;
};

/** 正文里有没有可能是卡片标记的写法（`[embed …]` 或裸 `[cv_…]`）—— 各处解析前的快速判断。 */
export const hasCanvasEmbedMarker = (text: string): boolean => (
  !!text && (text.toLowerCase().includes('[embed') || BARE_CANVAS_REF_TEST_RE.test(text))
);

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
 * 竖向流程图（节点从上到下一列排、相邻节点用竖直箭头连）的箭头长度唯一来源（2026-12-08 用户要求）。
 *
 * 现场（「公司组织架构图」集团 → 事业群 → 事业部 → 部门 → 项目组）：模型照通用规则「相邻节点
 * 垂直间距 60」，五个节点之间每根箭头都是 60px，图被拉得很长。用户口径：竖着的流程图把箭头线画短
 * 一点，取原来的一半；线上有字时按字的长度适当加长。
 *   - 无标签：线长 = BareArrowLengthPx（30，原 60 的一半）；
 *   - 有标签：线长 = max(BareArrowLengthPx, 标签文字长度 + LabelClearancePx)，文字长度按尺寸计算估宽
 *     （中文 = 字号 × 1、英文数字 = 字号 × 0.6，多行取最长一行），标签放线段中点，上下各留空隙不贴
 *     节点框（几何校验的「文字挤在两个节点之间」按间隙 < 字高 + 8 判，30px 对 12px 标签也够）。
 * 常驻提示词、diagram.md 与出图后的程序收紧（widgetFlowRowCompact）三处同源，改数只改这里。
 */
export const CanvasVerticalFlowGeometry = {
  /** 竖向相邻节点之间、线上没有文字时的箭头长度。 */
  BareArrowLengthPx: 30,
  /** 线上有文字时，在文字长度之外再留的空隙（上下各一半）。 */
  LabelClearancePx: 16,
} as const;

/**
 * 画布尺寸与可读字号的唯一数值来源（2026-11-25 会话 cf018a82，6 层 × 4 个超长部门名
 * 组织架构图）。主模型在说明书里写了 viewBox 宽 2800，出图模型照做，几何校验 0 问题
 * 通过；卡片按约 680 宽等比缩放，13px 节点文字在屏幕上只剩 3–6px。
 * 几何校验据此把「画布过宽」「字号过小」判为严重问题。
 */
export const CanvasLayoutLimits = {
  /** viewBox 宽度上限（与设计规范「画布」段一致）；超过即被卡片等比缩小。 */
  MaxViewBoxWidthPx: 680,
  /** 文字最小字号（按 viewBox 缩放折算到屏幕后）；规范节点 13px、标签 12px，留 2px 余量，低于它判严重。 */
  MinTextFontPx: 10,
  /**
   * 一轮对话（一条用户消息）最多出几张图（2026-11-25 用户要求）。用户明确要求更多张时
   * 以用户为准（说明书写 WidgetBriefMarker.MoreWidgets）。提示词与出图委派的拦截同源。
   */
  MaxWidgetsPerTurn: 4,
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
  /**
   * 数据点到自己数值标签 bbox 的最大距离（px）。按公式写的标签距点 6–9px；超过它就像是别的点的
   * 标签（2026-11-25 会话 80531fab：修复版按「上移 23px」避让叠字，4 个标签浮到相邻点旁边）。
   */
  MaxLabelGapPx: 18,
} as const;

/**
 * 单折线图常驻数值标签策略的唯一数值来源（2026-11-25 简洁度改版）。常驻提示词与出图后
 * 程序补标签（widgetLineLabelFix）同源。
 *
 * - 点数 ≤ MaxLabeledPoints：逐点写数值（保留会话 906b8b47「连续 8 天评分」的验收口径）；
 * - 点数更多（如 24 小时趋势）：只标峰值 / 谷值 / 末点，其余靠悬浮 —— 逐点写必然挤成一片、
 *   被几何校验打回，参考 WorkBuddy「订单量趋势」只标一个峰值的做法。
 */
export const CanvasLineLabelPolicy = {
  MaxLabeledPoints: 10,
} as const;

/**
 * 数据图配色的唯一数值来源（2026-11-24）。常驻提示词与出图后的程序改色
 * （widgetChartColorFix）同源，改色只改这里。
 *
 * 现场：饼图 A、C 两段都用主色（沿用了上一张柱状图「最大值用主色」）；柱状图四根柱里
 * 混进一根灰色。颜色完全靠模型自选、没有任何校验。
 *
 * 单序列柱状图：最大值（并列都算）用强调色，其余用浅色。强调色**不直接用主色**而是
 * 与卡片底色混合：品牌主色偏深时，实色柱与深色文字（柱顶数值、轴标签）挤在一起分不清。
 */
export const CanvasChartPalette = {
  /** 饼图段 / 多序列按此顺序取色；超过一轮改用 RepeatMixPct 浅色。 */
  Series: ['--accent-fill', '--ok', '--warn', '--danger', '--muted'],
  /** 单序列柱状图最大值柱：主色占比（%），其余与 --card 混合。 */
  BarEmphasisMixPct: 80,
  /** 单序列柱状图其余柱：主色占比（%），清晰可见但低于最大值强调色。 */
  BarBaseMixPct: 60,
  /** 饼图段 / 序列超过一轮后的浅色：主色占比（%）。 */
  RepeatMixPct: 55,
} as const;

/**
 * 分层架构图「同色系靠深浅区分」的唯一数值来源（2026-11-25）。
 *
 * 现场（电商交易整体架构）：版式规定接入层 `--info`、业务层 `--accent`，但两者在主题里映射到
 * 同一个主色，两层画出来一模一样。改为同一主色按深浅分层（参考 WorkBuddy 同题：接入 / 存储浅、
 * 业务稍深、核心服务最深），中间件、外部系统仍用 `--warn` / `--muted` 区分角色。
 * 三档之间至少差 12 个百分点，否则肉眼分不出。
 */
export const CanvasLayerPalette = {
  /** 接入层、存储层：主色占比（%）。 */
  EdgeLayerMixPct: 16,
  /** 业务服务层：主色占比（%）。 */
  CoreLayerMixPct: 30,
  /** 本图强调的那一个节点 / 那一层：主色占比（%）。 */
  EmphasisMixPct: 50,
} as const;

/**
 * 雷达图系列多边形填充的唯一数值来源（2026-11-30）。常驻提示词与出图后的程序修正
 * （widgetRadarFix）同源。
 *
 * 现场（诊断包 bd352e19「PDF 工具对比雷达图」）：系列多边形按「形状填充」写成
 * `color-mix(in srgb, #3b82f6 12%, var(--card))`——与卡片底色混出来的是不透明浅色，
 * 12% 几乎全白，最后画的多边形把先画的整块盖住，四个系列只看得出一块浅蓝。
 * 雷达图多边形必然互相重叠，填充必须与 `transparent` 混合（真半透明）。
 */
export const CanvasRadarPalette = {
  /** Default equal-interval radar grid, including the outer frame. */
  GridLevels: 5,
  /** 普通系列填充：描边色占比（%），其余透明。 */
  FillMixPct: 20,
  /** 强调系列（描边最粗的那一个）填充：描边色占比（%）。 */
  EmphasisFillMixPct: 32,
} as const;

/** `color-mix(in srgb, <color> N%, transparent)`：半透明填充，重叠处仍能看到下层。 */
export const canvasAlphaColor = (color: string, pct: number): string =>
  `color-mix(in srgb, ${color} ${pct}%, transparent)`;

/** `color-mix(in srgb, var(--x) N%, var(--card))`；N ≥ 100 时直接返回 `var(--x)`。 */
export const canvasMixColor = (token: string, pct: number): string =>
  pct >= 100 ? `var(${token})` : `color-mix(in srgb, var(${token}) ${pct}%, var(--card))`;
