# 冷启动攻坚：config-snapshot 被完整读 4 遍的根因分析与补丁方案

日期：2026-09-11
范围：openclaw v2026.8.1 引擎（`D:\oc8\openclaw\src\` 与 vendored `d:\Development\项目\zoeclaw\newElectron1\openclaw\src\` 两树已 diff 核实一致，下文行号两树通用）
实测依据：`C:\Users\cy599\AppData\Roaming\NextWorkDev\openclaw-8.1\logs\gateway-2026-09-10.log`（8.1 dev state 目录）、`electron-smoke.log`、state DB 直查

## 0. 结论先行

1. **4 遍不是 bug 重复读，是 4 个不同语义边界的读**（首读 → lease 下复检 → state-dir 迁移后重读 → 收敛后终读）。它们都走 `readDoctorConfigPreflightSnapshot`，每遍都完整做 file→hash→parse→includes→env→validate(含插件元数据派生)→materialize→observe。
2. **"快路径"的真相：引擎根本没有持久的 snapshot 读缓存。** 18:20 那场 8ms 是"当天的插桩调试 bundle"里一个 preflight 跳过插件元数据的临时 hack（日志里有 `[dx] legacy-skip no-metadata branch`），叠加"只触发 1 遍读"的 checkpoint 命中。`config-journal-fingerprint.key` 只是审计日志的 HMAC 密钥（18:20 首次 observe 时创建），与读缓存无关。
3. **每场全量的真正根因（已实锤）：startup-migration checkpoint 从来没有被写进去过。** 8.1 state DB 的 `schema_meta` 里只有一行 `primary`，没有 `startup-migrations` / `state-migrations`。原因是 bundle 形态的运行时里 `resolveStartupMigrationBuildIdentity()` 永远返回 null——三个候选路径 `./build-info.json`、`../build-info.json`、`../../dist/build-info.json` 相对 `vendor\openclaw-runtime\win-x64\gateway-bundle.mjs` 全都不存在（真实文件在 `win-x64\dist\build-info.json`，恰好不在候选列表里）。`formatStartupMigrationCheckpoint` 拿到 null 就静默 return，**成功跑完全量也不落 checkpoint**。22:51 的 ReferenceError 崩溃循环发生在 preflight 之后的 sidecars 阶段，不是 checkpoint 缺失的原因（23:57 那场成功跑完，同样什么都没写）。

---

## 1. 四个调用点表（`src/commands/doctor-config-preflight.ts`）

网关启动链：app spawn `openclaw gateway --bind loopback --port …`（bare gateway，`src/main/libs/openclawEngineManager.ts:1097`）→ CLI `ensureConfigReady`（`src/cli/program/config-guard.ts:218`）→ `runDoctorConfigPreflight({migrateState:true, migrateLegacyConfig:false, requireStartupMigrationCheckpoint:true, …})`（config-guard.ts:254-272）。

日志行 `cli.bootstrap.config-snapshot` 由 `measureDoctorConfigPreflightStep("config-snapshot", …)`（doctor-config-preflight.ts:246-257 → doctor-config-preflight-measure.ts:6-23）产生，**每次执行 `readConfigSnapshotForPreflight` 就打一行**，所以 4 行 = 4 次执行。

`readConfigSnapshotForPreflight(allowCurrentPluginMetadata = true)` 内部参数（→ `readDoctorConfigPreflightSnapshot`，doctor-config-preflight-plugin-index.ts:32-73）：

- `allowCurrentPluginMetadata`：`true` 复用进程级 PluginCache；`false` 强制 `createPluginCache()`（全新 operation cache，**故意**重新派生全部插件元数据——"跨 lease/变更边界不复用旧事实"）
- `includePluginMetadata = Boolean(migrationCheckpoint) || options.preparePluginMetadataSnapshot === true`：网关启动恒为 true → 走 `readConfigFileSnapshotWithPluginMetadata`，产出 `pluginMigrationFingerprint`
- `preparePluginMetadataSnapshot`：config-guard 路径不传 → false（`completeDoctorPluginMetadataSnapshot` 跳过）
- `skipPluginValidation`：仅 `OPENCLAW_UPDATE_IN_PROGRESS` 时 true

23:57 场实际执行的 4 遍（同一天 22:49 场是 5 遍，多出的第 4 遍见下表末行）：

| # | 日志耗时 | 位置 | 所在分支 | 触发条件 | allowCurrentPluginMetadata | includePluginMetadata | 语义 |
|---|---|---|---|---|---|---|---|
| 1 | 7130.8ms | doctor-config-preflight.ts:289 | `if (migrationCheckpoint)` 首读 | migrationCheckpoint 已加载（网关启动必然） | **true**（默认） | true | 首次读取，为 checkpoint identity 提供输入 |
| 2 | 913.2ms | doctor-config-preflight.ts:202（`ensureStartupMigrationLease` 内） | 拿到 startup-migration lease 之后 | shouldRecordState ∨ shouldRecordStartup ∨ shouldPersistRefreshedPluginIndex（**checkpoint 缺失/不匹配时恒真**） | false | true | TOCTOU 复检："别的进程可能在我们读和拿锁之间把活干完了"，刷新所有 checkpoint 输入 |
| 3 | 901.5ms | doctor-config-preflight.ts:321 | `if (!configSnapshotRead ∥ stateDirMigrations)` | stateDirMigrations 加载（= shouldRecordStateCheckpoint 为真时） | `!stateDirMigrations` → **false** | true | legacy state 迁移可能把持久化插件索引挪进 canonical state root，重读让后续 checkpoint 命名最终 inventory |
| 4 | 1263.9ms | doctor-config-preflight-startup.ts:119（经 :655 传入的回调） | `completeStartupMigrationPreflight` 收敛终读 | shouldRecordStartupCheckpoint && snapshot.valid | false | true | `runStartupUpgradeConvergence` 之后复读，比对 identity 未漂移（漂移则 throw） |
| (5) | 530.3ms（22:49 场） | doctor-config-preflight.ts:621（`readPersistedSnapshot` 回调） | `persistRefreshedPluginIndex` 内 | 首次派生的插件索引被持久化后（registrySource === "derived"） | false | true | 验证持久化后的 durable 索引被 registry selector 接受（registrySource 变 "persisted"） |

另有两个修复场景的潜在调用点（本场未触发）：:331/:340（invalid config 恢复后重读）、:597（`commitStartupConfigRepair` 改写配置后重读）——全部 `allowCurrent=false`。

**成本结构**（[bs]/[pm] 插桩日志实测，18:20 场）：单遍纯 IO 段（file+hash+parse+includes+env）仅 ~1-5ms；贵的是 `validate` 段内的**插件元数据派生**（冷 2054ms/registry 扫描 605ms、每遍 operation-cache 重建 ~0.35-1.3s）。首遍 7130ms 还包含冷模块图 + 首次派生；**且首遍没有命中 `gateway-run-select-environment`（2321ms，早已派生过同样元数据）留下的进程缓存**——疑点见 §3.3。

## 2. `readConfigFileSnapshotInternal` 各 measure 段可复用性（`src/config/io.snapshot.ts:60-398`）

判据："纯函数于输入"= 输入完全由 (configPath, raw, env, 插件索引状态) 决定，且无外部副作用；"必须重读" = 依赖外部可变状态。

| measure 段 | 行号 | 输入 | 纯/副作用 | 同 (configPath+rawHash+env指纹) 下可否复用 |
|---|---|---|---|---|
| `config.snapshot.read.file` | 116-118 | configPath | 读文件（**这就是新鲜度检查本身**） | 必须每次执行（但只要 0.3ms） |
| `config.snapshot.read.hash` | 119 | raw | 纯 | 必须执行（是缓存 key 的原料，0.1ms） |
| `config.snapshot.read.parse` | 122-124 | raw | 纯（JSON5 parse） | **可复用**（0.3ms，省了也没多少） |
| `config.snapshot.read.includes` | 149-163 | parsed + include 文件内容 | 读 include 文件（外部状态） | include 文件 hash/mtime 不变则可复用（0.5-2ms） |
| `config.snapshot.read.env` | 190-192 | resolved + **process.env** | **副作用**：`applyConfigEnvVars` 会把 config 的 env 块写进 process.env，并留 envSnapshotForRestore | **不可盲复用**：依赖 process.env 当前值；env 敏感指纹（见下）不变时结果一致。0.1-2.2ms |
| `config.snapshot.read.validate` | 218-226 | effectiveConfigRaw + env + **插件索引/插件目录**（经 `createValidationPluginMetadataSnapshotLoader` → `resolveConfigWidePluginMetadataSnapshot`） | 派生插件元数据：读 SQLite 持久索引、扫插件目录、parse manifest（**大头，0.35-7s**） | **可复用**，条件 = rawHash + env 指纹 + 持久化索引指纹 + 插件根目录 stat 都不变 |
| `config.snapshot.read.recover-suspicious` | 284 | 仅 `recoverSuspicious=true`（gateway pre-bootstrap 路径才开） | 有备份副作用 | 预检路径不启用，不涉及 |
| `config.snapshot.read.materialize` | 321-327 | validated.config + manifestRegistry | 纯 | **可复用**（0.2-1.8ms） |
| `config.snapshot.read.observe` | 328 → io.snapshot-shared.ts:72-81 → io.observe | snapshot | **副作用**：写 config journal 审计（SQLite upsert，`config-journal-snapshot.ts:179`）+ config health | 幂等 upsert，同 rawHash 同 fingerprint 重写无净变化；可重跑（0-4ms）也可跳过 |

结论：**9 段里只有 file/hash 是"必须每次真执行"的新鲜度门闩，其余全部可按 (configPath, rawHash, includeHashes, envFingerprint, 插件索引指纹) 复用**。env 指纹应直接复用引擎现成的 `resolvePluginMetadataEnvFingerprint`（`src/plugins/plugin-metadata-snapshot.ts:68-82`，12 个 env 键 + install roots），它就是插件元数据缓存的既有失效键。

另注意 `readConfigFileSnapshotWithPluginMetadata`（io.snapshot.ts:412-435）在读完后若 snapshot 有效还会补一次元数据 load；以及 `addDoctorLegacyIssues`（doctor-config-preflight-plugin-index.ts:58/64）——都是纯函数于 (snapshot, pluginMetadataSnapshot)。

## 3. "快路径"机制

### 3.1 引擎真正的跨进程快路径 = startup-migration checkpoint（不是 journal fingerprint）

`src/infra/startup-migration-checkpoint.ts`：

- checkpoint 存 state DB（`state/state/openclaw.sqlite` 的 `schema_meta` 表），两个 key：`startup-migrations`、`state-migrations`；值 = `VERSION \n "3" \n buildIdentity \n effectiveConfigFingerprint \n pluginDoctorConfigFingerprint \n pluginMigrationFingerprint`（:213-236）。
- `needsStartupMigrationCheckpoint` / `needsStateMigrationCheckpoint`（:295-326）：现值 ≠ 期望值 → true → 触发 lease（读#2）、stateDirMigrations（读#3）、converged 终读（读#4）。
- 命中时（现值 == 期望值）：shouldRecord* 全 false → **只执行读 #1 一遍**，state-migrations-import / state-dir-migrations / plugin-convergence(重版) / converged 终读全部跳过。18:20 的 8ms、17:31 smoke 的 49.3ms 都是"单遍读"形态。
- 指纹构成（doctor-config-preflight-checkpoint.ts:7-26）：`effectiveConfigFingerprint` = `hashRuntimeConfigValue(effectiveConfig)`（stable stringify + sha256，内容派生，进程间稳定）；`pluginMigrationFingerprint` = 插件元数据快照的 `configFingerprint`。**config 内容变（app config-sync 改写 openclaw.json 且内容有变）→ 指纹变 → checkpoint 判陈旧 → 全量一遍（这是设计上的正确行为）**；内容不变的重写（rawHash 相同）不影响。
- `config-journal-fingerprint.key`：`src/config/config-journal-snapshot.ts:33-75`——32 字节 HMAC 密钥，只用于 journal 审计记录里对 authored config 做叶级指纹（diff 基线/脱敏）。**与读性能无关**。它 18:20 出现只是因为那是该 state 目录第一次 observe 落 journal。

### 3.2 为什么 checkpoint 从来没写进去（实锤）

- 直查 8.1 state DB：`schema_meta` 仅 `primary`（schema 版本行，18:20 建 DB 时写）；**无任何 migration checkpoint 行**。`state_leases` 为空（崩溃循环没有留下死锁）。
- 写入点存在且被调用了：`completeStartupMigrationPreflight`（doctor-config-preflight-startup.ts:137-146）→ `recordSuccessfulStartupMigrations` → `recordSuccessfulMigrationCheckpoints`（startup-migration-checkpoint.ts:489-537）。但 :500-505：

```ts
const checkpoint = formatStartupMigrationCheckpoint({ buildIdentity, identity, version });
if (checkpoint === null) { return; }   // ← 静默 no-op
```

- `formatStartupMigrationCheckpoint`（:213-236）在 `buildIdentity === null` 时返回 null。`resolveStartupMigrationBuildIdentity`（:124-146）用 `createRequire(import.meta.url)` 依次试 `./build-info.json`、`../build-info.json`、`../../dist/build-info.json`。
- bundle 形态下 `import.meta.url` = `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs`，三个候选解析为：
  - `vendor/openclaw-runtime/win-x64/build-info.json` ❌（不存在）
  - `vendor/openclaw-runtime/build-info.json` ❌（不存在）
  - `vendor/openclaw-runtime/dist/build-info.json` ❌（不存在；真实文件在 `vendor/openclaw-runtime/win-x64/dist/build-info.json`，即 `./dist/…`，**不在候选列表**）
- 已从 bundle 二进制里抽出对应函数核实（`shm` = `resolveStartupMigrationBuildIdentity`，候选数组一字不差）。
- 后果链：buildIdentity=null → checkpoint 永远写不进 → `needs*` 恒 true → 每场 4-5 遍全量。**与 22:51 崩溃循环无关**（崩溃在 sidecars 阶段、preflight 之后；且 23:57 成功场也没写入），与 app 改写 openclaw.json 也无关（那只在内容真变时才额外失效一次本来就不存在的 checkpoint）。

### 3.3 18:20 的 8ms 到底是什么 + 首遍 7130ms 的未解项

- 18:20（含 17:31 smoke、19:09 前所有场）跑的是**当天的插桩调试 bundle**（带 `[bs]`/`[pm]`/`[dx]` 标签；现 vendor bundle 已 grep 证实 0 个 `[dx]`，即 19:09→22:49 之间换回了干净 bundle）。`[dx] enter … includePlugin=false` + `[dx] legacy-skip no-metadata branch` 证明当时 preflight 读走了"不带插件元数据"的临时分支——**这不是引擎的生产行为，不能当"快路径命中"的基线**。但它侧证了：单遍无元数据读 = 8ms；单遍带元数据但进程缓存命中（`cli.config-snapshot 8.2ms`/49.7ms，gateway 自身读）≈ 8-50ms。
- 未解项：23:57 场 `gateway-run-select-environment`（2321ms，已冷派生插件元数据、idx≈59-72）之后，preflight 读 #1（allowCurrent=true）**没有**命中其留下的进程 PluginCache（否则应是几十 ms 而非 7130ms）。领先假设：pre-bootstrap（:300.7ms，含 `applySelectedConfigEnv` + `loadGlobalRuntimeDotEnvFiles`）在两读之间改写了 process.env / env 替换结果，导致 `resolvePluginMetadataSnapshotCacheKey`（env 指纹/policy/workspaceDirs）失配。备选：isolateEnv 克隆与 process.env 的键值差。**验证法见 §6.3**。此项不影响方案 A/B 的正确性，只影响 B 的收益下限估计。

## 4. 方案 A：4 遍合并（preflight 内 memo 派生结果）

思路：**新鲜度门闩保留、派生结果复用**。每次调用仍真读文件（file+hash，几 ms）+ 校验 include/索引指纹；只有当 (configPath, rawHash, includeHashes, envFingerprint, 插件索引指纹) 全部一致时，直接返回缓存的 `{snapshot, pluginMigrationFingerprint, pluginMetadataSnapshot}`。

### 改动点与锚点

1. `src/commands/doctor-config-preflight.ts:246-257`——`readConfigSnapshotForPreflight` 闭包内加 preflight 级 memo（作用域=一次 `runDoctorConfigPreflight`，不进模块级全局，避免跨命令污染）：

```ts
// 伪代码 diff
const snapshotMemo: {
  key: string; result: DoctorConfigPreflightPluginSnapshotRead;
} | undefined;

const readConfigSnapshotForPreflight = async (allowCurrentPluginMetadata = true) => {
  // ① 廉价门闩：真读文件算 hash + include stat + env 指纹 + 索引指纹
  const gate = await computeSnapshotReuseGate();   // readFileSync+hashConfigRaw (~1ms)
  if (snapshotMemo && gateEquals(snapshotMemo.key, gate)) {
    return snapshotMemo.result;                    // 复用（observe 可选择重跑，见风险）
  }
  const result = await measurePreflightStep("config-snapshot", () =>
    readDoctorConfigPreflightSnapshot({ ... }));    // 原全量路径
  snapshotMemo = { key: gateFrom(result), result };
  return result;
};
```

2. `src/commands/doctor-config-preflight-plugin-index.ts:32`——`readDoctorConfigPreflightSnapshot` 的 params 增加 `reuseGate`/`memo`（或把 memo 放这一层，二选一；放调用闭包更能感知 lease 边界）。
3. 门闩原料（全部现成 API）：
   - `hashConfigRaw`（io.read-helpers.ts:37-44）
   - `snapshot.includedPaths` 逐个 stat（mtime+size）
   - `resolvePluginMetadataEnvFingerprint(env)`（plugin-metadata-snapshot.ts:77-82）
   - 持久化插件索引指纹：`plugin_state_entries` 表 `plugins.installedIndex` 行的 revision/updated_at（installed-plugin-index-store.ts:28、:179），一次小 SELECT
   - （可选加固）`listAgentWorkspaceDirs` 下的插件根目录 stat
4. `completeStartupMigrationPreflight` 回调（doctor-config-preflight-startup.ts:119）与 `readPersistedSnapshot`（doctor-config-preflight.ts:621）**显式绕过 memo**（`bypassMemo: true`）：前者是 identity 终检、后者刚持久化了索引，语义上必须真读。

### 哪些字段必须"重算"

- 门闩本身：file 读 + hash（每遍照做，~1ms）
- `observe`：建议命中时仍重跑（0-4ms，journal 是幂等 upsert）——保住 config health/journal 语义；跳过也可接受但要写明
- env 副作用（`applyConfigEnvVars` 改 process.env）：命中时跳过是安全的——同样 raw 在本进程早已应用过一次，重复应用是幂等的；envSnapshotForRestore 只被写路径消费，预检不用

### 风险评估（哪个调用方语义会变）

- 读 #2（:202，lease 边界）：原语义"不信任 pre-lease 的事实"。memo 把信任边界换成"输入指纹不变则信任"。**lease 本身就是互斥其它 startup 写者的协议**，config 文件真被外部改 → rawHash 变 → miss；索引被改 → 索引指纹变 → miss。残余风险：外部进程**绕过 lease** 直接改插件 manifest 文件内容（不动索引、不动 config）——当前代码能靠重派生发现，memo 后发现不了。缓解：门闩加插件根目录 stat，或接受（改 manifest 不动索引的场景在生产里仅限手工操作）。
- 读 #3（:321）：stateDirMigrations 若真的搬了索引 → 索引指纹变 → miss ✓；纯 no-op 迁移（本场 0.8ms）→ hit，正是收益来源。
- 读 #4（:119，converged identity 比对）：hit 时 identity 必然相等（同一对象），比对退化为恒真——与"通过"等价，语义保持。**必须排除** convergence 期间真实装了插件的场景：`runStartupUpgradeConvergence` 会改索引 → 指纹变 → miss ✓（这就是为什么索引指纹必须在 key 里，不能只放 rawHash）。
- 读 #5（:621）：已要求显式 bypass。
- 读 #1：不受影响（memo 由它建立）。

### 预期收益与验证

- 收益：读 #2-#4（+#5）从 ~0.9/0.9/1.3（/0.5）s → ~10ms。慢场段从 ~10.2s → **~7.2s**（首遍 7130ms 保留——A 不动冷首遍）。A 单独不解决"每场全量"，只消重复。
- 验证：同一 state 连续两场启动，日志应出现第 2-4 行 `cli.bootstrap.config-snapshot` 掉到 `<20ms`；`config.snapshot.read.validate` 段（若接了 io 级 measure）只在第 1 遍出现。回归用例：`doctor-config-preflight.state-migration.test.ts` 全绿（尤其 identity-changed / persisted-index 用例）。

## 5. 方案 B：checkpoint 复标（让快路径真正存在）

### B0（推荐先打，零引擎码改动，只动打包脚本）

把 `build-info.json` 放到 bundle 的 createRequire 能找到的位置。`scripts/build-openclaw-runtime.sh` 在 runtime 同步段加一行拷贝：

```bash
# 伪代码 diff（同步/解包 win-x64 后）
cp "$OUT_DIR/dist/build-info.json" "$OUT_DIR/build-info.json"
#   OUT_DIR = vendor/openclaw-runtime/win-x64；即拷到 gateway-bundle.mjs 旁边，
#   命中候选 "./build-info.json"
```

生效链：buildIdentity = builtAt（如 `2026-09-08T19:19:35.782Z`）→ 首个成功场在 `recordSuccessfulStartupMigrations`（startup-migration-checkpoint.ts:545-552）真正落 `startup-migrations` + `state-migrations` 两行 → 下一场 `needs*` 全 false → **只读 1 遍**、无 lease、无 state-dir-migrations、无 converged 终读（plugin-convergence 退化为轻量 `refreshStartupPluginQuarantine`）。

- 崩溃循环为何打不掉它（以及它会打掉什么）：记录点在 preflight 最末（`completeStartupMigrationPreflight`），22:51 式崩溃发生在 sidecars 阶段（之后），不影响记录；真正会跳过记录的是 preflight 中途崩溃/identity 漂移/warnings——这是**故意的**（只认证完整成功的迁移）。每场配置真变更（app config-sync 写入内容变化）也会失配一次 → 该场全量 → 重记录——同样是正确行为。runtime 重新构建（builtAt 变）也会失效一次（防 stale code，:122-123 注释原话）。
- 收益估计：稳态（config 内容不变）回到单遍读。单遍成本取决于 §3.3 的缓存命中问题：命中 → 8-50ms/场；未命中（仍要派生元数据）→ ~2s/场。**即使最坏情况，B0 也把 10.2s 砍到 ~7.2s（去掉 3 遍重读），最好情况砍到 ~2s**。
- 风险：极低。build-info.json 的 builtAt 参与 checkpoint 身份是引擎设计内行为；文件多了 1KB。唯一注意：**别在每次 app 启动时重写这个文件**（builtAt 变 → 每场失效一次）；只在 runtime 同步/构建时写。

### B1（引擎侧加固，可选，按"引擎问题协作方式"记忆——只提案，动不动用户定）

`src/infra/startup-migration-checkpoint.ts:127-131` 候选数组补两个路径 + 一个 env 兜底：

```ts
for (const candidate of [
  "./build-info.json",
  "../build-info.json",
  "../../dist/build-info.json",
  "./dist/build-info.json",          // ← bundle 布局（win-x64/dist/）
  "./runtime-build-info.json",       // ← app 构建脚本本来就写这个（build-openclaw-runtime.sh:245）
]) { ... }
// 兜底：env OPENCLAW_BUILD_IDENTITY 显式注入（打包方声明自己）
```

收益同 B0，但一次引擎发版才生效；B0 可以立即生效。两者不冲突（B1 落地后 B0 的拷贝可留作 belt-and-suspenders）。

### 验证法（B）

1. 打 B0 后跑一次完整启动（确认 `sidecars.ready`）。
2. 直查 DB：`SELECT meta_key FROM schema_meta` 应出现 `startup-migrations` 和 `state-migrations` 两行（值含 6 段 `\n` 连接的身份串）。
3. 再启动一场，看日志：
   - `cli.bootstrap.config-snapshot` 只出现 **1 行**，且 `cli.bootstrap.state-migrations-import`、`state-dir-migrations`、`plugin-convergence-import`/`plugin-convergence`（重版）不再出现；
   - 该行耗时：进程缓存命中 → **≤50ms**（对齐 18:20/17:31 形态）；未命中 → ~2s（此时追加 §6.3 的排查）。
4. 反向验证失效路径：手改 openclaw.json 一处内容再启动 → 应回到全量 4 遍 + 结尾重落 checkpoint；改回 → 又单遍。

## 6. 附：验证与后续排查工具箱

### 6.1 A+B 组合预期

| 场景 | 现状 | A 后 | B 后 | A+B 后 |
|---|---|---|---|---|
| 稳态（config 未变、checkpoint 有效） | 不存在此路径 | 4→4 遍（A 无从发力，因 B 未修时 checkpoint 恒失效） | **1 遍**，8ms-2s | 1 遍，同左 |
| config 真变更 / 重建 runtime 后首场 | 10.2s+ | ~7.2s | ~7.2s（首场本就该全量，末尾落 checkpoint） | **~7.2s**，但下一场即回单遍 |
| 崩溃循环中每场 | 10.2s+ | ~7.2s | 10.2s+（设计如此：未完成的迁移不认证） | ~7.2s |

### 6.2 不动引擎的临时止血（可选）

app 侧（`openclawEngineManager.ts` spawn 前）没法直接喂 buildIdentity——引擎没有读 env 的兜底（这正是 B1 要补的）。所以止血只有 B0（放文件）一条路，且它本来就不改引擎码。

### 6.3 待一次插桩确认的遗留问题（§3.3）

`gateway-run-select-environment` 已冷派生元数据，preflight 读 #1 仍全量重派生（差 ~4.8s）。确认法：临时在 `resolveConfigWidePluginMetadataSnapshot`（io.plugin-metadata.ts:55）入口打 `[pm] key=<resolvePluginMetadataSnapshotCacheKey 前 8 字符> env=<resolvePluginMetadataEnvFingerprint 前 8 字符>`，对比 select-environment 读与 preflight 读 #1 的两个 key；不一致 → 坐实 pre-bootstrap 的 env 应用改了指纹 → 再决定是修 env 应用顺序还是让 select-environment 也走 isolateEnv 之外的路径。此项修好，B 的最好情况（单遍 8-50ms）才稳。

### 6.4 本次用到的实测证据索引

- 23:57 场 4 遍 + 全步骤交错：`openclaw-8.1/logs/gateway-2026-09-10.log` 行 2095-2124（15:57:31-15:57:53 UTC）
- 22:49 场 5 遍（含 plugin-index-persistence + readPersistedSnapshot）：同文件行 1370-1405；22:50/22:51 崩溃循环：行 1489-1672（`sidecars failed to start: ReferenceError: loadAndActivateRootPluginRegistryDeferred is not defined`，崩溃点在 preflight 之后）
- 18:20 快场单遍 8.4ms + `[dx]/[bs]/[pm]` 插桩：同文件行 1-80
- checkpoint 缺失直查：`openclaw-8.1/state/state/openclaw.sqlite` `schema_meta` 仅 `primary`、`state_leases` 空
- buildIdentity 路径缺口：`vendor/openclaw-runtime/win-x64/` 下三候选全缺、真实文件在 `win-x64/dist/build-info.json`；bundle 内 `shm` 函数反汇编核对
