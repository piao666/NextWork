# 冷启动攻坚：插件 jiti 降级与 compile-cache 失效全解（2026-09-11）

> 范围：openclaw v2026.8.1 引擎（vendor/openclaw-runtime/win-x64）插件模块加载链路。
> 性质：分析 + 方案（只写方案不改码，按约定用户决定修改时机）。
> 结论先行：6/6 插件走 jiti 的根因是 **win32 下插件入口被包成 `file:///` URL 喂给 native require，被误判为"缺依赖"而降级**，锚点热修已于 09-11 00:13 落进当前 bundle——**✅ 已于 09-11 02:09 两连发实验（run1）实证生效：`loaderCallsCount=6 nativeHits=6 nativeMisses=0 fallbacks=0`，weixin 693ms（对照修复前 16.4s）、gateway-load 整段 1.6s（对照 19.9s）、sidecars.ready 距 probe <1s**（实验细节见 `2026-09-10-engine-lazy-plugin-deferred-startup.md` 第十二节）；jiti fsCache 其实**已接线且在命中**，但它只缓存 transform、不省 2000+ 模块的求值，且缓存目录随引擎重部署抖动，**到不了亚秒**——主线的 native require 已被上述数据坐实，剩余动作只有"把热修源码孪生移植进 oc8 构建树防重建洗掉"（§5 方案 A）。

---

## 1. 现象与 Trace 证据

### 1.1 23:58 那趟（main-2026-09-10.log，行 48845 附近）

```
plugins.gateway-load loadMs=19915.7
loaderCallsCount=6 nativeHits=0 nativeMisses=6
sourceTransformForced=0 sourceTransformFallbacks=6
top targets: file:///C:/Users/cy599/AppData/Roaming/NextWorkDev/third-party-extensions/{...}/dist/index.js  (全部是 file:// URL)
weixin loadMs=16363.5
```

23:29 那趟同构：weixin 11618.5ms，同样 6/6 misses。

### 1.2 关键对照组（同日志，行 48904 附近）

```
sidecars.plugin-loader callsCount=1.0 nativeHitsCount=1.0 nativeMissesCount=0.0
```

sidecar/bundled-channel 链路加载**同一个 weixin 插件**，在同一趟、同一个（修复前的）bundle 上，**1 次调用 1 次原生命中**。两链路唯一差异是传入路径形态：sidecar 传**裸路径**，gateway-load 传 `file:///` URL。这把根因钉死在路径形态上，而不是"引擎内 native require / alias 窗口不行"。

### 1.3 bundle 备份取证（时间线）

| 文件 | mtime | Ovv（tryNativeRequireJavaScriptModule）是否含 file:// 转换 |
|---|---|---|
| gateway-bundle.mjs.bak-fileurl-2026-09-10-16-13- | 09-10 23:19 | 否 |
| gateway-bundle.mjs.bak-lazydefer2-0910 | 09-10 23:19 | 否 |
| **gateway-bundle.mjs（当前）** | **09-11 00:13** | **是**（`if(e.startsWith("file://")){e=__bundleFileURLToPath(e)}`） |

结论：**23:58 的 6/6 misses 跑的是修复前的 bundle**；修复 00:13 才进 bundle，之后日志里只有 GW-RESTART-DIAG 行。~~下一步动作里"跑一趟 smoke"就是验证本身~~ **→ 验证已完成（0911 02:09 两连发实验 run1，生产 state+同一批 6 插件、同一 bundle）**：

```
startup trace: plugins.gateway-load ... loadMs=1645.8 pluginIds=6
  loaderCallsCount=6.0 loaderNativeHitsCount=6.0 loaderNativeMissesCount=0.0
  loaderSourceTransformForcedCount=0.0 loaderSourceTransformFallbacksCount=0.0
plugins.gateway-load.plugin.openclaw-weixin loadMs=693.1    ← 修复前 16363.5
sidecars.ready 5.3ms total=3399.1ms eventLoopMax=0.0ms      ← 插件全部就位距 probe <1s
```

### 1.4 本机复现数据（我这台 Node 24.16 / MSYS，引擎是 Electron Node 24.19）

| 实验 | 耗时 | 备注 |
|---|---|---|
| native require(esm) + 642 条 SDK alias 窗口（registerHooks + _resolveFilename 补丁）加载 weixin | **4860 ms** | 对照引擎内 16.4s |
| jiti 精确复刻（nativeModules 剥离 openclaw、file:// 入口、全量 alias），**冷**（空缓存目录） | 83048 ms，写 2031 个 .cjs | 复刻 createLazySourceTransformLoader 的真实配置 |
| 同上，**热**（第二次跑，缓存全命中） | **62151 ms，零新写入** | 命中只省 ~25% |

---

## 2. 判定树全景：计数器在哪自增

核心文件 `openclaw/src/plugins/plugin-module-loader-cache.ts`（两树一致），入口包装 `openclaw/src/plugins/loader-module-runtime.ts`。

```
loader-module-runtime.ts:133-134
  createLoaderForModule(modulePath)(toSafeImportPath(modulePath))   ← ★ win32: 裸路径 → file:/// URL（target 形态从这里坏掉）
        │
        ▼
plugin-module-loader-cache.ts:157-193  resolvePluginModuleLoaderCacheEntry
  :160  loaderFilename = toSafeImportPath(loaderFilename ?? modulePath)   ← 同样包成 file://（只影响 jiti 缓存目录计算，sdk-alias.ts:142-151 已做 fileURLToPath 还原）
  :161  tryNative = resolvePluginLoaderTryNative(modulePath)              ← 用【裸路径】判：.js/.mjs/.cjs/.json（非 bun）→ true
  :178  transformOpenClawDependencies = params.transformOpenClawDependencies ?? tryNative   ← gateway 路径默认 true
        │
        ▼
plugin-module-loader-cache.ts:225-292  createPluginModuleLoader
  ├─ :259 !params.tryNative 分支（调用方显式关 native，如 channels/plugins/module-loader.ts loadModuleWithJiti 传 tryNative:false）
  │     :262 calls += 1
  │     :263 sourceTransformForced += 1        ← "forced" 计数器唯一自增点（本趟=0，证明不是这条路）
  │
  └─ :275 tryNative 分支（gateway-load 6 插件全在这）
        :277 calls += 1
        :278 native = tryNativeRequireJavaScriptModule(target, {allowWindows:true, aliasMap:resolveAlias, fallbackOnMissingDependency:true})
        ├─ native.ok → :284 nativeHits += 1; return moduleExport        ← sidecar 走到的终点
        └─ 否则     → :287 nativeMisses += 1
                     :288 sourceTransformFallbacks += 1                  ← ★ 本趟 6/6 的自增点
                     :289 recordSourceTransformTarget(target)            ← trace 里那串 file:// top targets 的来源
                     → createLazySourceTransformLoader（:195-223）
                       :207 buildPluginLoaderJitiOptions(getAliasMap(), {modulePath: loaderFilename})
                       :214-215 transformOpenClawDependencies=true → nativeModules 剔除 "openclaw"（SDK 依赖也要 transform → 2031 个文件的图）
                       :217 tryNative: false（jiti 本身强制不试 native —— 它就是兜底，设计如此）
```

trace 发射点：`src/gateway/server-plugins.ts:753-784`（plugins.gateway-load，取 loaderStats 前后差值）、`src/gateway/server-startup-post-attach.ts:1511-1524`（sidecars.plugin-loader）。

### 2.1 tryNativeRequireJavaScriptModule 内部（native-module-require.ts）

```
tryNativeRequireJavaScriptModule(modulePath, {allowWindows, aliasMap, fallbackOnMissingDependency})
  [修复后 vendored 版] :98   requirePath = toNativeRequirePath(modulePath)   ← ★ 修复本体：file:// → fileURLToPath → 裸路径
                        :99  isJavaScriptModulePath(requirePath)             (.js/.mjs/.cjs)
                        :103 requireWithOptionalAliases(requirePath, aliasMap)
                              = withNativeRequireAliases 窗口：Module._resolveFilename 补丁 + Module.registerHooks resolve 钩子（642 条 SDK 子路径 alias）
                              + require(esm)（Node 22+ 原生支持）
                        :108 isSourceTransformFallbackError(error, requirePath)  ← MODULE_NOT_FOUND 且 fallbackOnMissingDependency=true
                              → 判 {ok:false}（"缺依赖"语义）→ 上层记 nativeMisses → jiti 兜底
```

**误判机理**：win32 的 `require("file:///C:/...")` 不认 URL 字符串，抛 MODULE_NOT_FOUND；`fallbackOnMissingDependency:true` 把它当"插件真缺依赖"处理返回 {ok:false} —— 于是 6 个健康插件全部被判死、全部塞给 jiti。修复（toNativeRequirePath）把 URL 还原成裸路径，native 分支契约恢复。

### 2.2 其余"可能逼 jiti"的节点逐一排查结论

| 疑似逼 jiti 的节点 | 排查结论 |
|---|---|
| `sourceTransformFallbacks` 触发条件（isSourceTransformFallbackError + fallbackOnMissingDependency） | 就是上面的 MODULE_NOT_FOUND 误判，**唯一根因节点**；修复后 URL 形态不再触发（真缺依赖仍会正确降级，语义保留） |
| .mjs/.js 扩展名策略（resolvePluginLoaderTryNative，sdk-alias.ts:1589-1604） | 6 插件入口全为 .js（weixin 是 "type":"module" 的 ESM，Node 24 require(esm) 直接支持，复现 4860ms 已证）→ **不构成阻断** |
| preferBuiltPluginArtifacts（bundled.ts:253 sidecar 路径） | 传裸路径 + preferBuiltDist，同 bundle 上 1/1 原生命中 → **反证链路通**，是对照组不是阻断点 |
| 虚拟模块/别名缺失 | gateway 路径 preparePluginLoaderAliases 正常生成 642 条全限定 alias（复现脚本用同款 map 成功）；**无此问题** |
| jiti 自身 tryNative:false | 兜底 loader 的设计行为，不是额外病因；native 命中时它根本不会实例化（lazy） |

---

## 3. jiti 2.x 缓存三层剖析（为什么"看起来没生效"，以及它本来也救不了）

### 3.1 fsCache 已接线、默认开

- 选项名：jiti 2.7.0 的 `fsCache`（目录字符串；另有 `moduleCache` 是进程内模块缓存，与磁盘无关）。
- 引擎接线：`sdk-alias.ts:1541-1563 buildPluginLoaderJitiOptions` → `fsCache: resolvePluginLoaderJitiFsCacheOption(params)` → `shouldUseJitiFsCache()`（env `JITI_FS_CACHE`/`JITI_CACHE`，**默认 true**）→ `resolvePluginLoaderJitiFsCacheDir`。
- 已核实 app 侧（openclawEngineManager.ts / electron-dev.cjs / gateway-launcher.cjs）**没有任何 JITI_* 覆盖** → 引擎内默认开。

### 3.2 缓存目录与 key 规则

- 目录：`%LOCALAPPDATA%\openclaw\jiti\{plugin-sdk version}\{引擎 package.json 的 mtimeMs}-{size}`（sdk-alias.ts:153-173；packageRoot 经 resolveJitiCacheModulePath:142-151 已处理 file:// 输入）。
- 文件名：`{父目录名}-{basename}.{hash(文件绝对路径,16)}.cjs`。
- 内容：transform 产物 + 尾注 ` /* v9-{hash(源码,16)} */`；读取时用尾注对当前源码重新校验，**源码变即单文件失效（真正的正确性闸门）**。
- 写入跳过规则：产物含 `__JITI_ERROR__` 不写；目录 mkdir/不可写时 `prepareCacheDir` **静默**把 fsCache 置 false。

### 3.3 实测证据：缓存"没生效"是错觉，它一直在命中，只是没用

磁盘取证（`C:\Users\cy599\AppData\Local\openclaw\jiti\2026.8.1\`）：

- 当前代目录 `1788895852649-128156`（印记=09-10 15:54 重部署的引擎 package.json）内 **3500 个 .cjs**，前几个文件名与本机精确复刻的 weixin 缓存**逐字相同**（`action-_add_immutable.4a969b52.cjs`、`action-_add_optional.3052836f.cjs`…，哈希一致 = 同源码同路径）→ 引擎此前确实把 weixin 的 jiti transform 缓存写进了这里。
- 该目录 mtime 停在 15:54，23:29 / 23:58 两趟**零新文件**（全盘只有 dingtalk 一个 23:28 的文件落在 `unknown/no-package-json/`）→ **那两趟 11.6s/16.4s 的 jiti 加载是纯读命中**。
- 目录堆积：2026.8.1 下 **6 个互不复用的印记目录**（Sep 5 两个 …-129990/…-128156 → Sep 8/9/10 各一）→ **每次重部署（package.json mtime 变）就换新空目录、整代重付一次全量 transform**，旧目录成死重。这是"每跑必全价"体感的另一半来源：重部署后的第一趟永远是冷 transform（我复刻冷跑 83s / 2031 文件量级）。

### 3.4 为什么命中了也到不了亚秒

热缓存实测只省 transform：**冷 83.0s → 热 62.2s（约 -25%）**。jiti 的 fsCache 只缓存 babel transform 产物，**2000+ 个模块的 CJS 求值（执行）照付**——weixin 图里 46 个 dist/src 文件 + 剥离 openclaw 后连 SDK 依赖一起 transform/求值（plugin-module-loader-cache.ts:178 + :214-215，gateway 路径 transformOpenClawDependencies 默认 = tryNative = true）。引擎内 16.4s 比我复刻的 62s 快，差异来自 NODE_COMPILE_CACHE（V8 编译缓存，app 注入）+ Electron V8 24.19 + 进程内热状态，但量级不变：**求值主导，jiti 路线封顶就是"秒级到十几秒"，亚秒无门**。

---

## 4. 方案

### 方案 A（主线）：让 6 插件全走 native require

**条件链全图**（修复后每一步都通）：

1. `loader-module-runtime.ts:134` 仍产出 file:// target（不动它——它服务 ESM import 语义）；
2. `native-module-require.ts`（vendored 修复孪生，7177B 版）：`toNativeRequirePath` 在 `tryNativeRequireJavaScriptModule:98` 和 `clearPluginModuleRequireCache:124` 两处把 file:// 还原裸路径；
3. `isJavaScriptModulePath` 过 .js；
4. `requireWithOptionalAliases`：`_resolveFilename` 补丁 + `registerHooks` 别名窗口（642 条）+ Node 24 `require(esm)`；
5. 不再抛 MODULE_NOT_FOUND → `native.ok` → `nativeHits++`，jiti 兜底 loader 永不实例化。

**已落地（无需再做）**：
- bundle 锚点热修：当前 gateway-bundle.mjs（09-11 00:13）的 Ovv 已带 `__bundleFileURLToPath` 转换；
- vendored 源码孪生：`newElectron1/openclaw/src/plugins/native-module-require.{ts,js}`（含 16/16 测试）。

**待办 1 —— 移植进 D:\oc8 主树（缺口已核实）**：
`D:\oc8\openclaw\src\plugins\native-module-require.ts` 是 6038B 旧版、**0 处 toNativeRequirePath**；vendored 树是 7177B 新版（+ .js 孪生 6115B）。完整 diff 只有 4 处（上机即抄）：

```diff
- import { pathToFileURL } from "node:url";
+ import { fileURLToPath, pathToFileURL } from "node:url";

+ function toNativeRequirePath(modulePath: string): string {        // 新增，~24 行
+   if (!modulePath.startsWith("file://")) return modulePath;
+   try { return fileURLToPath(modulePath); } catch { return modulePath; }  // 坏 URL 原样返回→照旧降级
+ }

  tryNativeRequireJavaScriptModule:
-   if (!isJavaScriptModulePath(modulePath)) ...
+   const requirePath = toNativeRequirePath(modulePath);
+   if (!isJavaScriptModulePath(requirePath)) ...
-   requireWithOptionalAliases(modulePath, ...)
+   requireWithOptionalAliases(requirePath, ...)

  clearPluginModuleRequireCache:
+   const requirePath = toNativeRequirePath(modulePath);
-   nodeRequire.resolve(modulePath)
+   nodeRequire.resolve(requirePath)
```

**待办 2 —— 验证（跑一趟 smoke 就是验证）**：
看新日志 `plugins.gateway-load` 行：**nativeHits 6 / nativeMisses 0 / sourceTransformFallbacks 0 / sourceTransformForced 0**，weixin loadMs 进入 **~1-2s** 区间（native 复现 4860ms@冷 Node、引擎内 sidecar 原生命中 + V8 编译缓存 → 预期更低）；sidecars 行应保持 1/1 不变。若仍出 misses，看 top targets 是否还有 file:// 形态残留（说明还有第三条包装链路没盖到）。

**风险**：
- require(esm) 不支持顶层 await 的模块 → 会抛 ERR_REQUIRE_ASYNC_MODULE... 实际是 require(esm) 对 TLA 直接报错 → 该插件正确降级 jiti（语义与修复前一致，无回归面）；weixin dist 复现已证无 TLA。
- alias 窗口期并发：`withNativeRequireAliases` 窗口内的解析全部走 alias 表，窗口外不受影响（sidecar 已在产线用同窗口跑通）。
- 坏 file:// URL（理论）：原样返回 → native 拒收 → 照旧 jiti，行为不变。

**预期收益**：weixin 16363.5ms → **~1-2s**；gateway-load 总 19.9s → **~2-3s**；IM 机器人/渠道连接器上线延迟 +16s → +~1-2s。达亚秒目标（<1s）大概率需要叠加方案 A'（把 6 个第三方插件的加载移出关键路径/预加载），本方案先拿掉 16s 大头。

### 方案 B（辅线，可选）：jiti fsCache 目录印记加固（只惠及残余 jiti 路径）

**问题**：`resolvePluginLoaderJitiFsCacheDir`（sdk-alias.ts:153-173）用 `{mtimeMs}-{size}` 当安装印记 → 重部署必换目录 → 6 个死目录堆积 + 每代重付一次全量 transform。

**改法**（两选一，锚点都在 sdk-alias.ts:161-172）：

```diff
// B1：内容印记（推荐）
- installMarker = `${Math.trunc(stat.mtimeMs)}-${stat.size}`;
+ installMarker = hashFileContentSync(packageJsonPath);   // 读 package.json 内容做哈希
// B2：环境变量钉住稳定根
+ const pinned = process.env.OPENCLAW_JITI_CACHE_ROOT;   // app 侧 engine env 里注入一个固定目录
+ if (pinned) return pinned;
```

**正确性论证**：jiti 的**单文件失效闸门是产物尾注 ` /* v9-{源码哈希} */` 的读时校验**（jiti.cjs getCache），目录印记只是粗粒度世代隔离；改成内容哈希/钉住后，源码变化的文件照样单点失效，不会吃到陈旧 transform。目录印记本来就是过度保守。

**收益边界（务必认清）**：方案 A 落地后 6 插件不再进 jiti，B 只帮残余 jiti 路径（TS/TSX 源、真缺依赖降级、调用方显式 tryNative:false 的 channels loadModuleWithJiti）。对 weixin 16.4s 无贡献——求值主导（3.4 节）。

**验证**：重部署两个版本后 `jiti\2026.8.1\` 下目录数不增长；重部署后第一趟不再写满 ~2000 文件（有命中）；残余 jiti 目标首载耗时下降 ~20-25%（transform 段）。

---

## 5. 风险/收益总表

| 方案 | 改动面 | 风险 | 收益 | 验证信号 |
|---|---|---|---|---|
| A-移植（oc8 补 toNativeRequirePath） | 1 文件 4 处 diff | 低（坏 URL 原样降级，语义不变） | weixin 16.4s→~1-2s | nativeHits=6/nativeMisses=0/fallbacks=0；weixin loadMs <2000 |
| A-验证（跑一趟 smoke） | 零改动 | 无 | 证实 00:13 热修生效 | 同上（当前 bundle 已含修复） |
| B1 内容印记 | sdk-alias.ts 1 处 | 低（尾注校验兜底正确性） | 残余 jiti 路径免每代重付 transform | jiti 目录数不随重部署增长 |
| B2 钉根目录 | sdk-alias.ts + app engine env | 低 | 同 B1，跨版本复用更彻底 | 同上 |

**不做**：试图靠 jiti cache 把 weixin 做到亚秒——实测热缓存仅 -25%（83.0→62.2s），求值主导，结构性不可能；别在这条线上投入。

---

## 6. 附录：证据与复现清单

- 主日志：`C:\Users\cy599\AppData\Roaming\NextWorkDev\logs\main-2026-09-10.log`（行 48845 gateway-load 6/6；行 48904 sidecar 1/1 native）。
- bundle 取证：`vendor\openclaw-runtime\win-x64\gateway-bundle.mjs`（00:13，含修复）+ 两个 .bak（23:19，均不含修复）。
- 缓存取证：`C:\Users\cy599\AppData\Local\openclaw\jiti\2026.8.1\`（6 印记目录；当前代 3500 文件、与复刻缓存文件名逐字一致、mtime 停 15:54）。
- 复现脚本（Temp）：`jiti-weixin-exact.js`（精确复刻：冷 83.0s/2031 文件、热 62.2s/零写入）、`native-require-repro.js`（native+alias 窗口 4860ms）、`jiti-weixin-repro2.js`（全量 alias 复刻）。
- 关键源码锚点：`loader-module-runtime.ts:133-134`（file:// 包装）、`plugin-module-loader-cache.ts:160/161/178/214-217/259-292`（判定树与计数器）、`native-module-require.ts`（vendored 新版 :47-58/:98/:124 vs oc8 旧版缺口）、`sdk-alias.ts:142-179`（缓存目录）、`sdk-alias.ts:1541-1563`（jiti 选项）、`server-plugins.ts:753-784` / `server-startup-post-attach.ts:1511-1524`（trace 发射）。
