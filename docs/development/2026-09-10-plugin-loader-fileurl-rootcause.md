# 插件加载器 file:// URL 根因：钉钉机器人（.mjs 插件）加载失败 + 全体插件加载被拖慢（2026-09-10）

> 交接文档。**2026-09-11 更新：已实施。** 通道 A（bundle 锚点热修）已应用到 `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs`（备份 `.bak-fileurl-2026-09-10-16-13-`，`node --check` 语法通过，guard 落点已抽查）；通道 B（源码修复）已落地 `.ts` + `.js` 孪生并新增 2 个回归用例，`native-module-require.test.ts` 16/16 通过。重启应用（网关重新 spawn）即生效。实施细节见文末"实施记录"。

> 本修复与冷启动优化、热路径断连四刀零冲突，且顺手把插件加载 ~16s 压到 <1s（同方向收益）。

## 一句话结论

引擎的插件模块加载链在 win32 上把所有插件路径先转成 `file:///` URL 再喂给 native `require()`——`require()` 不认 URL 字符串，报 MODULE_NOT_FOUND 被误判成"模块不存在"，静默降级到 jiti 源码转换；jiti 2.7 把 `.mjs`（ESM）当 CommonJS 转换，`import.meta` 直接语法报错。**唯一被害的是钉钉连接器（全扩展目录里唯一的 .mjs 插件）；其他 .js 插件没死但全走了 jiti 慢路径（9.2s/6.6s 级）**。修法：在 native-require 边界把 URL 形态还原成本地路径（引擎源码一处 + 部署 bundle 一处）。

## 背景与现象

2.0 引擎（openclaw v2026.8.1）跑起来之后，用户报"钉钉机器人、im 机器人、MCP 都用不了"。`electron-smoke.log`（工作区根目录，1985 行）证据：

| 位置 | 日志 | 含义 |
|---|---|---|
| L1406 | `[plugins] dingtalk-connector failed to load from C:\Users\cy599\AppData\Roaming\NextWorkDev\third-party-extensions\dingtalk-connector\dist\index.mjs: SyntaxError: Cannot use 'import.meta' outside a module` | 钉钉插件加载即死 |
| L1423 | openclaw-weixin `loadMs=9214.0` | 其他插件活着但走了 jiti 慢路径 |
| L1436 | qqbot `registerMs=6567.7` | 同上 |
| L1401 等 | ask-user-question 271.3 / browser 214.6 / memory-core 552.6 / lobster-media-generation 14.4 | 同上（合计 ~16.7s 全花在源码转换上） |
| L115 / L313 | `[MCP] resolved 0/0 enabled server(s)` | MCP 见"附：数据侧结论"，非本根因 |
| L632 | `shouldSkipChannelStartup: enabledChannels=dingtalk-connector lazyOnly=false` | 当时通道配置里钉钉是启用的 |
| L635 | `forking gateway: entry=...vendor\openclaw-runtime\win-x64\gateway-launcher.cjs` | 网关部署形态：launcher → gateway-bundle.mjs |

## 根因：四步链条（已实锤复现）

病灶只在 Windows、只打 ESM（`.mjs`）插件。链条每一环都核实过：

1. **URL 化**：`openclaw/src/plugins/loader-module-runtime.ts:133-135` — 每个插件模块加载都先包一层 `toSafeImportPath(modulePath)`。`openclaw/src/shared/import-specifier.ts` 里它在 win32 把绝对路径转成 `pathToFileURL(...).href`（本意是给 jiti/ESM import 兼容）。
2. **native 尝试**：`openclaw/src/plugins/plugin-module-loader-cache.ts:275-292` — 加载器先走 native 分支 `tryNativeRequireJavaScriptModule(target, { allowWindows: true, ... })`，**target 已经是 file:// URL**。
3. **require 拒收**：`openclaw/src/plugins/native-module-require.ts:139-146` — `requireWithOptionalAliases` 就是 `createRequire(import.meta.url)(modulePath)`。Node 的 `require()` **不解析 `file:///` URL 字符串**，抛 `MODULE_NOT_FOUND`（消息里带 `'file:///C:/...'`）。
4. **误判降级**：`native-module-require.ts:47-59` 的 `isSourceTransformFallbackError` 把 MODULE_NOT_FOUND 且消息含目标路径的情况归类为"缺目标"→ `{ok:false}` → 加载器落到 jiti 源码转换。jiti 2.7 在 transform 模式下按 CJS 处理 `.mjs` 源码 → `import.meta` 在 CJS 包装里是语法错误 → 插件加载失败。

**关键对照（证明 native require ESM 本来就是设计支持的）**：`native-module-require.test.ts` 已有用例证明带 aliasMap 的 `.mjs` 原生 require 能通；`src/plugin-sdk/channel-entry-contract.ts:433` 是**正确写法的现成反例**——它给 `tryNativeRequireJavaScriptModule` 传原始路径，`toSafeImportPath` 只用于 jiti 分支（L446/L451）。**全仓库只有 loader-module-runtime 这条链把 URL 形态喂进了 native 分支。**

钉钉连接器本身没有问题：`third-party-extensions/dingtalk-connector/dist/index.mjs` 及其依赖 `runtime-BCFW2-1B.mjs` 全部只用了合法 ESM 语法（`import.meta.url`），包声明 `"type": "module"`。

### 复现记录（byte 级对上引擎日志）

用引擎自己的编译产物加载器、模拟引擎真实运行环境（`ELECTRON_RUN_AS_NODE=1` + electron.exe、cwd=win-x64），只喂 file:// URL 形态：

```js
// engine-loader-repro.mjs — 独立进程只跑 file-url 形态（同进程先跑 win-path 会命中缓存造成假阴性：缓存键不含形态）
const dist = "file:///D:/Development/项目/zoeclaw/newElectron1/vendor/openclaw-runtime/win-x64/dist/plugin-module-loader-cache-9bGmUeVX.js";
const pluginUrl = "file:///C:/Users/cy599/AppData/Roaming/NextWorkDev/third-party-extensions/dingtalk-connector/dist/index.mjs";
const mod = await import(dist);
const loader = mod.t({                 // getCachedPluginModuleLoader
  modulePath: pluginUrl,
  importerUrl: "file:///D:/.../win-x64/gateway-bundle.mjs",
  argvEntry: "D:\\...\\win-x64\\gateway-bundle.mjs",
});
try { loader(pluginUrl); console.log("OK"); }
catch (e) { console.log("FAIL:", e.code, "|", String(e.message).split("\n")[0]); }
console.log("stats:", JSON.stringify(mod.r()));   // getPluginModuleLoaderStats
```

输出（与 smoke 日志 L1406 的报错逐字一致）：

```
file-url LOADER FAIL: undefined | Cannot use 'import.meta' outside a module
stats: {"calls":1,"nativeHits":0,"nativeMisses":1,"sourceTransformFallbacks":1,
        "topSourceTransformTargets":[{"target":"file:///C:/Users/cy599/AppData/Roaming/NextWorkDev/third-party-extensions/dingtalk-connector/dist/index.mjs","count":1}]}
```

`nativeHits:0 / nativeMisses:1 / sourceTransformFallbacks:1` = 降级路径的完整指纹。对照组（喂 Windows 原生路径）`nativeHits:1`，一次成功。

## 为什么只有钉钉挂、其他插件慢

- jiti 能把 `.js`（CJS 或无 ESM 语法的源码）转换加载 → 存活，但付出源码转换+全依赖图重解析的代价（openclaw-weixin 9.2s、qqbot 6.6s、其余合计 ~16.7s；native require 本应是亚秒级）。
- jiti 处理不了 `.mjs` 里的 `import.meta` → 直接语法错。扩展目录里只有 dingtalk-connector 是 `.mjs` 产物，所以"几个机器人里就钉钉报错"。
- 通道插件另有一条健康路径 `src/channels/plugins/module-loader.ts`（直接 `nodeRequire(modulePath)` 原始路径），报错前缀也不同——确认病灶不在那。

## 修复方案（治本，引擎侧源码）

**设计原则：只动 native 分支的输入形态，不动任何降级语义、不动 jiti 路径、不动加载时机。** 修在 `native-module-require.ts` 这个收口点而不是 loader-module-runtime.ts，因为两个理由：(a) channel-entry-contract 等健康调用方传原始路径，在收口点转换对它们是 no-op，不改 loader-runtime 则不会影响那些拿 URL 做缓存键/显示的下游；(b) 单点防御未来再冒出来的 URL 形态调用方。

### 源码 diff — `openclaw/src/plugins/native-module-require.ts`

```diff
-import { pathToFileURL } from "node:url";
+import { fileURLToPath, pathToFileURL } from "node:url";
```

新增 helper（放在 `isJavaScriptModulePath` 之后，L34 附近）：

```ts
/**
 * Plugin module loaders hand targets through `toSafeImportPath` on win32, so
 * absolute paths arrive here as file:// URLs (loader-module-runtime.ts wraps
 * every load). Native require() does not resolve file:// URL strings — it
 * throws MODULE_NOT_FOUND, which callers read as "missing module" and silently
 * route to jiti. jiti then transforms ESM entries as CommonJS, so .mjs plugins
 * using `import.meta` die with "SyntaxError: Cannot use 'import.meta' outside
 * a module" (dingtalk-connector, 2026-09-10) and every other external plugin
 * pays the transform cost (openclaw-weixin loadMs 9.2s, qqbot 6.6s). Convert
 * URL forms back to native paths so the native branch keeps its contract.
 */
function toNativeRequirePath(modulePath: string): string {
  if (!modulePath.startsWith("file://")) {
    return modulePath;
  }
  try {
    return fileURLToPath(modulePath);
  } catch {
    // Malformed URL — leave as-is so the native attempt declines and the
    // caller falls back exactly as before.
    return modulePath;
  }
}
```

`tryNativeRequireJavaScriptModule`（L62-92）：

```diff
   if (process.platform === "win32" && options.allowWindows !== true) {
     return { ok: false };
   }
-  if (!isJavaScriptModulePath(modulePath)) {
+  const requirePath = toNativeRequirePath(modulePath);
+  if (!isJavaScriptModulePath(requirePath)) {
     return { ok: false };
   }
   try {
-    return { ok: true, moduleExport: requireWithOptionalAliases(modulePath, options.aliasMap) };
+    return { ok: true, moduleExport: requireWithOptionalAliases(requirePath, options.aliasMap) };
   } catch (error) {
     ...
-      isSourceTransformFallbackError(error, modulePath) ||
+      isSourceTransformFallbackError(error, requirePath) ||
```

`clearPluginModuleRequireCache`（L95-109）：

```diff
 export function clearPluginModuleRequireCache(
   modulePath: string,
   options: { dependencyRoot?: string } = {},
 ): void {
+  const requirePath = toNativeRequirePath(modulePath);
   try {
-    const resolved = nodeRequire.resolve(modulePath);
+    const resolved = nodeRequire.resolve(requirePath);
```

> `isSourceTransformFallbackError` 传 `requirePath` 是因为 `isMissingTargetModuleError` 拿 `'${modulePath}'` 去匹配 require 报错消息——require 看到的是转换后的路径形态，必须对齐才能继续正确命中"缺目标"降级。

**孪生文件同步**：`openclaw/src/plugins/native-module-require.js`（编译产物的源孪生，仓库里与之并存的非压缩版）必须做逐字相同的四处编辑（它目前同样只 import 了 `pathToFileURL`）。8.1 的部署链吃 `.js` 孪生，漏改等于没改。

## 部署方案

两条通道，**同一修复的两个层面**：通道 A 立即可验（改部署产物，不动 git 源码）；通道 B 治本入库（改 openclaw/ 源码 + 重建）。推荐顺序：先 A 验证根因判断，后 B 落地，B 落地后 A 自动作废。

### 通道 A：bundle 热修（推荐先做，零冲突）

**为什么走锚点热修而不是重建**：`vendor/openclaw-runtime/` 是 gitignore 的 dev 动态部署目录（记忆 `vendor-openclaw-runtime-never-delete`），win-x64 里**没有 `gateway-bundle.mjs.orig`**，只有 13 个手工冷启动实验备份（`gateway-bundle.mjs.bak-*`，0909-0910 演化链，见下）；`scripts/bundle-openclaw-gateway.cjs` 全量重建会**洗掉全部手工冷启动补丁**。

在当前部署的 `win-x64/gateway-bundle.mjs` 上做两处锚点替换（锚点唯一性已逐一验证，均为 count=1；bundle 顶部 banner 的 `import { fileURLToPath as __bundleFileURLToPath } from 'node:url'` 在作用域内可直接用）：

| # | 位置（压缩名→源函数） | 锚点（find，唯一） | 插入（replace = 锚点前 prepend） |
|---|---|---|---|
| C1 | `Ovv` → `tryNativeRequireJavaScriptModule`（约 2.6MB 偏移处） | `if(!Nga(e))return{ok:!1};try{return{ok:!0,moduleExport:Nvv(e,t.aliasMap)}}` | `if(e.startsWith("file://")){try{e=__bundleFileURLToPath(e)}catch{}}` |
| C2 | `Mvv` → `clearPluginModuleRequireCache` | `function Mvv(e,t={}){try{let n=Oga.resolve(e);` | 同上（插在 `{` 与 `try` 之间） |

完整可执行脚本（**建议直接落盘为 `scripts/patch-gateway-bundle-fileurl.cjs` 提交进仓库**——vendor 目录 gitignore，热修本身必须留 committed 痕迹，否则下次重部署即丢失）：

```js
#!/usr/bin/env node
// Patch C: normalize file:// URL targets back to native paths at the plugin
// native-require boundary of gateway-bundle.mjs.
// Doc: docs/development/2026-09-10-plugin-loader-fileurl-rootcause.md
//
// Why an anchored in-place patch: vendor/openclaw-runtime is gitignored and
// win-x64 has no gateway-bundle.mjs.orig — a full re-bundle would wash out the
// manual cold-start patches (only .bak-* copies exist). Anchors were verified
// unique in the current build; the minified names (Ovv/Mvv/Nga) are
// build-specific — re-derive them if the bundle is ever regenerated.
//
// Usage: node scripts/patch-gateway-bundle-fileurl.cjs [--dry-run]

const fs = require("node:fs");
const path = require("node:path");

const bundlePath = path.join(
  __dirname, "..", "vendor", "openclaw-runtime", "win-x64", "gateway-bundle.mjs",
);

const URL_GUARD = 'if(e.startsWith("file://")){try{e=__bundleFileURLToPath(e)}catch{}}';
const PATCHES = [
  {
    name: "C1 tryNativeRequireJavaScriptModule URL->path",
    find: 'if(!Nga(e))return{ok:!1};try{return{ok:!0,moduleExport:Nvv(e,t.aliasMap)}}',
    replace: URL_GUARD + 'if(!Nga(e))return{ok:!1};try{return{ok:!0,moduleExport:Nvv(e,t.aliasMap)}}',
  },
  {
    name: "C2 clearPluginModuleRequireCache URL->path",
    find: 'function Mvv(e,t={}){try{let n=Oga.resolve(e);',
    replace: 'function Mvv(e,t={}){' + URL_GUARD + 'try{let n=Oga.resolve(e);',
  },
];

function countOccurrences(haystack, needle) {
  let count = 0, i = 0;
  while ((i = haystack.indexOf(needle, i)) !== -1) { count++; i += needle.length; }
  return count;
}

function main() {
  const dryRun = process.argv.includes("--dry-run");
  const source = fs.readFileSync(bundlePath, "utf8");

  if (source.includes(URL_GUARD)) {
    console.log("[patch-fileurl] already applied, nothing to do");
    return;
  }
  if (!source.includes("__bundleFileURLToPath")) {
    console.error("[patch-fileurl] banner helper __bundleFileURLToPath missing — bundle build changed");
    process.exit(1);
  }

  let patched = source;
  for (const patch of PATCHES) {
    const hits = countOccurrences(patched, patch.find);
    if (hits !== 1) {
      console.error(`[patch-fileurl] anchor not unique (count=${hits}): ${patch.name}`);
      console.error("  Bundle regenerated? Re-derive anchors per doc §通道A.");
      process.exit(1);
    }
    patched = patched.replace(patch.find, patch.replace);
  }

  if (dryRun) {
    console.log("[patch-fileurl] dry-run OK — anchors unique, banner helper present");
    return;
  }

  const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 17);
  const backup = `${bundlePath}.bak-fileurl-${stamp}`;
  fs.copyFileSync(bundlePath, backup);
  fs.writeFileSync(bundlePath, patched);
  console.log(`[patch-fileurl] patched ${bundlePath}`);
  console.log(`[patch-fileurl] backup  ${backup}`);
  console.log("[patch-fileurl] restart the app so the gateway re-spawns from the patched bundle");
}

main();
```

注意：
- 单次 `writeFileSync` 写全量补丁串，不存在 C1 应用 C2 未应用的中间态。
- 幂等：已打补丁时 `URL_GUARD` 存在 → 直接退出。
- 备份命名沿用冷启动实验的 `.bak-<名>-<日期>` 惯例。
- `current` 是指向 `win-x64` 的 **JUNCTION**（已核实），改 win-x64 一处即同时覆盖两个路径名。

### 通道 B：源码入库 + 重建（治本落地）

前置步骤（顺序敏感）：

1. **盘点现有手工补丁**：`ls win-x64/gateway-bundle.mjs.bak-*`。演化链基线是 `bak-lazy-load-0909-2024`（最早，31936218B）→ 13 个备份到当前 32016056B。重建前用「当前 bundle vs 各 .bak」的 diff 把**还在生效的**手工冷启动补丁列成清单（breather / dispatchready / lazydefer / lazydefer2 / exittrap 等，不全是最新状态——以当前文件与基线的 diff 为准）。
2. 应用上文源码 diff（`.ts` + `.js` 孪生，加测试）。
3. `openclaw/` 内 `pnpm build`，然后 `node scripts/bundle-openclaw-gateway.cjs` 出新 bundle（jiti external、banner 注入 `__bundleFileURLToPath`/`__bundleCreateRequire`——通道 A 依赖的 helper 就是它注入的）。
4. **先把新 bundle 存成 `gateway-bundle.mjs.orig`**（win-x64 目前没有 .orig，这是 patch-gateway-bundle.cjs 跑不起来的原因），再跑 `node scripts/patch-gateway-bundle.cjs` 恢复 Patch A/B（weixin true-lazy 预绑定过滤 + 后台 reload 收窄）。
5. 按第 1 步清单**手工回补其余冷启动补丁**（patch-gateway-bundle.cjs 只固化了 A/B 两条；breather/lazydefer 等仍在 .bak 里没有脚本化——这是本次交接最大的坑，回补前先在 dev 环境用冷启动分段埋点对照耗时）。
6. 通道 B 完成后通道 A 自动作废（源码已带同样修复），从 bundle 锚点层面无需再打。

> 官方全量构建 `scripts/build-openclaw-runtime.sh` 产出的是 `gateway.asar` 布局（`OPENCLAW_SRC` 指到本仓库 `openclaw/` 即可），与当前 dev 热部署布局（gateway-launcher.cjs + gateway-bundle.mjs）不同——发版走它，dev 验证走 bundle-openclaw-gateway.cjs，别混。

## 与冷启动 / 热路径优化的冲突分析（零冲突）

- **文件零交集**：本修复只动 `openclaw/src/plugins/native-module-require.{ts,js}` + 新增 patch 脚本。冷启动优化动的是 `openclaw/src/gateway/server-startup-bootstrap.ts`、`server-startup-post-attach.ts`、bundle Patch A/B（weixin lazy）；热路径四刀全在 app 侧（openclawRuntimeAdapter / openclawEngineManager / openclawConfigSyncGate / main.ts）。
- **启动序列零改动**：不新增/删除 env、不动 spawn 时机、不动 SKIP_* 旗标、不动启动分段。插件加载本来就在网关 spawn 之后的加载相位（含 lazy-deferred），修的是"同一件事加载得更对更快"，不是"改什么时候加载"。
- **Patch A/B 锚点不相邻**：weixin 预绑定过滤打在 `startup.pluginIds` 数组处，与 C1/C2（Ovv/Mvv 函数体）在 bundle 里不同位置，互不触碰；通道 A 脚本按锚点唯一定位，冷启动补丁一个字节都不动。
- **方向一致的正收益**：插件加载 ~16.7s → 亚秒级，直接压冷启动里插件这一段的耗时（0909 冷启实测网关段 17-23s 的组成之一）。

## 测试

`openclaw/src/plugins/native-module-require.test.ts` 追加两个用例（既有测试已证明 native require ESM 是设计行为——L103-153 的 aliasMap probe 用例；win32-decline 用例不受影响，URL 转换对普通路径是 no-op）：

```ts
it("native-requires an ESM .mjs addressed by file:// URL (toSafeImportPath form)", async () => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "native-url-"));
  try {
    const modulePath = path.join(workDir, "plugin-entry.mjs");
    await fs.writeFile(
      modulePath,
      `export const selfUrl = import.meta.url;\nexport default "url-form-loaded";\n`,
      "utf8",
    );
    const result = tryNativeRequireJavaScriptModule(pathToFileURL(modulePath).href, {
      allowWindows: true,
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal((result.moduleExport as { default: string }).default, "url-form-loaded");
    }
  } finally {
    await fs.rm(workDir, { recursive: true, force: true });
  }
});

it("clearPluginModuleRequireCache accepts the file:// URL form without throwing", async () => {
  // 同上造一个 .mjs,先 native require 成功,再 clearPluginModuleRequireCache(fileUrl)
  // 断言:不抛错,且 nodeRequire.cache 里对应的本地路径条目被移除。
});
```

要点：`.mjs` 里必须真的用 `import.meta`——修复前这条用例会在 jiti 转换路径上复现 `SyntaxError`，修复后 native require(esm) 直接过，这正是钉钉场景的最小回归保护。

引擎侧单测跑法（openclaw/ 仓库内）：`pnpm vitest run src/plugins/native-module-require.test.ts`。

## 上线验证

1. `node scripts/patch-gateway-bundle-fileurl.cjs --dry-run` → 输出锚点唯一；去掉 `--dry-run` 正式打。
2. 重启应用（网关由 Electron 重新 fork，会加载补丁后的 bundle）。
3. **smoke 日志断言**：`grep "dingtalk-connector failed to load" electron-smoke.log`（新会话段）→ 应**不再出现**；`loadMs` 断言：openclaw-weixin 从 ~9214 崩到亚秒/低百毫秒级，qqbot 同理（nativeHits 占比上来）。
4. 复跑复现脚本（独立进程、只喂 file-url 形态）→ 期望 `nativeHits:1, nativeMisses:0, sourceTransformFallbacks:0`，模块 keys 正常返回。
5. 冷启动回归：首启 `OPENCLAW_GATEWAY_STARTUP_TRACE` 分段耗时与打补丁前一致（插件段只快不慢）；确认 `spawn #1 prewarm policy` 行为不变。
6. **钉钉机器人完整恢复还需一步（易漏）**：当前 `openclaw-8.1/state/openclaw.json` 里 `plugins.entries["dingtalk-connector"].enabled=false`、channels 全 disabled——因为 `nextclaw.sqlite` 的 `im_config` 表 0 行 dingtalk 实例，configSync 按空实例表写了禁用。引擎修复只让插件**能加载**；要机器人**跑起来**，需在 UI 里重新添加钉钉实例（写 im_config → configSync 重新启用 channel）。
7. 回退：`cp win-x64/gateway-bundle.mjs.bak-fileurl-<stamp> win-x64/gateway-bundle.mjs`，重启即回。

## 实施记录（2026-09-11）

| 项 | 状态 | 证据 |
|---|---|---|
| `scripts/patch-gateway-bundle-fileurl.cjs` | ✅ 已提交进仓库 | 与本文档"通道 A"一节的脚本逐字一致 |
| 通道 A bundle 热修 | ✅ 已应用 | 输出 `patched ...gateway-bundle.mjs`；备份 `gateway-bundle.mjs.bak-fileurl-2026-09-10-16-13-`；`node --check` SYNTAX OK；guard 落点抽查：Ovv 平台检查后、`Nga` 扩展名检查前，Mvv 函数体头部，C1/C2 各一处（guard 串全文出现 2 次 = 两处补丁共用，正常） |
| 通道 B 源码（.ts） | ✅ 已修 | 5 处编辑：import 增 `fileURLToPath`、新增 `toNativeRequirePath`、`tryNativeRequireJavaScriptModule` 走 `requirePath`、catch 分类对齐 `requirePath`、`clearPluginModuleRequireCache` 走 `requirePath` |
| 通道 B 孪生（.js） | ✅ 已修 | 与 .ts 逐字对应的 4 处编辑（无类型） |
| 回归测试 | ✅ 16/16 通过 | `node scripts/run-vitest.mjs run src/plugins/native-module-require.test.ts`（openclaw/ 内）；新增 2 用例：`native-requires an ESM .mjs addressed by file:// URL` ✓、`clears native require cache entries addressed by file:// URL form` ✓ |
| 生效方式 | 重启应用 | 网关由 Electron 重新 fork 时加载补丁后的 bundle；当前运行中的网关进程仍是旧 bundle（内存中），重启前不生效 |

通道 B 的 openclaw/ 工作树改动尚未提交 git（工作区留 diff，提交时机随仓库流程）；重建 bundle 前记得先走"通道 B"前置步骤盘点 `.bak-*` 手工冷启动补丁，避免被洗掉。

## 附：MCP 与 IM 为什么也"用不了"（数据侧，非本根因）

诊断到 sqlite 级别，两者都不是引擎 bug，是**这台 dev profile 的数据为空**：

- **MCP**：`nextclaw.sqlite` 的 `mcp_servers` 表 **0 行（整表空，不是被禁用）**。`src/main/mcpStore.ts:202-208`（`getEnabledServers` 查 `WHERE enabled=1`）→ 空 → `mcpRuntime.ts:230-363` 解析出 0 个 → `[MCP] resolved 0/0` 是**对空配置的正确行为**。McpBridgeServer 本身健康。要验证：UI 的 MCP 列表若也空，就是配置丢了（换 profile/清库）；若 UI 有而引擎 0/0，那是 app 侧同步问题，另开一条线查。
- **IM（im 机器人）**：`im_config` 表 0 行 dingtalk 实例（`src/main/im/imStore.ts:1013-1028`），与 openclaw.json channels 全 disabled 自洽（configSync 从 `getDingTalkInstances` 推导）。注意 smoke 日志里 17:30 那趟 `shouldSkipChannelStartup: enabledChannels=dingtalk-connector` 且收集到了 2 个 dingtalk secret——说明**当时配置是存在过的**，现在 sqlite 空了，中间发生了数据丢失/切换 profile，值得查一下（不在本交接范围内）。
- **顺手的诊断隐患（建议后续加，不在本次改）**：`src/main/main.ts:2818-2824` 的 `getDingTalkInstances` handler `try { ... } catch { return []; }` 静默吞错——IMStore 初始化失败和"用户没配实例"在 UI 眼里长得一模一样。加一条 `console.warn` 就能把这两种情况分开，省掉下次同类误诊。

## 明确不动的东西

- 冷启动首启链路：bootstrap、首次 spawn env、启动分段埋点、SKIP_CHANNELS/预热 flag、`server-startup-bootstrap.ts` / `server-startup-post-attach.ts` 的后台化改动。
- win-x64 里全部手工冷启动补丁及其 `.bak-*` 演化链（通道 A 只 prepend，不碰它们；vendor 目录永不删——记忆 `vendor-openclaw-runtime-never-delete`）。
- bundle Patch A/B（weixin true-lazy）及 `patch-gateway-bundle.cjs` 本身。
- `gateway-launcher.cjs`（compile cache + argv 重写 + import bundle，与本病灶无关）。
- 通道模块加载健康路径 `src/channels/plugins/module-loader.ts` 与 `src/plugin-sdk/channel-entry-contract.ts:433`（后者是正确写法的活样例）。
- jiti 分支与全部降级语义（`fallbackOnMissingDependency` / `fallbackOnNativeError` / ERR_REQUIRE_* 分类原样保留）。
- app 侧全部文件（热路径四刀所在），1.0 仓库。

## 涉及文件

| 文件 | 改动 | 通道 |
|---|---|---|
| `openclaw/src/plugins/native-module-require.ts` | +`toNativeRequirePath`，tryNative / clearCache 两处走转换后的路径 | B（治本源码） |
| `openclaw/src/plugins/native-module-require.js` | 同上四处逐字孪生同步（**漏改等于没改**） | B |
| `openclaw/src/plugins/native-module-require.test.ts` | +2 回归用例（file:// 形态 .mjs 含 import.meta） | B |
| `scripts/patch-gateway-bundle-fileurl.cjs` | 新文件，锚点热修脚本（文中全文） | A（建议提交） |
| `vendor/openclaw-runtime/win-x64/gateway-bundle.mjs` | C1/C2 两处 prepend（gitignore，靠脚本留痕） | A |

参考定位（不改）：`openclaw/src/plugins/loader-module-runtime.ts:133-135`（URL 化源头）、`openclaw/src/plugins/plugin-module-loader-cache.ts:275-292`（native→jiti 降级分发）、`openclaw/src/shared/import-specifier.ts`（toSafeImportPath）。
