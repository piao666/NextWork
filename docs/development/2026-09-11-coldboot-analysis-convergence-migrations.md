# 冷启动攻坚：`cli.bootstrap.legacy-state-migrations`（1.4s）与 `cli.bootstrap.plugin-convergence`（2.4s）根因分析与补丁方案

- 日期：2026-09-11（分析场：0910 23:57 用户真实会话；对照场：0910 18:20 / 17:31 smoke）
- 结论性质：源码级考证 + 真实 state.sqlite 实证，已钉死根因。按惯例只出方案不改码。
- 关联文档：`docs/development/2026-09-10-engine-lazy-plugin-deferred-startup.md`（上一场把这两段列为"下一刀候选"）、`docs/development/2026-09-11-coldboot-analysis-app-config-sync.md`、`docs/development/2026-09-11-coldboot-analysis-select-environment.md`。

---

## 0. TL;DR（一句话版）

两段共用同一个门闩：**启动迁移检查点（state sqlite `schema_meta` 表）**。我们的 bundle-only 部署布局让引擎拿不到 `build-info.json`（`builtAt`），`resolveStartupMigrationBuildIdentity()` 返回 null → 检查点永远"需要重跑"且**成功后永远写不进去** → 每场启动都全量跑 legacy 状态迁移探测（1.4s）+ 全量插件收敛修复（2.4s）。18:20 场"接近 0"不是检查点在工作，而是 0909 两个强制跳过的热修补丁（forcepristine/nocheckpoint）在兜着——它们在 0910 深夜 lazydefer 补丁里被撤销，全量路径回归，与 22:51 的 ReferenceError 崩溃循环只是时间上重叠（崩溃循环没"打坏"检查点，检查点从来就没工作过：**schema_meta 里至今只有 `primary` 一行，`startup-migrations`/`state-migrations` 两行从未存在**）。

修法（推荐，app 侧零引擎码改）：把 `dist/build-info.json` 拷到 bundle 同级目录（加进现有的 `scripts/openclaw-bundle-assets.cjs` 资产清单即可）。首次启动全量跑一遍并落检查点，此后稳态两段合计 **<100ms**（legacy-state-migrations 整段消失、plugin-convergence 降级为轻量烟测），连带 `config-snapshot` 从 4 遍回落到 1 遍（上一场实测该段 ~10.2s）。

---

## 1. 两段 trace 从哪来、跑在哪

trace 埋点在引擎源码 `openclaw/src/commands/doctor-config-preflight-measure.ts:20`：

```
[gateway] startup trace: cli.bootstrap.<step> <duration>ms total=<total>ms
```

只有 `OPENCLAW_GATEWAY_STARTUP_TRACE` 打开时才输出。`cli.bootstrap.*` 前缀是这段 measure 的固定命名，不是 app 侧包的。

两段都在 Gateway 启动的 **config preflight（预检）** 里，入口 `runDoctorConfigPreflight`（`openclaw/src/commands/doctor-config-preflight.ts:98`），由 CLI 命令引导的 config-guard 调起（`openclaw/src/cli/program/config-guard.ts:251-272`）。对 `openclaw gateway`（无子命令/`run`）命令，预检会带 `requireStartupMigrationCheckpoint: true`（`config-guard.ts:172-179` 的 `shouldRequireStartupMigrationCheckpoint`）——这是两段共同的开关来源。

### 1.1 legacy-state-migrations 段

- 测量点：`doctor-config-preflight.ts:477`（`measurePreflightStep("legacy-state-migrations", ...)` 包着 `autoMigrateLegacyState`，定义在 `openclaw/src/infra/state-migrations.doctor.ts:1147`）。
- 进入条件（三层门，全开才跑）：
  1. `stateDirMigrations` 模块被加载：`doctor-config-preflight.ts:303-308` —— 要求 `migrateState!==false` 且（没有检查点模块 **或** `shouldRecordStateCheckpoint===true`）且 `skipPristineStartupStateMigrations!==true`；
  2. `stateMigrationsAllowed`（`beforeStateMigrations` 守卫通过，`doctor-config-preflight.ts:278-283`）；
  3. `freshConfigGuardAllowed` 且 `stateMigrationInput.cfg` 存在（config 有效到能驱动迁移，`doctor-config-preflight.ts:412-455`）。
- **稳态跳过条件 = `needsStateMigrationCheckpoint()` 返回 false**，即 state sqlite `schema_meta` 里 `state-migrations` 行与 `startup-migrations` 行都和当前 identity 匹配（见 §3）。一旦匹配，`stateDirMigrations` 根本不加载，本段**连同它前面的 `state-dir-migrations`、`cron-repair`、后面的 `task-sidecar-migrations`、plugin-host-link-repair 整个块全部消失**（不是跑得快，是不跑）。

### 1.2 plugin-convergence 段

先分清两个模块（任务要求）：

| 模块 | 作用 | 在启动链路的角色 |
|---|---|---|
| `openclaw/src/cli/update-cli/post-core-plugin-convergence.ts` 的 `runPostCorePluginConvergence` | **真正干活的收敛修复**：清 stale 记录、补缺失安装、修 peer link、payload 烟测 | 启动链路跑的就是它（全量分支） |
| `openclaw/src/commands/doctor/shared/startup-plugin-convergence-plan.ts` 的 `planStartupPluginConvergence` / `configMayRequireStartupPluginConvergence` | **只做判定**：加载安装记录 + 判断配置是否可能需要修复，不修复 | 全量与轻量分支都先跑它当开关（"plugin-plan" 步） |

调用点在 `doctor-config-preflight-startup.ts` 的 `completeStartupMigrationPreflight`（预检收尾）：

- `shouldRecordStartupCheckpoint === true` → `runStartupUpgradeConvergence`（`doctor-config-preflight-plugin-verification.ts:79-146`）→ measure 步 `plugin-plan` → `plugin-convergence-import` → **`plugin-convergence`（实测 2.4s 的就是这步）** → 里面调 `runPostCorePluginConvergence`（`doctor-config-preflight-plugin-verification.ts:88-102`）。跑完还要再读一遍 config snapshot 对账 identity（`doctor-config-preflight-startup.ts:118-134`），对不上直接拒绝 ready。
- `shouldRecordStartupCheckpoint === false` → `refreshStartupPluginQuarantine`（同文件 148-195 行）→ 只跑 `plugin-plan` + `runActivePluginPayloadSmokeCheck`（"plugin-payload-verification" 步），**不修复、不装包、不写盘**，几十 ms 级。
- `plan.required === false`（无任何安装记录且配置不可能触发修复，`startup-plugin-convergence-plan.ts:147-157`）→ 两个分支都直接 no-op。

另外 `pristine-startup-state.ts:19` 也 import 了 plan 版本的 `configMayRequireStartupPluginConvergence`，那是 pristine 判定用的，不是启动收敛本体。

### 1.3 17:31 smoke 场为什么 trace 里只有 3 个步

仓库根 `electron-smoke.log`（17:31 场）里 `cli.bootstrap.*` 只有 `startup-checkpoint-import`（7 次）、`state-migration-guard`、`config-snapshot` 三种——没有 pristine-state-plan、没有 state-migrations-import/state-dir-migrations/legacy-state-migrations、没有任何 plugin-* 步。这不是检查点生效，而是当时的 bundle 还带着 0909 的两个强制热修（见 §5 时间线）：一个把 gateway-run 的 `skipPristineStartupStateMigrations` 钉死为 true（干掉整个状态迁移块），一个把 config-guard 里的检查点旗子从 `requireStartupMigrationCheckpoint` 换成了 `requireStateMigrationCheckpoint`（`gatewayStartupCheckpointRequired` 变 false，`completeStartupMigrationPreflight` 里整个 plugin 收敛块被跳过）。**18:20 场的"接近 0"是同一个机制——假快，被补丁掩盖。**

---

## 2. 两段每场各做什么

### 2.1 `autoMigrateLegacyState`（legacy-state-migrations，1.4s）

流程（`state-migrations.doctor.ts:1147-1461`）：

1. 进程内去重：`autoMigrateChecked` Set（`:213`，`stateDir\0mode` 为 key）——只防同进程重复调用，**跨启动无效**。
2. `autoMigrateLegacyStateDir`（`state-migrations.state-dir.ts`）：探测 legacy state 根（`resolveLegacyStateDirs`，如 `~/.openclaw`）是否还有实体内容，是则做 symlink 镜像迁移。同进程去重旗 `autoMigrateStateDirChecked`。
3. `repairOpenClawStateDatabaseSchemaIfNeeded`：打开共享 state sqlite 探测 schema 版本。
4. `migrateLegacyConfigMachineState` / media / transcript 指令 / profile workspace 等一批前置迁移。
5. **大头：`detectLegacyStateMigrations`（`:291-844`）**——30+ 个 detect* 探测器，逐个做文件级探测：
   - 老目录/文件模式：`<stateDir>/sessions/sessions.json` 与 `.jsonl`（老会话库）、`<stateDir>/agent/`（老 agent 目录）、`<stateDir>/agents/<id>/sessions/sessions.json`（读 JSON5 找 legacy key）、`plugin-state.sqlite*` / `task-runs.sqlite*` / `flow-runs.sqlite*` sidecar、`plugins/installs.json`（老安装索引，迁移后归档为 `installs.json.migrated`）、delivery-queue、voice-wake、update-check、config-health、binding-approvals、oauth 目录下的 channel pairing、apns/device-auth/device-identity/web-push/node.json/subagent/rescue-pending 等 20 余种老 JSON/JSONL/sqlite 形态；
   - 共享 sqlite schema 迁移探测（`detectOpenClawStateDatabaseSchemaMigrations`，v3→v15 一长串）；
   - managed worktree 注册表（`fs.realpath` + sqlite 查询）；
   - `collectPluginDoctorStateMigrationPlans`（插件 doctor 契约状态扫描）。
   每个探测器都是若干次 `existsSync/lstatSync/readdirSync/realpath` + 少量 sqlite 读。Windows 冷 FS 上 30+ 探测器 × 多次 stat ≈ 1.4s。
6. 探测结果**全部为 false**（稳态下就是如此）→ 走"无 legacy"快分支（`:1356-1419`），只补跑两个无文件预览的常驻步（legacy-main-session-keys、acp-session-metadata 的 sqlite 级检查）→ 返回 `migrated:false`。

**幂等性靠什么**：不是靠检查点（检查点只决定"进不进这段"），靠迁移语义本身——每个迁移先 detect（源文件存在才动手），迁移后源文件被改名归档（如 `installs.json` → `installs.json.migrated`）或删除，下次 detect 自然为 false。也就是说稳态下这 1.4s 是**纯扫描、零写盘、结果永远是"无事可做"**。

**为什么"已迁移完成"还要 1.4s**：因为进段条件 `shouldRecordStateCheckpoint` 恒为 true（§4 根因），每场都进全量探测扫描。`~/.openclaw/plugins/installs.json.migrated` 这个归档标记就是"老迁移早就跑完过"的直接物证。

### 2.2 `runPostCorePluginConvergence`（plugin-convergence，2.4s）

流程（`post-core-plugin-convergence.ts:153-283`），启动链路不传 `baselineInstallRecords`：

1. `maybeRepairStaleManagedNpmBundledPlugins`：对账 config 插件 vs 安装记录 vs **bundled 插件清单**（读 bundle 内置插件 registry），退掉已转内置的 managed 影子记录。
2. `pruneStaleLocalBundledPluginInstallRecords`：清指向已不存在本地 bundled 包的 stale 记录。
3. `repairMissingConfiguredPluginInstalls`（`commands/doctor/shared/missing-configured-plugin-install.repair.ts`）：
   - 先拿 `withPluginLifecycleLease`（sqlite 写租约，`state_leases` 表）；
   - `resolveConfiguredPluginInstallContext`：收集 config 里所有配置插件/channel → 拉安装记录（state sqlite `plugins.installedIndex` 键）→ 构建 bundledPluginsById → 逐记录 `isInstalledRecordMissingOnDisk`（对每个 `installPath` 做 FS 探测）；
   - 缺失的走 `updateNpmInstalledPlugins` / `installCandidate`（**可能 npm install + 网络**）；
   - **写盘**：只有记录发生变化（`nextRecords !== records`，`:415-427`）才写安装索引；启动路径无 baseline，稳态不写。
4. `repairInstalledNpmOpenClawHostLinks`（`plugins/plugin-peer-link.ts:399/489`）：
   - `listManagedPluginNpmRoots`：readdir 插件 npm 根 + `projects/*` 子目录（实际在 `~/.openclaw/npm/projects/openclaw-deepseek-provider-2481ed984b`）；
   - 每个包读 `package.json` 取 `openclaw` peer link 声明 → 检查 node_modules 链接 → 缺/stale 才修（Windows junction 操作）；extensions 目录再对 registered npm 安装做 realpath 对账。**稳态只读不写**。
5. `runActivePluginPayloadSmokeCheck`：对每个启用记录读 `installPath/package.json` + payload 文件做烟测（`plugin-payload-validation.ts`）。纯读。
6. 返回 `installRecords` + smokeFailures；启动链路拿 smokeFailures 做隔离/拒绝决策（`doctor-config-preflight-startup.ts:112-117`）。

**对账状态**：config.plugins（+ channels/memory/speech/web 能力选型）↔ 安装记录（state sqlite）↔ bundled registry ↔ 磁盘 installPath ↔ npm peer link。**写盘**：稳态零写（索引只在记录变化时写、link 只在缺失时修、包只在缺失时装）；非稳态会写 state sqlite 安装索引、重建 junction、跑 npm。

---

## 3. 检查点机制（两段共同的门闩）

模块：`openclaw/src/infra/startup-migration-checkpoint.ts`。

- **存储**：共享 state sqlite（`OPENCLAW_STATE_DIR` 下 `state/openclaw.sqlite`，本机 dev profile 实测路径 `C:\Users\cy599\AppData\Roaming\NextWorkDev\openclaw\state\state\openclaw.sqlite`）的 **`schema_meta` 表**，两个 meta_key：
  - `startup-migrations`（gateway 启动收敛检查点，`recordSuccessfulStartupMigrations` 写时会**同时**写 `state-migrations`）；
  - `state-migrations`（通用状态迁移检查点）。
  值放在 `app_version` 列，格式（6 段 `\n` 分隔，format=3）：
  ```
  VERSION \n 3 \n builtAt \n effectiveConfigFingerprint \n pluginDoctorConfigFingerprint \n pluginMigrationFingerprint
  ```
  其中后三个是 config/插件注册表指纹（`doctor-config-preflight-checkpoint.ts:7-26`：`hashRuntimeConfigValue(有效配置)`、`hashRuntimeConfigValue(插件 doctor 配置)`、`pluginMetadataSnapshot.configFingerprint`——最后这个来自插件元数据扫描）。互斥租约在同库 `state_leases` 表（scope=`startup-migrations`，TTL 5 分钟，`acquireStartupMigrationLeaseWithWait` 同机可等待）。
- **判定**（`needsMigrationCheckpoint`，`startup-migration-checkpoint.ts:295-313`）：`formatStartupMigrationCheckpoint()` 把上面 6 段拼出来，和库里现值**字符串全等比较**，不等 = 需要重跑。三个直接短路为"永远需要"的条件（`:213-236`）：
  1. `buildIdentity === null`（拿不到 builtAt）——**我们的命中点**；
  2. identity 为 null（config 无效或插件指纹缺失）；
  3. 库里没有对应行。
- **写入时机**：预检收尾 `completeStartupMigrationPreflight`（`doctor-config-preflight-startup.ts`）：状态迁移检查点在 `:66-81`（要求 warnings 空 + snapshot valid + guards 通过），startup 检查点在 `:137-146`——**在 plugin-convergence 跑完之后**。所以 22:51 那种"起来就崩"的循环天然每次都到不了写入点；但更根本的是写入本身也是 no-op（下节）。
- **buildIdentity 解析**（`resolveStartupMigrationBuildIdentity`，`startup-migration-checkpoint.ts:124-146`）：从模块自身 URL 起按候选列表找 `build-info.json` 的 `builtAt`：
  ```
  ./build-info.json      → dist/ 里跑的模块命中
  ../build-info.json     → dist 子目录里跑的模块命中
  ../../dist/build-info.json → packages/*/src 开发态命中
  ```
  注释明说设计意图："Missing provenance deliberately keeps migrations enabled instead of trusting stale code"——拿不到构建指纹就宁可每次全量，不信任旧检查点。

**两段的跳过条件汇总（任务问题 3 的答案）**：

| 段 | 变 no-op 的条件 |
|---|---|
| legacy-state-migrations | (a) `needsStateMigrationCheckpoint()===false`（两行检查点都匹配，**正道**）；(b) `skipPristineStartupStateMigrations`（pristine 计划证明全新 state 根，或调用方强传——0909 补丁走的邪道）；(c) `migrateState:false`；(d) beforeStateMigrations 守卫拒绝 |
| plugin-convergence 全量 | (a) `needsStartupMigrationCheckpoint()===false`（降级为轻量烟测，**正道**）；(b) 非 gateway run 命令（`gatewayStartupCheckpointRequired` false，整块不跑）；(c) `plan.required===false`（无安装记录且配置无外部插件需求，轻量分支也 no-op）；(d) config invalid（拒启） |

没有任何公开 env 能让全量收敛单独跳过（`OPENCLAW_UPDATE_IN_PROGRESS` 只影响插件校验放宽）。

---

## 4. 根因：bundle-only 布局令 buildIdentity 恒为 null

### 4.1 机制

我们的运行时是 bundle-only 模式：`gateway-launcher.cjs` 直接加载 `vendor/openclaw-runtime/current/gateway-bundle.mjs`（`current` 是指向 `win-x64` 的 junction；launcher 注释明说"Loads gateway-bundle.mjs directly without dist/ fallback"）。bundle 里所有模块的 `import.meta.url` 都是这个根目录文件，于是 `resolveStartupMigrationBuildIdentity` 的三个候选解析为：

| 候选 | 实际路径 | 存在？ |
|---|---|---|
| `./build-info.json` | `vendor/openclaw-runtime/win-x64/build-info.json` | **否**（真身在同目录 `dist/build-info.json`） |
| `../build-info.json` | `vendor/openclaw-runtime/build-info.json` | 否 |
| `../../dist/build-info.json` | `vendor/dist/build-info.json` | 否 |

→ `buildIdentity === null` → `formatStartupMigrationCheckpoint` 返回 null →：

1. `needsMigrationCheckpoint` 恒 true（`:309-311`：`checkpoint === null` 直接 return true）→ `shouldRecordStateCheckpoint`、`shouldRecordStartupCheckpoint` 恒 true → **每场全量**；
2. `recordSuccessfulMigrationCheckpoints`（`:505-507`）：`if (checkpoint === null) return` → **全量跑成功也写不进检查点** → 永久循环。

### 4.2 证据（三条独立实证）

1. **磁盘**：上表三个候选路径 ls 全部不存在；`win-x64/dist/build-info.json` 存在且 `builtAt: 2026-09-08T19:19:35.782Z`。
2. **真实库**：直接打开 dev profile 的 `state/openclaw.sqlite` 查 `schema_meta`，**只有 `primary` 一行（updated_at=2026-09-10 22:44 本地时间，恰是崩溃循环时段），`startup-migrations`/`state-migrations` 行从未存在**；`state_leases` 空。如果检查点机制工作过（哪怕一次成功启动），两行必然在。
3. **bundle 代码**：当前 `gateway-bundle.mjs` 里 checkpoint 模块（`shm`/`chm`/`U5c` 等压缩名）与源码逐字对应（候选列表、null 短路、写入跳过全部原样）——不是热修改坏的，是布局性的。

顺带修正上一场文档的两个嫌疑：嫌疑 1"崩溃循环把检查点打失效"不成立——检查点从未生效，崩不崩都一样；嫌疑 2"config-sync 改写 openclaw.json 导致配置变了"方向对但量级不同——config 改写只影响 identity 三指纹之一，是**检查点生效之后**才有的重跑触发器（设计如此：配置真变了就该重跑一次），在检查点恒 null 的现状下它什么都不用触发。

### 4.3 18:20 快 vs 23:57 全量的真相（时间线复盘）

从 `vendor/openclaw-runtime/win-x64/` 的 bundle bak 序列（每个 bak 是打补丁前的快照）反推：

| 时间 | 事件 |
|---|---|
| 09-09 23:27~23:42 | 两个热修上线：`f-forcepristine` 把 gateway-run 引导的 `skipPristineStartupStateMigrations/Core` 钉死 true（状态迁移块整段跳过）；`g-nocheckpoint` 把 config-guard 的 `requireStartupMigrationCheckpoint`（lYC 判定）换成无条件 `requireStateMigrationCheckpoint`+强 skipPristine（gateway 的 startup 收敛块整段跳过） |
| 09-10 白天~18:20 | 强跳在身 → 预检只有 checkpoint-import/guard/config-snapshot 三步，两段"接近 0"——**假快** |
| 09-10 21:58~23:19 | `lazydefer` 补丁（含**撤销上述强跳**，恢复源码原样的条件式）→ 全量路径回归。22:51 起 ReferenceError 崩溃循环（12 次，与 lazydefer 的懒加载改动时间窗吻合，属另一问题线）；`lazydefer2`（23:19 后）修崩 |
| 09-10 23:57 | 用户真实会话 = 原生检查点逻辑 + buildIdentity=null → 每场全量：legacy-state-migrations 1399.5ms + plugin-convergence 2382.7ms（另有 config-snapshot 因全量分支被复读 4 遍、首遍 7.1s，见上一场文档） |

即：**23:57 不是"变慢了"，是"回到从未修好的真实基线"；18:20 的快是补丁幻觉。**

---

## 5. 补丁方案（只写方案）

### 方案一（推荐）：部署侧补齐 build-info.json —— app 侧零引擎码改

**改动**：`scripts/openclaw-bundle-assets.cjs` 的 `OPENCLAW_BUNDLE_ASSET_TARGETS` 清单加一项：

```js
const OPENCLAW_BUNDLE_ASSET_TARGETS = [
  { targetFile: 'web-tree-sitter.wasm',
    sourceFile: path.join('node_modules', 'web-tree-sitter', 'web-tree-sitter.wasm') },
  // 新增：bundle-only 布局下 startup-migration-checkpoint 的 ./build-info.json 候选
  { targetFile: 'build-info.json',
    sourceFile: path.join('dist', 'build-info.json') },
];
```

该脚本本来就被 `scripts/bundle-openclaw-gateway.cjs` 在每次产 bundle 时调用（"Ensured N root bundle asset(s)"），拷贝、比对、幂等都现成。手工先补一次：`cp vendor/openclaw-runtime/win-x64/dist/build-info.json vendor/openclaw-runtime/win-x64/build-info.json`。

**效果链**：`shm()` 命中 `./build-info.json` → buildIdentity=builtAt → 检查点机制激活 → 首次启动全量跑完 + 落 `startup-migrations`/`state-migrations` 两行 → 此后（identity 不变时）：
- legacy-state-migrations **整段不跑**（stateDirMigrations 不加载）；
- plugin-convergence 降级为 `refreshStartupPluginQuarantine`（plugin-plan 读 sqlite 安装记录 + payload 烟测），预计 <100ms；
- `ensureStartupMigrationLease` 不再每场抢租约（省 sqlite 写事务）；config-snapshot 复读从 4 遍回落到 1 遍（上一场实测全量分支下该段 ~10.2s/4 遍——此项是本方案最大的连带收益来源）。

**预期收益**：23:57 场的两段 3.8s → <0.1s；连同 config-snapshot 复读消除，预检段整体有望 -8~12s。

**风险**：
1. **热修盲区（最重要）**：`builtAt` 固定为 09-08 构建值，而我们对 bundle 打热修不会动 `dist/build-info.json`。若热修改到了状态迁移/收敛**语义**（比如又调 plugin 迁移行为），检查点仍认为"代码没变"而跳过重跑——理论上漏一次本应触发的全量。**缓解规约**：凡热修触及 `state-migrations.*` / `post-core-plugin-convergence` / `startup-migration-checkpoint` 相关代码，必须同步把 `build-info.json` 的 `builtAt` bump 成新时间戳（bundle 根和 dist 各一份）。这正好接上我们已有的"bundle 锚点热修+源码孪生"仪式，加一步即可。
2. build-info.json 出现在 bundle 根后，bundle 内其他几处按 `["../build-info.json","./build-info.json"]` 找 `commit` 的版本溯源函数（如 `AAu`、cloud bootstrap 探测）会从"落空走备选"变成"读到 ea806575"——与 dist 运行时的行为一致化，属于修正而非劣化，但需在一场 smoke 里确认版本相关日志无异常。
3. identity 含 config 指纹：app 登录下发模型/config-sync 改写 `openclaw.json` 后，**下一场**会触发一次全量重跑（设计意图，配置变了该重验）——dev 频繁改 config 时收益打折，属预期行为非缺陷。
4. 漏掉真需要迁移的状态？不会。方案没有跳过任何迁移，只是恢复检查点的正确语义：builtAt/版本/config/插件指纹任一变化都会重新全量。唯一理论缺口就是风险 1 的热修盲区。

**验证方法**：
1. 补文件后启动一次 gateway，查库：
   `SELECT meta_key, app_version FROM schema_meta WHERE meta_key IN ('startup-migrations','state-migrations');`
   应出现两行，`app_version` 为 6 段换行串（首段 `2026.8.1`、次段 `3`、第三段 `2026-09-08T19:19:35.782Z`）。
2. 第二次启动看 `OPENCLAW_GATEWAY_STARTUP_TRACE` 输出：`cli.bootstrap.legacy-state-migrations`/`plugin-convergence` 消失，只剩 `plugin-plan` + `plugin-payload-verification`（各几十 ms）；`state-migrations-import`、`state-dir-migrations`、`cron-repair` 等步一并消失；`config-snapshot` 只出现 1 次。
3. 改一下 `openclaw.json`（加个空格字段再还原内容会变指纹，需实质改）重启 → 应看到一次全量（验证"配置变更触发重跑"仍在），再重启回到快路径。
4. 长跑一场真实会话确认插件功能正常（deepseek provider 安装、烟测、隔离路径都过）。

### 方案二（备选）：引擎侧候选列表补 `./dist/build-info.json`

**改动**：`openclaw/src/infra/startup-migration-checkpoint.ts:127-131` 候选数组加一项 `"./dist/build-info.json"`；bundle 侧同步热修 `shm` 的数组（源码孪生同步）。一处改动、语义最小。

```ts
for (const candidate of [
  "./build-info.json",
  "../build-info.json",
  "../../dist/build-info.json",
  "./dist/build-info.json",   // bundle-only 布局：bundle 在运行时根，dist 是同级子目录
]) {
```

**优劣**：blast radius 最小（不惊动版本溯源函数）；代价是动引擎码（需走 bundle 热修+孪生+测试仪式，且上游合并时这是一处真实 diff 要维护）。若方案一的风险 2 实测有问题，退到本方案。

### 方案三（可选加固）：全量路径本身瘦身 —— detectLegacyStateMigrations 目录索引化

即使检查点修好，"首启/配置变更/热修 bump 后"的那一次全量仍要 ~1.4s+2.4s。若要把这个一次性成本也压下来：

- `state-migrations.doctor.ts` 的 `detectLegacyStateMigrations`（`:291-844`）里 ~25 个 `migrationFileExists(...)` 散点 stat 可改为**每父目录一次 readdir 建索引再查 Set**（`state-migrations.fs.ts` 加个 `readDirIndex(dir)` 缓存）。预计 1.4s → 200-300ms（Windows stat→readdir 的收益）。
- `runPostCorePluginConvergence` 内部 4 个阶段（stale 退场 / repair / peer-link / smoke）各自包 measure 步（`doctor-config-preflight-measure` 现成），先拿分段数据再决定是否并行化 repair 与 smoke。
- 这刀动引擎码面较大，建议排在方案一验证收益之后，仅在"全量触发频率比预期高"（如 config-sync 每场都改 config）时再做。

### 不推荐：恢复 0909 式 force-skip 旗子

把 `skipPristineStartupStateMigrations:true` 再强注回去（或再砍 `requireStartupMigrationCheckpoint`）能立刻让两段消失，但：state 根明明不是 pristine（有 sqlite/logs/agents），强跳等于声明"永不迁移"——真有老状态（升级 6.1→8.1 的用户档案、旧 `~/.openclaw` 内容）会永久漏迁移；且 plugin-convergence 全量分支并不受 pristine 控制，单独砍检查点要求会连"配置改了该重修插件"的语义一起砍掉。0909 那两刀就是这么被撤的，别走回头路。

---

## 6. 关键锚点速查

| 内容 | 文件:行 |
|---|---|
| trace 埋点 | `openclaw/src/commands/doctor-config-preflight-measure.ts:20` |
| 预检主流程 | `openclaw/src/commands/doctor-config-preflight.ts:98`（runDoctorConfigPreflight） |
| legacy-state-migrations 测量点 | 同上 `:477`；进入门 `:303-308` |
| autoMigrateLegacyState | `openclaw/src/infra/state-migrations.doctor.ts:1147`；探测 `:291`；进程内去重 `:213` |
| 收敛分支选择 | `openclaw/src/commands/doctor-config-preflight-startup.ts:101-111`（全量 vs 轻量）；检查点写入 `:66-81`、`:137-146` |
| runStartupUpgradeConvergence | `openclaw/src/commands/doctor-config-preflight-plugin-verification.ts:79` |
| runPostCorePluginConvergence | `openclaw/src/cli/update-cli/post-core-plugin-convergence.ts:153` |
| 轻量判定 plan | `openclaw/src/commands/doctor/shared/startup-plugin-convergence-plan.ts:147` |
| 检查点模块（存储/格式/判定/写入） | `openclaw/src/infra/startup-migration-checkpoint.ts`：buildIdentity 候选 `:124-146`；格式 `:213-236`；needs `:295-326`；null 跳写 `:505-507`；record `:539-552` |
| identity 三指纹 | `openclaw/src/commands/doctor-config-preflight-checkpoint.ts:7-26` |
| gateway 命令旗子 | `openclaw/src/cli/program/config-guard.ts:172-179`、`:251-272` |
| state sqlite 路径 | `OPENCLAW_STATE_DIR` + `state/openclaw.sqlite`（`openclaw/src/state/openclaw-state-db.paths.ts:11`） |
| 方案一改动点 | `newElectron1/scripts/openclaw-bundle-assets.cjs`（OPENCLAW_BUNDLE_ASSET_TARGETS） |
| 部署布局 | `vendor/openclaw-runtime/current`（junction→`win-x64`）；`gateway-launcher.cjs` bundle-only 加载 |
| 检查点当前实况 | `C:\Users\cy599\AppData\Roaming\NextWorkDev\openclaw\state\state\openclaw.sqlite` `schema_meta` 仅 `primary` 行（无 startup/state-migrations 行） |
| bundle 内对应压缩名 | `shm`=resolveStartupMigrationBuildIdentity、`chm`=format、`U5c`=needs、`mhm`=record、`dhm`=needsStartup、`fhm`=needsState（当前 gateway-bundle.mjs ~15826k 偏移区） |

## 7. 遗留与移交

- 22:51 ReferenceError 崩溃循环本身（懒加载/TDZ 嫌疑）另案处理，本篇只确认它与检查点无因果。
- 检查点修好后，config-sync/登录改写 config 触发的"下一场全量"是设计行为；若要压频，属 [[login-config-restart-race]] / app-config-sync 线的活（收敛 config 写入次数），不在引擎侧。
- 热修仪式需要新增一条规约（见方案一风险 1）：**触及迁移/收敛语义的 bundle 热修必须 bump builtAt**，否则检查点存在盲区。
