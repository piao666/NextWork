# 冷启动分析：`cli.main.gateway-run-select-environment`（实测 1.6~2.3s）构成拆解与瘦身方案

- 日期：2026-09-11
- **后续状态（0911 晚）**：本文档的方案候选已收敛为 **B-1b（trust persisted plugin index，env `OPENCLAW_TRUST_PERSISTED_PLUGIN_INDEX=1`）**，排在冷启动刀 5——实施与验证记录见 `2026-09-11-coldboot-blackhole-instrumentation.md` §4 刀 5 段（三刀 2/3/4 已落地并生产验证）。推荐顺序 A→B-1a→B-2→B-3 为历史分析结论，以主文档为准。
- 分析对象：openclaw v2026.8.1（oc8 构建树 `D:\oc8\openclaw\src\`，与 `newElectron1\openclaw\src\` 内容一致）
- 数据来源：`electron-smoke.log`（2026-09-10 smoke，含临时实验埋点 `[bs]/[pm]/[fw]`，见附录 A）+ 源码通读
- 结论先行：**这 2.3s 不是 import 链、不是 dotenv 文件扫描、也不是路径 pin，而是 select 阶段那一次"全量 config 读取"里的 validate（冷态实测 1471ms / 1389ms，占全相 89~93%）**；其中插件元数据快照（注册表新鲜度 fs 扫描 + sqlite 读 installed index + 插件目录 discovery）实测 599.4ms / 599.7ms，其余 ~820~870ms 为 validate 内其它冷态开销（显式插件校验的 fs、zod 首跑 JIT、快照包装工作），需方案 A 埋点进一步切割。**会再读一遍 openclaw.json 全量（是启动链第 1 次全量读，后续 pre-bootstrap/bootstrap/run.ts 还有 3~4 次），但文件读本身仅 0.3ms，贵的从来不是读文件，是 validate。**

---

## 1. 调用链全景（文件 + 行号）

```
run-main.ts:1222  isGatewayRunInvocation 且非 help/version
run-main.ts:1223  startupTrace.measure("gateway-run-select-environment", ...)
run-main.ts:1224    Promise.all([
                       import("./gateway-cli/pre-bootstrap.js"),   ← 模块图首次初始化（含 config/validation/plugins 全链）
                       import("../runtime.js"),
                     ])
run-main.ts:1228    resolveGatewayRunPreBootstrapOptions(normalizedArgv)   ← 纯 argv 解析，廉价
run-main.ts:1229    selectGatewayRunEnvironment({opts, runtime: defaultRuntime})
  └─ pre-bootstrap.ts:627 selectGatewayRunEnvironment
       628-631  重置模块级状态 + restoreAppliedGatewayRunConfigEnvironment（首次进程内为 no-op，:151 早退）
       632      envBeforeGuard = {...process.env}                      ← env 快照拷贝，纯内存
       636-640  guardGatewayRunSelectedConfig({recoverSuspicious: false, restoreSuspicious: false})
         └─ pre-bootstrap.ts:237 guardGatewayRunSelectedConfig
              245-263  Promise.all 8 个动态 import（node:path、config-env-vars、dotenv-global、env、
                       paths、utils、types.secrets、service-managed-env）——bundle 内联，首跑即模块工厂初始化
              264      resolveInvocationDestructiveOverride（纯 env）
              265-272  恢复 selection 期 env 变更（纯内存）
              273-291  applyTrustedGatewayEnv = closure
                  275    loadGlobalRuntimeDotEnvFiles({...})            ← dotenv 文件读取（本机仅尝试 state/.env 一个文件，见 §2.1）
                  276-288 normalizeStateDirEnv / normalizeEnv（纯内存）
              306      for(;;) 选择收敛循环——我们的场景只跑 1 趟（无 .env、配置无 env 块 → selection
                       signature 全程不变，两个 continue 分支都不触发）
              336      readGuardedGatewayRunConfig(params)             ← ★ 大头在这
                └─ pre-bootstrap.ts:161
                     164  import("../../config/config.js")             ← config IO/validation/plugins 大模块图首跑
                     165  readConfigFileSnapshot({isolateEnv: true, observe: false})
                       └─ io.runtime.ts:147 → createConfigIO → io.snapshot.ts:60 readConfigFileSnapshotInternal
                            65   maybeLoadDotEnvForConfig(deps.env)    ← isolateEnv 传入的是 env 克隆 ≠ process.env → 直接 no-op
                            116  readFileSync(openclaw.json)           ← 实测 0.3ms（配置仅 14KB）
                            119  hashConfigRaw                          ← 0.1ms
                            122  parseConfigJson5                       ← 0.3ms
                            149  resolveConfigIncludesForRead          ← 2.0ms
                            190  resolveConfigForRead（env 解析）      ← 2.2ms
                            218  validateConfigObjectWithPlugins       ← ★★★ 实测 1471.4ms（冷）/ 35~52ms（热）
                                   └─ validation.ts:119 → :200 validateConfigObjectRaw（zod）
                                      → :219-224 pluginValidation 缺省 = "full" 时调用
                                        loadPluginMetadataSnapshot → io.context.ts:118-124
                                        resolveConfigWidePluginMetadataSnapshot（io.plugin-metadata.ts:55）
                                          → plugin-registry-snapshot.ts:497 loadPluginRegistrySnapshotWithMetadata
                                              529 readPersistedInstalledPluginIndexSync ← sqlite（state/state/openclaw.sqlite）
                                              531 hasStalePersistedPluginFiles ← 每插件 realpath+exists×N+stat
                                              557 loadInstalledPluginIndexWithDiscovery ← 插件目录 discovery（被强制的，见 §3）
                                   → :239-240 collectExplicitPluginReferences/validateExplicitPluginConfig（third-party-extensions）
                            321  materializeRuntimeConfig              ← 1.8ms
              347      startupRepair.resolveStartupConfigSnapshot     ← snapshot.valid → 立即原样返回（automatic-startup-config-repair.ts:118-121），廉价
              353-358  clearMissingManagedServiceEnvKeys + collectEnvSecretRefIds（纯内存/env）
              360      applySelectedConfigEnv（restore + applyConfigEnvVars，纯内存）
              363      selection signature 复核（未变，不 continue）
              373-376  recoverSuspicious=false → 直接 return true     ← 好消息：select 阶段不进恢复路径
                       （恢复路径 describeLiveGatewayOwnerStartupBlocker 要开 SQLite，在下一阶段才跑）
       641-649  opts.reset 为 false → finally 无额外动作
       651-654  selectedGatewayRunEnvironment 快照（纯内存）
       655      pinGatewayRunRuntimePaths                             ← paths.ts:359：normalizeStateDirEnv+resolveStateDir
                                                                     + resolveConfigPathCandidate（APP 设了 OPENCLAW_CONFIG_PATH
                                                                       → 候选只有 1 个 → 1 次 existsSync）+ utils.ts:143 pinConfigDir（纯路径）→ 合计 <5ms
```

**无网络、无子进程**：全链只有 fs（文件读/stat/realpath）与一次 sqlite 同步读。`loadShellEnvFallback` 只挂在 `finalizeLoadedRuntimeConfig`（loadConfig 路径，io.context.ts:83-92），快照读取路径不触发。

之后的兄弟阶段（同进程、共享插件缓存后变热）：
- `cli.main.gateway-run-imports` 0.7ms（run-main.ts:179）
- `cli.main.gateway-run-pre-bootstrap` 315.8ms = `prepareGatewayRunBootstrap`（pre-bootstrap.ts:659，guard **再跑一遍**，且这次 recoverSuspicious=true → 多一次 config 读 + recover-suspicious 196ms + live-owner SQLite 检查）
- `cli.main.gateway-run-bootstrap` 1389.0ms = `ensureCliExecutionBootstrap` + `reloadTrustedGatewayRunEnvironment`
- `cli.bootstrap.config-snapshot` 49.3ms、`cli.config-snapshot`（run.ts:291）49.7ms —— 热态全量读只要 ~50ms，这就是"冷读该有的价格"参照。

## 2. 2.3s 的构成（证据）

### 2.1 实测数据（smoke log，两趟冷启一致）

| 分段 | 第 1 趟 | 第 2 趟 | 证据（log 行号） |
|---|---|---|---|
| **相总耗时 gateway-run-select-environment** | **1658.7ms** | **1587.3ms** | L1090 / L1703 |
| config.snapshot.read.file（读 openclaw.json） | 0.3ms | 0.5ms | L866 / L1682 |
| .hash | 0.1ms | 0.3ms | L867 / L1684 |
| .parse（JSON5） | 0.3ms | 0.6ms | L868 / L1685 |
| .includes | 2.0ms | 3.7ms | L869 / L1687 |
| .env | 2.2ms | 3.3ms | L870 / L1689 |
| **.validate（冷）** | **1471.4ms** | **1389.3ms** | L1083 / L1695 |
| .materialize | 1.8ms | 4.1ms | L1085 / L1697 |
| .observe | 0.3ms | 0.4ms | L1086 / L1699 |
| 其中插件元数据快照 [pm] total | 599.4ms（registry=595.3, idx=72） | 599.7ms | L1061 / L1691 |
| [fw] workspaceDirs | 25 resolved=1 skipped=24 | 同 | L1063 / L1693 |
| 相内读 config 之外的余量（模块 import 首跑 + dotenv + guard 内存操作 + pin） | ≈180ms | ≈109ms | 差值推算 |
| **对照组：热态 validate（同进程后续读）** | 35.0 / 52.2 / 36.9 / 40.7 / 41.5 / 18.5ms | 同量级 | L1101/1116/1128/1153/1190/1713 |

> 任务背景写"实测 2.3s"，本 smoke 两趟为 1.66s/1.59s——不同趟机器负载差异（Defender/磁盘抖动直接放大 §3 的 fs 部分），量级一致，构成结论不变。

### 2.2 逐项判断（对应任务给的四个假说）

1. **import 链？不是大头。** bundle 内联动态 import 后，模块工厂首跑确实要钱，但相内"读 config 之外"的余量只有 ~110-180ms（含 config.js/validation/plugins 大图首跑 + runtime.js + 8-import + dotenv + guard 全部内存操作 + pin）。证据：`gateway-run-imports` 0.7ms（L1108，模块已热）；`entry.run-main-import` 4.8ms（L691，run-main 自身静态图也仅 4.8ms）。
2. **dotenv 文件扫描？几乎为零。** 我们 spawn 传 `OPENCLAW_STATE_DIR`（非默认目录，openclawEngineManager.ts:946）→ dotenv-global.ts:170-172 判定 `hasExplicitNonDefaultStateDir=true` → `~/.config/openclaw/gateway.env` 被跳过；configEnvPath 与 stateEnvPath 同目录 → 只有 `state/.env` 一个文件尝试读（不存在，ENOENT，<5ms）。
3. **config 又读一遍全量？是，但这不是贵的理由。** `readGuardedGatewayRunConfig`（pre-bootstrap.ts:161-173）调 `readConfigFileSnapshot({isolateEnv:true, observe:false})`，**不传 skipPluginValidation / pluginValidation** → validation.ts:144 缺省落 `"full"` → validation.ts:219-224 触发 `loadPluginMetadataSnapshot` → 插件元数据全量解析。文件读取本体 0.3ms（配置 14KB、agents.entries=1）。**贵的语义：这是启动链 5 次全量读里的第 1 次（select 1 次 + pre-bootstrap guard 2 次读含 recover-suspicious + bootstrap config-snapshot + run.ts cli.config-snapshot），且它独自付了"冷态插件元数据+校验"的全部成本，后面 4 次都在吃它的进程内缓存（plugin-cache 模块级缓存，io.plugin-metadata.ts:78-84）。**
4. **路径 pin 的 fs？可忽略。** APP 设了 `OPENCLAW_CONFIG_PATH`（openclawEngineManager.ts:947）→ paths.ts:374-382 候选列表只有 1 项 → 1 次 existsSync；utils.ts:64-71 `resolveConfigDir` 走 STATE_DIR 分支纯字符串。合计 <5ms。

### 2.3 validate 冷态 1471ms 的内部构成（当前证据边界）

已确证部分（[pm] 指标即 `PluginMetadataSnapshot.metrics`，字段对得上 plugin-metadata-snapshot.ts 的 metrics 定义）：
- **599.4ms：插件元数据快照**。链条 = `resolveConfigWidePluginMetadataSnapshot`（io.plugin-metadata.ts:55）→ `loadPluginRegistrySnapshotWithMetadata`（plugin-registry-snapshot.ts:497）：
  - `readPersistedInstalledPluginIndexSync`（:529）——同步开 **sqlite**（installed-plugin-index-store-path.ts:31-38 → `state/state/openclaw.sqlite`，idx=72 条）；
  - `hasStalePersistedPluginFiles`（:280-331，经 :549/:441 惰性触发）——每个插件 `realpathSync` + `existsSync`×3~6 + manifest `stat`（installed-plugin-index-hash.ts:53 `safeFileSignature`）；72 条在 Windows+Defender 下即为几百 ms；
  - `loadInstalledPluginIndexWithDiscovery`（:557）——**被强制的全量 discovery**。关键行 **plugin-registry-snapshot.ts:434 `normalizePluginsConfig(params.config?.plugins).loadPaths.length > 0` → 恒真**（我们的 openclaw.json 配了 `plugins.load.paths = [...\third-party-extensions]`）→ `requiresDerivedRegistryValidation` 恒真 → sqlite 持久化注册表的免检快路（:549-555 永远走不到）→ 每个进程启动都要重扫插件目录、重读 manifest、再做 72 条注册表 `isDeepStrictEqual` 内容比对（:581-595）。
  - 25 个 workspace 目录（[fw]，来自 config 侧 workspace 枚举）里 24 个被跳过、1 个真正解析。
- **~872ms：validate 内其它冷态开销，尚未切割**（这正是方案 A 要补的数据）。候选（按可能性排序）：
  a. `collectExplicitPluginReferences` + `validateExplicitPluginConfig`（validation.ts:239-240 → validation-plugin-config.ts）——对 `third-party-extensions` 目录的 fs 校验；
  b. zod `validateConfigObjectRaw`（validation.ts:200）首跑 JIT（热态含 zod 全部才 35-52ms，冷热差里有它）；
  c. `resolveConfigWidePluginMetadataSnapshot` 包装工作：workspace 目录过滤（25→1 的判定 fs）、`freezeSnapshotValue` 深冻结 72 插件快照（plugin-metadata-snapshot.ts:88-123）、`resolvePluginControlPlaneFingerprint`；
  d. `planManifestModelCatalogSuppressions` / `collectConfiguredModelRefs`（validation.ts:2,7）对 72 个 manifest 的模型目录运算。

> 注意：`GENERATED_BUNDLED_CHANNEL_CONFIG_METADATA`（validation.ts:19）只有 38 行，模块初始化成本可忽略——排除该假说。

## 3. "叠读 config" 的准确回答

**是。** 这段会**完整重读 + 重新校验**一遍 openclaw.json（含 includes 解析、env 解析、zod 校验、插件元数据解析、runtime materialize）——是启动链里的第 1 次全量读；随后 `prepareGatewayRunBootstrap` 的 guard 再读 2 次（第二次还跑 recover-suspicious 196ms）、`ensureCliExecutionBootstrap` 的 `cli.bootstrap.config-snapshot` 再读 1 次、`run.ts:291 cli.config-snapshot` 再读 1 次——即任务背景说的"config-snapshot 叠票"里 select 这张是**第一票，也是唯一付冷价的一票**（插件元数据进程内缓存由它建立，后面全是 ~50ms 热读）。

所以瘦身的关键**不是少读一次文件（省 0.3ms），而是让这第一票不付/少付插件元数据+冷校验的钱**。

## 4. 方案 A：分段埋点（先拿数据再动刀——本 smoke 的 [bs]/[pm]/[fw] 是临时 bundle 桩，当前 bundle 里已不存在，应落成源码常设）

### A-1 相级拆分（run-main.ts）

锚点：`run-main.ts:1223-1230`。把单一 measure 拆三层：

```ts
await startupTrace.measure("gateway-run-select-environment", async () => {
  const [{ selectGatewayRunEnvironment }, { defaultRuntime }] = await startupTrace.measure(
    "gateway-run-select-imports",                                  // ← 新增：模块图首跑
    () => Promise.all([import("./gateway-cli/pre-bootstrap.js"), import("../runtime.js")]),
  );
  const opts = resolveGatewayRunPreBootstrapOptions(normalizedArgv) ?? {};
  await selectGatewayRunEnvironment({ opts, runtime: defaultRuntime });
});
```

### A-2 config 读取透传 measure（现成接口，一行都不用改 io.snapshot）

`ConfigSnapshotReadOptions` 已支持 `measure`（io.runtime.ts:153），`deps.measure` 分段名就是 `config.snapshot.read.*`（io.snapshot.ts:116/119/122/149/190/218/233/284/321/328）。只要把 startupTrace 的 measure 传进去，8 个子分段自动进 trace。锚点：`pre-bootstrap.ts:165`：

```ts
const snapshot = await readConfigFileSnapshot({
  isolateEnv: true,
  observe: false,
  measure: (name, run) => startupTraceCompat.measure(name, run),   // ← 新增
});
```

`startupTraceCompat` 获取方式二选一：
- 简单版：模块级 setter（pre-bootstrap.ts 导出 `setGatewayRunStartupTrace(trace)`，run-main.ts:1225 import 后注入）；
- 正统版：走已有 diagnostics-timeline（startup-trace.ts:209-250 的 measure 已支持 timeline span）。

### A-3 validate 黑盒内部拆分（切那 ~872ms）

| 埋点 | 文件:行号 | 包裹对象 |
|---|---|---|
| zod 原始校验 | validation.ts:200 `validateConfigObjectRaw(raw, ...)` | 冷 JIT vs 稳态基线 |
| 插件元数据加载 | validation.ts:220 `opts.loadPluginMetadataSnapshot?.(parsedConfig)` | 含 io.plugin-metadata 包装 |
| 显式插件引用校验 | validation.ts:239-240 `collectExplicitPluginReferences` / `validateExplicitPluginConfig` | third-party-extensions fs |
| 元数据包装 | io.plugin-metadata.ts:70 `listAgentWorkspaceDirs` 与 :82 `resolveConfigWidePluginMetadataSnapshotImpl` | workspace 过滤 + freeze + merge |
| 注册表读 | plugin-registry-snapshot.ts:529 `readPersistedInstalledPluginIndexSync` | sqlite 开销 |
| 新鲜度扫描 | plugin-registry-snapshot.ts:531-532 `hasStalePluginFiles` | 72×fs |
| 全量 discovery | plugin-registry-snapshot.ts:557 `loadInstalledPluginIndexWithDiscovery` | 被迫走的重扫 |
| dotenv guard | pre-bootstrap.ts:275 `loadGlobalRuntimeDotEnvFiles` | 证明它 <5ms |

建议命名沿用现有前缀（会直接出现在 `[gateway] startup trace:` 行里）：`config.validate.zod-raw`、`config.validate.plugin-metadata`、`config.validate.explicit-plugins`、`plugin-registry.sqlite-index`、`plugin-registry.staleness-scan`、`plugin-registry.discovery`、`select-env.dotenv`。

**风险**：纯观测、stderr 输出、由 `OPENCLAW_GATEWAY_STARTUP_TRACE` 门控（startup-trace.ts:46-48，app 已默认设 1，openclawEngineManager.ts:987）≈ 零。
**验证**：跑一次冷启，看新增 `cli.main.gateway-run-select-imports` / `config.snapshot.read.validate` / `config.validate.*` / `plugin-registry.*` 各行的 ms；对照附录 A 的 [bs] 数据应同量级；重点看 872ms 落在 a/b/c/d 哪一项。

## 5. 方案 B：快路径

### B-0 前置事实：OPENCLAW_NO_RESPAWN 在这条链上没有任何已存在的短路

全仓 grep 仅命中 respawn 门（entry.respawn.ts:96、run-loop.ts:469）与 doctor 提示文案。**"NO_RESPAWN=1 跳过 dotenv guard"没有现成开关可捡**——而且 §2.1 证明 dotenv 部分本就 <5ms，为它做开关 ROI≈0。真正值得做的是下面三个。

### B-1（主刀，收益最大）：让持久化插件注册表快路可达——解除 `loadPaths>0` 的强制重扫

**根因**：plugin-registry-snapshot.ts:434 `normalizePluginsConfig(params.config?.plugins).loadPaths.length > 0` 恒真（我们配了 third-party-extensions）→ `requiresDerivedRegistryValidation` 恒真 → :549-555 的 persisted 免检返回**永远走不到** → 每个进程都做 discovery + 新鲜度扫描 + 72 条深比较（[pm] registry=595ms 的主体）。
而 :540-542 其实已有 `persistedIndex.policyHash !== resolveInstalledPluginIndexPolicyHash(params.config)` 的策略哈希校验——policy 覆盖 loadPaths 变化；loadPaths 再单独强制一次是冗余的。

**改动**（引擎侧，两档）：

```
B-1a（保守，推荐先做）锚点 plugin-registry-snapshot.ts:434
  把 `normalizePluginsConfig(params.config?.plugins).loadPaths.length > 0` 从
  requiresDerivedRegistryValidation 的恒真条件里移除/降级为"policyHash 不匹配才强制"（:540 分支已兜住），
  并在 :531-532 的 staleness 惰性求值上追加 loadPaths 目录 mtime 指纹（对每个 loadPaths 目录 1 次 stat，
  而不是全量 discovery），目录 mtime 变了才触发 :557 derived 路径。

B-1b（激进，app 门控专用）锚点 plugin-registry-snapshot.ts:531-532
  新 env `OPENCLAW_TRUST_PERSISTED_PLUGIN_INDEX=1`（仅我们 spawn 时传，同 OPENCLAW_SKIP_CHANNELS 先例，
  openclawEngineManager.ts:973）→ hasStalePluginFiles() 直接返回 false 且跳过 discovery，
  只保留 :529 sqlite 读 + policyHash 比对。app 自己装插件后（pluginManager）主动 bump
  installed index（写一次 registry refresh）即可失效缓存。
```

**预期收益**：[pm] registry 595ms → sqlite 读 ~10-50ms；冷 validate 1471ms → ~650-900ms（若 872ms 里还有别的 fs 大头则更多，A 埋点见分晓）。
**风险**：loadPaths 目录内容在 config 不变的情况下被外部篡改/增删时，启动期不再即时发现（延后到插件真正加载失败或 doctor）；B-1a 用目录 mtime 指纹把这个窗口压到"目录被写过才重扫"；B-1b 风险由 app 侧安装流程兜底（我们自己的 pluginManager 是唯一写入方）。
**验证**：`[pm] registry=` 从 ~595ms 掉到两位数；装一个新插件 → 重启 → 插件正常加载（不因 trust 而漏）；故意删一个插件目录 → 引擎侧报错行为与现状一致（B-1a）/ app 侧安装流程先 refresh（B-1b）。

### B-2：select 阶段读改 `pluginValidation: "core-only"`（把冷成本搬出 select 相）

**锚点**：pre-bootstrap.ts:165（readGuardedGatewayRunConfig 里那次读）。

```ts
const snapshot = await readConfigFileSnapshot({
  isolateEnv: true,
  observe: false,
  pluginValidation: "core-only",   // ← 新增：validation.ts:219 不再触发 loadPluginMetadataSnapshot
});                                 //    materialize 用空 registry（io.snapshot.ts:75,325）
```

select 阶段真正需要的是 `snapshot.sourceConfig`（env 块、meta.lastTouchedVersion、valid 位）——插件级校验对"选环境"无用（future-guard 只读 meta 版本；applyConfigEnvVars 只用 env 块；collectEnvSecretRefIds 只走 secrets refs）。
**单独做是"搬家不是省"**（冷插件元数据会转嫁给 pre-bootstrap 那一趟全量校验，spawn→listening 总时间不变）；**必须与 B-1 组合**：B-1 把冷价打下来之后，B-2 让 select 相从 1.66s 掉到 ~250ms 且后续相也便宜。
**风险**：仅插件配置导致的 invalid 在 select 阶段会被视为 valid，报错推迟到 pre-bootstrap（fail-closed 语义保留，只是晚 ~200ms 暴露）；`runtimeConfig` 在 select 阶段为无插件默认（本阶段无人消费 runtimeConfig，需在 code review 时确认）。
**验证**：`cli.main.gateway-run-select-environment` ≤300ms；故意写坏 plugins.entries → 启动仍在 pre-bootstrap 阶段拒绝（跑 openclaw 侧 pre-bootstrap 相关测试：`src/cli/gateway-cli` + `src/config/io.snapshot.test.ts`）。

### B-3：两趟 guard 的快照复用（select 与 prepare 之间）

**锚点**：pre-bootstrap.ts:636（select 调 guard）与 :675-682（prepare 再调 guard）。第二次 guard 又做一次全量读 + `recover-suspicious`（smoke 实测 196.3ms，L1131）+ live-owner SQLite 检查。
**伪代码**：

```
guardGatewayRunSelectedConfig 首趟成功后，把 {snapshot, selectionSignature, configHash, configMtime}
存入模块级 lastGuardedGatewayRunCache（复用现有 lastGuardedGatewayRunSnapshot 变量，:30）；
prepare 路径进入时先比对 resolveGatewayConfigSelectionSignature(process.env) 与文件 stat 签名，
一致则跳过 readGuardedGatewayRunConfig / recoverGuardedGatewayRunConfig，直接沿用快照
（漂移兜底沿用现有 isSameGatewayRunConfigSnapshot + recheckGatewayRunBootstrap 机制，:726-770 已有）。
```

**预期收益**：`cli.main.gateway-run-pre-bootstrap` 315.8ms → ~60-100ms（省一次读 50ms + recover-suspicious 196ms + 部分恢复链）。
**风险**：漂移检测语义弱化——必须保留 fail-closed（签名/哈希/mtime 任一变即重走全 guard）；引擎侧测试 `run.supervised-lock.test.ts`、doctor-config-preflight 系列要过。
**验证**：`cli.main.gateway-run-pre-bootstrap` 掉到 <100ms；改配置文件 mtime 后启动仍能检出并拒绝/重读（现有 "Refusing to ..." 文案应照常出现）。

### B-4（零代码，运维杠杆）：Defender 排除目录

595ms 的 staleness 扫 + validate 里可能的 fs 大头对 Windows 实时防护极敏感。把引擎 runtime 根（`vendor\openclaw-runtime\current`）、state 目录（`%APPDATA%\NextWorkDev\openclaw-8.1\state`）、`third-party-extensions` 加进 Defender 排除，fs 段可再砍 20-50%。装机脚本一条命令，可与 B-1 叠加。

## 6. 收益汇总与落地顺序

| 方案 | 改动文件 | select 相 | spawn→listening 全链 | 风险 |
|---|---|---|---|---|
| A 埋点（常设化） | run-main.ts / pre-bootstrap.ts / validation.ts / plugin-registry-snapshot.ts | 0 | 0（拿数据） | ≈0 |
| B-1a 注册表快路 | plugin-registry-snapshot.ts:434,531 | -0.5~0.55s | **-0.5~0.55s**（冷插件扫描每进程一次，砍的就是它） | 低（mtime 指纹兜底） |
| B-1b trust persisted（app 门控） | 同上 + openclawEngineManager.ts spawn env | 同上 | 同上 | 低（app 兜底） |
| B-2 select 用 core-only | pre-bootstrap.ts:165 | 1.66s→~0.25s | 依赖 B-1（否则只是搬家） | 中低 |
| B-3 guard 快照复用 | pre-bootstrap.ts:30,237,636,675 | 0 | -0.2~0.3s | 中 |
| B-4 Defender 排除 | 装机脚本 | fs 段 -20~50% | 同左 | 0 |

**推荐顺序**：A（先落地常设埋点，确认 872ms 归属）→ B-1a（或先 B-1b 快速验证收益）→ B-2 → B-3。B-1+B-2+B-3 全落地后，select 相 1.66s→~0.25s，全链预期省 **~1.2~1.6s**（对 26.8s 的 spawn→listening 约 5-6%）。

## 附录 A：smoke log 实验数据原文（electron-smoke.log，2026-09-10）

第一趟冷启（行号:内容）：
```
688: cli.main.argv 94.1ms total=94.1ms
866-870: [bs] config.snapshot.read.file 0.3 / hash 0.1 / parse 0.3 / includes 2.0 / env 2.2
1061: [pm] registry=595.3ms manifest=1.3ms owners=1.2ms total=599.4ms idx=72
1063: [fw] workspaceDirs=25 resolved=1 total=25 skipped=24
1083-1086: [bs] validate 1471.4 / materialize 1.8 / observe 0.3
1090: cli.main.gateway-run-select-environment 1658.7ms total=1755.1ms
1101: 热读 validate 35.0ms   1116: 52.2ms   1128: 36.9ms(+recover-suspicious 196.3ms)   1153: 40.7ms
1160: cli.bootstrap.state-migration-guard 50.2ms
1169: cli.bootstrap.config-snapshot 49.3ms
1175: cli.main.gateway-run-bootstrap 1389.0ms
```
第二趟冷启（L1677-1787）同构：select 1587.3ms、validate 1389.3ms、[pm] 599.7ms。

注：`[bs]/[pm]/[fw]` 为当时实验构建打在 bundle 上的临时桩（当前 `vendor\openclaw-runtime\current\gateway-bundle.mjs` 里已无此桩，grep=0），分段名与源码 `deps.measure("config.snapshot.read.*")`（io.snapshot.ts）及 `PluginMetadataSnapshot.metrics` 字段一一对应，数据可信；方案 A 即把它落成源码常设。

## 附录 B：本机引擎真实形态（分析口径）

- spawn env（openclawEngineManager.ts:933-987）：`OPENCLAW_STATE_DIR`/`OPENCLAW_CONFIG_PATH`/`OPENCLAW_NO_RESPAWN=1`/`OPENCLAW_BUNDLED_PLUGINS_DIR=dist\extensions`/`OPENCLAW_GATEWAY_STARTUP_TRACE=1`/V8 compile-cache。
- openclaw.json（state\openclaw.json）：14KB；`agents.entries`=1；`plugins.load.paths=[...\third-party-extensions]`；`channels={openclaw-weixin}`；无 env 块。
- installed plugin index：sqlite（`state\state\openclaw.sqlite`），idx=72 条。
- 启动链 config 全量读次数：select 1 + pre-bootstrap guard 2（含 recover-suspicious）+ bootstrap 1 + run.ts 1 = 5 次；冷价只在第 1 次付（进程内 plugin-cache）。
