/**
 * P6 第一版「高价值分歧」门控（Advisory 只对这类分歧开放自动采纳）。
 *
 * P5 实测结论（34 组 / 74 轮冻结数据上）：
 * - 只有「Native 空终选 + Laya 给出合法候选」这一类是**明确可补救**的（E04/T2）；
 * - B 组 10/10 轮「playwright vs none」主模型都保留 Native → 去冗余不能交给模型；
 * - 多格式任务（O08/T1）单 Skill Commit 无法满足完整任务；
 * - 其余分歧（双候选竞争）收益不确定、误采纳风险高（P5 v2 的 D07/T2 即误采纳）。
 *
 * 所以 P6 v1 只开放这一格，其余一律确定性保留 Native、不调用模型（省成本 + 免误判）。
 */
export const B2HighValueSkipReason = {
  Disabled: 'advisory_disabled',
  ExplicitSkill: 'explicit_skill',
  ModeGated: 'mode_gated',
  NoCandidates: 'no_candidates',
  LayaInvalid: 'laya_invalid',
  NativeNotEmpty: 'native_not_empty',
  MultiSkillRequired: 'multi_skill_required',
} as const;
export type B2HighValueSkipReason = typeof B2HighValueSkipReason[keyof typeof B2HighValueSkipReason];

export interface B2HighValueContext {
  nativeSkill: string | null;
  layaSkill: string | null;
  candidates: readonly string[];
  explicitSkillIds?: readonly string[];
  planMode?: boolean;
  prewarm?: boolean;
  scheduled?: boolean;
  /** 由任务内容/评测标注判定：需要同轮产出多个格式（如 O08/T1）。 */
  multiSkillRequired?: boolean;
}

export type B2HighValueGate =
  | { adopt: true }
  | { adopt: false; reason: B2HighValueSkipReason };

/**
 * 判定是否允许 P6 v1 自动采纳 Laya。
 *
 * 目前只放行：`native === null` 且 `laya` 是候选集内的合法 Skill，
 * 且不属于显式手选 / Plan / Prewarm / Scheduled / 多格式任务。
 */
export const evaluateB2HighValueGate = (context: B2HighValueContext): B2HighValueGate => {
  if ((context.explicitSkillIds?.length ?? 0) > 0) {
    return { adopt: false, reason: B2HighValueSkipReason.ExplicitSkill };
  }
  if (context.planMode === true || context.prewarm === true || context.scheduled === true) {
    return { adopt: false, reason: B2HighValueSkipReason.ModeGated };
  }
  if (context.multiSkillRequired === true) {
    return { adopt: false, reason: B2HighValueSkipReason.MultiSkillRequired };
  }
  if (context.candidates.length === 0) {
    return { adopt: false, reason: B2HighValueSkipReason.NoCandidates };
  }
  if (context.nativeSkill !== null) {
    // P6 v1 只做「Native 空终选」的补救；Native 非空一律不自动采纳。
    // 这里同时覆盖 playwright→none（Laya 判 none）与双候选竞争。
    return { adopt: false, reason: B2HighValueSkipReason.NativeNotEmpty };
  }
  if (context.layaSkill === null || !context.candidates.includes(context.layaSkill)) {
    return { adopt: false, reason: B2HighValueSkipReason.LayaInvalid };
  }
  return { adopt: true };
};

/**
 * 多格式任务启发式：同一任务要求**同时交付 ≥2 种格式**时，单 Skill Commit 无法满足
 * 完整任务，P6 v1 直接跳过 Preflight（对应 O08/T1：docx + pdf）。
 *
 * 必须同时满足两个条件，避免把「输入格式 + 输出格式」误判成多格式（P6 人工测试里
 * H02/T2「…新建演示文稿 P6-H02-budget.pptx；不要重做 Excel」、H05/T2「读取 PDF…制作
 * PPTX」都被旧版误判为 multi_skill_required）：
 * 1) 题面出现 ≥2 个**不同**格式族（pptx 的 "PPTX" 与 "演示文稿" 只算一个）；
 * 2) 题面带有"同时/分别/两个文件/两种/均需…"这类**多交付**措辞。
 * 宁可漏判（交给人工标注），也不误判——误判会让单格式任务失去自动采纳能力。
 */
const FORMAT_GROUP_PATTERNS: ReadonlyArray<RegExp> = [
  /\bdocx\b|word\s*文档/i,
  /\bpdf\b|pdf\s*文档/i,
  /\bpptx\b|演示文稿|幻灯片/i,
  /\bxlsx\b|工作簿|电子表格/i,
];

const MULTI_DELIVERABLE_CUE = /(同时|分别|一起|同轮|同时交付|同时生成|同时制作|同时产出|两个文件|三个文件|两种|三种|两份|三份|两个格式|三个格式|均需|都需要)/i;

export const looksLikeMultiSkillTask = (task: string): boolean => {
  const groups = FORMAT_GROUP_PATTERNS.filter((pattern) => pattern.test(task)).length;
  if (groups < 2) return false;
  return MULTI_DELIVERABLE_CUE.test(task);
};
