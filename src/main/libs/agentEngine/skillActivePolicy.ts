/**
 * Laya Active 灰度策略层（三件套之一）。
 *
 * 纪律来源：《laya灰度测试.md》§4.2（外部只读）+ 旁路对比与Laya灰度_整合设计 §3.4/3.5
 * + 海总裁决⑦（2026-11-09）：白名单首批 = P0 四类（Excel→Word/PPT/Excel、PDF 生成与
 * 核验）+ P1 排期类 + Skill 安全审查（限内部），版本记 active-skill-v2。
 *
 * 本层是**确定性资格判定**（gate），独立于 Laya 自己的最终判定：
 * - 命中「场景规则 + 候选 skill id 白名单集合」两者同时成立才允许 Active；
 * - 模糊任务一律 Native（"看起来像办公任务"不构成放行依据）；
 * - 会话级稳定 50/50 分组（同会话粘性：同臂重放，跨轮不抖动）；
 * - kill switch 一票否决；INTERNAL_ONLY 语义留给 UI/权限层，本层不自行授予。
 *
 * 全部配置默认关；endpoint/apiKey 必填无默认（数据外发 R3：禁止硬编码端点）。
 */
import { createHash } from 'node:crypto';

export const SKILL_ACTIVE_WHITELIST_VERSION_DEFAULT = 'active-skill-v2';

const ENV = {
  enabled: 'NEXTWORK_LAYA_ACTIVE_ENABLED',
  mode: 'NEXTWORK_LAYA_ACTIVE_MODE',
  scope: 'NEXTWORK_LAYA_ACTIVE_SCOPE',
  controlPercent: 'NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT',
  timeoutMs: 'NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS',
  killSwitch: 'NEXTWORK_LAYA_ACTIVE_KILL_SWITCH',
  internalOnly: 'NEXTWORK_LAYA_ACTIVE_INTERNAL_ONLY',
  whitelistVersion: 'NEXTWORK_LAYA_ACTIVE_WHITELIST_VERSION',
  skillIdAllowlist: 'NEXTWORK_LAYA_ACTIVE_SKILL_ID_ALLOWLIST',
  minConfidence: 'NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE',
  minMargin: 'NEXTWORK_LAYA_ACTIVE_MIN_MARGIN',
} as const;

/**
 * 候选 skill id 白名单（前缀或精确 id，小写比较）。
 * P0：Excel→Word/PPT/Excel（office-docx/pptx/xlsx）与 PDF 生成核验
 * （office-export-pdf / office-render / office-recalculate / pdf）；
 * P1：排期类与 Skill 安全审查按场景文本规则 + 通用前缀放行。
 * 可用 env 覆盖（逗号分隔），默认集即裁决⑦批次。
 */
const DEFAULT_SKILL_ID_ALLOWLIST: readonly string[] = [
  'office-docx',
  'office-pptx',
  'office-xlsx',
  'office-export-pdf',
  'office-render',
  'office-recalculate',
  'pdf',
];

/** 场景规则（任务文本，任一命中）。保守起步：办公文档族 + 排期 + Skill 安全审查。 */
const SCENE_PATTERN =
  /(excel|xlsx|表格|word|docx|文档|ppt|幻灯|pdf|排期|日程|甘特|schedule|里程碑|安全审查|审查.{0,8}(skill|技能)|skill.{0,8}(安全|审查))/i;

export type SkillActivePolicy = {
  enabled: boolean;
  /** 'active' = 白名单 Active 组实验形态；'native' = 全量走 Native（只读对照观测）。 */
  mode: 'active' | 'native';
  /**
   * 裁决⑩（2026-11-10 海总）：'all' = 全域进两臂（所有过了 Stage1 的轮，不限
   *  候选 ID / 场景文本）——Laya 只是 3 选 1 且 parser 严格拒绝越界，媒体技能在
   *  候选池就被平台排除（F10 天然成立），可以全域灰度。'whitelist'（默认）维持
   *  裁决⑦ v2 行为：候选 ID ∩ 场景文本双条件放行。
   */
  scope: 'all' | 'whitelist';
  controlPercent: number;
  timeoutMs: number;
  killSwitch: boolean;
  internalOnly: boolean;
  whitelistVersion: string;
  skillIdAllowlist: readonly string[];
  /**
   * 低置信回退门（2026-11-10 灰度 Day1 裁定）：valid 判定（skill 或 none）的
   * confidence 低于该阈值时不采纳 Laya 结论，转回退取 Native Stage2 真实结果。
   * 依据：离线 63 题评测 6 错中 5 错 + 今晨真实判错（转Excel→none conf0.34）全部
   * 落在 conf<0.56 区间的"保守 none"模式；门控一次性消灭该模式，代价为低置信轮
   * 多付一次 Stage2。默认 0 = 不启用（与引入前行为逐字一致）；conf 缺失(null)不
   * 门控（宽松，避免误伤字段缺失的正常响应）。
   */
  minConfidence: number;
  /**
   * **margin 回退门**（2026-11-11 海总拍板，取代 minConfidence 作为主门控）。
   *
   * 为什么改用 margin： 是绝对概率，受候选数压制——3 选 1 时均匀
   * 随机就是 0.333，实测 17 例低置信度全部落在 0.058~0.324，没有一例 ≥ 0.35。
   * 而 margin（第一 − 第二）不受候选数影响，能区分两种低 confidence：
   *   - c150：node-connect 0.306 / node-inspect 0.277 → margin 0.029（**瞎选**）
   *   - c152：coding-agent 0.450 / node-inspect 0.174 → margin 0.276（**有判断力**）
   * 两者 confidence 都很低，但只有后者该被采纳。
   *
   * 实测（重跑 6 例有 margin）：confidence≥0.30 只采纳 2/6（漏掉 3 个正确的），
   * margin≥0.10 采纳 4/6（全部正确），且正确拦下 margin=0.029 的 c150。
   *
   * 默认 0.10；margin 缺失(null)不门控（宽松，避免误伤协议抖动）。
   */
  minMargin: number;
};

const parseBool = (raw: string | undefined, fallback: boolean): boolean => {
  if (raw === undefined || raw.trim() === '') return fallback;
  return raw.trim() === '1' || raw.trim().toLowerCase() === 'true';
};

export function readSkillActivePolicy(
  env: Record<string, string | undefined> = process.env,
): SkillActivePolicy {
  const percent = Number(env[ENV.controlPercent]);
  const timeout = Number(env[ENV.timeoutMs]);
  const allowlistRaw = env[ENV.skillIdAllowlist]?.trim();
  const scope = env[ENV.scope]?.trim() === 'all' ? 'all' : 'whitelist';
  return {
    enabled: parseBool(env[ENV.enabled], false),
    mode: env[ENV.mode]?.trim() === 'active' ? 'active' : 'native',
    scope,
    controlPercent: Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : 50,
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 900,
    killSwitch: parseBool(env[ENV.killSwitch], false),
    internalOnly: parseBool(env[ENV.internalOnly], true),
    // scope=all 起版本号跳 v3（与 v2 的历史轮次可区分）；显式 env 仍然最高优先。
    whitelistVersion: env[ENV.whitelistVersion]?.trim()
      || (scope === 'all' ? 'active-skill-v3-all' : SKILL_ACTIVE_WHITELIST_VERSION_DEFAULT),
    skillIdAllowlist: allowlistRaw
      ? allowlistRaw.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean)
      : DEFAULT_SKILL_ID_ALLOWLIST,
    minMargin: (() => {
      const raw = Number(env[ENV.minMargin]);
      // 未配置 → 默认 0.10（海总拍板）；显式 0 关闭门控。
      if (env[ENV.minMargin] === undefined || env[ENV.minMargin]?.trim() === '') return 0.1;
      return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.1;
    })(),
    minConfidence: (() => {
      const raw = Number(env[ENV.minConfidence]);
      return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : 0;
    })(),
  };
}

export type SkillActiveGate =
  | 'active'
  | 'native_control'
  | 'killed'
  | 'off'
  | 'mode_native'
  | 'not_whitelisted'
  /** F09：Plan Mode 轮不请求 Laya（未批准的落盘/执行风险）+ 保持原生策略。 */
  | 'plan_mode';

export type SkillActiveAssignment = {
  /** active → 允许走 Laya 终选；native_control → 走 Native Stage2 并记对照 trace。 */
  gate: SkillActiveGate;
  /** 会话级稳定分组哈希（0–99）：跨轮粘性，同一 session 恒定同臂。 */
  armBucket: number;
};

const matchesAllowlist = (candidateIds: readonly string[], allowlist: readonly string[]): boolean =>
  candidateIds.some((id) => {
    const lower = id.toLowerCase();
    return allowlist.some((entry) => lower === entry || lower.startsWith(`${entry}-`) || lower.startsWith(`${entry}.`));
  });

/** 稳定 0–99 桶哈希：同 sessionId 跨轮恒定（会话粘性）。 */
export function stableArmBucket(sessionId: string): number {
  const hex = createHash('sha256').update(`laya-active-arm:${sessionId}`).digest('hex');
  return parseInt(hex.slice(0, 8), 16) % 100;
}

export function resolveSkillActiveAssignment(
  policy: SkillActivePolicy,
  input: {
    sessionId: string;
    candidateIds: readonly string[];
    taskText: string;
    /** F09：Plan Mode 轮（未批准落盘/执行）——最优先否决，不调 Laya。 */
    planMode?: boolean;
  },
): SkillActiveAssignment {
  const armBucket = stableArmBucket(input.sessionId);
  if (!policy.enabled) return { gate: 'off', armBucket };
  if (policy.killSwitch) return { gate: 'killed', armBucket };
  if (input.planMode) return { gate: 'plan_mode', armBucket };
  if (policy.mode !== 'active') return { gate: 'mode_native', armBucket };
  // 裁决⑩：scope=all 全域进臂（跳过候选 ID ∩ 场景文本判定）；whitelist 维持 v2。
  const whitelisted = policy.scope === 'all'
    ? true
    : matchesAllowlist(input.candidateIds, policy.skillIdAllowlist) &&
      SCENE_PATTERN.test(input.taskText);
  if (!whitelisted) return { gate: 'not_whitelisted', armBucket };
  if (armBucket < policy.controlPercent) return { gate: 'native_control', armBucket };
  return { gate: 'active', armBucket };
}
