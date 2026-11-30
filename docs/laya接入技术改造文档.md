# laya 接入 L2 与 Skill 路由 · 技术改造文档

- **主干基线**：`feat/11-30-merge-2026-11-30` @ `8662a378`（skill 接入尚未实现）
- **工作分支**：`dmf--laya_test` @ `d49b663a`（skill 接入 + L1-L3 改造已完成并冻结）
- **当前**：`model_router` @ `529be00b`（2026-11-15：判档腿修复 + TTFT 直连实测刷新 + 单事实降档——见 §0.2 第七/八阶段）

> 两条基线的关系：`feat/11-30` 是主干，`dmf--laya_test` 是在其之上开发 skill 灰度 + L1-L3 改造的工作分支；`model_router` 从 `d49b663a` 继续做 L2 链改造。**2026-11-12 起 `feat/11-30` 主干（`c9f4c6c3`）已完整合入 `model_router`**（合并提交 `e36c7c8d`），两线合一。

## 总结

本次改造把 laya 推理（xjyh-jev-1.1）接入 NextWork 的两条核心链路——**意图识别（L2 判档）**
与 **Skill 路由（Stage2 终选）**，并围绕接入点重建了兜底、门控与观测体系。改造后的整体
链路与逻辑如下：

```
用户输入
  ↓
L1 本地规则层（greeting / short-anaphora / tier-floor，确定性 0ms）
  ↓
L2 判档：laya 推理（主路径，一次调用同时产出 complexity 与 category）
  ↓ 超时 / HTTP 错误 / 解析非法 → 三层兜底链
  兜底层 1：双腿竞速（ic-model ‖ ic-model-bk 并发，胜者出、败腿即停）
  ↓ 两腿全灭
  兜底层 2：default 档链补跑（按已试模型排除后取链上 head，固定 1 条）
  ↓ 三层全挂 → 读上一轮台账继承档位 / 退 undecided
  ↓
产出 {complexity 三档, category 十类}
  ↓
L3 strict 四规则（只做强档下限保护，不改写 L2 判决）
  ↓
decideTurnTier 档位合并 → strong / medium / default
  ↓
单事实降档（只降不升，L1/L3 命中时让位）
  ↓
category → dimension → 池内维度重排 → 取该维度 head 模型
  ↓（延迟闸：TTFT > 3000ms 的模型不得占 head）
Skill Stage2 终选：laya 推理（Stage1 短表 → 3 选 1）
  ↓ 低 margin / 超时 / HTTP 错误 / 解析非法 → 回退 Native
skillFilter（最终技能列表，可为空）
  ↓
Gateway dispatch（最终执行模型 + 工具面）
```

### 涉及方面

| 方面                   | 改动要点                                                                                                                                |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **意图识别（L1-L3）**      | L2 为 laya 单主判 + **三层兜底链**（双腿竞速 → default 链补跑 → null 兜底）；L3 为 strict 四规则（只做下限保护）；category 为十类严格输出（缺失/越界即 invalid）                                    |
| **模型路由**             | 服务端九字段动态评分替代本地写死表；category → dimension → 池内按该维度实测分重排 → 取 head；三档池分层（simple 极速池 / medium 主力∪极速 / strong 顶级∪主力）；延迟闸拦截慢模型占 head        |
| **判档输入净化**           | 「任务：」前缀去重（消除双重前缀）；历史段按指代/延续信号词门控附带（避免历史污染判类）；温度字段被 TypeSafe 白名单网关拒收的边界结论                                                            |
| **单事实降档**            | 判档模型把「查一个值」类短问误判 complex 的客户端确定性止血——四条件全交集时强制降 simple，只降不升，policy 版本 `single-fact-demote-v1` 作为后端整改后的回调钩子                           |
| **Skill 路由（Stage2）** | laya 接在 Stage1 短表之后承担「3 选 1 终选」；margin 门（第一−第二 ≥ 0.10）为主门控；低 margin / 超时 / HTTP 错误 / 解析非法四型兜底回退 Native；double_failure 为唯一红线         |
| **兜底体系**             | 两条链路各自独立兜底，共同铁律：只保证不断链、绝不伪造结论（失败即取下一层真实判定，三层全挂才继承/未决）。L2 三层共享一段 fallback 预算（默认 3.5s），任一阶段余量不足即停手——宁可空判决也不拖慢 turn；主路径成功即返回，兜底链不参与常规轮次 |
| **可观测性**             | 台账字段（`l2Chain` / `layaComplexity` / `l2Fallback*` 四枚兜底字段 / `tierEffective` / `effectiveModel` / `run_id` 等）+ 三类 trace（L2 影子竞速、Skill 路由、native-trace）+ 诊断 warn 植入主日志 |
| **环境固化**             | test 包 bootstrap 在 `whenReady` 第一拍注入全套 env 与烘焙 key——双击即用、零启动器、零外部密钥                                                                 |

---

## 零、改动总览

### 0.1 laya 相关文件（相对 `feat/11-30@8662a378`）

**40 个文件，+9800 / -1506 行**。纯 laya 新增/改造集中在下列 27 个文件：

| 阶段            | 文件                                           | 改动                                    |
| ------------- | -------------------------------------------- | ------------------------------------- |
| **Skill 接入**  | `layaActiveRouter.ts` / `.test.ts`           | **+332 / +468**（新增）                   |
|               | `skillActivePolicy.ts` / `.test.ts`          | **+167 / +216**（新增）                   |
|               | `skillRoutingTrace.ts` / `.test.ts`          | **+60 / +55**（新增）                     |
|               | `skillRouteDiagnostics.ts` / `.test.ts`      | **+96 / +55**（新增）                     |
|               | `turnSkillRouter.ts`                         | **+556 / -137**（改造）                   |
|               | `turnSkillRouter.test.ts` / `.trace.test.ts` | +567 / +293                           |
| **Shadow 预留** | `layaShadow/`（6 文件 + 3 测试）                   | **+765**（新增）                          |
|               | `layaNativeTrace.ts` / `.test.ts`            | +74 / +77（新增）                         |
| **Trace 观测**  | `routeUsageTracker.ts`                       | **+99**（新增）                           |
|               | `b2TraceSink.ts`                             | **+90**（新增，解决 stdout 交错截断）            |
| **L2 链**      | `layaTierChain.ts` / `.test.ts`              | **+625 / +447**（新增）                   |
|               | `coworkAutoFailover.ts` / `.test.ts`         | +120 / +141（medium 路由 + offline 判词兜底） |
|               | `routingLedger.ts` / `.test.ts`              | +230 / +368（台账字段 + 动态链口径）             |
|               | `intentModelRouting.ts` / `.test.ts`         | **评分动态化**（本地写死表已删，见 §2.2）             |
|               | `directCoworkClassifyPrompt.ts`              | +13 / -5（提示词）                         |
|               | `main.ts` / `openclawRuntimeAdapter.ts`      | 接线（部分）                                |
| **工具**        | `scripts/perf/cr-l2-chain-divergence.cjs` 等  | +396 / +27                            |
|               | `.work/l2-chain/`（启动脚本 + README）             | +169（**已入版本库并同步远端**）                  |

**2026-11-13/15 增量**（第六~八阶段，未计入上表行数）：`directCoworkTierDecision.ts` / `.test.ts`（**单事实降档规则 +47 用例**，见 §3.6）、`layaTierChain.ts` / `.test.ts`（判档输入净化 + 指代门控 + 双诊断，36 用例）、`intentModelRouting.ts` / `.test.ts`（TTFT 刷新 + `MODEL_TTFT_MS` 导出，32 用例）、`openclawRuntimeAdapter.ts` + `main.ts`（三通道降档接线 + bootstrap）、`routingLedger.ts`（ruleId 联合扩 + 诊断 warn）、`main.ts` `applyTestLayaDefaults()`（test-profile bootstrap，+77 行）、`tests/laya-tier-outerprobe.test.ts`（env 门控外测探针，默认 skip）。



## 一、Skill 阶段（Stage2）laya 接入

> **相对 `feat/11-30` 是全新功能**：11 个文件，+2728 / -137 行。

### 1.1 六个新增模块

| 模块                         | 行数      | 职责                                                                                                                             |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `layaActiveRouter.ts`      | **332** | Laya 终选路由器：`buildLayaActivePayload()` 组装 systemone 请求；`callLayaActiveDecision()` 发起调用；`selectActiveSkillAfterShortlist()` 协调两臂 |
| `skillActivePolicy.ts`     | **167** | 灰度策略层（历史机制，现全量 laya）：**确定性资格判定**（gate）——命中「场景规则 + 候选 skill id 白名单」两者同时成立才允许 Active；会话级稳定 50/50 分组；kill switch 一票否决             |
| `skillRoutingTrace.ts`     | **60**  | trace 落盘（append-only JSONL），为 T6「run_id 串接意图×技能路由」预留字段                                                                         |
| `skillRouteDiagnostics.ts` | **96**  | 纯类型 + 纯函数（**不参与任何路由决策**）                                                                                                       |
| `layaNativeTrace.ts`       | **74**  | native-trace 基础设施（`LAYA_NATIVE_TRACE_ENABLED` / `_BATCH`）                                                                      |
| `layaShadow/`（6 文件）        | **765** | **旧链路 shadow 预留机制**：`shadowObserver.ts`（单一入口、有界队列、fire-and-forget、`setImmediate` 处理，**永不阻塞、永不 throw、永不回写路由状态**）                |

### 1.2 `turnSkillRouter.ts` 的 556 行改造

| 改造点                 | 内容                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **F1 阶段 Schema 校验** | 新增 `StageVerdict` / `StageValidator` + `validateShortlistReply()` / `validateRouteReply()`。**「能解析出 JSON 对象」≠「是本阶段约定的应答」**——`{"foo":1}`、`{"skillId":{}}` 都能解析但不是合法判决。校验放进**换腿循环内部**，这类应答才有机会换备腿重问 |
| **有效 none 必须判 ok**  | `candidateIds:[]` / `skillId:null` 是**合法判决**，不得重试                                                                                                                                                |
| **腿预算共享**           | `resolveSkillRouteLegs()` + `MIN_LEG_BUDGET_MS = 300`：腿之间**共享同一个截止时间**（单段预算 2000ms），只在「主腿快速失败」时才真的换腿                                                                                             |
| **兜底腿复用**           | 生产环境不传 `fallbackModels` 时取 `resolveClassifyFallbackModels()`——与档位分类器**共用同一对 NewAPI 映射键**（`ic-model` / `ic-model-bk`）                                                                             |
| **Stage2 空终选兜底**    | `selectStage2EmptyFallbackCandidate()` + `TurnSkillRouteFallback.Stage2Empty`：**默认关**（`NEXTWORK_STAGE2_EMPTY_FALLBACK=1` 才开）                                                                     |
| **双导出并存**           | `routeTurnSkill()` 保持 `string \| null`；`routeTurnSkillDecision()` 额外带兜底来源                                                                                                                        |

### 1.3 接入位与架构

```
用户请求
   ↓
Stage1 短表召回（≤3 候选，SHORTLIST_PROMPT）
   ↓
Stage2 终选 → Laya 推理（xjyh-jev-1.1，全员走 laya 臂）
   ↓ 低 margin / 超时 / HTTP 错误 / 解析非法 → 回退 Native 真实结果
skillFilter（最终技能列表，可为空）
```

> 历史形态（灰度实验期）：Stage2 曾为 50/50 双臂——active 臂走 Laya、control 臂走 Native Stage2（ROUTER_PROMPT），按会话粘性抽签分臂。2026-11-15 起 test 包已全量收编为单臂 laya（`CONTROL_PERCENT=0`），control 臂仅作为回退兜底存在。

### 1.4 链路机制

- **margin 门（2026-11-11 主门控，现役）**：`margin = P(第一) − P(第二)`（排除 none；单候选时用 none 作对手），`margin < 0.10` 时不采纳、回退 Native。
- **回退纪律**：回退轮**必须采用 Native 的真实结果**（含其真实 null）。
- **四型兜底**：低 margin / 超时 / HTTP 错误 / 解析非法，**均回退 Native**。
- **stop 开关**：`NEXTWORK_LAYA_ACTIVE_KILL_SWITCH` 一票否决。
- ~~会话粘性抽签~~（历史灰度机制，全量后退役）：`sha256(sessionId)` → `bucket ≥ 50` = active 臂——全量形态下所有会话恒走 laya。

### 1.5 可观测性（trace 字段）

```json
{
  "run_id": "...", "sessionId": "...", "arm": "active|native_control", "arm_bucket": 54,
  "candidates": ["docx","pdf"],
  "laya": { "called": true, "status": "valid_skill|valid_none|invalid|timeout|http_error",
            "selected": "docx|null", "confidence": 0.175, "none_probability": 0.376,
            "margin": 0.276, "probabilities": { "docx": 0.450, "pdf": 0.174, "none": 0.376 },
            "ms": 340, "fallback_reason": "low_margin|null" },
  "native_stage2": { "called": true, "reason": "control_arm|low_margin|native_failed",
                     "selected": "docx|null", "ms": 617 },
  "final_filter": ["docx"],
  "double_failure": false
}
```

---

## 二、意图识别（L1-L3）源码改动

### 2.1 提示词改动：`CLASSIFY_PROMPT_V3`

**文件**：`src/main/libs/agentEngine/directCoworkClassifyPrompt.ts`
**位置**：【三、复杂度 complexity】+【四、关键判定纪律】第 5 条
**性质**：对齐 L2-chain criteria v3.3 语义（**两链同源**，裁决⑬）

| 档位          | 改动后（新增/重写部分）                                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **simple**  | **+「仅询问『如何做』的计划咨询、只讨论不执行的对话（不产出成果物），归本档」**                                                                                                                                          |
| **medium**  | **+「单张示意图或流程图的图形生成（如 SVG）」**                                                                                                                                                        |
| **complex** | **+「真实工具操作类的 complex 不以步骤数量为必要条件——但仅查询单一事实、读取单个值的不算」**                                                                                                                              |
| **纪律 5**    | **完全重写为「complex 五判据条列化 + 反例区」**：①正式文书与成型数据表（即使单文件）；②可运行代码交付（判据是生成文件并实际运行验证）；③真实工具操作（不以步骤数量为前提）；④成体系大型结构化交付；⑤跨多系统多文件综合。**反例**：仅制作示意图/图形排版、轻量转写与版式转换、自拟虚构内容的演示性轻交付——**均为 medium 及以下** |

**为什么要改**（代码注释原文）：151 轮 strict 模拟显示旧 #5 把 **43 条真实产出任务（writing×32、code-gen×11，medium）压出强档保护**。

### 2.2 模型评分：`intentModelRouting.ts`

```
/api/platform/modellist（9 个评分字段：score + scoreAg…scoreMa）
   ↓  四条映射腿透传（2026-11-12 修复 b4d0eb2c 后才真正全通）
   ↓  ① mapPlatformModelRowsToMetadata（启动预热）
   ↓  ② toServerModel（renderer getModels）
   ↓  ③ fetchTextServerModelMetadata（会话 patch 路径）
   ↓  ④ getAllServerModelMetadata（provider 唯一数据源 ← 根因修复点）
serverModelMetadataCache（内存目录）
   ↓  main.ts 启动时 setModelRoutingCatalogProvider(() => getAllServerModelMetadata())
intentModelRouting.resolveModelDimensionScore（两级回落：服务端维度分(实测) → 综合分）
   →  resolveDimensionOrderedChain 维度重排（evidence 分层：实测 > 综合 > 无数据）
   →  coworkAutoFailover.getAutoFailoverCandidateChains（动态构链：group 2/3 强档，score 降序）
```

**保留下来的本地表**：`MODEL_TTFT_MS`（首 token 延迟，服务端无此维度）。

**2026-11-15 直连实测刷新**（`f7599ed8`）：`qwen3.7-max` **8990→1200**、`qwen3.6-plus` **4460→698**。旧值来自 0911 token proxy（`max_tokens=256` 代理探针），与直连实测差近一个数量级——**代理口径整体废止**（`bcf0096e` 同步退役链注释里的旧引用）。刷新后两模型双双通过 3000ms 延迟闸，instruction / multilingual 两个维度的 head 由 qwen 系接管（medium → qwen3.6-plus；strong → qwen3.7-max）。表已 **export**（诊断可引用 + 测试注入被闸样板）；表内暂无超闸模型，「闸住排到队尾」的排序断言由测试内注入临时样板（ttft 9999）承保。

**两个已修复的坑**（测试时会遇到，务必知道）：

1. **「无数据」≠ 数据没下发**：曾出现「目录明明有分、运行时查不到」——是 `getAllServerModelMetadata` 等映射腿漏透传 9 个字段（`b4d0eb2c` 修复）。判断是否正常：`headScore=XXX(实测)` 或 `(综合)` 为正常；`无数据` = 有问题。
2. **服务端没配维度分的模型**（如 month 内部分批次），排序会退化到综合分层——这是**按设计的回落**，不是 bug。

### 2.3 L3 四规则（`directCoworkL3Rules.ts`）

旧实现 `isLongTaskShaped` 是**宽词表**（长度 ≥ 12 / 动词+名词共现），只要命中就推翻 L2 判决——**台账 41% 的强档轮由此产生**。

新实现 `l3-strict-four-v1` **四规则**（确定性纯函数、0ms、只做**强档下限保护**）：

| 规则 id                           | 语义                           |
| ------------------------------- | ---------------------------- |
| `heavy_ppt_deliverable`         | 重 PPT 交付（动作 + 对象 + 范围，带局部否决） |
| `multi_source_report`           | 多源报告（只认明确数量词 + 材料名）          |
| `multi_module_implementation`   | 多模块实现                        |
| `critical_multi_step_operation` | 关键多步操作                       |

**契约**：正向证据组合（动作+对象+范围）；**局部否决**；**高 precision、允许 recall 损失**。

---

## 三、laya 接入 L2 的位置与源码

### 3.1 新增模块 `layaTierChain.ts`（880 行，46 个导出）

| 导出                                                                         | 作用                                     |
| -------------------------------------------------------------------------- | -------------------------------------- |
| `L2_CHAIN_MODES = ['race','laya']`                                         | L2 实验轴枚举                               |
| `resolveL2ChainMode(env)`                                                  | 解析链路模式；**env 不全自动回 race**              |
| `isL2ShadowRaceEnabled(env)`                                               | 影子 race 开关（默认开）                        |
| `readL2LayaCallConfig` / `readL2LayaTimeoutMs`                              | 配置读取（endpoint/model/apiKey 全必填）        |
| `readL2FallbackBudgetMs`                                                   | 兜底链预算读取（默认 3500ms，非法值回默认）            |
| `L2_LAYA_CRITERIA_INSTRUCTIONS`                                            | **八条判定纪律**（逐字与 V3 同源）                  |
| `L2_LAYA_CRITERIA`                                                         | **三档 criteria**                        |
| `L2_LAYA_CATEGORY_CRITERIA`                                                | **十类 category**（动态路由第一环）               |
| `buildL2LayaPayload`                                                       | 组装 systemone 请求（**双 question**）        |
| `parseL2LayaTierDecision`                                                  | strict parser（三档 + 十类白名单 + **margin**） |
| `callL2LayaTierClassification`                                             | HTTP 调用 + 超时                           |
| `settleShadowRaceTrace` / `appendL2ShadowRaceTraceLine`                    | 影子 race trace（fire-and-forget）         |
| `L2FallbackStage` / `L2FallbackOutcome`                                    | 兜底阶段枚举与兜底链产出形状                         |
| `runL2FallbackChain`                                                       | **三层兜底链分派**（竞速 → default 补跑）            |
| `classifyDirectByLayaChain`                                                | **链路 B 主入口**                           |

#### 3.1.1 三层兜底链 `runL2FallbackChain`

L2 判档的失败不直接落到「读台账继承」，而是先走两层真实判档尝试：

```
L2-A  laya 主判（xjyh-jev-1.1，预算 2000ms）
        └─ 超时 / HTTP 错误 / 解析非法 / 配置不全 → L2-B
L2-B  双腿竞速（ic-model ‖ ic-model-bk，并发）
        任一脚给出合法判决即胜者出、败腿 abort
        └─ 两腿全灭 → L2-C
L2-C  default 档链补跑（resolveNextAutoFailoverModel({ tier:'default' })
        按已试模型排除 + 目录快照过滤后取链上 head，固定补 1 条）
        └─ 仍未拿到判决 → null（进 §九 兜底：读上一轮台账 / undecided）
```

**接口契约**：`classifyDirectByLayaChain` 的 `deps` 是预算感知的兜底链：

```ts
deps: {
  runFallbackChain: (budgetMs: number) => Promise<L2FallbackOutcome>;
}
```

**预算**（`COWORK_L2_FALLBACK_BUDGET_MS`，默认 3500ms）：这是**兜底阶段自己的窗口**，不扣减 laya 已消耗的时间——
laya 快速失败（HTTP 500 约 300~600ms）时应拿到完整竞速窗口；laya 超时吃满 2000ms 时总墙钟封顶
`2000 + 3500 = 5500ms`。任一阶段余量低于 `L2_MIN_LEG_BUDGET_MS`（300ms，与 Stage2 同口径）即不
再开腿，直接返回空判决。

**stage 判定**：`L2FallbackStage` 只能由竞速显式回报的 `chained` 决定，**不能**用 `legCount` 反推——
竞速腿数是 `dedupe([primary, ...fallbacks])` 的结果，3 腿竞速命中时 `legCount` 同样是 3，
按腿数判会把「没补跑」误标成 `default_chain`：

```ts
const chained = raceResult?.chained === true;
const stage = chained ? 'default_chain' : 'race';
const defaultChainSkipped = classification === null && !chained;  // 该补跑却没跑
```

**竞速 model 的取值**：两通道都必须传 `resolveClassifyModel()` 的结果（engine 通道即 `classifyModel`），
**不能**传 `tierClassifyModel`——后者是台账标签（laya 分支下值为 `'laya'`），当竞速 model 用会多烧一条
名为 `laya` 的无效腿（NewAPI 必返 503 `model_not_found`）。

**计费**：竞速两条腿都计费（败腿 abort 后已产生的 token 照付）；default 补跑固定 1 条。

### 3.2 direct 通道接线：`main.ts`

```ts
if (l2ChainMode === 'laya') {
  // C3 影子 race：同一 tick 火 off，settle 后写独立 trace（零 bounded-await）
  if (isL2ShadowRaceEnabled()) {
    settleShadowRaceTrace({
      promise: classifyDirectComplexityRace(sharedRaceOptions).catch(() => null),
      runId: `direct:${sessionId}:${shadowStartedAtMs}`,
      sessionId, channel: 'direct', startedAtMs: shadowStartedAtMs,
    });
  }
  const l2 = await classifyDirectByLayaChain({
    taskText: [...],
    timeoutMs: readL2LayaTimeoutMs(),
    deps: {
      runFallbackChain: (budgetMs) => runL2FallbackChain({
        budgetMs,
        options: sharedRaceOptions,          // 与影子 race 同参（D8 信息面公平）
        classifyRace: classifyDirectComplexityRace,
      }),
    },
  });
}
```

**关键设计**：D8 信息面公平（同一份 history）；**三层兜底链**（竞速两腿 + default 补跑，见 §3.1.1）；D1 修订（`classification` 不再恒 null）。

### 3.3 engine 通道接线：`openclawRuntimeAdapter.ts`

与 direct 同构：`runId = randomUUID()` **前置铸造**（trace 键与台账 `run_id` 同值，三方精确 join）。

⚠️ **竞速 model 必须取 `classifyModel`**（= `resolveClassifyModel()`），不能取 `tierClassifyModel`：
后者在 laya 分支末尾被赋值成 `'laya'`（台账标签），而 `runFallbackChain` 闭包在 laya 失败后才执行，
读到的就是 `'laya'`——竞速会多烧一条名为 `laya` 的无效腿，每次 503 `model_not_found`。

两个通道的 `availableModelIds` 都必须传（目录快照）：default 补跑靠它过滤已下架模型。

### 3.4 medium 轮主力池路由：`coworkAutoFailover.ts`

| 导出                                                            | 作用                                                       |
| ------------------------------------------------------------- | -------------------------------------------------------- |
| `MEDIUM_ROUTE_ENV = 'COWORK_MEDIUM_ROUTE'`                    | 开关（**默认开**）                                              |
| `isMediumPoolGroup(group)`                                    | **纯函数**：group ∈ {`'2'`,`'1'`} 入池（**主力 ∪ 极速**，排除 group=3） |
| `resolveMediumTierModel(pool, available, dimension)`          | 池内按维度重排取 head                                            |
| `isMediumRouteAllowed(current, target, pool, dim, available)` | 方向闸                                                      |

**为什么并上 group=1**：group=2 只有 4 个模型，`glm-5.1` 在 8/9 维度通吃——「按类别」退化成恒定。极速档里有 `deepseek-v4-flash-0731`（reasoning 79.7 / knowledge 61.2 / math 80.0）。

> 池内重排使用**同一份服务端评分**（见 §2.2 动态评分），medium 轮按维度落到对应 head。

### 3.4.1 simple 轮极速池收敛：`coworkAutoFailover.ts`（2026-11-13，`19e0d866`）

| 导出                                         | 作用                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `SIMPLE_ROUTE_ENV = 'COWORK_SIMPLE_ROUTE'` | 开关（**默认开**，`=0`/`false` 回退 simple 不换模型）                                                                 |
| `isSimpleRouteEnabled(env)`                | 开关读取（结构镜像 `isMediumRouteEnabled`）                                                                       |
| `resolveSimpleBaselineModel(availableIds)` | **纯函数**：group=`'1'` 池内按综合分 score 降序取 head，生图/手选专用排除，`availableIds` 过滤顺延，池空→`''`（保持当前模型，honest-error 契约） |

- **double 通道落点**：engine 通道在 medium 分支后并列 else-if（`openclawRuntimeAdapter.ts`，与 medium 同一组门：strong 轮不让位 / 手选模型 / 媒体生成轮 / vision 覆盖一律豁免）；direct 通道在 `main.ts` medium 分支后同构 else-if（`!userPickedModel`）。
- **不做维度重排**：simple 类 category 恒映射 `general`（重排本来就是恒等），显式按综合分排序，「极速=通用快」语义直接可读。
- **台账零新字段**：目标落 default 链成员，`tierEffective` 自动判 `default`；观测点是日志行 `[OpenClawRuntime] simple-route session=… (default) → <head> rule=<greeting|classify>`。
- **回归锁**：`coworkAutoFailover.test.ts` 新增 6 条（开关/池空/不越组/下架顺延/排除口径/组没配不换），该文件 80 条全绿。

### 3.5 台账字段：`routingLedger.ts`

| 字段                                                               | 语义                                                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `l2Chain?: 'laya'`                                               | 本行由链路 B 产出（**不写 `'race'`**）                                                                             |
| `layaComplexity` / `layaLatencyMs`                               | laya 主路径判定与真实延迟                                                                                         |
| `layaFallbackApplied` / `layaFallbackComplexity`                 | 兜底是否触发 / 兜底给出的 complexity                                                                             |
| `l2FallbackStage`                                                | 兜底阶段：`race` / `default_chain`（laya 命中不写）                                                                 |
| `l2FallbackLegCount`                                             | 兜底实际发出腿数（竞速 2、补跑命中 3、预算不足 0）                                                                         |
| `l2FallbackFailure`                                              | 兜底腿自身的最终失败态（与 `l2Status` 分离）                                                                         |
| `l2FallbackLatencyMs`                                            | 兜底总墙钟（含竞速 + default 补跑两段）                                                                              |
| `l2Status`                                                       | `valid` / `rule-hit` / `timeout` 等                                                                      |
| `tierEffective?: 'strong' \| 'medium' \| 'default' \| 'unknown'` | **新增 `'medium'` 档**；**2026-11-12 起（`a924b866`）链籍按动态链判定**（`getAutoFailoverCandidateChains()`），目录缺场时回退静态表 |
| `run_id`                                                         | 三方精确 join 键                                                                                             |

> **2026-11-12 联动变化**：动态评分（§2.2）生效后，`tierEffective=strong` 且 `effectiveModel` 落到强档模型才是「真升档成功」；若 `upgradeApplied=true` 但 `tierEffective!=strong`，先查目录快照（sqlite kv `server_model_catalog_cache`）该模型 group 是否 2/3。

### 3.6 判档输入净化与单事实降档（2026-11-15，`9dec5d1b` + `529be00b`）

> 背景：判档模型对同一句「查天气」类短问，**带不带历史会判出不同 category 与 complexity**——新会话框判 knowledge/complex（升强档），旧框带寒暄历史则判 chitchat/simple（极速档），同句两框跨两档。外测（真 payload 直打 systemone 测试网关）四层证据钉根因：

| 外测发现                           | 证据                                                                                  | 结论                   |
| ------------------------------ | ----------------------------------------------------------------------------------- | -------------------- |
| 判类不稳定**不是采样随机**                | 同输入两轮输出逐位一致（confidence 到小数点后 10 位）                                                  | 变异源 100% 是输入文本（历史污染） |
| **历史污染 category**              | 天气句带「你好」历史 → category 被 drag 成 chitchat（margin 0.0106）                              | 判档腿该只看本句             |
| criteria 措辞对模型无效               | 天气/汇率/时间/股价反例明写进 criteria，模型仍判 complex（0.55）                                        | 语义层问题，措辞救不了          |
| **systemone 是 TypeSafe 白名单网关** | payload 显式 `temperature` → HTTP 400 `does not accept the request field temperature` | 采样确定性无从注入，只能网关侧配置    |

**判档输入净化（layaTierChain.ts + openclawRuntimeAdapter.ts，`9dec5d1b`）**：

- **P0**：`buildL2LayaPayload` 的 state 直接透传 `taskText`——「任务：任务：…」双重前缀消除（调用方已拼前缀）。
- **P1-2**：complex criteria 例外具体化——「查询天气、汇率、时间、股价等单一事实值，即使需要调用工具完成，也归 simple/medium，不归 complex」。外测证明对模型无效，保留作为后端换判类模型时的精确基准。
- **P1-3**：历史段 label 降级实测不足（category 仍被污染）→ 升级为**代码级门控** `shouldAttachHistoryForCoref(prompt)`：16 个指代/延续信号词（刚才/刚刚/上面/上述/前面/之前/这个/那个/继续/接着/再来/下一步/在此基础上/它/他/她）命中才附带历史，其余轮次判档腿只看本句——老框天气与新框从此同判。
- **P2（否决留档）**：显式温度被网关 400 拒收，payload 保持无温度字段；分类确定性列入后端整改单。

**单事实降档（directCoworkTierDecision.ts，`529be00b`）**——判档模型语义缺陷的客户端确定性止血：

```
demoteSingleFactComplexity（policy 'single-fact-demote-v1'）
触发条件（全交集，只降不升）：
  ① L2 判 complex/reasoning
  ② category ∈ { qa:knowledge, chitchat }（L2 输出为门槛）
  ③ 输入 NFKC 归一后 ≤ 20 字符
  ④ 命中 15 词单值词表（天气/气温/下雨/下雪/台风/几点/时间/日期/
     汇率/股价/大盘/油价/快递/限行/空气质量）
→ complexity := simple；L1 strong 下限 / L3 高置信命中时让位
```

- **落位**：L2 输出之后、档位合并之前——与 L3 完全对称的镜像位（L3=强制 strong 地板，本规则=强制 simple 天花板）；Engine / Direct / Cron 三通道统一接线。
- **可观测**：`ruleId` 联合扩 `'single-fact-demote'`——台账行与「纯 L2 判 simple」可区分。
- **防复活**：台账 result、medium/simple 方向闸、短指代继承臂**统一消费降档值**——否则「那上海呢」这类 anaphora 轮会把误判的 complex 复活。
- **落地效果**：天气类短问判 simple、落地极速档；同框追问不复活 complex——高价格指数的强档模型不再被「查一个值」的轻请求占用。
- **回调钩子**：policy 版本号 `single-fact-demote-v1` 即后端整改判类模型后的移除锚点。

---

## 四、Trace 观测源码改动

> 相对 `feat/11-30`：**新增 5 个 trace 模块（+655 行）+ 改造台账（+230 行）+ 新增 2 个统计脚本（+423 行）**。

### 4.1 八条 trace 产出总览

| #   | 产出文件                            | 源码                                        | 相对 feat/11-30         |
| --- | ------------------------------- | ----------------------------------------- | --------------------- |
| 1   | `native-trace.jsonl`            | `layaNativeTrace.ts`                      | **新增 74 行**           |
| 2   | `skill-routing-trace.jsonl`     | `skillRoutingTrace.ts`                    | **新增 60 行**           |
| 3   | `l2-shadow-race.jsonl`          | `layaTierChain.ts`（trace 段）               | **新增**                |
| 4   | `route-usage.jsonl`             | `routeUsageTracker.ts` + `b2TraceSink.ts` | **新增 99 行 + 2771 字节** |
| 5   | `b2-advisory-trace.jsonl`       | `b2TraceSink.ts`                          | **新增**                |
| 6   | `dual-path-trace.jsonl`         | `b2TraceSink.ts`                          | **新增**                |
| 7   | `shadow-ledger.jsonl`           | `layaShadow/shadowObserver.ts`            | **新增 304 行**          |
| 8   | `routing-ledger/ledger-*.jsonl` | `routingLedger.ts`                        | **+230 行**            |

### 4.2 五个新增 trace 模块

**`layaNativeTrace.ts`（74 行）**：契约是**写失败只计数、绝不抛、绝不影响路由**；默认关闭；**内容最小化**；与 shadow 共用 `runId` 但互相独立。

**`skillRoutingTrace.ts`（60 行）**：`run_id` / `arm` / `arm_bucket` / `candidates` / `laya{status,selected,confidence,none_probability,margin,probabilities,ms,fallback_reason}` / `native_stage2{...}` / `final_filter` / `double_failure`。

**`routeUsageTracker.ts`（99 行）**：解决「playwright Skill 底层调的就是同一个 browser 工具」——按 `run_id` 累计 `skill_filter` / `skill_read` / `tool calls`，输出 `skill_guided` / `skill_surfaced_unread` / `tool_only` / `no_tool` 四分类。

**`b2TraceSink.ts`（2771 字节）**：解决 **`console.log` 长行在 stdout 捕获里字符级交错**导致 trace JSON 被截断。

**`skillRouteDiagnostics.ts`（96 行）**：**只给测试用，不参与任何路由决策**。

### 4.3 观测链路（run_id 串联）

```
run_id（engine 通道 randomUUID 前置铸造）
   ├─→ routing-ledger/ledger-*.jsonl   ｜意图判档
   ├─→ native-trace.jsonl              ｜native.turn.laya
   ├─→ l2-shadow-race.jsonl            ｜race 影子 + settleMs
   ├─→ skill-routing-trace.jsonl       ｜Stage2 两臂
   └─→ route-usage.jsonl               ｜skill 是否真被用
```

### 4.4 测试人员观测速查：trace 目录与日志目录

> 本章面向**首次接手测试的人**：数据在哪、文件叫什么、开哪些环境变量才有数据。

#### ① userData 是一切观测的根目录

观测文件全部落在 **Electron 的 userData** 下，而 userData 由启动方式决定：

| 启动方式                                                    | userData 路径                                                                                       | laya 实验是否生效                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **`.work/l2-chain/start-l2-chain.ps1`（唯一正确入口）**         | `NEXTWORK_DEV_APP_DATA_ROOT` 指定值，本机默认 `E:\Nextwork\.cache\nextwork-l2-chain-appdata\NextWorkTest` | **✔ 全部生效**（env 由脚本注入）                                                                               |
| 普通 `npm run electron:dev` / `electron:dev:profile:test` | `%APPDATA%\NextWork`（即 `C:\Users\<你>\AppData\Roaming\NextWork`）                                   | **✘ 不生效**（`LAYA_NATIVE_TRACE_ENABLED`、`COWORK_L2_CHAIN`、`NEXTWORK_LAYA_ACTIVE_*` 全没开——没有任何 laya 数据） |

**结论：普通 dev 启动连一行 trace 都不会写**。必须用启动脚本；想自定义隔离目录，改脚本里的 `NEXTWORK_DEV_APP_DATA_ROOT`。

#### ② trace 目录（相对 userData）

| 文件                                                                          | 路径                                                  | 内容                                        |
| --------------------------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------- |
| `native-trace.jsonl`                                                        | `<userData>/native-trace/native-trace.jsonl`        | 每轮 dispatch/ack 事件对                       |
| `skill-routing-trace.jsonl`                                                 | `<userData>/native-trace/skill-routing-trace.jsonl` | Stage2 两臂（arm/margin/final_filter…）       |
| `l2-shadow-race.jsonl`                                                      | `<userData>/native-trace/l2-shadow-race.jsonl`      | race 影子（settleMs/complexity/failure）      |
| `route-usage.jsonl`                                                         | `<userData>/native-trace/route-usage.jsonl`         | run 尾工具/skill 用量四分类                       |
| **台账**                                                                      | `<userData>/routing-ledger/ledger-YYYYMMDD.jsonl`   | 意图判档主表（**注意不在 native-trace 子目录**）         |
| `b2-advisory-trace.jsonl` / `dual-path-trace.jsonl` / `shadow-ledger.jsonl` | 同 native-trace 目录                                   | 旧 b2/layaShadow 实验轴（本期 L2-chain 启动未开，不产出） |

#### ③ 日志目录

| 日志                 | 路径                                                               | 保留     |
| ------------------ | ---------------------------------------------------------------- | ------ |
| **主进程日志（最重要的观测面）** | `<userData>/logs/main-YYYY-MM-DD.log`                            | 7 天    |
| 网关捕获日志             | `<userData>/openclaw/logs/gateway-YYYY-MM-DD.log`                | 3 天    |
| 网关配置               | `<userData>/openclaw-8.1/state/openclaw.json`（模型注册表，排查 400 时查这里） | —      |
| 请求级 400 取证         | `<userData>/logs/proxy-request-dump-*.log`                       | 遇错自动生成 |

#### ④ 主日志里必认的 tag（grep 即用）

| 日志行前缀                                  | 看什么                                                                                                      |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `[CoworkEngineRoute] classify`         | 每轮判档结论：`result=category/complexity tier=strong                                                           |
| `[CoworkModelLabel] turn-register`     | `before/after=模型 tier=… upgraded=true                                                                    |
| `[CoworkAutoFailover]`                 | **换模型救轮**：`model "X" failed (reason=switch-now); re-sending on "Y"`（2026-11-12 判词修复后，撞下线模型 ~2 秒自动换 Y 重发） |
| `[TierSelect] / [SkillRouter]`         | 技能路由两臂过程                                                                                                 |
| `[OpenClawTokenProxy] upstream`        | 400/上游错原文（`has been offline` 等判词直接可搜）                                                                    |
| `[ClaudeSettings] Total models cached` | 目录快照条数（对照评分是否下发）                                                                                         |

#### ⑤ 快速上手三连（拿到机器后的自检）

```powershell
# 1) 确认服务端评分已下发（keyFrom kv 缓存）：
sqlite3 <userData>/nextclaw.sqlite "SELECT value FROM kv WHERE key='server_model_catalog_cache'" | head -c 800
# 有 "score":75、"scoreKn":75.5 之类 → 动态评分链路健康

# 2) 发一轮 complex 消息后查 head 是否按实测分选择：
Select-String -Path <userData>/logs/main-*.log -Pattern "target=.*\(实测\)" | Select-Object -Last 3

# 3) 数当天台账行数（有行 = L2 判档链路通）：
(Get-Content <userData>/routing-ledger/ledger-$(Get-Date -Format yyyyMMdd).jsonl).Count
```

---

## 五、现状、预留机制与环境变量

### 5.1 当前链路形态（test 包 bootstrap 注入值）

| 轴            | 环境变量                                   | 代码默认     | **test 包实际注入**                   |
| ------------ | -------------------------------------- | -------- | -------------------------------- |
| **路由链**      | `COWORK_ROUTING_CHAIN`                 | `swap`   | **`next`**（P5 起 L1/L3 shadow 摘除） |
| **L3 模式**    | `COWORK_L3_MODE`                       | `shadow` | **`strict`**（新四规则生效）             |
| **L2 链路**    | `COWORK_L2_CHAIN`                      | `laya`   | `laya`（与代码默认一致）                  |
| **L2 兜底形态**   | `COWORK_L2_FALLBACK_BUDGET_MS`         | `3500`   | **`3500`**——竞速 + default 补跑共享预算       |
| **L2 影子竞速**  | `COWORK_L2_SHADOW_RACE`                | 开        | **`0`（关）**——laya 单主判，无 race 影子   |
| **Skill 路由** | `NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT` | `50`     | **`0`（全员 laya 臂）**               |

> 测试包跑出来的环境就是右列——解读台账时按 `next + strict + laya + 无影子 + 全员 laya` 口径；文档其余各处写的「默认」指**代码里的 fallback 默认**（不设环境变量时的行为），两者不同属正常。dev 启动脚本注入值与 test 包同源。

### 5.2 预留机制

| 机制                     | 开关                                       | 现状                                          |
| ---------------------- | ---------------------------------------- | ------------------------------------------- |
| **旧链路 shadow**         | `COWORK_ROUTING_CHAIN=compare/legacy`    | 默认 `swap`（摘除）                               |
| **layaShadow 观察器**     | `LAYA_SHADOW_ENABLED=1`                  | **默认 OFF**                                  |
| **L2 race 影子**         | `COWORK_L2_SHADOW_RACE=1`                | 代码默认开；**test 包已关**。影子只做对照观测，**不参与兜底**——laya 失败时由兜底链自己起竞速，两者互不感知 |
| **L3 shadow**          | `COWORK_L3_MODE=shadow`                  | **默认**                                      |
| **Skill 全量 laya**      | `NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT=0` | **test 包全员 laya 臂**（历史 50/50 灰度已收编）         |
| **Skill margin 门**     | `NEXTWORK_LAYA_ACTIVE_MIN_MARGIN=0.10`   | **0.10**                                    |
| **Skill confidence 门** | `NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE=0`  | **关**（margin 取代）                            |
| **Stage2 空终选兜底**       | `NEXTWORK_STAGE2_EMPTY_FALLBACK=1`       | **默认关**                                     |
| **medium 路由**          | `COWORK_MEDIUM_ROUTE`                    | **默认开**                                     |

### 5.3 环境变量全表

#### L2 链路

| 变量                              | 默认                                    | 影响                                              |
| ------------------------------- | ------------------------------------- | ----------------------------------------------- |
| `COWORK_L2_CHAIN`               | `laya`                                | `laya` = 单模型推理主路径（失败进三层兜底链）；`race` = 直接走双模型竞速。**env 不全自动回 race** |
| `COWORK_L2_LAYA_ENDPOINT`       | **必填**                                | systemone 端点                                    |
| `COWORK_L2_LAYA_MODEL`          | **必填**                                | 模型 id                                           |
| `COWORK_L2_LAYA_API_KEY`        | **必填**                                | API key                                         |
| `COWORK_L2_LAYA_TIMEOUT_MS`     | **2000**                              | 主路径超时预算                                         |
| `COWORK_L2_FALLBACK_BUDGET_MS`  | **3500**                              | **兜底链共享预算**（竞速 + default 补跑）；低于 300ms 余量即停手 |
| `COWORK_L2_SHADOW_RACE`         | **开**                                 | 影子 race 记账（纯观测，不参与兜底）                            |
| `COWORK_L2_SHADOW_TRACE_FILE`   | `<native-trace>/l2-shadow-race.jsonl` | trace 路径                                        |

#### 路由 / L3 轴

| 变量                     | 默认       | 影响                                |
| ---------------------- | -------- | --------------------------------- |
| `COWORK_ROUTING_CHAIN` | `swap`   | `compare`/`legacy` 时旧链仍跑          |
| `COWORK_L3_MODE`       | `shadow` | `strict` 切新四规则                    |
| `COWORK_MEDIUM_ROUTE`  | 开        | `=0` 时 medium 轮不换模型               |
| `COWORK_SIMPLE_ROUTE`  | 开        | `=0` 时 simple 轮不换模型（2026-11-13 起） |

#### Skill 路由（laya 全量）

| 变量                                                      | 默认          | 影响                                     |
| ------------------------------------------------------- | ----------- | -------------------------------------- |
| `NEXTWORK_LAYA_ACTIVE_ENABLED`                          | 关           | 总开关                                    |
| `NEXTWORK_LAYA_ACTIVE_MODE`                             | —           | `active` / `native`                    |
| `NEXTWORK_LAYA_ACTIVE_SCOPE`                            | `whitelist` | `all` = 全域进 laya 臂                     |
| `NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT`                  | `50`        | control 臂占比；**test 包注入 `0` = 全员 laya** |
| `NEXTWORK_LAYA_ACTIVE_MIN_MARGIN`                       | **0.10**    | **margin 门（主门控）**                      |
| `NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE`                   | **0**       | confidence 门（已关闭，仅观测）                  |
| `NEXTWORK_LAYA_ACTIVE_TIMEOUT_MS`                       | `900`       | Stage2 超时预算                            |
| `NEXTWORK_LAYA_ACTIVE_ENDPOINT` / `_MODEL` / `_API_KEY` | 必填          | 同 L2                                   |
| `NEXTWORK_STAGE2_EMPTY_FALLBACK`                        | 关           | Stage2 空终选兜底                           |
| `LAYA_SHADOW_ENABLED`                                   | 关           | layaShadow 观察器                         |

#### 可观测性

| 变量                          | 默认  | 影响               |
| --------------------------- | --- | ---------------- |
| `LAYA_NATIVE_TRACE_ENABLED` | `1` | native-trace 总开关 |
| `LAYA_NATIVE_TRACE_BATCH`   | 时间戳 | trace 批次名        |

---

## 六、测试方式

> 测试人员两条入口：**路径 A 用测试包**（功能/回归测试，双击即 laya 完整接入链路）；**路径 B 拉取 model_router 仓库**（改参数、看源码）。注意事项与踩坑点统一见文末附录。

### 6.1 测试人员入口（二选一）

#### 路径 A：测试包（推荐——功能与回归测试）

**适用 `20261115131438` 及之后的全部 test 包**（当前最新 `NextWork-Test-Setup-1.1.1-x64-20261115170114.exe`，维护者产出 `npm run dist:win:test`）：

1. 正常双击安装（per-user，装到 `%LOCALAPPDATA%\Programs\NextWork Test\`）；
2. **直接双击桌面 NextWork Test 图标 = laya 完整接入链路形态**——test 构建在 `whenReady` 第一拍自动注入全套 env（L2=laya 单主判、Stage2 全员 laya 臂、margin 0.10、native-trace 全开）并从包内 `Resources\laya-test\New_api_key.txt` 读取烘焙 key，**不需要启动器、不需要外部 key 文件**；
3. 启动自检：日志第一屏应出现 `[LayaTestDefaults] test-profile env applied (bundled key=ok, …)`；
4. 先决条件：启动前旧实例完全退出（托盘无图标——单实例锁会让 env 静默落空）。

验收锚点见 §八（当前状态）末尾。`20261113105224` 之前的旧包仍需启动器三件套，流程见附录 B.3。

#### 路径 B：clone model_router 仓库（要改参数做对照 / 看源码）

仓库：GitLab `nextclaw/nextclaw-electron-web`，分支 `model_router`（更新：`git fetch origin model_router && git pull`）。

#### 起跑（唯一正确入口）

```powershell
& .work/l2-chain/start-l2-chain.ps1
```

> **脚本已入版本库并同步远端**（`model_router` 分支下的 `.work/l2-chain/`），测试人员 clone 后直接可用。
> **但有一个必须本地准备的 secret：脚本第 2 行写死
> `$KeyFile = 'E:\Nextwork\.cowork-temp\laya-probe\New_api_key.txt'`
> ——API key 文件不在版本库（密钥不入 git）。第一次跑之前的准备：**
>
> 1. 从维护者处获取 New_api_key.txt（Laya/systemone 网关的 key）；
> 2. 放到上述路径（或改脚本本行的 `$KeyFile` 与 `$Repo` 指向你的 checkout 位置）。
>    两个路径都要按自己机器改：`$Repo`（第 1 行）与 `$KeyFile`（第 2 行）。
>
> 启动成功后每次会留痕：`.work/l2-chain/launch-<时间戳>/env.json`（含本次批次、MinMargin 等全部注入值，排查 env 问题先看它）。

#### 七个必须确认的启动参数

| 项                | 值                                                                 | 不确认的后果               |
| ---------------- | ----------------------------------------------------------------- | -------------------- |
| **独立 UserData**  | `NEXTWORK_DEV_APP_DATA_ROOT=...\nextwork-l2-chain-appdata`        | 污染主数据，trace 混在一起     |
| **CDP 端口**       | `ELECTRON_EXTRA_ARGS='--no-sandbox --remote-debugging-port=9222'` | 驱动器连不上；**必须整体赋值**    |
| **Profile**      | `NEXTWORK_APP_PROFILE=test`                                       | 起成正式 profile         |
| **trace 批次**     | `LAYA_NATIVE_TRACE_BATCH=l2-chain-<时间戳>`                          | 多批混一个文件              |
| **L2 三要素**       | `COWORK_L2_LAYA_{ENDPOINT,MODEL,API_KEY}`                         | **缺一个自动回 race**      |
| **margin 门**     | `NEXTWORK_LAYA_ACTIVE_MIN_MARGIN=0.10`                            | 门控失效（默认 0.10，但显式写更稳） |
| **confidence 门** | `NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE=0`                           | 若误设为 0.3，会叠加旧门控、双重回退 |

#### 两条测试路径怎么选

|             | 测试包 + 双击图标              | clone 仓库 + dev 启动器         |
| ----------- | ----------------------- | -------------------------- |
| 适合          | 不写代码的功能/回归测试、按 §6.2 跑轮次 | 要改参数（如切 `race` 臂做历史对照）、看源码 |
| laya 链路 env | ✔（bootstrap 固化）         | ✔（ps1 注入）                  |
| 代码热更        | ✘（改代码要重新打包/发安装包）        | ✔                          |
| 数据口径        | 与 dev 逐字节同 env（可直接对比）   | 同左                         |

### 6.2 测试场景覆盖

测试需按下列维度分层抽样，确保各分支与兜底路径均被覆盖：

| 维度          | 分层                                       | 说明                                     |
| ----------- | ---------------------------------------- | -------------------------------------- |
| **复杂度**     | simple / medium / complex                | 三档都要覆盖                                 |
| **skill 数** | 单 skill / 多 skill / 无 skill              | 无 skill 的轮（writing/qa）验证「Stage1 未召回」路径 |
| **模式**      | `upload` / `produce`                     | 附件注入链路需单独验证                            |
| **任务族**     | 办公文档 / 代码 / 写作 / 检索 / 分析 / 闲聊            | 每族至少覆盖若干例                              |
| **兜底路径**    | laya 正常 / 超时 / HTTP 错误 / 解析非法 / 低 margin | 四型兜底与 margin 回退均需构造用例                  |

**margin 门控验证方法**：收集各轮的 `laya.margin` 与 `fallback_reason`，观察分布是否双峰、回退率是否异常；对边界区间 [0.08, 0.12] 的案例逐条人工判读，据此决定门限是否需要调整（误拦多则降门限，误放多则升门限）。

### 6.3 每轮测试的检查清单

```
□ 启动：Electron 进程已退出 → start-l2-chain.ps1 → 确认 env.json 七参数（含 MinMargin=0.10）
□ 冒烟：1 例验证「新建会话 → 附件 → 发送 → 受理」
□ 批次：4-6 并发 → 完成驱动 → 每批记录 caseId→run_id
□ 每轮：查台账行 / trace 行 / effectiveModel 非空 / margin 有值
□ 兜底：有 l2FallbackStage 的轮 → 核对 legCount（race=2 / default_chain=3）与 model 是否真实模型名
□ 收尾：跑统计脚本 → 五类数据齐全（含 margin 分布）
□ 复核：人工判读分歧案例 + margin 边界区间
□ 归档：trace 批次名 + 报告 + 人工判读表
```

### 6.4 环境变量速查（测试相关）

| 变量                                        | 测试时建议值     | 说明                                        |
| ----------------------------------------- | ---------- | ----------------------------------------- |
| `COWORK_L2_CHAIN`                         | `laya`     | 切 `race` 可做历史对照（可选）                       |
| `COWORK_L2_SHADOW_RACE`                   | `0`        | **test 包已关**（laya 单主判）；dev 做 race 对照实验时才开 |
| `COWORK_L2_LAYA_TIMEOUT_MS`               | `2000`     | 改小 → 更多兜底；改大 → P99 变长                     |
| `COWORK_L2_LAYA_FALLBACK_MODEL`           | `ic-model` | 可切 `ic-model-bk`                          |
| `COWORK_ROUTING_CHAIN`                    | `next`     | 与启动脚本一致；`swap` 仅在同时想观察 legacy 影子时用        |
| `COWORK_L3_MODE`                          | `strict`   | **测试期必须 strict**                          |
| `NEXTWORK_LAYA_ACTIVE_CONTROL_PERCENT`    | `0`        | **全员 laya 臂**（test 包注入值）                  |
| **`NEXTWORK_LAYA_ACTIVE_MIN_MARGIN`**     | **`0.10`** | **margin 门（主门控）**                         |
| **`NEXTWORK_LAYA_ACTIVE_MIN_CONFIDENCE`** | **`0`**    | **confidence 门（已关闭）**                     |
| `LAYA_NATIVE_TRACE_ENABLED`               | `1`        | **必须开**                                   |

## 七、观测日志方式

> 发消息跑任务后，按本章位置取数、按字段判读。dev 与安装版口径一致（userData 根不同），trace/台账/日志三方用 `run_id` 精确 join。

### 7.0 本期观测重点（两项）

**① laya 的分类结果**——每轮判档腿输出的 category / complexity 是什么、是否符合任务性质：

- 取数：台账 `result.category` + `result.complexity`（十类 × 三档）；
- 判读：写代码→`code:*`、做 PPT/报告→complex、寒暄→`chitchat/simple`、翻译→`translation`；天气/汇率类短问应被降档规则钳为 `simple`（`ruleId="single-fact-demote"`）；
- 汇总口径：按 category 分布计数 + 逐例人工判读错分（混淆矩阵见 §7.3 ①）。

**② skill 的选择与采纳概率**——laya 在 Stage2 选了哪个 skill、被最终采纳的比率：

- 取数：trace `laya.selected` / `laya.confidence` / `laya.margin` / `laya.probabilities` / `final_filter`；
- 采纳率口径：`(laya 调用轮 - 回退轮) / laya 调用轮`（回退 = `fallback_reason` 非空：low_margin / timeout / http_error / invalid 四型）；
- 判读：采纳率高 + `double_failure=0` = laya 判定稳；回退集中在 `low_margin` = 模型普遍不确定（margin 分布见 §7.3 ④）；`laya.selected` 与任务所需 skill 的匹配度逐例判读。

其余指标（时延、双链一致率等）为辅助观测，口径见 §7.3。

### 7.1 观测位置（安装版）

**安装版的观测位置**（与 §4.4 的 dev 口径一致，userData 换成安装版的 Roaming）：

| 观测物        | 路径                                                              |
| ---------- | --------------------------------------------------------------- |
| userData 根 | `%APPDATA%\NextWorkTest`（**注意：无空格**，与 exe 名 `NextWork Test` 不同） |
| 日志         | `%APPDATA%\NextWorkTest\logs\main-YYYY-MM-DD.log`               |
| trace      | `%APPDATA%\NextWorkTest\native-trace\*.jsonl`                   |
| 台账         | `%APPDATA%\NextWorkTest\routing-ledger\ledger-*.jsonl`          |
| 400 取证     | `%APPDATA%\NextWorkTest\logs\proxy-request-dump-*.log`          |

dev 版观测位置见 §4.4（userData 根换为启动脚本注入的独立目录）。

### 7.2 每轮必观测的字段

#### 台账侧（`routing-ledger/ledger-YYYYMMDD.jsonl`）

| 字段                    | 取值                              | 为什么必须看                |
| --------------------- | ------------------------------- | --------------------- |
| `l2Chain`             | `'laya'` / 缺省                   | **缺省 = race 臂或旧行**    |
| `layaComplexity`      | 三档                              | L2 判档结论               |
| `layaLatencyMs`       | 数值                              | **laya 主路径真实延迟**      |
| `layaFallbackApplied` | bool                            | 兜底是否触发                |
| `l2FallbackStage`     | `race` / `default_chain` / 缺省  | **兜底走到了哪一层**（缺省 = laya 命中） |
| `l2FallbackLegCount`  | 数字                            | **真实发出腿数**（2 = 竞速、3 = 补跑） |
| `l2FallbackFailure`   | 失败枚举 / 缺省                    | **兜底腿自己是否失败**（与 l2Status 分离） |
| `l2FallbackLatencyMs` | 数值                            | 兜底总墙钟                   |
| `result.category`     | 十类                              | **动态路由第一环**           |
| `dimension`           | 九维                              | 维度重排结果                |
| `tierEffective`       | `strong/medium/default/unknown` | **实际执行档位**            |
| `effectiveModel`      | 模型名                             | 实际执行模型（**空串 = 兜底链断**） |
| `run_id`              | UUID                            | **三方 join 唯一键**       |

#### L2 影子 trace（`native-trace/l2-shadow-race.jsonl`）

`settleMs`（race 真实端到端时延）/ `complexity` / `model` / `failure` / `legCount` / `run_id`。

#### Skill 路由 trace（`native-trace/skill-routing-trace.jsonl`）

| 字段                                                         | 说明                                                          |
| ---------------------------------------------------------- | ----------------------------------------------------------- |
| `arm` / `arm_bucket`                                       | 臂 + 抽签桶号（可复算）                                               |
| `candidates`                                               | Stage1 短表（**空 = 未进 Stage2 域，不是失败**）                         |
| `laya.status`                                              | `valid_skill`/`valid_none`/`invalid`/`timeout`/`http_error` |
| `laya.selected` / `confidence` / `none_probability` / `ms` | laya 终选 + 观测                                                |
| **`laya.margin`**                                          | **第一 − 第二（主门控依据）**                                          |
| **`laya.probabilities`**                                   | **原始概率分布（可离线重算 margin）**                                    |
| `laya.fallback_reason`                                     | **`low_margin`** = margin 门回退（不是错误）                         |
| `native_stage2.selected` / `ms`                            | 对照臂                                                         |
| `final_filter`                                             | `[id]` / `[]` / `null`                                      |
| `double_failure`                                           | **laya 不可用 + native 也失败**（唯一真正的失败）                          |

#### 每轮必查的「数据质量三问」

1. **台账有行吗？** 无行 = L2 判档丢失（并发竞争或超时）；
2. **trace 有行吗？** 无 trace 但台账有 `result.category` = **Stage1 未召回**（writing/qa 类正常）；
3. **`effectiveModel` 是空串吗？** 空 = `resolveAgentDefaultModelRef` 没兜底上。

### 7.3 观测指标口径

#### ① 判档结论

| 指标              | 口径                      |
| --------------- | ----------------------- |
| **laya 分布**     | `layaComplexity` 按三档计数  |
| **category 分布** | `result.category` 按十类计数 |
| **混淆矩阵**        | 行 = 人工判定，列 = 模型判定（逐例判读） |
| **分歧案例**        | 逐条列出 + 人工终判             |

> 判读时关注两类偏差：**Laya 漏判**（复杂任务判成 medium/simple，核 criteria 是否过窄）与 **Laya 误升**（简单任务判成 complex，核 complex 判据是否过宽）。

#### ② 延时

| 指标                 | 来源               | 关注点                        |
| ------------------ | ---------------- | -------------------------- |
| **laya 主路径延时**     | `layaLatencyMs`  | P50 / P95 / max 是否稳定在超时预算内 |
| **兜底腿延时**          | 兜底轮的实际耗时         | 兜底不应显著劣化用户感知               |
| **Stage2 laya 延时** | trace `laya.ms`  | 是否稳定在 900ms 预算内            |
| **最坏路径**           | laya + native 回退 | 回退轮的总耗时                    |

#### ③ Skill 终选

| 指标                 | 口径                                           |
| ------------------ | -------------------------------------------- |
| **arm 分布**         | `arm` 计数（历史字段；全量后恒 `active`，仅验证无 control 残留） |
| **laya 采纳率**       | `(layaCalls - 回退轮) / layaCalls`              |
| **double_failure** | 必须 = 0（唯一红线）                                 |
| **最终采纳率**          | `final_filter` 非空占比                          |
| **分歧形态**           | 一致 / laya 保守 none / native 保守 none / 两选不同    |

#### ④ margin 门控

| 指标            | 口径                                    | 判读             |
| ------------- | ------------------------------------- | -------------- |
| **margin 分布** | `laya.margin` 的 P25 / P50 / P75       | 观察是否有明显双峰      |
| **回退率**       | `fallback_reason === 'low_margin'` 占比 | 过高说明模型普遍不确定    |
| **边界案例**      | margin ∈ [0.08, 0.12]                 | 重点人工判读，决定是否调门限 |
| **误拦**        | 回退但 Native 选对了                        | 说明门限偏高         |
| **误放**        | 采纳但人工判错                               | 说明门限偏低         |

#### ⑤ 路由正确率（人工终判）

**必须逐例判读**，不能只算「两臂一致率」——一致也可能两臂同错。

```
laya 正确 = 一致轮（剔除两臂同错）+ 分歧里 laya 对
race 正确 = 一致轮（剔除两臂同错）+ 分歧里 race 对
准确率 = 正确 / 总双判数
```

## 八、当前状态

**laya 已完成全量接入**，两条链路（L2 判档、Stage2 终选）均以 laya 为主路径，兜底与观测体系全部就位。当前代码状态：

| 项                          | 状态                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| **L2 判档链路**                | **laya 单主判**（`COWORK_L2_CHAIN=laya`）+ **三层兜底链**：双腿竞速 → default 档链补跑 → null 兜底                            |
| **L2 兜底链**                | **已落地并真机验证**（`2026-11-27`）：竞速 2 腿并发 / 补跑固定 1 条 / 共享预算 3500ms；台账四字段 `l2Fallback*` 全量写入         |
| **margin 门控**              | **已启用，门限 0.10**（Stage2 主门控）                                                                           |
| **confidence 门控**          | **已关闭（`=0`）**（仅观测，不参与决策）                                                                              |
| **L3 模式**                  | **strict**（四规则强制生效）                                                                                   |
| **路由链模式**                  | **next**（legacy 影子已摘除）                                                                                |
| **观测字段**                   | `laya.margin` + `laya.probabilities` 落 trace；`[RoutingLedger]` / `[LayaTierChain][L2]` 诊断 warn 已植入主日志 |
| **test-profile bootstrap** | **已固化**——双击安装包即用，零启动器、零外部密钥（`[LayaTestDefaults]` 启动行自检）                                               |
| **simple 档收敛**             | **已生效**（极速池 head 收敛）                                                                                  |
| **TTFT 直连实测刷新**            | **已生效**（qwen3.7-max / qwen3.6-plus 过闸，instruction / multilingual 两维度 head 换人）                         |
| **判档历史门控**                 | **已生效**（指代/延续信号词才附带历史，避免历史污染判类）                                                                       |
| **单事实降档**                  | **已生效**（`single-fact-demote-v1`，只降不升）                                                                 |
| **三大悬案终局**                 | ledger「0 字节」= 延迟 flush 观测假象（附录 A 第 11 条）；「两框判类分叉」= 历史污染（已由门控终结）；laya 正常轮全程 `valid`、兜底链不启动（见 §3.1.1） |
| **后端整改单**                  | 判档模型单一事实误判 complex（附录 A 第 10 条）——证据与复现材料已备齐，待提交                                                       |
| **tsc**                    | **0 错**                                                                                               |
| **最新提交**                   | `model_router` @ `022401228`（含三层兜底链修复）；`tools_laya` @ `3e7ec70c`                                        |
| **发布位点**                   | GitLab `model_router` 与本地一致；`tools_laya` 已同步远端；GitHub 按海总指示未推                                         |

**新包验收锚点**：

1. 发「北京今天天气如何」→ 应答模型为极速档（deepseek）；ledger 行 `ruleId="single-fact-demote"`、`complexity="simple"`；
2. 同框追问「那上海呢」→ 档位不反弹（complex 不复活）；
3. 发带规模翻译句 → `translation/medium`，落地 qwen3.6-plus（TTFT 过闸保持）；
4. 启动日志应有 `[LayaTestDefaults] test-profile env applied (bundled key=ok, …)` 一行。

**测试人员接手**：按 §6.2 的场景覆盖与 §7.3 的指标口径执行；**读 ledger 时注意延迟 flush 特性**（会话结束几分钟后文件才有内容，见附录 A 第 11 条）。

---

## 附录 A、已知限制与后端整改项

1. **medium 池仍偏小**：group=2 ∪ group=1 池内模型有限；`glm-5.1` 在部分维度仍是池内高分——但 **test 渠道 2026-11-11 19:00 起已把它下线**（目录 `enabled=1` 未同步撤，见下条）；
2. **目录与渠道的同步窗口**（后端遗留，2026-11-12 确认）：`glm-5.1` 目录 enabled、网关渠道 offline。撞上时客户端已能自愈（`89848866` 判词修复：**400 → 认领 → 换下一候选重发 ≈ 2.2 秒**），但每中弹一轮白耗 ~2 秒——**等后端撤目录项后此条消失**；
3. ~~instruction 维度用不上 qwen3.6-plus~~ **已解决（2026-11-15 `f7599ed8`）**：TTFT 直连实测刷新（4460→698ms）后过闸，instruction/multilingual 两个维度的 medium head 已由 qwen3.6-plus 接管（真机验证 ✔，见 §2.2）；
4. **测试期全量 vitest 有 52 例失败**：为合并主干自带的既有债（agentDistillation renderer/skin/installer/IM 网络类），**与 laya 链无关**——`git log` 里目标分支自测即失败。判据：失败文件列表与目标分支自身完全一致、无一新增即属此类。

**其他已知限制（待后端/平台认领）**：

6. **ic 判类粒度偏粗**：天气类短问被判 `chitchat/simple`（应为 qa 类）、规划类被判 `qa:knowledge/medium`（应为 agent 类）——同 session 里形态相近的轮「同判同归」，表现为「复用第一轮模型」的观感（机制上每轮独立分类，非记忆复用；category→目标模型是确定性映射）。**归属：判档 prompt/ic 模型口径**；客户端侧已由 §3.6 的单事实降档兜底；
7. **上游 model_call 静默卡死**：曾出现 chat completion 上游长时间无响应，引擎靠 `timeoutSeconds=600` 兜底自然恢复。**proxy 层 600s 太宽**，建议平台侧收紧中间超时（如 120s）让 failover 更早接管；
8. **工具参数校验不稳定**：天翼云版 ask_user 曾连续两次参数校验失败（数组传成字符串 / 问题数超限）后自我修复。**建议后端补齐评分时把「工具调用能力」纳入考量维度**；
9. **评分表形状限制分化**：部分模型全表无分（恒垫底形同虚设）、部分仅 4/9 维有分（综合分霸榜）。**medium/complex 的维度分化上限由后端数据决定**——补分后维度分化才会真正兑现。

**判档质量攻坚新增（外测四层证据，见 §3.6）**：

10. **判档模型把「查一个值」顽固判 complex**（后端认领）：criteria 明写反例（天气/汇率/时间/股价 → simple/medium）模型仍违令判 complex，且 payload 无法注入温度约束（TypeSafe 400）。**客户端已止血**（`single-fact-demote-v1`），根治需后端动作：服务端 system prompt 强化、few-shot 反例注入、规则后置校验、或复查判类基座。整改生效后按 policy 版本号回调移除客户端规则；
11. **routing-ledger 延迟 flush 特性（不是 bug）**：append 正常无报错，但数据是**缓冲后延迟落盘**——会话进行中观测永远看到 0 字节（曾因此误诊「台账写不出」）。验收时等会话结束几分钟后再读文件；dev 进程被杀没等到 flush 才会真丢数据；
12. **systemone 是 TypeSafe 白名单网关**：字段子集白名单外的字段（如 `temperature`）直接 400 `does not accept the request field <name>`——判档 payload 的任何新字段要先经网关白名单确认。
13. **三层全挂时依赖 §九 null 兜底**：三层兜底链（laya → 竞速 → default 补跑）只负责「尽量拿到真实判决」，
    拿不到仍然诚实为 null——此时才读上一轮台账继承档位 / 退 undecided。这条链路**绝不塞默认值**：
    台账出现 `l2FallbackStage` 但 `l2FallbackFailure` 非空、且 `tier="undecided"` 的行，是真实的全挂轮，不是缺陷。

---

## 附录 B、踩坑点与注意事项

> 全部历史踩坑与操作注意事项集中于此；正文只保留改动、测试方式与观测方式。

### B.1 稳定性保障·踩过的坑（自动化测试期）

| 坑                               | 现象                                      | 修复                                                               |
| ------------------------------- | --------------------------------------- | ---------------------------------------------------------------- |
| **串会话**                         | 后一个任务打进前一个会话                            | 每例先 `flushInput` + 发送三重策略                                        |
| **CDP 取值层级错**                   | `m.result` 实为 `m.result.result`         | `evalJs` 解析 `m.result.result.value`                              |
| **React 受控编辑器**                 | `execCommand('insertText')` 无效          | 改走 CDP 原生 `Input.insertText`                                     |
| **附件注入静默失败**                    | `attachOK=false` 但日志 `attachments=1`    | 信 `injectFile` 返回值，不信 DOM 计数                                     |
| **trace run_id 错位**             | 复合键与台账 UUID 命中率 0%                      | `randomUUID()` **前置铸造**                                          |
| **批次重复发送**                      | `--smoke` 每批重发第一例                       | 冒烟只跑第一批第一例                                                       |
| **mapping 去重误删**                | 匹配记录无 `accepted` 字段被滤掉                  | 去重按 `run_id` 判                                                   |
| **单候选 margin=null**（2026-11-11） | Stage1 只召回 1 个技能时，排除 none 后算不出 margin   | **回退到用 none 作对手**（c101 的 `docx=0.882/none=0.118` → margin 0.764） |
| **测试 sessionId 哈希到 control 臂**  | 新测试 `selectedSkillId` 恒为 native         | 用 `bucket >= 50` 的 sessionId（如 `margin-test-0`）                  |
| **shell 反引号**                   | `python -c` 里 `` `confidence` `` 被当命令执行 | 改用 `script_path` 或 python 文件                                     |

### B.2 dev 启动与打包守则（维护者向）

#### 代码改动后必须重启

dev 实例是**进程内加载**，改了 `src/main/**` 必须**完全退出 Electron 再起**。判断是否载入新代码：看 `launch-*/env.json` 里 `MinMargin` 是否为 `0.10`。

#### 推送（仅维护者）

```powershell
& E:\Nextwork\.cowork-temp\push_gitlab_model_router.ps1
```

> 该 push 脚本在 `.cowork-temp`（本机工作目录，**不在版本库**，其余同事无需也无法直接使用）。测试人员只 clone + 拉最新：`git fetch origin model_router && git pull`。

#### 打包前置守则（2026-11-12 实战固化，`npm run dist:win:test` 前必做）

> 下午在该机出包连踩三个坑，全部固化为三条前置；漏任何一条都会在中途挂掉且可能半途损坏 vendor。

1. **完全退出 dev**：任何 NextWork/Electron 实例都会锁 `vendor/openclaw-runtime/win-x64`，而 runtime pack 是**先删后建**——被锁即中断，且半途残缺。

2. **先摘 9 个自指 junction**（扩展的 `node_modules\openclaw` 指回 runtime 根，目录成环会让 rm 失败留渣）：

   ```powershell
   Get-ChildItem 'E:\Nextwork\nextclaw-model-router\vendor\openclaw-runtime\win-x64' -Recurse -Attributes ReparsePoint -ErrorAction SilentlyContinue | ForEach-Object { cmd /c rmdir $_.FullName }
   ```

3. **把 TEMP 与下载缓存迁出 C 盘**（本机安全策略会拦截 esbuild.exe / app-builder.exe 等未签名工具进程写 C 盘用户目录——症状是 `Access is denied`，目录本身的 ACL 正常、手工可写，纯按进程拦）：

   ```powershell
   $env:TEMP='E:\Nextwork\.cache\build-tmp'; $env:TMP=$env:TEMP; $env:TMPDIR=$env:TEMP
   $env:ELECTRON_CACHE='E:\Nextwork\.cache\electron-cache'; $env:ELECTRON_BUILDER_CACHE='E:\Nextwork\.cache\eb-cache'
   ```

三条就位后 `npm run dist:win:test` 全绿（2026-11-12 16:05 实证：`NextWork-Test-Setup-1.1.1-x64-20261112155814.exe`，570MB，OpenClaw 2026.8.1 @ HEAD `4a3c2744`）。

### B.3 观测注意事项

- **routing-ledger 延迟 flush**：台账数据是缓冲后延迟落盘——会话进行中读文件永远是 0 字节（13 号曾因此误诊「台账写不出」）。**等会话结束几分钟后再读**；dev 进程被杀没等到 flush 才会真丢数据（详见附录 A 第 11 条）；
- **`%APPDATA%\NextWorkTest` 无空格**——与 exe 名 `NextWork Test` 不同，别找错目录；
- **日志与台账都按天分片**（`main-YYYY-MM-DD.log` / `ledger-YYYYMMDD.jsonl`），跨天测试注意切文件；
- **报障三件套**：`logs\main-*.log` + `routing-ledger\ledger-*.jsonl` + 复现步骤（发什么消息、预期什么、实际什么）。
