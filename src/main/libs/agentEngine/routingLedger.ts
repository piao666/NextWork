/**
 * Routing ledger: append-only JSONL records of complexity-classifier turns —
 * the structured "consultation sheet" shared across the direct channel
 * (main.ts DirectStart), the engine channel (openclawRuntimeAdapter runTurn),
 * and app restarts. Consumers: cold-window tuning (null-rate stats), Step 4
 * rule-layer inheritance (read the latest record of the session), and
 * post-mortems ("why did this session upgrade tiers").
 *
 * Storage: userData/routing-ledger/ledger-YYYYMMDD.jsonl, daily rollup, 5MB
 * per-file split, keep the latest 10 slices. Write failures are silent — the
 * ledger must never block the routing hot path (same rule as the classifier:
 * worst case is "no record", not "broken turn").
 *
 * Privacy: user prompts are stored verbatim, local-only (userData), never
 * synced — decision ③, 2026-09-13. See docs/复杂度路由/分类台账设计.md.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  getAutoFailoverCandidateChains,
  normalizeModelIdForFailover,
} from './coworkAutoFailover';
import type { DirectClassification } from './directCoworkClassify';
import type { IntentDimension } from './intentModelRouting';

export type RoutingLedgerNullReason =
  | 'timeout'
  | 'parse-failed'
  | '503-auth'
  | 'thinking-tail'
  | 'prewarm-miss';

/** B5：本版台账语义。B1 拆分档位下限、B3 严格 L3、B4 合并层之后写入的行带此值。 */
export const ROUTING_POLICY_VERSION = 'l1-l3-v3' as const;

export type RoutingLedgerUpgrade = {
  ts: string;
  from: string;
  to: string;
  /** 'engine-route'/'direct-route' = judged upgrade (complex/reasoning);
   * 'null-fallback' = conservative upgrade on a null (timeout) verdict over
   * a long-task-shaped prompt (0913 §九) — stats must keep these separate.
   * 'vision' = the turn carried image attachments and was moved onto an
   * image-capable model regardless of the text verdict (2026-09-22); the
   * tier field still records the judged tier, so stats reading `via` alone
   * must not fold these into the judged-upgrade bucket.
   * 'long-task-shape' = the local deterministic shape rule
   * (isLongTaskShaped) overrode a NON-null verdict that said simple/medium
   * (2026-09-28). Kept separate from 'null-fallback' on purpose: that one
   * means "the classifier failed", this one means "the classifier answered
   * and was overruled" — two different defects to fix.
   * 'l1-inherited' = 2026-11-05 B1 起：本轮没升档判定，strong 来自 L1 明确
   * 承接带入的 tierFloor（台账上一行的有效档位）—— 读台账时它与
   * 'engine-route' 的差别是「这轮模型自己没判」，与 'null-fallback' 的差别
   * 是「用户明说要继续上一个任务」。
   * 2026-11-11 统一命名：旧值 'l1-tier-floor'（海总 laya 链早期写入）与
   * 'l1-inherited' 语义相同，统计侧按前缀 l1- 归并，新行只写 'l1-inherited'。 */
  via: 'engine-route' | 'direct-route' | 'null-fallback' | 'vision' | 'long-task-shape' | 'l1-inherited';
};

export type RoutingLedgerEntry = {
  /** ISO timestamp of the classification call. */
  ts: string;
  sessionId: string;
  channel: 'direct' | 'engine';
  /** Engine lifecycle phase when the classify fired — the cold-window stats
   * key (first-message-in-cold-start is the §二#10 scenario). */
  enginePhase: string;
  input: {
    /** The classifier's actual input (last 2 user messages, assistant
     * stripped — manual §4.2). Verbatim per decision ③. */
    recentUserMessages: string[];
  };
  result: { category: string; complexity: string } | null;
  /** Phase 3 (2026-10-01): 本轮升档按哪个榜单维度排序选出目标模型。
   *  - 具体维度 = 分类成功且 category 命中映射表（这一轮「按任务类型选模型」生效）；
   *  - `'general'` = 分类成功但 category 没有对应维度（chitchat / 未知 category /
   *    short-anaphora-tier 的 'inherited:strong'）—— 参与了，但保持链序；
   *  - 缺省 = 维度未参与（分类器 null / 超时）。
   *  后两者必须能分开，否则「维度到底有没有在生效」在台账里查不出来。
   *  **可选**：读取侧无运行时校验（直接 `as RoutingLedgerEntry`），历史行不含
   *  此字段必须照常反序列化。 */
  dimension?: IntentDimension;
  /** Phase 2 只读期（2026-10-02）：分类器直选的技能 id（已在写入侧校验命中
   *  本轮下发的索引；越界/非字符串一律记 null）。
   *  **2026-11-04 修复③起引擎通道停写**（分类器摘除技能索引与 skillId 解析，
   *  依据《意图路由修复说明.md》§3.1 —— 一致率 81.6% < 90% 未转正，Phase 2
   *  观测终止）：新行不再出现此键，历史行照常反序列化，**字段类型只为历史
   *  数据保留，别照新功能去消费它**。
   *  原只读期语义（历史行）：**它不曾生效** —— 该轮真正启用的技能仍来自
   *  two-stage（`[SkillRoute][readonly]` 日志已同步删除）；缺省 = 该轮没下发
   *  索引（非 auto / 技能路由门未开 / direct 通道）。
   *  **引擎通道独有**：direct 通道没有技能路由、也不下发索引，故 main.ts 刻意
   *  不写此字段 —— 不是「两处写入点漂移」，别照 dimension 的同步要求去补。
   *  **可选**：读取侧无运行时校验（直接 `as RoutingLedgerEntry`），历史行不含
   *  此字段必须照常反序列化。 */
  skillId?: string | null;
  /** Phase 4 只读期（2026-10-03）：分类器直选的插件 id（已在写入侧校验命中本轮
   *  下发的索引；越界/非字符串/重复一律剔除，去重后最多 3 个）。
   *  **2026-10-04 起已生效**（10-03 → 10-04 为只读期）：非空时由 adapter 下发给
   *  引擎的 `pluginFilter`，真实收窄本轮插件工具面（只摘插件自有工具）；空数组
   *  不下发（裁决「只在点名轮次收窄」，理由见 openclawRuntimeAdapter
   *  chatSendParamsValue 处）。三个旧卡点的解法见同一处的 Phase 4 注释。
   *  缺省 = 本轮没下发索引（分类器门未开：非 auto / 手选模型 / 超时前）。
   *  **引擎通道独有**：direct 通道不下发插件索引，故 main.ts 刻意不写此字段 ——
   *  与 skillId 同口径，不是「两处写入点漂移」。
   *  **可选**：读取侧无运行时校验（直接 `as RoutingLedgerEntry`），历史行不含
   *  此字段必须照常反序列化。 */
  pluginIds?: string[];
  nullReason: RoutingLedgerNullReason | null;
  /** 2026-11-04 费用最小记账：本轮竞速实际发出的腿数（全灭补跑腿 +1 计入）。
   *  背景：竞速腿都计费、败腿 token 照付（客户端 abort 不退已生成部分），
   *  金额原本只能查服务商账单 —— 台账补这对字段后「每轮付几条腿的钱」可以
   *  直接按行求和观测（分析文档 §2.4 成本盲区）。
   *  缺省 = 本轮没走模型竞速（Step 4 规则层 0ms 命中 / 旧版本行）。
   *  **引擎通道先行**：direct 通道的 race 结果同样携带此数据，但写入侧
   *  本次未同步接线 —— 不是口径漂移，是刻意最小改动面（11-03 的 125 轮
   *  观测数据全部来自引擎通道）。
   *  **可选**：读取侧无运行时校验（直接 `as RoutingLedgerEntry`），历史行不含
   *  此字段必须照常反序列化。 */
  raceLegs?: number;
  /** 同上：单腿请求 body 的字节数（腿间只差 model 名，量一条即代表）。
   *  撤技能索引后无索引轮的典型值 ~3.6KB，带插件索引时相应增大。
   *  **可选**，语义与缺省条件同 raceLegs。 */
  raceBodyBytes?: number;
  /** Classifier model actually used. */
  model: string;
  tookMs: number;
  tier: 'strong' | 'default';
  pinned: boolean;
  /** Set when the Step 4 rule layer supplied the verdict (no model call
   * ran); stats exclude rule rows from latency quantiles.
   * 'short-anaphora-tier' = anaphora turn inheriting the latest row's
   * effective TIER (no non-null classification existed — 2026-09-16);
   * 'skill-forced' = retired 2026-09-17 (leader decision: skills/digital
   * employees are judged by the classifier via the session-environment
   * hint, no longer hard-forced to strong) — kept in the union so
   * historical rows keep deserializing.
   * 'single-fact-demote' = 2026-11-15 single-fact demotion rule (leader
   * addition): L2 said complex/reasoning but the prompt is a short
   * single-value query (weather/rate/time/...) — L1 did not hit, demotion
   * supplied the effective tier/complexity. */
  ruleId?: 'greeting' | 'short-anaphora' | 'short-anaphora-tier'
    | 'explicit-continuation' | 'explicit-continuation-tier' | 'skill-forced'
    | 'single-fact-demote';
  /** B3：L3 严格四规则的主因（l3-strict-four-v1）。可选，只追加不重定义旧字段；
   *  shadow 模式下即使档位由旧词表决定也会记新规则的命中，便于对照。 */
  l3RuleId?: 'heavy_ppt_deliverable' | 'multi_source_report' | 'multi_module_implementation' | 'critical_multi_step_operation';
  /** B3：本行使用的 L3 策略版本与模式；缺省 = B3 之前的旧行（宽词表语义）。 */
  l3PolicyVersion?: string;
  l3Mode?: 'strict' | 'shadow' | 'off';
  /** B5：台账观测分层。以下字段全部可选、只追加；缺省 = B5 之前的旧行（旧行的
   *  `via=engine-route` 含误标的继承轮，统计脚本需双字段过渡）。 */
  /** 路由策略版本：用于区分旧语义行与 B1–B4 之后的新语义行。 */
  routingPolicyVersion?: string;
  /** B4 合并层给出的请求档位：strong / default / undecided（分类失败且无继承）。
   *  与 `tier`（实际执行档位，方向闸 / 可用性之后）不同，二者的差即「申请了但没升成」。 */
  tierRequested?: 'strong' | 'default' | 'undecided';
  /** 请求档位的来源（decideTurnTier.source）：l2_decision / l1_inherited_tier /
   *  l3_high_confidence / l3_null_protection / null_inherited_tier / classifier_failed。 */
  tierDecisionSource?: string;
  /** L1 继承的档位下限（B1）；null/缺省 = 没有。 */
  l1TierFloor?: 'strong' | null;
  /** L2 状态：valid = 拿到合法判决；rule-hit = L1 规则层直接给出结论，没有调用模型；
   *  null-result = 分类器没判出来但原因未知（旧行 / 未走 race 的路径）；
   *  invalid-category / invalid-complexity = 模型回了 JSON 但枚举越界；
   *  timeout / transport-error / cancelled = 窗口耗尽 / HTTP 或网络错误 / 父级取消。
   *  插件字段损坏不在这里：L2 判决仍然有效，状态记 valid，插件问题看 `pluginIssue`。 */
  l2Status?:
    | 'valid'
    | 'null-result'
    | 'rule-hit'
    | 'invalid-category'
    | 'invalid-complexity'
    | 'timeout'
    | 'transport-error'
    | 'cancelled';
  /** F2：L2 判决有效但插件字段损坏时的三分类（missing / invalid-type / -id）。
   *  缺省 = 没有问题，或本轮没下发插件索引。 */
  pluginIssue?: 'missing' | 'invalid-type' | 'invalid-id';
  /** L3 证据码（只含枚举，不含用户原文），与 l3RuleId 配套。 */
  l3EvidenceCodes?: string[];
  /** 本轮是否真的换了模型（请求 strong ≠ 一定升成：方向闸 / 模型可用性可能拦下）。 */
  upgradeApplied?: boolean;
  /** 申请了 strong 但没升成的原因。B5 六枚（设计 §8.2：区别「未发生升级」和
   *  「发生错误」）：
   *  - manual-selection：用户手选模型，合并层整块跳过（无 tierRequested ——
   *    本值只为让统计脚本把手选轮归位，不伪装成合并层跑过）；
   *  - disabled-route：路由开关关闭（合并层没跑，同上只在 direct 侧可观测）；
   *  - direction-gate：申请 strong、有目标，但方向闸判「越升越差」拦下；
   *  - no-target：申请 strong 但解析不出升档目标（强链空）；
   *  - unavailable-model：申请 strong、有目标名，但目标不在实时目录（不可用）；
   *  - vision-override：申请 strong 被视觉路由抢占（目标是 vision 模型时不算
   *    被拦——只有申请文本强档而模型被 vision 块挪走的角才写，保留枚举）；
   *  - no-model-change：申请 strong 且当前已是目标模型，无需换（「升成但没换车」，
   *    不是错误）。
   *  null = 没申请 strong，或升档成功。 */
  upgradeBlockedReason?:
    | 'manual-selection'
    | 'disabled-route'
    | 'direction-gate'
    | 'no-target'
    | 'unavailable-model'
    | 'vision-override'
    | 'no-model-change'
    | null;
  /** F5/B4：本轮**实际执行模型**在档位链映射表里的档位。与 `tier`（旧字段，
   *  B5 之前是申请语义 / 之后写实际执行）和 `tierRequested`（合并层申请值）
   *  三者分开：申请了没升成的轮，tierRequested=strong 而这里=default。
   *  模型不在两张链内 → 'unknown'；不允许拿 upgradeApplied===true 推断
   *  （强链成员被手选时 upgradeApplied=false 但实际跑的就是 strong 档模型）。
   *
   *  `'medium'`（2026-11-11 medium 路由）：medium 轮改为在平台 group=2 主力池内
   *  按维度重排选模型，选出的模型**可能恰好在 strong 链上**（glm-5.1 就是）。
   *  按名字反查会把这轮误记成 strong（等于「申请 default 却升成 strong」），
   *  污染「申请了没升成」的统计。故 medium 路由生效时**显式**写 'medium'，
   *  不靠名字推断 —— 与设计 §8.2「禁止按名字猜测链籍」的取向一致。 */
  tierEffective?: 'strong' | 'medium' | 'default' | 'unknown';
  /** B5 补口（台账三字段方案缺陷 1B）：本轮**实际执行模型名**（应用侧解析口径）。
   *  tierEffective 是按链籍推导的档位——链表改版后旧行会被新代码重新解读；
   *  这个字段记原始模型名，事后才能重算 / 回答「当时到底跑在哪个模型上」。
   *  解析链：显式覆盖（手选/会话 override）→ 升档/视觉/failover 换到的模型 →
   *  agent 默认模型；全拿不到时写 null（诚实空值）。可选追加，旧行缺省照常反序列化。 */
  effectiveModel?: string | null;
  /** T6 补口：本轮 turn run id（engine 通道 = adapter 生成的 randomUUID；与
   *  native-trace/route-usage 的 `native_run_id`、skill-routing-trace 的 `run_id`
   *  同一值）。有了它，意图判档 × 技能路由 × Gateway 执行可以**精确 join**，
   *  不必再用 ts 邻近匹配。direct 通道没有 run id 概念，该字段缺省；
   *  可选追加，旧行缺省照常反序列化。 */
  run_id?: string;
  /** B5 补口（台账三字段方案缺陷 2）：L1 规则层命中的规则 id。与历史 `ruleId`
   *  字段并存、语义不漂移——历史 ruleId 曾被其它规则共用（'skill-forced'），
   *  统计脚本需要一格明确属于 L1 的字段。缺省 = 本轮 L1 未命中（或旧行）。 */
  l1RuleId?: 'greeting' | 'short-anaphora' | 'short-anaphora-tier' | 'skill-forced';
  /** B5 补口（台账三字段方案缺陷 3）：本轮继承的分类来自最近一轮（latest-turn，与
   *  tier 同行）还是更早的某轮（previous-valid-classification）。两者可能来自不同
   *  轮次（分类回看非空 vs tier 取最新行），这个标记让 46 轮重分布 / L1 造轮复盘
   *  能区分「继承最近一轮真实分类」与「跨话题误继承」。缺省/null = 未继承或旧行。 */
  l1HistorySource?: 'latest-turn' | 'previous-valid-classification';
  /** T3（旁路对比形态 A，裁决⑥）：legacy 链路的档位结论。compare/legacy 模式下
   *  这一侧是**生效方**；next 模式缺省 = 本轮没有跑 legacy 判定（或旧行）。 */
  legacyTier?: 'strong' | 'default';
  /** T3：新链路（decideTurnTier）的档位结论（compare 模式下的影子方）。next 模式
   *  下与 tierRequested 同值，为省字段不重复写——只在 compare/legacy 行上出现。 */
  nextTier?: 'strong' | 'default' | 'undecided';
  /** T3：新链路档位来源（decideTurnTier.source），分析分歧轮时定位走哪条臂。 */
  nextTierSource?: string;
  /** T3：compare 模式下两条链路结论是否不同（tier 直接对比）。缺省 = 非 compare 轮。 */
  chainDivergent?: boolean;
  /** T3：分歧方向。legacy-only-strong = 旧链路升、新链路不升；next-only-strong =
   *  新链路升、旧链路不升。两者同侧（含同 default）= null。 */
  chainDivergence?: 'legacy-only-strong' | 'next-only-strong' | null;
  /** Engine-channel rows from the 2026-09-13 null-retry era: the retry turn
   * granted after a first classify null. Kept for historical data only —
   * per-turn routing (0914 领导评审#4, no session pin) retired the
   * mechanism, new rows never set it. */
  nullRetry?: boolean;
  /** Session model-change history (latest first, capped at 5). */
  upgradeTrail?: RoutingLedgerUpgrade[];

  // ───────────────────────────────────────────────────────────────────────
  // L2-chain（L2 实现层对照 · 2026-11-10 拍板 P1–P5）：L1 → L2 → L3 主链路里
  // 的 L2 实现层对照（race vs laya）。前缀「L2-chain」独立承担轴标签——避免与
  // Stage2 灰度相关字段的「T7」撞号（见 layaTierChain.ts 顶部说明）。
  // 与上方 T3 的「legacyTier/nextTier」**并立但不混用**：那是判定语义轴
  // （裁决⑥），本组字段是 L2 实现层轴（裁决⑫ workload 之后的 Laya 实验）。
  // P5 之后 T3 字段（legacyTier/nextTier/chainDivergent）已停产，本组是
  // 台账上**唯一**保留的双轨对照字段。
  // 全部可选追加，缺省 = 本轮没接入 L2 链路 B（race arm / 旧行）。
  // ───────────────────────────────────────────────────────────────────────

  /** L2-chain：本轮 L2 用什么实现产 complexity。
   *  缺省 = race（旧行 / 链路 B 未启用）。 */
  l2Chain?: 'race' | 'laya';
  /** L2-chain：layaChain=laya 时 Laya 直接给出的 complexity（生效值）。
   *  与 `result.complexity` 同步；race arm / fallbackApplied 的轮里**不**写，
   *  避免把 fallback 腿的结果误认成 Laya 判定。 */
  layaComplexity?: 'simple' | 'medium' | 'complex' | null;
  /** L2-chain：Laya 主路径的端到端耗时（ms，含网络/网关）。
   *  与 modelLatencyMs 区分（这个记录从 fetch 发的到收的总耗时，含网络）。 */
  layaLatencyMs?: number | null;
  /** L2-chain：兜底腿被触发的一轮 → true。
   *  触发条件：Laya invalid / timeout / http_error / not_ready。
   *  race arm / Laya valid 的轮 → 缺省。 */
  layaFallbackApplied?: boolean;
  /** L2-chain：兜底腿给出的 complexity（fallbackApplied=true 时与
   *  result.complexity 同）。fallback 腿失败 → null。 */
  layaFallbackComplexity?: 'simple' | 'medium' | 'complex' | 'reasoning' | null;
  // ── 三层降级链（2026-11-27 海总裁决：laya 挂 → 双腿竞速 → default 补跑）──
  // 与上面三枚的分工：`layaFallbackApplied` / `layaFallbackComplexity` 只答
  // 「兜底有没有给出判决」，这四枚答「兜底怎么走的、走了多远、最终挂在什么」。
  /** 本次兜底走的阶段。laya valid → 缺省；`race` = 双腿竞速给出判决；
   *  `default_chain` = 竞速全灭后补跑 default 档链 head 给出判决。 */
  l2FallbackStage?: 'race' | 'default_chain' | null;
  /** 兜底实际发出腿数（laya 命中 0；竞速命中 2；补跑命中 3；预算不足 0）。 */
  l2FallbackLegCount?: number | null;
  /** 兜底腿自身的最终失败态。**与 `l2Status` 分离** —— `l2Status` 恒记 laya
   *  的原始失败态，否则「laya 不响应」与「laya 响应但兜底也挂」在复盘时无法区分。 */
  l2FallbackFailure?:
    | 'cancelled'
    | 'invalid-category'
    | 'invalid-complexity'
    | 'timeout'
    | 'transport-error'
    | 'no-verdict'
    | null;
  /** 兜底总墙钟（ms，含竞速 + default 补跑两段）。 */
  l2FallbackLatencyMs?: number | null;
  /** L2-chain 影子对照核心字段（COWORK_L2_SHADOW_RACE=1 且 layaChain=laya 时）：
   *  fire-and-forget 同步火 off 的 race 影子产出的 complexity。
   *  null = 影子没归来（C3 有界等待超时仍照写，见实施计划 §五）。 */
  shadowRaceComplexity?: 'simple' | 'medium' | 'complex' | 'reasoning' | null;
  /** L2-chain 影子 race 腿的端到端耗时（ms）。 */
  shadowRaceLatencyMs?: number | null;
  /** L2-chain 影子 race 腿数（race 的腿是可变的）。 */
  shadowRaceLegCount?: number | null;
  /** L2-chain 对照：laya 生效结论 vs race 影子结论在档位翻转上是否分歧。
   *  缺省 = 本轮没有可比对的影子（race arm / shadow 关闭 / 影子未归）。
   *  判定口径与现行 chainDivergent 一致：simple/medium 同臂 default，
   *  complex/reasoning 同臂 strong，跨臂才记 true。 */
  l2ChainDivergent?: boolean;
  /** L2-chain 分歧方向。laya-stronger = laya 升 strong 而 race shadow 不升；
   *  race-stronger = race 升 strong 而 laya 不升。同臂 = null。 */
  l2ChainDivergence?: 'laya-stronger' | 'race-stronger' | null;
};

/**
 * L2-chain 台账语义版本（v2.1 §五：不动 ROUTING_POLICY_VERSION）。
 * **单源在 `layaTierChain.ts`**，这里仅 re-export 给 main/adapter 用
 * （routingLedger 不持有定义，版本升级只改一处，杜绝双份漂移）。
 */
export { L2_CHAIN_POLICY_VERSION } from './layaTierChain';

const MAX_SLICE_BYTES = 5 * 1024 * 1024;
const KEEP_SLICES = 10;
const MAX_TRAIL = 5;

let ledgerDir: string | null = null;
let currentSlice: { file: string; handle: number } | null = null;

/** Cap an upgrade trail at MAX_TRAIL entries (latest first). */
export function capUpgradeTrail(trail: RoutingLedgerUpgrade[]): RoutingLedgerUpgrade[] {
  return trail.slice(0, MAX_TRAIL);
}

/**
 * B4/F5：实际执行模型的档位口径。强/default 两链之外的引用（海外 id、
 * 网关前缀形态、手选映射前的原始名）一律 'unknown' —— 设计 §8.2 明确禁止
 * 用 upgradeApplied 反推，也不允许按名字猜测链籍。
 *
 * `mediumRouteApplied`（2026-11-11）：medium 轮在平台 group=2 主力池内按维度
 * 重排选模型，选出的模型可能恰好在 strong 链上（glm-5.1 就是）。这类轮的执行
 * 档位是 medium 而不是 strong——按名字反查会误记成「申请 default 却升成 strong」。
 * 调用方必须显式传本轮的 medium 路由结果，函数不做名字推断。
 *
 * 2026-11-11 合并 feat/11-30-merge 改口径：链籍判定从**静态链**改为
 * `getAutoFailoverCandidateChains()`（服务端目录动态构链）。评分/队列动态化后
 * 强/default 两链的成员由 /modellist 的 group+score 现算，qwen3.q-plus 这类
 * 按旧静态表在 default、按动态 group 却进 strong 的模型，按静态链反查会把
 * 升档成功轮误记成「申请 strong 却 tierEffective=default」。目录缺场时
 * getAutoFailoverCandidateChains 恒等回退静态链，旧行为不变。
 */
export function resolveTierEffective(
  effectiveModel: string | null | undefined,
  mediumRouteApplied = false,
): 'strong' | 'medium' | 'default' | 'unknown' {
  if (mediumRouteApplied) return 'medium';
  if (!effectiveModel) return 'unknown';
  const chains = getAutoFailoverCandidateChains();
  const strong = chains.strong.map(normalizeModelIdForFailover);
  const def = chains.default.map(normalizeModelIdForFailover);
  const id = normalizeModelIdForFailover(effectiveModel);
  if (strong.includes(id)) return 'strong';
  if (def.includes(id)) return 'default';
  return 'unknown';
}

/**
 * Derive nullReason from the classification outcome. The classifier itself
 * stays a pure function (no ledger side effects); call sites reconstruct the
 * reason from the signals they already have: outcome timing vs the window,
 * and error markers in the (already-logged) diagnostics.
 */
export function classifyNullReason(
  classification: DirectClassification | null,
  tookMs: number,
  timeoutMs: number,
): RoutingLedgerNullReason | null {
  if (classification) return null;
  if (tookMs >= timeoutMs) return 'timeout';
  // Below the window but still null: the classifier's diagnostics saw bytes
  // arrive but no balanced JSON — the thinking-tail long-tail shape (§二#5).
  return 'thinking-tail';
}

/**
 * Initialize the ledger directory (userData/routing-ledger). Idempotent; safe
 * to call before app ready. Failure is remembered as a null dir — every
 * append then no-ops, routing never notices.
 */
export function initRoutingLedger(userDataPath: string): void {
  ledgerDir = path.join(userDataPath, 'routing-ledger');
}

/** Reset module state (tests). */
export function resetRoutingLedgerForTest(): void {
  closeRoutingLedger();
  ledgerDir = null;
}

/** Close the write side (app quit / tests). */
export function closeRoutingLedger(): void {
  if (currentSlice) {
    try { fs.closeSync(currentSlice.handle); } catch { /* already closed */ }
    currentSlice = null;
  }
}

function ensureDir(): string | null {
  if (!ledgerDir) return null;
  try {
    fs.mkdirSync(ledgerDir, { recursive: true });
    return ledgerDir;
  } catch {
    return null;
  }
}

function todaySliceFile(): string {
  const now = new Date();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `ledger-${now.getFullYear()}${mm}${dd}.jsonl`;
}

/** Keep only the newest KEEP_SLICES slices (incl. numbered splits). */
function pruneOldSlices(dir: string): void {
  try {
    const files = fs
      .readdirSync(dir)
      .filter(f => /^ledger-\d{8}(-\d+)?\.jsonl$/.test(f))
      .sort()
      .reverse();
    for (const file of files.slice(KEEP_SLICES)) {
      try { fs.unlinkSync(path.join(dir, file)); } catch { /* keep going */ }
    }
  } catch { /* listing failed — pruning is best-effort */ }
}

function sliceSizeBytes(dir: string, file: string): number {
  try {
    return fs.statSync(path.join(dir, file)).size;
  } catch {
    return 0;
  }
}

function openSlice(dir: string, file: string): number | null {
  try {
    return fs.openSync(path.join(dir, file), 'a');
  } catch {
    return null;
  }
}

/**
 * Append one ledger entry. Fire-and-forget: any write error is silently
 * dropped. Returns true if the line landed (interface symmetry with the
 * design doc §3 — callers ignore it).
 */
export function appendRoutingLedgerEntry(entry: RoutingLedgerEntry): boolean {
  const dir = ensureDir();
  if (!dir) return false;

  const baseFile = todaySliceFile();
  // Rotate when the date changes or the current slice exceeds 5MB: numbered
  // suffix keeps one logical day readable across splits.
  let file = baseFile;
  if (currentSlice && currentSlice.file !== file) {
    // Date rollover: close the old slice before picking today's.
    try { fs.closeSync(currentSlice.handle); } catch { /* ignore */ }
    currentSlice = null;
  }
  if (sliceSizeBytes(dir, file) >= MAX_SLICE_BYTES) {
    let seq = 1;
    while (sliceSizeBytes(dir, `ledger-${baseFileStem(file)}-${seq}.jsonl`) >= MAX_SLICE_BYTES) {
      seq += 1;
    }
    file = `ledger-${baseFileStem(file)}-${seq}.jsonl`;
  }

  if (!currentSlice || currentSlice.file !== file) {
    const opened = openSlice(dir, file);
    if (opened === null) return false;
    if (currentSlice) {
      try { fs.closeSync(currentSlice.handle); } catch { /* ignore */ }
    }
    currentSlice = { file, handle: opened };
    pruneOldSlices(dir);
  }

  try {
    const line = `${JSON.stringify(entry)}\n`;
    fs.writeSync(currentSlice.handle, line);
    return true;
  } catch (error) {
    // 2026-11-13 追查「整天台账无声消失」：write 失败在契约上仍不抛（routing
    // 不受打扰），但必须打一行 warn 让 main log 看得见——fire-and-forget 的
    // 盲区代价是整个观测层失明（13 号 dev/install 双 0 字节台账追查的教训）。
    // 序列化失败（循环引用等）与 fd 错误在此汇成一物，均取 message。
    try {
      console.warn(
        '[RoutingLedger] append failed (silent by contract, diagnosing):',
        error instanceof Error ? error.message : String(error),
        '| entry.channel:', (entry as { channel?: unknown }).channel,
      );
    } catch { /* diagnostics must never throw */ }
    return false;
  }
}

function baseFileStem(file: string): string {
  return file.replace(/^ledger-/, '').replace(/\.jsonl$/, '');
}

/**
 * Read the most recent entries for a session (Step 4 rule-layer inheritance
 * and post-mortems). Scans slices newest-first, at most `limit` entries back.
 * Read failures return an empty array — callers treat "no record" as "no
 * inheritance", never an error.
 */
export function readRecentRoutingLedgerBySession(
  sessionId: string,
  limit = 1,
): RoutingLedgerEntry[] {
  const dir = ensureDir();
  if (!dir) return [];
  let files: string[] = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter(f => /^ledger-\d{8}(-\d+)?\.jsonl$/.test(f))
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const out: RoutingLedgerEntry[] = [];
  for (const file of files) {
    if (out.length >= limit) break;
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch {
      continue;
    }
    // Lines are appended chronologically — scan backwards for recency.
    const lines = text.split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && out.length < limit; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]) as RoutingLedgerEntry;
        if (entry.sessionId === sessionId) out.push(entry);
      } catch {
        // torn/unknown line — skip
      }
    }
  }
  return out;
}

/**
 * The session's latest verdict for Step 4 anaphora inheritance (2026-09-16):
 * `classification` walks back for the latest NON-NULL result — a null verdict
 * is an absence, not a verdict; a timeout on the last turn must not erase the
 * class the session was already known to have. `tier` is the LATEST row's
 * effective tier, null-fallback upgrades included: 0916 live incident — a
 * long task upgraded via nullFallback→strong, then the「继续」turn found no
 * non-null classification to inherit and fell back to flash, rerunning the
 * long task on the baseline. Tier inheritance closes that hole: continue
 * turns keep the tier the task already ran. No record → classification null
 * / tier null (caller falls to the model).
 */
export function readLastRoutingVerdictBySession(
  sessionId: string,
): {
  classification: { category: string; complexity: string } | null;
  tier: 'strong' | 'default' | null;
  /** B1：最新一行的时间戳（ISO），与 `tier` 同一行，供调用方判断承接是否过旧。 */
  latestTs: string | null;
  /** B1：最新一行的「当前请求」原文，供调用方判断前一轮是否轻交互。 */
  latestPrompt: string | null;
  /** B5 补口（台账三字段方案缺陷 3）：非空分类来自哪一行——'latest-turn' =
   *  最新一行的 result（分类与 tier 同轮）；'previous-valid-classification' =
   *  更早的行（跨轮错配面：分类与 tier 可能来自不同轮次）；null = 没有可继承的分类。 */
  classificationSource: 'latest-turn' | 'previous-valid-classification' | null;
} {
  const entries = readRecentRoutingLedgerBySession(sessionId, 5);
  let classification: { category: string; complexity: string } | null = null;
  let classificationSource: 'latest-turn' | 'previous-valid-classification' | null = null;
  for (const entry of entries) {
    if (entry.result) {
      classification = entry.result;
      classificationSource = entry === entries[0] ? 'latest-turn' : 'previous-valid-classification';
      break;
    }
  }
  const latest = entries[0];
  const prompts = latest?.input?.recentUserMessages;
  return {
    classification,
    tier: latest?.tier ?? null,
    latestTs: latest?.ts ?? null,
    latestPrompt: Array.isArray(prompts) && prompts.length ? prompts[prompts.length - 1] : null,
    classificationSource,
  };
}
