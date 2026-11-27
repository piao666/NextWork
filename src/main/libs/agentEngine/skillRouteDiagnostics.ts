/**
 * Skill 路由诊断的纯类型与纯函数（只读观测契约）。
 *
 * 定位：只给 `turnSkillRouter` 与 Adapter 的测试开关用，**不参与任何路由决策**。
 * 这里只允许放"不改变行为"的东西：
 *   - 状态枚举（判别式用 `as const` 对象，符合仓库字符串常量要求）
 *   - `deriveNativeFilter`：把 `turnSkillIds` 的三态原样投影成 trace 字段
 *   - `hashSkillIndex`：给本轮下发的可路由索引算稳定指纹
 * 任何"顺手改一下返回值"的改动都不属于本文件。
 */
import { createHash } from 'node:crypto';

import type { TurnSkillIndexEntry } from '../../../shared/skillRouting';

export const SkillRouteStage = {
  /** 第一阶段：全量可路由索引 → 至多 3 个候选。 */
  Shortlist: 'shortlist',
  /** 第二阶段：候选内终选 1 个或 none。 */
  Final: 'route',
} as const;
export type SkillRouteStage = typeof SkillRouteStage[keyof typeof SkillRouteStage];

/**
 * 单段结果状态。互斥语义：
 *   - `no_match`：模型看过输入后**合法**给出空（`[]` / `null`）
 *   - `invalid_json`：HTTP 成功但拿不到约定形状的 JSON
 *   - `invalid_choice`：形状对，但 ID 不在白名单内（被丢弃/判空）
 *   - `request_error` / `timeout`：请求侧失败
 *   - `gate_skipped` / `empty_pool`：根本没发请求
 */
export const SkillRouteStatus = {
  Ok: 'ok',
  NoMatch: 'no_match',
  InvalidChoice: 'invalid_choice',
  InvalidJson: 'invalid_json',
  RequestError: 'request_error',
  Timeout: 'timeout',
  GateSkipped: 'gate_skipped',
  EmptyPool: 'empty_pool',
  NotObserved: 'not_observed',
} as const;
export type SkillRouteStatus = typeof SkillRouteStatus[keyof typeof SkillRouteStatus];

export type SkillRouteAttempt = {
  stage: SkillRouteStage;
  status: SkillRouteStatus;
  httpStatus: number | null;
  /** `timeout` / `http_<code>` / `no_json` / `shape` / `gate:<reason>` / `pool_empty`。 */
  errorClass: string | null;
  candidateIds?: string[];
  selectedId?: string | null;
  latencyMs: number;
  model: string;
};

/** `skillFilter` 三态。任何一处把 `undefined` 折成 `[]` 都会让这里失真。 */
export const NativeFilterKind = {
  Omitted: 'omitted',
  Empty: 'empty',
  Ids: 'ids',
} as const;
export type NativeFilterKind = typeof NativeFilterKind[keyof typeof NativeFilterKind];

export type NativeFilter = { kind: NativeFilterKind; ids: string[] };

/**
 * 三态投影：**只读**，不做 `?? []`。
 *
 * `undefined` = 本轮不下发字段（不给 skillFilter），`[]` = 显式"本轮不要技能"，
 * 非空 = 指定。三者在下游 Gateway 的语义完全不同，不能在观测层压平。
 */
export function deriveNativeFilter(turnSkillIds: readonly string[] | undefined): NativeFilter {
  if (turnSkillIds === undefined) return { kind: NativeFilterKind.Omitted, ids: [] };
  if (turnSkillIds.length === 0) return { kind: NativeFilterKind.Empty, ids: [] };
  return { kind: NativeFilterKind.Ids, ids: [...turnSkillIds] };
}

/**
 * 本轮下发的可路由索引指纹。
 *
 * 归一方式与 `shortlistTurnSkills` 实际发给模型的数组保持一致（空白折叠 + 320 截断），
 * 这样 trace 里的 hash 能直接对照"模型到底看到了什么"，而不是拿原始目录哈希冒充。
 */
export function hashSkillIndex(index: readonly TurnSkillIndexEntry[]): string {
  const normalized = index.map(entry => ({
    id: entry.id,
    name: entry.name.replace(/\s+/g, ' ').trim(),
    description: entry.description.replace(/\s+/g, ' ').trim().slice(0, 320),
  }));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

/** 短哈希（trace 里只放不可逆摘要，不放原文）。 */
export function sha256Short(value: string, length = 16): string {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}
