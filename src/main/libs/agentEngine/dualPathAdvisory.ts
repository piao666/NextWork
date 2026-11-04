/**
 * 双路推荐 + 盲化仲裁 + Stage2 替代（P6 后专项测试）。
 *
 * 两条实验必须分开（见《Laya与NativeStage2双路推荐及替代评测方案》）：
 * - 实验 A（observe）：Stage1 一次；Stage2 与 Laya 用同一 shortlist 独立给建议；
 *   分歧时把两路结果**去掉来源标签**、按种子随机排序成 A/B，交给同一真实主 Agent
 *   盲选；只写 trace，不改线上 filter。
 * - 实验 B（execute_laya / execute_native）：在隔离会话里分别用 Laya 或 Native 的
 *   filter 真实执行；`skipStage2` 时真正不调 Stage2，用 `Stage1 → Laya → chat.send`
 *   测首发延迟（非法/超时才回退 Stage2，单独统计）。
 *
 * 本模块只做纯逻辑：配置解析、盲化提示词、选项顺序、解析与映射、trace 记录。
 */

export const DualPathMode = {
  Observe: 'observe',
  ExecuteLaya: 'execute_laya',
  ExecuteNative: 'execute_native',
} as const;
export type DualPathMode = typeof DualPathMode[keyof typeof DualPathMode];

export const DualPathArbitrationChoice = {
  ChooseA: 'CHOOSE_A',
  ChooseB: 'CHOOSE_B',
  Abstain: 'ABSTAIN',
} as const;
export type DualPathArbitrationChoice =
  typeof DualPathArbitrationChoice[keyof typeof DualPathArbitrationChoice];

export interface DualPathConfig {
  enabled: boolean;
  mode: DualPathMode;
  /** true = 实验 B 的 Laya 快速路径：不调用 Stage2。 */
  skipStage2: boolean;
  /** 分歧时是否调用主 Agent 盲化仲裁（实验 A）。 */
  arbitration: boolean;
  /** A/B 顺序随机种子；同一分歧样本可用不同 seed 复测位置偏差。 */
  seed: number;
  model: string;
  timeoutMs: number;
  /** auto = 按 seed 随机；A_native / A_laya = 强制位置（正反顺序复测用）。 */
  orderMode: 'auto' | 'A_native' | 'A_laya';
}

export const readDualPathConfig = (env: NodeJS.ProcessEnv = process.env): DualPathConfig => {
  const enabled = (env.NEXTWORK_DUAL_PATH ?? '').trim() === '1';
  const modeRaw = (env.NEXTWORK_DUAL_PATH_MODE ?? '').trim();
  const mode = modeRaw === DualPathMode.ExecuteLaya || modeRaw === DualPathMode.ExecuteNative
    ? modeRaw
    : DualPathMode.Observe;
  const seed = Number.parseInt((env.NEXTWORK_DUAL_PATH_SEED ?? '20261103').trim(), 10);
  const orderRaw = (env.NEXTWORK_DUAL_PATH_ORDER ?? '').trim();
  const orderMode = orderRaw === 'A_native' || orderRaw === 'A_laya' ? orderRaw : 'auto';
  const timeoutMs = Number.parseInt((env.NEXTWORK_DUAL_PATH_TIMEOUT_MS ?? '4000').trim(), 10);
  return {
    enabled,
    mode,
    skipStage2: (env.NEXTWORK_DUAL_PATH_SKIP_STAGE2 ?? '').trim() === '1',
    arbitration: (env.NEXTWORK_DUAL_PATH_ARBITRATION ?? '1').trim() !== '0',
    seed: Number.isFinite(seed) ? seed : 20261103,
    model: (env.NEXTWORK_DUAL_PATH_MODEL ?? env.NEXTWORK_B2_PREFLIGHT_MODEL ?? '').trim(),
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs >= 500 ? timeoutMs : 4000,
    orderMode,
  };
};

/** 位置顺序解析：显式 orderMode 优先，否则按 seed 伪随机（auto）。 */
export const resolveProposalOrder = (config: DualPathConfig): 'A_native' | 'A_laya' => {
  return config.orderMode === 'auto' ? decideProposalOrder(config.seed) : config.orderMode;
};

export interface DualPathCandidate {
  id: string;
  description?: string;
}

/** 两路推荐中「无技能」用 null 表示。 */
export type DualPathSkill = string | null;

export interface BlindedArbitrationPrompt {
  system: string;
  user: string;
}

const ARBITRATION_SYSTEM = `你是 NextWork 的技能路由评审，只做一次无工具判断。不要解释、不要 Markdown、不要代码块。
输入 JSON 含：task（用户任务原文）、candidates（候选 Skill，含 id 与 description）、proposal_a、proposal_b（两个匿名方案，均可能是某个 Skill 或 null）。两个方案没有来源标签、没有先后优劣。
只输出严格 JSON，一个字段：
{"choice":"CHOOSE_A|CHOOSE_B|ABSTAIN"}
规则：
1) 选择更符合本轮任务的一个方案；null 表示"本轮不需要加载 Skill"，并不代表不能使用 Browser/Exec/Web 等工具；
2) 两个方案都不合适或证据不足时输出 ABSTAIN；
3) 不得输出方案之外的第三个 Skill。`;

/**
 * 生成盲化 A/B 提示词：只含任务、候选描述、两个匿名提案；
 * 严禁出现 "Native" / "Laya" / "Stage2" 等来源字样。
 */
export const buildBlindedArbitrationPrompt = (input: {
  task: string;
  candidates: readonly DualPathCandidate[];
  proposalA: DualPathSkill;
  proposalB: DualPathSkill;
  browserToolAvailable?: boolean;
}): BlindedArbitrationPrompt => ({
  system: ARBITRATION_SYSTEM,
  user: JSON.stringify({
    task: input.task,
    candidates: input.candidates.map((candidate) => ({
      id: candidate.id,
      description: (candidate.description ?? '').trim(),
    })),
    proposal_a: input.proposalA,
    proposal_b: input.proposalB,
    tools: { browser: input.browserToolAvailable ?? true },
  }),
});

/** 由种子决定 A/B 顺序：返回 A 位置放哪一路。 */
export const decideProposalOrder = (seed: number): 'A_native' | 'A_laya' => {
  // 简单的 32 位整数散列，避免 Math.random 不可复现。
  let x = (seed | 0) ^ 0x9e3779b9;
  x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
  return ((x >>> 0) & 1) === 0 ? 'A_native' : 'A_laya';
};

export type DualPathParseResult =
  | { ok: true; choice: DualPathArbitrationChoice }
  | { ok: false; reason: 'malformed' | 'unknown_choice' };

/** 严格解析主 Agent 的 A/B 盲选结果。 */
export const parseArbitrationChoice = (raw: unknown): DualPathParseResult => {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, reason: 'malformed' };
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, reason: 'malformed' };
  }
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length !== 1 || keys[0] !== 'choice') {
    return { ok: false, reason: 'malformed' };
  }
  const choice = (value as Record<string, unknown>).choice;
  const allowed = Object.values(DualPathArbitrationChoice) as string[];
  if (typeof choice !== 'string' || !allowed.includes(choice)) {
    return { ok: false, reason: 'unknown_choice' };
  }
  return { ok: true, choice: choice as DualPathArbitrationChoice };
};

export interface DualPathArbitrationOutcome {
  /** 主 Agent 选择（已映射回来源）。 */
  selected: 'native' | 'laya' | 'abstain';
  /** 主 Agent 选中的技能；abstain 时 null。 */
  selectedSkill: DualPathSkill;
  /** 映射校验失败时保留 Native。 */
  rejectedReason?: string;
}

/** 把 A/B 选择映射回 Native / Laya，并做合法性校验（非法即回落 Native）。 */
export const resolveArbitration = (input: {
  choice: DualPathArbitrationChoice;
  order: 'A_native' | 'A_laya';
  nativeSkill: DualPathSkill;
  layaSkill: DualPathSkill;
  candidates: readonly string[];
}): DualPathArbitrationOutcome => {
  if (input.choice === DualPathArbitrationChoice.Abstain) {
    return { selected: 'abstain', selectedSkill: null };
  }
  const choseA = input.choice === DualPathArbitrationChoice.ChooseA;
  const picked = choseA
    ? (input.order === 'A_native' ? input.nativeSkill : input.layaSkill)
    : (input.order === 'A_native' ? input.layaSkill : input.nativeSkill);
  const pickedSource = (choseA ? input.order === 'A_native' : input.order === 'A_laya') ? 'native' : 'laya';
  // 合法性：选中的 Skill 必须是当前 shortlist 内的 id，或 null。
  if (picked !== null && !input.candidates.includes(picked)) {
    return { selected: 'native', selectedSkill: input.nativeSkill, rejectedReason: 'selection_not_in_candidates' };
  }
  return { selected: pickedSource, selectedSkill: picked };
};

export interface DualPathTrace {
  schema: 'nextwork-dual-path-v1';
  run_id: string;
  mode: DualPathMode;
  skip_stage2: boolean;
  seed: number;
  stage1_candidates: readonly string[];
  native: { status: string | null; choice: DualPathSkill; latency_ms: number | null };
  laya: { status: string | null; choice: DualPathSkill; latency_ms: number | null };
  agree: boolean;
  arbitration: {
    invoked: boolean;
    order: 'A_native' | 'A_laya' | null;
    choice: string | null;
    selected: 'native' | 'laya' | 'abstain' | null;
    selected_skill: DualPathSkill;
    rejected_reason: string | null;
    latency_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    finish_reason: string | null;
  };
  final_filter: readonly string[] | null;
  /** 2026-11-04 修复新增：轮次分类。normal=双路正常决策；fallback_stage2=Fast 回退轮（final_filter 即 Stage2 终选）；stage1_timeout / stage1_no_candidates=未进入双路决策的最小留痕行。 */
  classification?: 'normal' | 'fallback_stage2' | 'stage1_timeout' | 'stage1_no_candidates';
  /** 2026-11-04 修复新增：true=本轮发生 Fast 回退且 final_filter 应用了 Stage2 终选。 */
  fallback_filter_applied?: boolean;
  timing_ms: {
    routing_total: number | null;
    stage2: number | null;
    laya: number | null;
    arbitration: number | null;
    /** Stage1 结束到 Stage2 结束（无 Stage2 时为 null）。 */
    stage1_to_stage2_end: number | null;
    /** 实验 B：Stage1 结束到 Laya 结束（真实快速路径等待）。 */
    stage1_to_laya_end: number | null;
  };
}

export const buildDualPathTrace = (input: Omit<DualPathTrace, 'schema'>): DualPathTrace => ({
  schema: 'nextwork-dual-path-v1',
  ...input,
});

/** 把最终选择转成 chat.send 的 tri-state：null=省略、[]=无技能、[id]=单技能。 */
export const toSkillFilter = (skill: DualPathSkill): string[] | null => (skill === null ? [] : [skill]);

// ─── 2026-11-04 Fast Path 回退修复（P0-1 / P0-2 / C2 / C3）的纯函数层 ───
// 由 openclawRuntimeAdapter.runDualPathTurn / collectLayaAdvisoryVerdict 调用；
// 行为设计记录见 skills-test-sandbox/run/dualpath-bc/FastPath_fallback_defect_audit.md。

/** Laya 结果合法性：status ok 且（合法 none 或 shortlist 内 id）。 */
export const isLegalLayaResult = (
  laya: { status: string; skill: string | null },
  candidateIds: readonly string[],
): boolean =>
  laya.status === 'ok' && (laya.skill === null || candidateIds.includes(laya.skill));

export interface NormalizedLayaChoice {
  /** true=显式应答（'none' 或技能 id）；false=缺失/空白/类型错误，禁止当作合法 none。 */
  ok: boolean;
  /** ok=true 且应答为 'none' 时为 null；ok=true 且为技能 id 时保留原文；ok=false 时为 null。 */
  skill: string | null;
  /** ok=false 时的失败原因；ok=true 时为 null。 */
  reason: 'missing' | 'blank' | 'wrong_type' | null;
}

/**
 * 严格解析 M1 的 skill_choice 应答（P0-2）：只有「显式字符串」才可信——
 * 'none' 映射为合法 none；其他字符串作为 Skill id 交给候选合法性校验；
 * 缺失/空白/类型错误一律 invalid（上层按 error 处理并触发 Stage2 回退），
 * 不允许伪装成合法 none。B 批 5 个 tool_only 轮实证 M1 的真实 none 形态是
 * 显式 'none' 字符串，因此收紧不影响该主路径。
 */
export const normalizeLayaChoice = (answer: unknown): NormalizedLayaChoice => {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) {
    return { ok: false, skill: null, reason: 'missing' };
  }
  const raw = (answer as { choice?: unknown }).choice;
  if (typeof raw !== 'string') {
    return { ok: false, skill: null, reason: 'wrong_type' };
  }
  const value = raw.trim();
  if (!value) {
    return { ok: false, skill: null, reason: 'blank' };
  }
  return { ok: true, skill: value === 'none' ? null : value, reason: null };
};

/**
 * 双路/实验分支的最终选择规则（P0-1）：
 * - execute_native / observe：取 Native Stage2 终选；
 * - execute_laya + skipStage2（Fast Path）：Laya 合法取 Laya；回退轮（Laya
 *   非法/超时、已真实调用 Stage2）按 Stage2 终选——Stage2 也为 null 时 []
 *   即其真实结果；
 * - execute_laya + 非 skipStage2（实验 B）：维持原设计「强制 Laya filter」
 *   （含合法 none），保证 B 分支零回归。
 */
export const selectDualPathSkill = (input: {
  mode: DualPathMode;
  skipStage2: boolean;
  fellBackToStage2: boolean;
  layaSkill: string | null;
  nativeSkill: string | null;
}): string | null => {
  if (input.mode !== 'execute_laya') {
    return input.nativeSkill;
  }
  if (input.skipStage2 && input.fellBackToStage2) {
    return input.nativeSkill;
  }
  return input.layaSkill;
};

/**
 * 仲裁门（C2）：Fast Path 回退轮不发起 Laya/Native 盲化仲裁——回退轮的 Laya
 * 提案无效（超时/非法/畸形），无对照意义，且仲裁结果按设计不改变 selectedSkill。
 * 实验 B（skipStage2=false 时 fellBackToStage2 恒 false）的仲裁行为保持不变。
 */
export const shouldRunDualPathArbitration = (fellBackToStage2: boolean, agree: boolean): boolean =>
  !fellBackToStage2 && !agree;
