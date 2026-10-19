# 冷启动嫌疑 2：app 侧 config-sync 每次启动改写引擎 openclaw.json 的查证与修复方案

- 日期：2026-09-11
- **实施状态（0911 上午）：B1 已落地，含两环**——①三个 loopback 服务固定候选端口（47880-47888，冲突回退 `listen(0)`）；②两个 secret（LOBSTER_PROXY_TOKEN / LOBSTER_MCP_BRIDGE_SECRET）持久化到引擎 state 目录（`stableLoopbackSecret.ts`）。09:54 验收场暴露端口稳了但 secret 每场随机仍翻检查点，补刀 ② 后见 §7/§8。
- 结论先行：**app 每次启动都会写 openclaw.json，且每场至少写 2 次**。写盘本身有"内容不变则跳过"的守卫，但守卫永远判"变了"——因为配置里嵌了**两个每场必变的临时端口号**（token 代理端口 + MCP bridge 端口）。引擎侧判定"配置变更"用的是**内容 hash（文件字节 sha256 / 解析后配置的稳定序列化 hash），不是 mtime**。
- 修复建议：**方案 B1（三个 loopback 服务改固定端口）是唯一能同时喂饱引擎两层判据的方案**，预期把每场必触发的引擎全量迁移预检（config-snapshot×4 ≈ 10.2s）压回热路径（几十～几百 ms 级）。

---

## 1. 结论一：是否每次启动都写盘？——是（有守卫，但守卫必判"变"）

### 1.1 写盘函数与调用链

| 环节 | 位置 |
|---|---|
| 写盘核心函数 | `OpenClawConfigSync.sync()` — `src/main/libs/openclawConfigSync.ts:2083` |
| 组装最终内容并落盘 | `openclawConfigSync.ts:3260`（`nextContent` 序列化）→ `:3276-3287`（内容比对守卫）→ `:3337-3341`（`atomicWriteFile` 写入，实现在 `:4119-4147`，tmp+rename 原子写） |
| 启动链路第 1 次调用 | `main.ts:16090` `syncOpenClawConfig({ reason: 'startup' })`（在 `startOpenClawTokenProxy` `main.ts:15877` 与 `startCoworkOpenAICompatProxy` `main.ts:16024` 之后） |
| 启动链路第 2 次调用 | `main.ts:16098` `void ensureOpenClawRunningForCowork()` → `ensureRunningForCowork` 内 `main.ts:2659` `syncOpenClawConfig({ reason: 'ensureRunning:mcpConfig' })`（此前 `bootstrapOpenClawEngine` 在 `main.ts:2538` 先启动了 AskUser bridge） |
| 引擎 spawn 时机 | 两次 sync 都在 `manager.startGateway()`（`main.ts:2579` / `2669`）**之前**完成 |
| 入口包装 | `_syncOpenClawConfigImpl`（`main.ts:3201`）→ 排队执行 `syncOpenClawConfig`（`main.ts:3498`） |

另有低配路径 `writeMinimalConfig`（`openclawConfigSync.ts:4155`），同样有内容比对守卫（`:4203-4218`），只在无模型配置时走。

### 1.2 写的内容是什么、每场变什么

`sync()` 把整份受管配置（gateway/models/memory/agents/skills/plugins/channels/bindings/session/cron/meta…）全量序列化重写。`meta` 由 `stampConfigMeta`（`:1952-1967`）打戳——**只写 `meta.lastTouchedVersion`（版本号字符串，稳定）**，不是时间戳，不构成波动源。

真正的每场必变字段（三个落点、两个端口）：

| 字段 | 写入位置 | 端口来源 | 端口性质 |
|---|---|---|---|
| `models.providers.lobsterai-server.baseUrl` = `http://127.0.0.1:<port>/v1` | `openclawConfigSync.ts:929-930`（descriptor `normalizeBaseUrl`）、`:2245-2253`（server 模型注入） | `getOpenClawTokenProxyPort()` — `openclawTokenProxy.ts:129`，服务 `listen(0, ...)`（`openclawTokenProxy.ts:83`） | **OS 随机分配，每场不同** |
| 走兼容代理的 provider（copilot/自定义等）`baseUrl` | `openclawConfigSync.ts:1077`（`resolveRuntimeBaseUrl`）、`claudeSettings.ts:923` | `getCoworkOpenAICompatProxyBaseURL()` — `coworkOpenAICompatProxy.ts:3104`，服务 `listen(0)`（`:3041`） | **OS 随机分配，每场不同** |
| `plugins.entries['ask-user-question'].config.callbackUrl`、`plugins.entries['lobster-media-generation'].config.callbackUrl` = `http://127.0.0.1:<port>/askuser` | `openclawConfigSync.ts:2737-2748`、`:2750-2762` | `McpBridgeServer.start()` — `mcpBridgeServer.ts:189`（`findFreePort()`，`listen(0)` 于 `:443`） | **OS 随机分配，每场不同** |

实测佐证（`electron-smoke.log`，2026-09-10 17:30 一场启动）：

```
114: syncOpenClawConfig START reason=startup            17:30:47.073
331: top-level changed keys: models,plugins             17:30:47.494   ← 第 1 次写：端口字段变了
332: sync() ok=true changed=true                        17:30:47.523
390: syncOpenClawConfig START reason=ensureRunning:mcpConfig  17:30:47.828
607: top-level changed keys: plugins                    17:30:48.216   ← 第 2 次写：bridge 端口变了
608: sync() ok=true changed=true                        17:30:48.247
```

状态目录佐证（`%APPDATA%\NextWorkDev\openclaw-8.1\state\`，Sep 10 23:57 那场）：
- `openclaw.json` 14036 字节，mtime = 23:57（= 本场 app 启动/写盘时刻）
- `openclaw.json.last-good` 同 14036 字节同 mtime —— 该文件由**引擎**在启动收尾时无条件字节级拷贝提升（`openclaw/src/gateway/server-startup-finish.ts:453` → `promoteConfigSnapshotToLastKnownGood`，`openclaw/src/config/io.observe-recovery.ts:501-549`），与 `gateway-port.json`（引擎监听端口落盘，同 23:57）互相印证时间线：app 先写 → 引擎后读并提升。
- 文件内容里 `baseUrl: http://127.0.0.1:57282/v1`、`callbackUrl: http://127.0.0.1:51402/askuser` 即两个临时端口。

### 1.3 "每次都写"的准确表述

- 写盘调用本身是**有条件的**：`openclawConfigSync.ts:3276-3287` 先 `fs.readFileSync` 读旧文件，`JSON.parse` 后两边都删掉 `meta`，再 `JSON.stringify` 深比较，不同才写。不存在无脑 writeFile。
- 但由于 1.2 的两个临时端口，`models`/`plugins` 两段每场必变 → 守卫每场必判"变" → **每场冷启动至少 2 次落盘**（mtime 跟着 app 启动走）。改写内容 = 新旧两个随机端口号的替换，其余部分字节级不变（JSON.stringify 的 key 顺序由代码构造顺序决定，跨场稳定；引擎侧比对用排序序列化，也不受 key 顺序影响，见 §2）。

---

## 2. 结论二：引擎比的是内容 hash 还是 mtime？——内容 hash（两个层面，都不看 mtime）

引擎（openclaw v2026.8.1，`openclaw/` 源码树）对"配置是否变更"有两层判据：

### 2.1 journal 槽位（config-reload / 外部变更审计层）

- `openclaw/src/config/io.read-helpers.ts:37-44`：`hashConfigRaw(raw)` = **文件原始字节的 sha256**。
- `openclaw/src/config/config-journal-snapshot.ts:17-19`：journal 记录 `{ configPath, rawHash, fingerprintedAuthoredConfig }`（后两者分别是字节 hash 与逐叶子 HMAC 指纹，全部基于内容）。
- 启动比对：`openclaw/src/gateway/config-reload.ts:338-383` —— 上次槽位 `rawHash` ≠ 本次 `initialSnapshotRawHash` → 记 `config.external` 审计 + `diffConfigPaths` 差异路径。**纯内容，无 mtime。**
- **推论：若 app 只碰 mtime 而字节不变（写回完全相同内容），journal 不会判"变更"。**

### 2.2 迁移 checkpoint（doctor 全量预检触发层——嫌疑 2 的主成本所在）

- 触发链：`openclaw/src/commands/doctor-config-preflight.ts`（每次 gateway 启动必跑，即启动 trace 里 `cli.bootstrap.*` 段的出处）→ `needsStateMigrationCheckpoint` → `openclaw/src/infra/startup-migration-checkpoint.ts:295-313`：`readMigrationCheckpoint(env, key) !== checkpoint` 不等 → 判"需要重跑迁移" → 加载执行 `state-dir-migrations / cron-repair / legacy-state-migrations / task-sidecar-migrations` 等全量段（即"全量 doctor 预检"，对应实测 config-snapshot×4 共 10.2s 的大头）。
- 比对内容：checkpoint 身份 = `hashRuntimeConfigValue(effectiveConfig)`（`openclaw/src/commands/doctor-config-preflight-checkpoint.ts:7-26`），实现于 `openclaw/src/config/runtime-snapshot.ts:125-156`——**对 env 变量替换之后的"已解析配置"做 key 排序稳定序列化再 sha256**。
- **两个关键推论：**
  1. 同样不看 mtime；纯内容比对（且 key 顺序无关）。
  2. **比对的是 `${VAR}` 占位符替换后的值**。也就是说：就算把端口改成 `${LOBSTER_PROXY_PORT}` 占位符让文件字节稳定，只要每场注入的真实端口值不同，这一层仍然每场判"变"、全量预检照跑。这是方案取舍的决定性细节（见 §3 B2）。

### 2.3 mtime 在引擎里唯一出现的地方（无害）

`openclaw/src/config/io.observe.ts:23-44` 的 `sameFingerprint` 把 `mtimeMs/ctimeMs/dev/ino` 等纳入健康指纹——但只用于 last-known-good 记账（`updateHealthyObservation` 更新 sqlite health-state），**不触发 doctor/迁移/重启**；可疑恢复触发条件（`io.observe-suspicious.ts:24-44`）是字节量骤降/丢 meta/丢 gateway.mode，同样是内容形状判据。

> 一句话回答任务问题：**mtime 变化 + 内容相同 → 引擎两层判据都不判"变更"；我们这场的问题是内容（端口）真的变了。**

---

## 3. 修复方案（只方案不改码）

### 方案 A：写前比对——已有，非根因，做小幅加固

**现状**：守卫已存在（`openclawConfigSync.ts:3276-3287` 与 `:4203-4218`），设计正确（忽略 `meta`；读写同源所以 `JSON.stringify` key 顺序稳定；引擎侧比对用排序序列化更不怕顺序）。

**可选加固点**：现在比对删掉了 `meta`，而 `meta` 只剩稳定的 `lastTouchedVersion`——可把 `meta` 一并纳入比对（或直接对比 `stampedContent` 全字节），做到"字节级相同绝不落盘、绝对保 mtime"。
- 改动点：`openclawConfigSync.ts:3276-3287`（把 `delete cur.meta; delete nxt.meta;` 移除，改为比对 `stampedContent` 与磁盘字节）。
- 伪代码：
  ```diff
  - const configChanged = (() => { …parse→delete meta→stringify 比较… })();
  + const stampedContent = `${JSON.stringify(this.stampConfigMeta(managedConfig), null, 2)}\n`;
  + const configChanged = currentContent !== stampedContent; // 字节级
  ```
- 风险：低。唯一行为差异是 `meta.lastTouchedVersion` 变化时不再单独触发写（版本变了内容守卫本来也该让它写一次，保留即可：纳入比对后版本升级仍会写，逻辑自洽）。
- **定位**：A 不是本问题的根因修复——内容不变时本来就跳写；内容"每场必变"才是病根。A 顺手做，别指望它出收益。

### 方案 B：变更最小化——消除每场必变的端口（推荐，B1 为主）

#### B1：三个 loopback 服务改固定端口（推荐主打）

让 `openclawTokenProxy` / `coworkOpenAICompatProxy` / `McpBridgeServer` 优先绑**固定候选端口**，仅冲突时回退 `listen(0)`。端口稳定 → `baseUrl`/`callbackUrl` 字节稳定 → sync 守卫判"不变" → **不写盘** → 文件字节与解析值双双稳定 → **journal 层与迁移 checkpoint 层同时安静**（这是唯一同时喂饱 §2 两层判据的做法）。

- 改动点：
  1. `src/main/libs/openclawTokenProxy.ts:83`（`server.listen(0, PROXY_BIND_HOST, ...)`）
  2. `src/main/libs/coworkOpenAICompatProxy.ts:3041`（`server.listen(0, PROXY_BIND_HOST, ...)`）
  3. `src/main/libs/mcpBridgeServer.ts:189` + `:443`（`findFreePort()` 改为固定候选链）
- 伪代码（三个服务同款）：
  ```diff
  - server.listen(0, HOST, () => { …proxyPort = addr.port… });
  + const CANDIDATES = [57090, 57091, 57092]; // 可从 store 配置读默认值
  + const tryListen = (port: number) => new Promise<res|err>(…server.listen(port, HOST)…);
  + for (const port of CANDIDATES) {
  +   const r = await tryListen(port).catch(e => e);
  +   if (!(r instanceof Error) || r.code !== 'EADDRINUSE') { …settle…; return; }
  + }
  + server.listen(0, HOST, () => { …回退随机端口（罕见场景，行为同今天）… });
  ```
- 风险评估：
  - 端口冲突：回退链 3 个候选 + `listen(0)` 兜底，冲突时行为退化为今天的现状（写一次盘），无新增故障面。
  - 多实例并行：第二实例撞端口走回退，得到不同端口 → 一场多写一次盘，与今天持平，无回归。
  - 安全面不变：三者本就只绑 `127.0.0.1` 且带 secret/鉴权，固定端口不改变暴露面（固定端口反而更利于用户侧防火墙规则）。
  - `main.ts:2674-2687` `readConfiguredOpenClawTokenProxyPort`（读回文件解析端口做 stale 检测）：固定端口下恒等通过，零改动。
- 验证：
  1. 连续两次启动（其间不改任何配置），看 `%APPDATA%\...\state\openclaw.json` **mtime 不再跟随第二次启动变化**；app 日志出现 `sync() ok=true changed=false`（`main.ts:3219` 打点）且无 `top-level changed keys` 行。
  2. `sha256sum openclaw.json` 两次启动结果一致。
  3. 引擎 gateway 日志（`OPENCLAW_GATEWAY_STARTUP_TRACE=1`）：启动不再出现 `config.external` 审计；`cli.bootstrap.config-snapshot` / `state-migration-guard` / `state-dir-migrations` 等 config 段总耗时从 ~10.2s 回落到百 ms 内；对照冷启动总时长（基线见 `scripts/perf/`）。

#### B2：端口改 `${VAR}` 占位符（可选加固，单独上无效，必须知晓）

写 `http://127.0.0.1:${LOBSTER_PROXY_PORT}/v1`、`http://127.0.0.1:${LOBSTER_BRIDGE_PORT}/askuser`，真实端口走 `collectSecretEnvVars()`（`openclawConfigSync.ts:3386` 起）注入网关进程 env（app 已有成熟先例：`${LOBSTER_PROXY_TOKEN}`、`${LOBSTER_MCP_BRIDGE_SECRET}` 就是这么玩的）。引擎的 env 替换是**任意字符串字段通用**的（`openclaw/src/config/env-substitution.ts:95-209` `substituteAny` 递归替换所有字符串值；缺失变量只降级为 warning 不崩，`openclaw/src/config/io.snapshot.ts:190-197`）。

- 改动点：`openclawConfigSync.ts:929-930`、`:2245-2253`、`:2737-2748`、`:2750-2762` 改写占位符；`collectSecretEnvVars`（`:3386` 起）追加两个端口 env。
- **决定性限制**：§2.2 已证迁移 checkpoint 比对的是**解析后的值**——占位符解析出的端口每场仍不同 → checkpoint 仍每场翻转 → 全量预检照跑。**B2 单独上线只能让文件字节/journal/last-good 层安静，省不掉 10.2s 的大头。**
- 适配成本：`main.ts:2674-2687` `readConfiguredOpenClawTokenProxyPort` 从文件里 `new URL(...).port` 解析端口会拿到非法值（null）——需改成内存比对（记录上次 sync 注入的端口 vs 当前 proxy 端口）。
- **定位**：作为 B1 的补充——B1 极少数回退随机端口的场景下，B2 能让文件字节依然稳定（只 env 变），把那种场次的写盘也免掉。单独上 B2 = 只修表象。

#### 推荐组合

**B1（必做）+ 方案 A 加固（顺手）+ B2（可选，处理回退场景）**。

### 方案 C：冷热分离——现状已基本如此，附赠一个小优化

现状核查：
- 启动期两次 sync 都在引擎 spawn 前静默完成（`restartIfRunning: false`），登录下发模型等运行期变更走 `syncOpenClawConfig({ restartGatewayIfRunning })` + `waitForOpenClawConfigApply` 热更新/硬重启分级——"静默改写在 spawn 前、只写真变更"的骨架**已经是现状**，C 无需大改。
- 真正登录下发模型这类**实质变更**（server 模型清单变化）落盘后，下一场冷启动引擎判"变"走全量预检——这是**合法变更成本**，B 方案不去动它（也不该动）。

附赠小优化（独立于 B，可单独上）：把 `startAskUserServer()`（`main.ts:2538`，目前发生在第 2 次 sync 之前）**提前到第 1 次 startup sync（`main.ts:16090`）之前**，两场必写的"plugins 段端口变更"就合并进第 1 次写，冷启动写盘从 2 次降 1 次。B1 落地后此优化自动失去意义（两次都不写了），优先级低。

- 改动点：把 `main.ts:2536-2543` 的 AskUser 启动段挪到 `main.ts:16089` 之前（注意 `getMcpRuntime` 此时的可用性——它惰性创建，风险低，验证点见下）。
- 风险：低-中（启动顺序微调，AskUser 服务本来也是"非致命失败"路径 `:2538-2540`）。
- 验证：日志只剩一次 `syncOpenClawConfig START`、一次写盘；AskUser 弹窗功能照常。

---

## 4. 三个方案对照表

| 维度 | A 写前比对 | B1 固定端口 | B2 ${VAR} 占位符 | C 冷热分离/合并 sync |
|---|---|---|---|---|
| 根因命中 | 否（守卫已存在） | **是（唯一同时稳定文件字节与解析值）** | 半（只稳定文件字节） | 否（现状已如此） |
| 引擎 journal 判"变" | 不影响 | **不再判变** | **不再判变** | 不影响 |
| 迁移 checkpoint 判"变"（10.2s 大头） | 不影响 | **不再判变** | **仍判变（解析值变）** | 不影响 |
| 每场写盘次数 | 2（不变） | **0**（无真变更时） | 0 | 1 |
| 改动量 | ~5 行 | 3 个文件各 ~15 行 | 4 处写点 + env 注入 + 读回适配 | 挪一段启动顺序 |
| 风险 | 低 | 低（回退链兜底） | 中（读回逻辑要改） | 低-中 |
| 建议 | 顺手加固 | **主推** | 可选叠加 | 可选（B1 后无意义） |

## 5. 预期收益

- B1 落地后（无真实配置变更的普通启动）：
  - `state/openclaw.json` mtime 不再跟随 app 启动；每场 0 次写盘（现为 2 次）。
  - 引擎 journal 无 `config.external` 审计；迁移 checkpoint 身份恒定 → `needsStateMigrationCheckpoint=false` → `state-dir-migrations/cron-repair/legacy-state-migrations` 等全量段跳过。
  - 按既有实测口径（config-snapshot×4 共 10.2s / 网关段 17~23s），引擎侧配置预检成本回落至热路径（每段几十 ms 级），冷启动网关段预计省 ~10s 量级；叠加既有 bundle/插件优化向 26.8s → ~15s 收敛。
- 残余成本（B1 不解决、属合法开销）：引擎每次启动仍要读+校验配置若干遍（smoke log 里 `config.snapshot.read.validate` 冷态 ~1.5s、后续 ~35-50ms/次）；真实配置变更（登录模型下发、用户开关技能/插件）仍会落盘并在下一场触发一次全量预检——这是引擎设计如此，非 bug。

## 6. 关键证据文件与行号索引（复查用）

app 侧（`D:\Development\项目\zoeclaw\newElectron1\`）：
- `src/main/libs/openclawConfigSync.ts` — sync `:2083`；比对守卫 `:3276-3287`；写盘 `:3337-3341`；atomicWriteFile `:4119-4147`；stampConfigMeta `:1952-1967`；lobsterai-server baseUrl `:929-930`、`:2245-2253`；askUser/media callbackUrl `:2737-2762`；collectSecretEnvVars `:3386`；writeMinimalConfig 守卫 `:4203-4218`
- `src/main/libs/openclawTokenProxy.ts` — `listen(0)` `:83`；port getter `:129`
- `src/main/libs/coworkOpenAICompatProxy.ts` — `listen(0)` `:3041`；baseURL getter `:3104`
- `src/main/libs/mcpBridgeServer.ts` — start/findFreePort `:189`、`:443`；callbackUrl getter `:95-105`
- `src/main/main.ts` — token proxy 启动 `:15877`；compat proxy 启动 `:16024`；startup sync `:16090`；AskUser 先于 bootstrap sync `:2536-2552`；第 2 次 sync `:2659`；读回端口 stale 检测 `:2674-2735`；sync impl `:3201`
- `electron-smoke.log` — `:114/:331/:332`（第 1 写，keys=models,plugins）、`:390/:607/:608`（第 2 写，keys=plugins）

引擎侧（`D:\Development\项目\zoeclaw\newElectron1\openclaw\`）：
- `src/config/io.read-helpers.ts:37-44` — hashConfigRaw（字节 sha256）
- `src/config/config-journal-snapshot.ts:17-19` — journal 槽位结构（rawHash/指纹）
- `src/config/runtime-snapshot.ts:125-156` — stableConfigStringify + hashRuntimeConfigValue（key 排序、解析值）
- `src/commands/doctor-config-preflight.ts` — 启动必跑的 doctor 预检（trace 段 `cli.bootstrap.*` 出处）
- `src/commands/doctor-config-preflight-checkpoint.ts:7-26` — checkpoint 身份 = 解析配置 hash
- `src/infra/startup-migration-checkpoint.ts:295-313` — `needsMigrationCheckpoint`（不等 → 全量迁移路径）
- `src/gateway/config-reload.ts:338-383` — 启动外部变更审计（journal rawHash 比对）
- `src/config/env-substitution.ts:95-209` — `${VAR}` 任意字符串字段通用替换
- `src/config/io.observe.ts:23-44` — mtime 仅入健康指纹（记账，不触发预检）
- `src/gateway/server-startup-finish.ts:453` + `src/config/io.observe-recovery.ts:501-549` — `.last-good` 每次启动无条件字节拷贝

## 7. B1 实施记录（0911 上午落地）

| 落点 | 端口候选 | 改动 |
|---|---|---|
| `openclawTokenProxy.ts` | 47880 / 47881 / 47882 | `listen(0)` → `listenWithLoopbackPortCandidates(...)`；bind 失败经 helper reject；监听后错误照旧 console.error |
| `coworkOpenAICompatProxy.ts` | 47883 / 47884 / 47885 | 同款改造；bind 失败写 `lastProxyError` 后 reject（与原语义一致） |
| `mcpBridgeServer.ts` | 47886 / 47887 / 47888 | `findFreePort()`（探测服务器+竞态窗口）整段删除，直接在真实 server 上走候选链——顺手消掉了"探测到端口又被别人抢"的竞态 |
| 新增 `src/main/libs/loopbackFixedPort.ts` | — | 共享助手：`LOOPBACK_FIXED_PORT_BASES` / `loopbackPortCandidates()` / `listenWithLoopbackPortCandidates()`（EADDRINUSE 逐个下试，全忙回退 `listen(0)`，其他错误 reject） |

设计要点：
- **三段互不重叠**：每个服务独立 3 候选段，跨服务不会互相抢端口（启动顺序无关，端口↔服务映射跨场确定）。
- **低于 49152**：Windows 临时端口区是 49152-65535，OS 随机分配（包括引擎自己的 `listen(0)`）永远不会碰这三段，把"回退随机端口"概率压到只剩"真有别的程序占着"。
- **回退语义 = 现状**：极端冲突下走 `listen(0)`，那一场 sync 判"变"写一次盘、引擎全量预检一场，之后自动复稳——优雅降级不是故障。
- **`readConfiguredOpenClawTokenProxyPort` stale 检测零改动**：固定端口下文件端口恒等于在跑端口，恒过。

验证（B1 落地后）：
1. 单测：`npx vitest run src/main/libs/loopbackFixedPort.test.ts`（首候选命中 / 单忙下试 / 全忙回退 / 三段并发互不干扰 4 用例 + 基础段不重叠断言）。
2. 三服务回归：69/69 通过；`tsc --noEmit -p electron-tsconfig.json` 零错；eslint 干净。
3. 端到端（需重启 dev app 两次）：
   - 第 1 次重启：三服务日志 `[OpenClawTokenProxy] started on 127.0.0.1:47880`、`[McpBridge:HTTP][INFO] McpBridgeServer listening on http://127.0.0.1:47886`；首次因端口从随机→固定算一次内容变更，写一次盘、引擎全量一场（合法变更成本）。
   - 第 2 次重启：app 日志 `sync() ok=true changed=false` 且无 `top-level changed keys` 行；`state/openclaw.json` sha256 与上次一致；gateway 日志 `cli.bootstrap.config-snapshot` 段数量 0、spawn→probe-flipped 回落 4-6s。

## 8. B1 补刀：secret 持久化（0911 上午，验收场暴露的第二环）

**验收场实测（09:54 重启）暴露 B1 不完整**：端口已稳定（47880/47886 两场恒定、文件字节稳定），但引擎仍全量预检、schema_meta 检查点每场重写。追查落定：

- **根因**：迁移 checkpoint 哈希的是 **env 替换后的解析值**（§2.2 的推论 2 的镜像面）。openclaw.json 里 `${LOBSTER_PROXY_TOKEN}`（→ `models.providers.lobsterai-server.apiKey`）与 `${LOBSTER_MCP_BRIDGE_SECRET}`（→ 两个插件的 `config.secret`）解出的真实值来自 app 注入的 env——而这两个值**每次启动随机重生成**：
  - `coworkOpenAICompatProxy.ts`：`proxyAuthToken = crypto.randomBytes(24)`（每 `startCoworkOpenAICompatProxy()`）
  - `mcpRuntime.ts:48`：`bridgeSecret = crypto.randomUUID()`（每 McpRuntime 实例=每场）
  → 解析配置 hash 每场必变 → 检查点恒失效。0911 凌晨实验（tmp-gw-twice.sh）能跑出 2.5s 快路径，恰因裸跑没注入这两个 env（占位符原样保留、两场一致）——实验环境"碰巧稳定"，掩盖了这一环。
- 附带澄清：app 日志每场两次 `changed keys: plugins` 的写盘是"AskUser 桥未起→启动 sync 剥掉 callbackUrl 条目→ensureRunning sync 补回"的振荡（引擎读的是补回后的终态，无害）；它解释 mtime 变化，但不是检查点翻脸的原因。

**修复（同日落地）**：两个 secret 持久化到引擎 state 目录（与 `gateway-token` 同目录同模式——读文件→无则生成→落盘；仅 127.0.0.1 loopback 服务，威胁模型与 gateway-token 一致）：
- 新增 `src/main/libs/stableLoopbackSecret.ts`：`getOrCreateStableLoopbackSecret(filePath)` + 单测 4 用例（生成/复读/空文件重生/自动建父目录）
- `startCoworkOpenAICompatProxy({ authToken })` 可选参数；main.ts 传 `state/cowork-proxy-token`
- `McpRuntimeDeps.bridgeSecret` 可选字段；main.ts `getMcpRuntime()` 传 `state/mcp-bridge-secret`

验证口径不变（§7 末尾），注意**首启会再全量一场**（secret 从随机值换成持久值=合法变更），第二场起才是快路径。若届时仍全量，下一嫌疑是服务端模型列表乱序进 `models.providers.*.models` 数组（数组顺序参与 hash）——届时在 config sync 写入前按 id 排序即可。
