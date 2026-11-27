/**
 * 与对话内可视化（`show_widget`）抢同一类请求、但产出是**图片 / 文件**的技能。
 *
 * 2026-11-27 诊断包 04df1110 / 0ff7619e（「帮我做个柱状图 + 图标.xlsx」）：自动技能
 * 路由终选 `chart-visualization`，本轮 skillFilter 只剩它；模型照技能流程调外部服务
 * 出 PNG、curl 下到工作目录，全程没调 `show_widget` —— 常驻「对话内可视化」规则写着
 * 「明确要图必须调 show_widget」，但被路由点名的技能流程压过去了。用户在对话里只看到
 * 一张 .png 文件卡片，以为没出图，于是再问一次。
 *
 * 口径与媒体生成技能一致（见 mediaGenerationPolicy 的 isMediaGenerationSkillId）：
 * 这些技能**不参与自动技能路由**，「画个图」默认交给主模型按常驻规则走 `show_widget`。
 * 用户文字点名或 UI 勾选它们（明确要图片文件）时照常生效 —— 那两条路径不经过路由
 * 候选池。
 */
export const InlineVisualizationCompetingSkillId = {
  ChartVisualization: 'chart-visualization',
  DiagramMaker: 'diagram-maker',
} as const;
export type InlineVisualizationCompetingSkillId =
  typeof InlineVisualizationCompetingSkillId[keyof typeof InlineVisualizationCompetingSkillId];

const INLINE_VISUALIZATION_COMPETING_SKILL_IDS = new Set<string>(
  Object.values(InlineVisualizationCompetingSkillId),
);

export const isInlineVisualizationCompetingSkillId = (skillId: string): boolean =>
  INLINE_VISUALIZATION_COMPETING_SKILL_IDS.has(skillId.trim().toLowerCase());
