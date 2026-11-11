/**
 * Skill 路由 trace（三件套之三）：append-only JSONL（形态仿 b2TraceSink），
 * 位置 getNativeTraceDir()/skill-routing-trace.jsonl。为 T6「run_id 串接意图×技能
 * 路由」联合观测预留字段（旁路对比与Laya灰度_整合设计 §4.1）。
 * 本地文件，不外发；session_id 不落原文（由调用方决定是否带 hash，默认不带）。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { LayaActiveDecisionStatus } from './layaActiveRouter';
import { getNativeTraceDir } from './layaNativeTrace';

const FILE_NAME = 'skill-routing-trace.jsonl';

export type SkillRoutingTrace = {
  run_id: string;
  ts: string;
  whitelist_version: string;
  /** active（Laya 终选臂）| native_control（对照组） */
  arm: 'active' | 'native_control';
  arm_bucket: number;
  candidates: string[];
  laya: {
    called: boolean;
    status: LayaActiveDecisionStatus | null;
    selected: string | null;
    confidence: number | null;
    none_probability: number | null;
    /**
     * 路线 A（2026-11-11）：**第一 − 第二**的概率差。
     *
     * 为什么记它：`confidence` 是绝对概率，3 选 1 时均匀随机就是 0.333，模型再准
     * 也上不去（实测 17 例低置信度全部落在 0.058~0.324）。而「领先第二名多少」
     * 不受候选数影响——docx 0.32/pdf 0.30（margin 0.02，瞎选）与
     * docx 0.32/pdf 0.05（margin 0.27，明显领先）能区分开。
     *
     * **只观测，不参与放行决策**（当前门控仍看 confidence < minConfidence）。
     * 取值：null = 协议未给 probabilities / 候选不足 2 个 / 解析失败。
     */
    margin: number | null;
    /** 原始概率分布（含 none 项）。null = 协议未给。 */
    probabilities: Record<string, number> | null;
    ms: number | null;
    /** 非 null = 该轮回退到了 Native Stage2 的原因（含低置信门控 'low_confidence'）。 */
    /** 非 null = 该轮回退到了 Native Stage2 的原因：
     *  - 'low_margin'（2026-11-11 主场）：margin 低于门限（模型几乎平手）；
     *  - 'low_confidence'（兼容旧门控）；
     *  - 其余为 Laya 决策状态（invalid/timeout/http_error 等）。 */
    fallback_reason: LayaActiveDecisionStatus | 'low_margin' | 'low_confidence' | null;
  };
  native_stage2: {
    called: boolean;
    reason: string | null;
    selected: string | null;
    ms: number | null;
  };
  /** 最终下发给 Gateway 的 skillFilter：[id] / []（显式 none）/ null（未进 Stage2 域）。 */
  final_filter: string[] | null;
  /** F13：Laya 不可用且 Native 回退自身也失败（双重失败，显式记账不伪称成功）。 */
  double_failure: boolean;
};

export function getSkillRoutingTraceFile(): string | null {
  const dir = getNativeTraceDir();
  return dir ? join(dir, FILE_NAME) : null;
}

/** fire-and-forget：trace 写失败只告警，绝不影响路由主路径。 */
export function appendSkillRoutingTraceLine(trace: SkillRoutingTrace): void {
  const file = getSkillRoutingTraceFile();
  if (!file) return;
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(trace)}\n`, 'utf8');
  } catch (error) {
    console.warn('[LayaActive] failed to append skill routing trace.', error);
  }
}
