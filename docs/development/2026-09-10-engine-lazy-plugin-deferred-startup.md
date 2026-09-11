# 引擎冷启动优化复盘：插件统一 lazy 分批后置

> ⚠️ **口径修正（0911）**：本改造优化的是"server 启动阶段内"的插件阻塞（该段 16.3s→0.2s，埋点 `probe-flipped` 距 `http.listen` 仅 0.2s）。但 **spawn→可用的完整 wall-clock 并不是 1.2s**：gateway 进程起后还有 ~20s 的 CLI 预检段（config-snapshot×4 ≈ 10s 等）跑在 server 之前，本改造够不着。真实体感见第十一节：修复前 spawn→可用 26.8s，修复后 ~21.6-24s。**判引擎可用只认 wall-clock：进程首行日志 → `probe-flipped` 那行的时间差。**
>
> 日期：2026-09-10（0911 增补第九/十/十一节）
> 引擎版本：openclaw v2026.8.1（8.1）
> 源码提交：`8694d12094a` + `b842b098920`（/d/oc8/openclaw，7 文件+空路径修复）；本仓库 vendored 副本已同步同 7 文件（6 个逐字一致，post-attach 差一处=model-runtime 预热，见第十节）
> bundle 备份：`vendor/openclaw-runtime/win-x64/gateway-bundle.mjs.bak-lazydefer2-0910`（改坏回滚用）

## 一、成果数字

| 环节 | 改前 | 改后 | 数据来源（日志埋点） |
|---|---|---|---|
| HTTP 监听通 | ~1s | **1.19s** | `startup trace: http.listen Xms total=Yms` |
| `/startupz` 探针翻绿（app 判定引擎可用） | **~16.3s** | **~1.3s** | `sidecars.probe-flipped-before-plugins flippedBeforePlugins=true` |
| 6 插件加载完成 | 阻塞在翻绿前 | 后台 ~16s 就位 | `sidecars.ready loadedPluginCount=6 total=16.8s` |
| 插件加载期间事件循环卡顿 | weixin 单档 12.4s 卡死 | **eventLoopMax=0ms** | `startup trace ... eventLoopMax=` + `liveness warning ... eventLoopDelayMaxMs=` |

用户体感链路：app 界面 ~1.2s 可交互 → 引擎未就绪时消息走 tier-1 直连降级（首 token +1.5s）→ 引擎 ~1.3s 就绪后无缝切引擎会话。

## 二、根因（怎么诊断出来的）

8.1 网关的启动顺序（改前）：

```
http.listen (~1s，端口已通)
  → loadStartupPluginsIfNeeded() 同步等全部插件模块 load
      6 插件共 15.2s（openclaw-weixin 一个 12.4s —— jiti 主线程转译大 dist）
  → 全部完成后才 markSidecarsReady / unlockStartupMethods
  → /startupz 才回 ok（app 侧此时才认为引擎可用）
```

关键事实（决定修法方向）：
- **核心对话不依赖插件注册表**。chat 走 WS 网关方法 + 已配置的模型运行时，两者都在 http.listen 前后就绪。插件注册表只服务渠道连接器（IM 机器人）、扩展工具等。
- 插件 load 全部是同步的（`loadRuntimePluginCandidate` 返回 void），weixin 的 jiti source-transform 在主线程一档 12.4s，期间事件循环完全冻结。
- `loaderNativeMissesCount=6 / sourceTransformFallbacksCount=6`：6 个插件全部走 jiti 转译，没有一个能原生 require。

## 三、改动思路（两拳）

**Punch 1 —— 就绪探针在插件加载前翻绿**：
`http.listen` 之后、`loadStartupPluginsIfNeeded()` 之前，直接调 `unlockStartupMethods()` + `onSidecarsReady()`（即 `kernel.markSidecarsReady`，`/startupz` 从此回 ok）。这两个调用幂等——原有的末尾调用点保留，双调用安全。`activateScheduledServicesWhenReady` 在 post-attach 返回前本来就是 no-op（finish.ts 会再触发），不提前执行。

**Punch 2 —— 插件统一 lazy 分批后置**：
所有插件（不是只挑 weixin 单独处理）改走 `loadOpenClawPluginsDeferred`：同一个 registry session，逐候选 `loadRuntimePluginCandidate`，每个候选之间 `setImmediate` 让出事件循环。就绪不再等它，加载在后台自然跑完。

env 开关：`OPENCLAW_DEFER_STARTUP_PLUGIN_BATCHES`
- 未设置 / 空 = `1`（默认开，每个候选 yield 一次）
- `0` = 关闭分批，回退"一次同步全量"的老行为（但 Punch 1 的提前翻绿不受此开关控制）
- `N>1` = 每 N 个候选 yield 一次

## 四、文件对照（二次修改从这里下手）

源码在两处，内容完全一致（vendored 副本从 /d/oc8/openclaw 同步而来）：
- 构建树：`D:\oc8\openclaw\`（`pnpm build` 在这里跑）
- 本仓库：`openclaw/`（正式打包 build-openclaw-runtime.sh 的源，**不同步这里=丢修复**）

| # | 文件 | 改了什么 | 找哪段 |
|---|---|---|---|
| 1 | `src/gateway/server-startup-post-attach.ts` | **Punch 1 主战场**。`waitForSidecarStartTurn().then()` 内、`loadStartupPluginsIfNeeded()` 之前插入探针翻绿块（`sidecars.probe-flipped-before-plugins` 埋点 + `unlockStartupMethods()` + `onSidecarsReady?.()`）。搜索 `probe-flipped-before-plugins` 即到 | ~1397-1409 |
| 2 | `src/plugins/loader-runtime-load.ts` | **Punch 2 核心**。把原 `loadOpenClawPluginsInternal` 重构成 `openOpenClawPluginLoadSession()`（session = {cacheKey, orderedCandidates, step, finish, rollbackOnError}）；新增 `loadOpenClawPluginsDeferred(options, batchSize)`（await 版循环 + setImmediate yield）；`loadOpenClawPluginsInternal` 变为同 session 的同步循环。搜索 `loadOpenClawPluginsDeferred` / `OpenClawPluginLoadSession` | 84-108（deferred fn）、121-378（session） |
| 3 | `src/plugins/loader.ts` | 薄封装 `loadAndActivateRootPluginRegistryDeferred(options, batchSize)` → `loadOpenClawPluginsDeferred({...options, activate:true}, batchSize)` | 32-36 |
| 4 | `src/gateway/server-plugins.ts` | 抽出 `prepareGatewayPluginLoad`（autoEnable/resolvedConfig 等前置）+ `finalizeGatewayPluginLoad`（primeBinding/日志收尾）；新增 `loadGatewayPluginsDeferred`（await 加载 + finalize）。⚠️ **踩过的坑见第六节** | import 16-19、deferred fn ~810 |
| 5 | `src/gateway/server-plugin-bootstrap.ts` | 新增 `loadGatewayStartupPluginsDeferred(params, batchSize)`：复制 prepare 的前置段，走 deferred 加载，收尾（primeConfiguredBindingRegistry + diagnostics 日志）与同步版一致 | 162-228 |
| 6 | `src/gateway/server-startup-plugins.ts` | `loadGatewayStartupPluginRuntime` 参数加 `deferredStartupPluginBatchSize`；>0 走 deferred，=0 走原同步版（三态分派） | 240（参数 doc）、277-281（分派） |
| 7 | `src/gateway/server-startup-finish.ts` | env 解析 `resolveDeferredStartupPluginBatchSize`（30-40）；`loadStartupPlugins` 闭包内接线传入（~280） | 搜索 `OPENCLAW_DEFER_STARTUP_PLUGIN_BATCHES` |

**没动的**：`loadRuntimePluginCandidate`（单插件加载语义原样）、registry 激活/回滚路径（finish/rollbackOnError 语义与原版一致）、`prepareGatewayPluginBootstrap`（pre-bind 空注册表逻辑）、技能链（`runtime.early.skills-listener` 本来就 5.4ms，技能按会话懒加载，无需改）。

## 五、日志留痕（出问题看哪里）

日志文件（dev，8.1 引擎）：
`%APPDATA%\NextWorkDev\openclaw-8.1\logs\gateway-YYYY-MM-DD.log`
（app 侧引擎环境变量 `OPENCLAW_GATEWAY_STARTUP_TRACE=1`、`OPENCLAW_LOG_LEVEL=debug` 由 `openclawEngineManager.ts` 注入，无需手动开）

一次正常冷启动的完整轨迹（healthy 基线，按出现顺序）：

```
startup trace: runtime.early.skills-listener 5.9ms total=1106.1ms
startup trace: http.listen 7.8ms total=1188.4ms                 ← ① HTTP 通
startup trace: sidecars.probe-flipped-before-plugins flippedBeforePlugins=true loadedPluginCount=0.0
                                                                ← ② 新埋点：探针在插件前翻绿（Punch 1 生效的铁证）
startup trace: plugins.gateway-load.plugin.ask-user-question loadMs=42.4 ...
startup trace: plugins.gateway-load.plugin.lobster-media-generation loadMs=17.8 ...
startup trace: plugins.gateway-load.plugin.openclaw-weixin loadMs=11618.5 ...   ← 后台分批，逐插件报时
startup trace: plugins.gateway-load.plugin.browser loadMs=203.1 ...
startup trace: plugins.gateway-load.plugin.memory-core loadMs=521.8 ...
startup trace: plugins.gateway-load autoEnableMs=3.0 resolvedConfigMs=3.0 loadMs=14092.6 pluginIds=6  ← 汇总
startup trace: sidecars.ready loadedPluginCount=6.0 postReadySidecarCount=7.0 total=16793.0ms
                                                                ← ③ 插件全部就位（此时才算插件可用）
startup trace: sidecars.restart-sentinel 4.6ms total=16814.0ms
startup trace: sidecars.control-ui-assets ...
startup trace: sidecars.model-auth 9.1ms ...
startup trace: sidecars.model-runtime 1121.1ms ...              ← 模型运行时（chat 依赖，早就绪）
```

读法速查：

| 想确认什么 | 看哪行 | 正常值 |
|---|---|---|
| 引擎多快可用 | ② `probe-flipped` 的 total | ~1.3s |
| HTTP 是否通 | ① `http.listen total` | ~1.2s |
| 插件是否真的在后台加载 | 逐插件 `plugins.gateway-load.plugin.<id> loadMs=` | 一个个出现，间隔=加载时长 |
| 插件是否全部就位 | ③ `sidecars.ready loadedPluginCount` | =启用插件数，total ~16s |
| 事件循环是否被卡 | `liveness warning ... eventLoopDelayMaxMs=` 与 trace 尾部 `eventLoopMax=` | 加载期也应接近 0 |
| app 侧何时认为 running | app 控制台 `[CoworkStartTiming] engine running at app-uptime +Xms` | ~几秒 |

**故障指纹（对照排查）**：

1. **`sidecars failed to start: ReferenceError: xxx is not defined` + `Gateway failed to start`** → 打包/bundle 层丢符号（见第六节的坑）。随后 app 反复拉起 gateway、每次 1s 到 listen 就崩 → 看起来像"重启循环"。根因看 stderr 那行 ReferenceError 的符号名。
2. **`probe-flipped` 出现但 `sidecars.ready` 永不出现 / `loadedPluginCount` 一直 0** → deferred 加载链断了（throw 被 sidecars catch 吞掉只留一行 `sidecars failed to start`）。看 stability bundle：`%APPDATA%\NextWorkDev\openclaw-8.1\state\logs\`（崩溃时 gateway 会自动写全量现场）。
3. **引擎 1.2s 就绪但 IM 机器人连不上** → 正常现象窗口：翻绿(1.3s)→`sidecars.ready`(~16s) 之间插件注册表还是 pre-bind 空表，渠道连接器要等插件 load 完才 start。等 16s 或看 ③ 行确认。
4. **事件循环又卡死**（liveness warning eventLoopDelayMaxMs 又上秒）→ yield 失效，先查 env 是否被改成 0，再查是否新插件绕过了 deferred 路径（直接调 `loadAndActivateRootPluginRegistry`）。

## 六、踩过的坑（这个必须记）

**bundle 层 ReferenceError**：esbuild 打包不跑 tsc 类型检查。`server-plugins.ts` 调用了 `loadAndActivateRootPluginRegistryDeferred` 但 import 没带上时，TS 源里看不出任何异常、构建不报错，esbuild 把未导入的标识符当全局变量原样留在产物里 → 运行时 `ReferenceError: loadAndActivateRootPluginRegistryDeferred is not defined` → gateway 起不来 → app 侧重启循环（当天 12 次）。

教训：**每次改完引擎源码重建 bundle 后，必须先看一次 gateway 日志确认 `sidecars.ready` 出现，再收工**。快速自检：`grep -c "loadAndActivateRootPluginRegistryDeferred" gateway-bundle.mjs`（出现≥2 次即 import+调用都在）。

## 七、构建/部署/回滚（重新走一遍的步骤）

```
# 1. 引擎构建（~12 分钟）
cd /d/oc8/openclaw && pnpm build          # EXIT=0 才继续

# 2. 打 bundle（~4 秒，产物在 /d/oc8/openclaw/gateway-bundle.mjs）
cd newElectron1 && node scripts/bundle-openclaw-gateway.cjs /d/oc8/openclaw

# 3. 部署（先备份现行 bundle）
cp vendor/openclaw-runtime/win-x64/gateway-bundle.mjs vendor/openclaw-runtime/win-x64/gateway-bundle.mjs.bak-<tag>
cp /d/oc8/openclaw/gateway-bundle.mjs vendor/openclaw-runtime/win-x64/gateway-bundle.mjs

# 4. 同步 vendored 源码（漏了这步，下次正式打包丢修复！）
cp /d/oc8/openclaw/src/... 同名 7 文件 → newElectron1/openclaw/src/...

# 5. 验证：重启 app，看 gateway 日志 ①②③ 三行 + 无 "failed to start"
```

⚠️ **重建前必读（0911）**：现行 `win-x64/gateway-bundle.mjs` 上叠了另一条线的手工锚点热修（fileURL→native require 修复钉钉 .mjs 插件加载，见 `docs/development/2026-09-10-plugin-loader-fileurl-rootcause.md`），其源码孪生在 vendored `openclaw/src/plugins/native-module-require.{ts,js}`——**oc8 构建树没有这份源码**。直接走上面第 2/3 步会把该热修洗掉。重建前要么把 native-module-require 同步进 oc8，要么重建后重跑 `scripts/patch-gateway-bundle-fileurl.cjs`。盘点 `.bak-*` 备份确认没丢其他手工补丁。

回滚三级：
1. 只关分批（保留提前翻绿）：引擎 env 加 `OPENCLAW_DEFER_STARTUP_PLUGIN_BATCHES=0`
2. 整体退回旧 bundle：`cp .../gateway-bundle.mjs.bak-lazydefer2-0910 .../gateway-bundle.mjs` + 重启 app（引擎进程下次拉起自动生效）
3. 源码回退：git revert `8694d12094a`（oc8）+ 本仓库 vendored 7 文件同退

## 八、为什么安全（论证记录）

- `markSidecarsReady` / `unlockStartupMethods` 幂等（server-lifecycle 240-247），原调用点保留，双调用无害。
- 核心对话链路（WS gateway methods + model runtime）不读插件注册表 —— model runtime 是独立 sidecar（trace 里 `sidecars.model-runtime`），注册表只影响渠道/扩展。
- deferred 加载与同步加载**共享同一个 registry session 语义**：单候选仍走 `loadRuntimePluginCandidate`，finish() 里的激活/缓存/诊断收尾逐行未变，失败时 rollbackOnError 行为与原版一致（回滚已加载插件的副作用，不污染 active registry）。
- 窗口期（1.3s→16s）插件注册表 = pre-bind 空表（本来就是这个值，pre-bind 阶段就发布空表）；窗口期查渠道状态的调用看到的是"还没就位"，不是错误。

## 九、0911 增补：空插件路径激活丢失修复

**问题**：`8694d12094a` 把单体 `loadGatewayPlugins` 拆成 prepare/empty/finalize 三段时，**空插件路径**（`pluginIds.length === 0`，即配置里没有任何启动插件，比如 `plugins.enabled=false`）原有的两行被漏掉了：

```ts
setPluginRuntimeLoadContext(pluginRegistry, loadContext);   // 空注册表仍持有 artifact 策略
activatePluginRegistry(pluginRegistry, null, "gateway-bindable", params.workspaceDir);
```

**触发条件**：startup 插件数为 0。当前环境 6 个插件，**不触发**——这就是 0910 部署后一切正常的原因（deployed bundle 里带这个潜在 bug，但没走到那条路径）。

**修复**（0911，oc8 + vendored 两树同修，各 3 处小改）：
1. `PreparedGatewayPluginLoad` 的 empty 变体加 `loadContext` 字段；
2. `prepareGatewayPluginLoad` 空路径返回 `{empty:true, ..., loadContext}`；
3. `emptyGatewayPluginLoadResult` 内恢复上面两行 + 原注释。

**注意**：当前 deployed bundle（`gateway-bundle.mjs`，0910 构建）**不含**此修复。下次重建自动带上；想立即生效就走第七节构建流程。在这之前只要启动插件数 >0 就无行为差异。

## 十、vendored 树游离改动盘点（同步时发现的存量）

0911 逐字核对 vendored `openclaw/` 与 oc8 构建树时，发现 vendored 工作区里有一批**早前会话留下的未提交引擎改动**。它们**从未进过任何 dev bundle**（dev bundle 全部从 oc8 构建），只会在下次**正式打包**（build-openclaw-runtime.sh）时生效。全部保留、随本次一并提交，行为变化如下：

| 文件 | 改动 | 行为变化 |
|---|---|---|
| `openclaw/openclaw.mjs` + `packages/` 6 个文件 | 用户可见报错文案 "openclaw:"→"engine:"、去掉 docs.openclaw.ai 外链 | 纯文案/去品牌，无逻辑 |
| `src/config/io.read-helpers.ts` | `OPENCLAW_GATEWAY_STARTUP_TRACE=1` 时输出 `config.snapshot.read.*` 分段耗时 | 只加日志，无逻辑 |
| `src/gateway/server-startup-bootstrap.ts` | `startup.maintenance`（首启 per-agent SQLite 开 + transcript 索引对账，~10s）改 `void` 后台跑 + 失败仅 warn | **不再阻塞网关监听**；未入库对账下次启动重试 |
| `src/gateway/server-startup-post-attach.ts` | `sidecars.model-runtime`（最慢 sidecar ~15s I/O）改 `void` 后台预热 + 失败仅 warn | **就绪不再等模型运行时发布**；请求路径读方要么走替换门要么 await（改动注释里已论证） |

后两条是真正的行为优化，方向与 lazy 双拳一致（就绪与重活解耦），但因为没经过 dev bundle 验证，**保守起见先只在 vendored 落盘**：正式打包前若想先验证，把这两处同样应用到 `/d/oc8/openclaw` 再走第七节构建即可。回滚各自独立：revert 对应文件即可，互不影响 7 文件主改动。

另：vendored 树里有大量 `?? openclaw/**/src/**.js` 未跟踪文件 = 历史 tsc/esbuild 构建产物落在了源码目录，属垃圾文件，**不要 git add**，下次打包前可清理。

## 十一、0911 口径修正：真实 wall-clock 与剩余瓶颈（重要）

**曾用错误口径**：`http.listen total=1188.4ms` 这类 trace 的 `total` 是 **server 阶段内部 epoch**（server-start 时刻起算），不是从 gateway 进程 spawn 起算。早期对外说"1.2s/1.3s"把 epoch 数当成了 spawn→可用，**错了**。正确量法：

```
spawn→可用 = 「日志里该 boot 第一行的时间」→「sidecars.probe-flipped-before-plugins 那行的时间」
```

三场实测（wall-clock，日志时间戳直接相减）：

| 场次 | bundle | spawn→可用（探针翻绿） | 插件全部就位 |
|---|---|---|---|
| 0910 17:30（修复前） | 旧 | **26.8s**（app 自测 milestone） | +27.3s |
| 0910 23:29（修复后验证场） | 新 | **~21.6s**（23:28:47→23:29:08.9） | +37s |
| 0910 23:57（用户真实会话） | 新 | **~24.1s**（23:57:33.8→23:57:57.9） | +45.7s |

结论：**本改造的真实收益 = 26.8s → ~22-24s（约 3-5s）+ 插件不再阻塞可用性 + 事件循环零卡顿**。收益被吃掉的原因：剩余 ~20s 在 CLI 预检段（`cli.bootstrap.*` / `cli.main.*`，跑在 server epoch 之前，本改造作用范围之外）。

23:57 场的 ~23s 前奏构成（`gateway-2026-09-10.log` 15:57:33.8→15:57:56.6）：

| 段 | 耗时 | 说明 |
|---|---|---|
| `cli.main.gateway-run-select-environment` | 2.3s | 环境选择+导入 |
| `cli.bootstrap.config-snapshot` ×4 | **~10.2s（首遍 7.1s）** | `readDoctorConfigPreflightSnapshot` 带 `includePluginMetadata`：扫插件目录/索引。18:20 场同段仅 8ms——差异在走了 migration-checkpoint 全量分支 |
| `cli.bootstrap.legacy-state-migrations` | 1.4s | |
| `cli.bootstrap.plugin-convergence` | 2.4s | |
| 其余（imports、guards、plugin-plan 等） | ~6.7s | |

**根因已钉死（0911 夜，双路交叉验证）**：不是崩溃循环、也不是 app config-sync——是 **bundle-only 部署布局丢了 build-info.json**。`resolveStartupMigrationBuildIdentity` 只认三个候选路径（`./build-info.json`、`../build-info.json`、`../../dist/build-info.json`，见 `openclaw/src/config/startup-migration-checkpoint.ts:128-130`），而 bundle-only 布局里真身在 `win-x64/dist/build-info.json`——三候选全落空 → buildIdentity=null → 启动迁移检查点**恒判"需要全量"且成功后不落标**（直查生产 state sqlite：schema_meta 永远只有 primary 行）→ 每场全量预检。18:20 场的 8ms 快是 0909 调试 bundle 的强制跳过 hack，不是真实快路径；22:51 崩溃循环与此无因果。修复与验证见第十二节。

**用户体感现状（为什么 24s 也不难受）**：app 界面 ~1.8s 可交互，消息 tier-1 直连降级（用户 23:57 场实测首 token 1.5s、完成 2.4s），引擎 ~24s 就绪后自动切引擎会话。启动优化的"感知摊薄"靠的是这条降级链，不全是引擎本身。

## 十二、0911 夜：build-info 修复落地 + 两连发实验实证

**修复（零引擎码改，纯部署资产补齐）**：
1. `vendor/openclaw-runtime/win-x64/build-info.json` —— 从 `dist/build-info.json` 拷到 bundle 根（内容：version 2026.8.1 / commit ea806575… / builtAt 2026-09-08T19:19:35.782Z），命中引擎三候选中的 `./build-info.json`；
2. [scripts/openclaw-bundle-assets.cjs](../../scripts/openclaw-bundle-assets.cjs) 加第二条 target（`build-info.json` ← `dist/build-info.json`），未来重建 bundle 自动带上。规约：**触及迁移/收敛语义的 bundle 热修必须 bump builtAt**，否则检查点不失效会留盲区。

**验证实验**（`scripts/tmp-gw-twice.sh`，绕开 app 直连两连发，隔离态复制自生产 state，剥 provider key 防插件自动配置污染）：

| 场 | spawn→probe-flipped | config-snapshot | 说明 |
|---|---|---|---|
| run1（修复后首启） | **14.3s** | 4 遍（3.1s+0.58+0.58+0.58） | 全量预检 + **落检查点**（schema_meta 新增 `state-migrations`/`startup-migrations` 两行，app_version 字段含 build identity + config hash） |
| run2（两场间零改动） | **2.5s** | **0 遍** | 快路径：整个 `cli.bootstrap.*` 预检段被跳过，CLI 段只剩 argv(68ms)+select-env(853ms)+imports |
| 配置 hash | 前=后（91a9fa37…） | — | 引擎两场间没改写 openclaw.json |

**结论：嫌疑 1（引擎侧结构性缺陷）成立且已修复**。稳态快路径真实存在：spawn→可用 2.5s（实验环境，NODE_COMPILE_CACHE 热 + 插件目录限定）。生产 6 插件 + 冷 compile cache 下稳态预期 4-6s（select-env 生产 ~2s + server ~1.2s），正好打进 ≤10s 目标。

**同一实验顺手验证了 fileURL 锚点热修（0911 02:09 run1）**：`loaderCallsCount=6 nativeHits=6 nativeMisses=0 fallbacks=0`（修复前 6/6 misses），weixin 插件 693ms（修复前 16.4s）、gateway-load 整段 1.6s（修复前 19.9s）、插件全部就位距 probe <1s、eventLoopMax=0。生产下次重启即生效（bundle 00:13 已带热修）。热修要长效需把源码孪生移植进 oc8 构建树，见 `2026-09-11-coldboot-analysis-jiti-cache.md`。

**⚠️ 长效一环（app 侧 B1，已实施 0911 上午）**：检查点身份嵌 config 内容 hash（app_version 字段尾部 549047…）。实验两场 hash 不变所以快路径成立；但生产 app config-sync 每场改写 openclaw.json（token proxy / mcp bridge 两个 `listen(0)` 随机端口进 models/plugins 键）→ config hash 变 → 检查点失效 → 又回全量。**B1 已落地**：三个 loopback 服务改固定候选端口链（47880-47888，冲突回退 `listen(0)`，详见 `2026-09-11-coldboot-analysis-app-config-sync.md` §7）——生产第二次重启起 config hash 稳定、快路径长效。真改模型配置的场景检查点失效、那一场全量、之后复稳——语义正确。

**引擎侧剩余可选项**（都在分析文档里，按老规矩方案先行）：select-env 三连修 ~1.2-1.6s（`2026-09-11-coldboot-analysis-select-environment.md`）、config-snapshot 4 遍 memo 合并（仅首启/配置变更场受益，`2026-09-11-coldboot-analysis-config-snapshot.md`）、Defender 排除目录（零代码杠杆）。
