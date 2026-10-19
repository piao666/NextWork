# Windows 安装包体积构成与瘦身分析

> 日期：2026-10-08
> 范围：`dist:win` / `dist:win:test` 产出的 NSIS 安装包（`release/NextWork-*-Setup-*.exe`）
> 结论一句话：**500MB+ 的直接原因是 9/28 把 PortableGit 塞进了安装包（约 +100MB）；而 500MB 这个量级本身，是「引擎 runtime + 内置 Python + Git + 重复打包的前端库」长期叠加的结果。**

## 0. 计量口径

| 场景 | 单位 | 说明 |
| --- | --- | --- |
| 单个文件（exe / asar / tar） | 十进制 MB | 与资源管理器显示一致 |
| 目录、条目聚合 | MiB | `du -sm` / 脚本聚合口径 |

两者相差约 5%，不影响结论。

## 1. 结论摘要

### 1.1 增长归因

`release/` 目录里留存的产物呈现出干净的分界线：

| 构建时间 | 版本 | 安装包大小 |
| --- | --- | --- |
| 2026-09-20 ~ 09-28 16:20 | 0.3.4 / 1.0.0 | **439 ~ 445 MB**（稳定） |
| 2026-09-28 19:58 起 | 0.3.4 | **543 MB** |
| 2026-10-08 | 1.0.1 / 1.0.2 | **545 MB** |

对照提交记录：

- `3f90f8fc5`　**2026-09-28 17:10**　`fix(build): 确保 Windows 安装包包含可用的 PortableGit`
- 涉及文件：`package.json`、`scripts/electron-builder-hooks.cjs`、`scripts/run-windows-openclaw-runtime.cjs`、`scripts/setup-mingit.js`、`scripts/verify-win-unpacked-signatures.cjs`

该提交把 `resources/mingit`（PortableGit 2.47.1，解压后 **311 MiB**）纳入 `win.extraResources`。**16:20 的构建还是 442MB，19:58 的构建变成 543MB —— ±103MB 与该提交完全吻合。**

> 备注：`release/` 里留存的 0.3.4 实测均为 439~445MB。若记忆中是 300-400M 档，那对应的是 0.3.3 及更早版本，不在本目录留存范围内。

### 1.2 体积大头（不是新增项，是长期结构）

| 文件 | 大小 | 归属 |
| --- | --- | --- |
| `resources/win-resources.tar` | **1184 MB**（未压缩 tar） | 引擎 runtime，装完由 `unpack-cfmind.cjs` 展开 |
| `resources/app.asar` | **377 MB** | 主程序 + node_modules |
| `NextWork Test.exe` | **238 MB** | Electron 43.5.0 本体 |
| `resources/mingit` | **311 MiB** | PortableGit 2.47.1（9/28 新增） |
| `app.asar.unpacked` | 41 MiB | `asarUnpack` 列表里的原生模块 |

解压后总计约 **2.2 GB**，NSIS（LZMA）压缩后 **545 MB**，压缩比约 4:1。

`NextWork Test.exe` 的 238MB 不是我方问题：`node_modules/electron/dist/electron.exe` 原始大小就是 238,133,760 B，打包只是改名 + 换图标。

## 2. `win-resources.tar` 构成

未压缩 1184 MB，38159 个条目。按目录聚合（MiB）：

| 条目 | 大小 | 说明 |
| --- | --- | --- |
| `cfmind/node_modules/@anthropic-ai` | 329.1 | 其中单个 `claude.exe` 就占 322 MiB，见第 4 节 |
| `cfmind/gateway.asar` | 181.3 | 网关打包产物 |
| `cfmind/dist` | 162.6 | `worker.mjs` 44.5 + `gateway-bundle.mjs` 30.5 + 各平台 native |
| `cfmind/third-party-extensions` | 70.1 | 8 个渠道插件（openclaw-lark 21.6 / discord 14.3 / clawemail 10.3 / dingtalk 10.1 / wecom 7.7 …） |
| `SKILLs/*/node_modules` | 75.2 | pptx 39.3 + web-search 31.4 |
| `python-win` | 34.4 | 内置 Python 3.11 运行时（1163 个文件） |
| `cfmind/node_modules/@trycua` | 23.6 | `cua_driver_sdk.dll` |
| `cfmind/node_modules/tree-sitter-bash` | 19.3 | 含 `parser.c` 9.9 MiB |
| `cfmind/node_modules/typescript` | 19.0 | 引擎侧 TypeScript（运行时其实用不到编译器） |
| `cfmind/node_modules/@openclaw` | 17.6 | |
| `cfmind/node_modules/@lydell` | 11.7 | 含 `conpty.pdb` 调试符号 |
| `cfmind/node_modules/playwright-core` | 11.0 | 与 SKILLs 下两份重复 |
| `cfmind/docs` | 10.3 | 引擎自带文档 |

合计 1102.3 MiB（含 tar 头开销）。

### 2.1 tar 内 >1 MiB 二进制全清单

共 **32 个 / 435.3 MiB**：

| 大小（MiB） | 路径 |
| --- | --- |
| **322.0** | `node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe` |
| 22.6 | `node_modules/@trycua/cua-driver-win32-x64-msvc/cua_driver_sdk.dll` |
| 18.2 | `SKILLs/pptx/node_modules/@img/sharp-win32-x64/lib/libvips-42.dll` |
| 6.0 | `node_modules/@lydell/node-pty-win32-x64/prebuilds/win32-x64/conpty.pdb` |
| 5.5 | `python-win/python311.dll` |
| 5.0 | `node_modules/clawpdf/dist/vendor/pdfium.esm.wasm` |
| 5.0 | `python-win/libcrypto-3.dll` |
| 4.1 | `node_modules/@lydell/node-pty-win32-x64/prebuilds/win32-x64/conpty_console_list.pdb` |
| 3.6 / 3.6 / 3.4 / 3.4 / 2.7 / 2.7 / 2.7 / 2.7 / 1.2 / 1.1 | `fs-safe-native.node` 各平台 ×2 份（`cfmind/dist/native/**` 与 `cfmind/node_modules/@openclaw/fs-safe/dist/native/**` **完全重复**） |
| 1.9 / 1.9 | `@snazzah/davey-win32-x64-msvc`（顶层 + discord 插件内各一份，重复） |
| 1.8 | `@silvia-odwyer/photon-node/photon_rs_bg.wasm` |
| 1.5 | `python-win/sqlite3.dll` |
| 1.5 / 1.4 / 1.4 / 1.4 / 1.3 / 1.3 | `tree-sitter-bash` prebuilds 各平台 |

**`claude.exe` 一个文件就占这 435.3 MiB 的 74%。**

### 2.2 打包时未做平台裁剪的证据

| 类别 | 大小 | 条目数 |
| --- | --- | --- |
| linux / darwin / musl 原生二进制 | 34.8 MiB | 68 |
| `.pdb` 调试符号（`conpty.pdb` 等） | 10.1 MiB | 2 |

### 2.3 重复副本

| 包 | 重复情况 | 冗余量 |
| --- | --- | --- |
| `@openclaw/fs-safe` native | `cfmind/dist/native/**` 与 `cfmind/node_modules/@openclaw/fs-safe/dist/native/**` | ~14.7 MiB |
| `typescript/lib/typescript.js` + `_tsc.js` | cfmind / SKILLs-web-search / SKILLs-pptx 各一份 | ~18 MiB |
| `playwright-core` | cfmind / SKILLs-web-search / SKILLs-pptx 各一份 | ~7 MiB |
| `@larksuiteoapi/node-sdk` | cfmind 与 third-party-extensions/openclaw-lark 各一份 | ~6 MiB |
| `@snazzah/davey-win32-x64-msvc` | 顶层与 discord 插件内各一份 | ~1.9 MiB |

### 2.4 扩展裁剪现状（统计）

| 项 | 数量 |
| --- | --- |
| 引擎 `dist/extensions/` 源目录内扩展总数 | **150 个 / 35 MiB** |
| `BUNDLED_EXTENSIONS_TO_KEEP` 白名单 | 33 个 |
| **实际进包的扩展** | **14 个** |

实际保留清单：`anthropic` `browser` `google` `image-generation-core` `llm-task` `memory-core` `memory-wiki` `minimax` `ollama` `openai` `openrouter` `talk-voice` `telegram` `xai`

> 扩展目录本身只占 35 MiB —— 二进制都不在 `dist/extensions/` 里，而在提升后的 `node_modules` 中（见第 4 节）。

## 3. `app.asar` 构成

文件本体 377 MB，逻辑条目合计 391.2 MiB / 20108 个文件。

| 分区 | 大小 | 文件数 |
| --- | --- | --- |
| `node_modules` | 261.8 MiB | 18550 |
| `dist`（renderer 产物） | 86.1 MiB | 657 |
| `dist-electron`（main/preload 产物） | 43.2 MiB | 897 |

单文件靠前的：`skia.win32-x64-msvc.node` 26.03、`dist-electron/main.js.map` 20.73、`dist/assets/main-x0UVF_RS.js.map` 18.13、`dist-electron/main.js` 11.25、`skia` 的 `icudtl.dat` 9.98、`better-sqlite3/deps/sqlite3/sqlite3.c` 9.08、`mermaid.js` 6.90。

### 3.1 source map 排除规则失效（配置 bug，已定位）

`electron-builder.json` 的 `files` 数组里写了 `!**/*.map`，但实测**对 `dist` 和 `dist-electron` 不生效**：

| 路径 | `.map` 数量 | 大小 |
| --- | --- | --- |
| `node_modules/**` | **0** ✅ 规则生效 | 0 |
| `dist/**` | **162** ❌ | 40.1 MiB |
| `dist-electron/**` | **448** ❌ | 25.5 MiB |
| 合计白打 | **610** | **65.6 MiB** |

**根因**：`dist` / `dist-electron` 用的是显式对象条目

```json
{ "from": "dist", "to": "dist", "filter": ["**/*"] }
```

这类条目的 `filter` 是**独立的**，不继承同一数组里 `!**/*.map` 这类顶层 glob 排除。而 `node_modules` 走的是全局 glob 规则，所以排除生效 —— 这一正一反正好互为佐证。

（`node_modules` 下 `README`/`LICENSE` 只剩 0.6 MiB、`*.d.ts` 为 0、`tests/` 为 0，同样说明全局规则本身没问题。）

### 3.2 renderer 前端库重复打包

`mermaid`(22.8) / `echarts`(20.7) / `lottie-web`(14.2) / `pdfjs-dist`(16.8) / `@codemirror/*`(4.5) / `xlsx`(5.2) / `katex`(3.9) / `@heroicons`(2.7) / `elkjs`(7.6) / `cytoscape`(5.1) 等在 `dependencies` 里，于是 electron-builder 把源码原样复制进 asar。

但这些库**已经被 Vite 打进 renderer bundle** —— `dist/assets/` 里能看到 `mermaid.core-*.js`、`xlsx-*.js`、`pdf-*.js`、`pdf.worker-*.mjs`。

实测 `dist-electron/main.js` 中检索 `require("mermaid")` / `require("echarts")` / `require("lottie-web")` / `require("xlsx")` / `require("katex")` / `require("@codemirror/*")`，**命中 0 处**。

> ⚠️ 但主进程是 esbuild 部分外置的，逐个包是否真的只被 renderer 使用需要核实后才能移入 `devDependencies`，不能一刀切。

### 3.3 其他可省项

| 项 | 大小 | 说明 |
| --- | --- | --- |
| `better-sqlite3/prebuilds/` 非 win32 | 14.2 MiB（7 个） | linux-x64/arm64、linuxmusl-x64/arm64、darwin-x64/arm64、win32-arm64 |
| `better-sqlite3/deps/sqlite3/*.c` | 9.1 MiB | 源码，运行时用不到 |
| `@napi-rs/canvas-*` | 36.1 MiB | `skia.node` 26.0 + `icudtl.dat` 10.0 |
| `node_modules/npm` | 11.0 MiB | 在 `asarUnpack` 中显式保留，应是有意为之 |

## 4. 专项：`claude.exe` 322 MiB（已查实）

> 本节结论经**依赖层级**、**运行时触发条件**、**我方配置**三方交叉验证，不再是待确认项。

### 4.1 它是什么

`cfmind/node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe`，337,672,352 B（322 MiB）。

Anthropic 官方把 **Claude Code CLI** 用 bun 编译成的单文件可执行程序（v0.3.239）。该平台子包内除它只有 `package.json` / `README.md` / `LICENSE.md`。

### 4.2 依赖层级：这是**引擎的一级运行时依赖**（关键结论）

`openclaw/package.json` 的 **`dependencies`** 字段（非 dev / optional / peer）中直接声明：

```
@agentclientprotocol/sdk
@anthropic-ai/claude-agent-sdk      ← 0.3.239
@anthropic-ai/sdk
@clack/core
```

该 SDK 再用 `optionalDependencies` 声明 **8 个平台子包**（`win32-x64` / `win32-arm64` / `darwin-x64` / `darwin-arm64` / `linux-x64` / `linux-arm64` / `linux-x64-musl` / `linux-arm64-musl`），npm 按子包内 `"os":["win32"],"cpu":["x64"]` **只安装匹配本机的那一个**。

**推论一**：Windows 包落 `claude.exe`，mac 包落对应 darwin 版，体积量级相同。

**推论二（重要）**：`@anthropic-ai/claude-agent-sdk` 是**引擎根依赖**，与内置扩展无关。**删掉 `anthropic` 扩展并不能去掉这 322 MiB** —— 扩展留不留，npm 都会装它。要动只能在引擎侧改依赖声明，或给剪枝脚本加针对性规则。

### 4.3 为什么只有它进了包（同类 CLI 横向对比）

引擎里带平台 CLI 二进制的扩展共 4 个，但只有 1 个落地：

| 扩展 | CLI 依赖 | 依赖层级 | 是否进包 |
| --- | --- | --- | --- |
| `anthropic` | `@anthropic-ai/claude-agent-sdk` | **引擎一级依赖** | ✅ **322 MiB** |
| `acpx` | `@agentclientprotocol/codex-acp` | 扩展级依赖 | ❌ 被裁 |
| `codex` | `@openai/codex` | 扩展级依赖 | ❌ 被裁 |
| `copilot` | `@github/copilot-sdk` | 扩展级依赖 | ❌ 被裁 |

实测：`tar` 清单里检索 `@openai/` / `@github/` / `@agentclientprotocol/claude-agent-acp` 均为 **0 命中**（只有纯 JS 的 `@agentclientprotocol/sdk`）。命中的 45 处 `codex` 全部是引擎自身的 `dist/codex-*.js` 代码文件。

**分发差别的根因就在依赖层级**：扩展级依赖随扩展被 `BUNDLED_EXTENSIONS_TO_KEEP` 裁掉，一级依赖裁不掉。这也解释了为什么只有 `claude.exe` 成了体积问题。

### 4.4 什么条件下才会被 spawn

`anthropic` 扩展提供三条鉴权路（`dist/extensions/anthropic/provider-contract-api.js`）：

| id | 标签 | 走向 |
| --- | --- | --- |
| `cli` | Claude CLI | **spawn `claude.exe`** |
| `setup-token` | Anthropic setup-token | HTTP（`@anthropic-ai/sdk`） |
| `api-key` | Anthropic API key | HTTP（`@anthropic-ai/sdk`） |

`cli` 这条的原始 hint：*"Keep using a local Claude CLI login and run Anthropic models through the Claude CLI runtime"*，wizard `choiceId` 为 `anthropic-cli`。

spawn 路径（`dist/extensions/anthropic/agent-sdk.runtime.js`）：

```js
function resolveClaudeAgentSdkOptions(context, abortController, currentTurn, secretInput) {
  ...
  spawnClaudeCodeProcess: (spawnOptions) => spawnClaudeAgentSdkProcess(spawnOptions, secretInput),
```

```js
const child = spawn(options.command, options.args, {
  cwd: options.cwd,
  detached: process.platform !== "win32",
  env: options.env,
  signal: options.signal,
  stdio,
  windowsHide: true,
});
```

`provider-contract-api.js` 中该 provider 的 `hookAliases` 为 `["claude-cli"]`；`cli-backend-auth-policy-BJQR9lNK.js` 中 `claude-cli` 的 `nativeAuthProfileIds` 为 `["anthropic:claude-cli"]`。

**即：只有用户在 AI 助手里选择「Claude CLI」这条鉴权路，才会真的起这个子进程。**

### 4.5 我方是否会走到这条路（已查实）

| 检索项 | 结果 |
| --- | --- |
| 主项目全量 grep `claude-cli` | **0 命中** |
| 主项目全量 grep `anthropic-cli` / `Anthropic Claude CLI` / `setup-token` | **0 命中** |
| 主项目中的 `anthropic` 出现处 | **全部是 API 协议格式**：`apiType: 'anthropic' \| 'openai'`、`'anthropic-messages'`、`cacheControlFormat: 'anthropic'`、DashScope URL 改写 —— 用于拼请求，不是官方 provider 路由 |

我方的模型 / provider 由服务端下发（`providerMetadata` / `serverModels`），UI 内没有选择「Claude CLI 鉴权」的入口。

**结论：就当前产品形态而言，这个 322 MiB 的二进制不会被执行 —— 是纯重量。**

⚠️ 但它是**上游 API 契约的一部分**（引擎一级依赖），不是我们加的。移除属于引擎侧改动（改依赖声明 / 加剪枝规则），有代价。本文件只记录事实与代价，不建议动作。

### 4.6 剪枝脚本早已记录此事（旁证）

`scripts/prune-openclaw-runtime.cjs` 第 487-494 行注释原文：

> Step 2c: Remove openclaw SDK duplicates from third-party-extensions.
> Plugins that declare openclaw as a required peerDependency get it auto-installed by npm v7+ into their own node_modules, together with its whole dependency tree (**openclaw@2026.8.x pulls a 300+ MB claude-agent-sdk binary**). The install script now marks that peer optional, but caches created before that fix still carry the tree, and openclaw >= 2026.8 hoists it next to the plugin's real dependencies. At runtime the host gateway provides the SDK, so everything only reachable through it goes.

该段的 Step 2c（`pruneHostPeerLeftovers`）只清理 `third-party-extensions` 下的 **peer 重影**；顶层 `node_modules` 里那份一级依赖从未被触碰。

### 4.7 数量级统计

| 项 | 数值 |
| --- | --- |
| `claude.exe` | 322 MiB |
| 同包 JS（`bridge.mjs` 1.3 + `browser-sdk.js` 1.3 + `sdk.mjs` 1.4 + manifest 等） | ~4 MiB |
| `@anthropic-ai` 全目录合计 | **329.1 MiB** |
| 占 tar 内 >1 MiB 二进制总量（435.3 MiB） | **74%** |
| 折算安装包（PE 压缩比约 2.5~3:1，估算） | **约 110 ~ 135 MB** |

## 5. 优化项与收益估算

> 折算方法：安装包为 LZMA 压缩产物（约 4:1）。文本类（`.map`、JS）压缩率 4~5:1，二进制类（`.node`、`.exe`、`.pdb`）2.5~3:1。故**解压态省 220MB ≈ 安装包省 55MB**。

### 5.1 常规项（不动依赖与插件）

| # | 优化项 | 解压态可省 | 折算安装包 | 风险 |
| --- | --- | --- | --- | --- |
| 1 | 修 `files` 里 `.map` 排除失效（把 `!**/*.map` 写进 `dist` / `dist-electron` 的 filter） | ~66 MiB | **-16 ~ -18 MB** | 无（不动任何功能代码） |
| 2 | 打包时按平台裁剪 native / prebuilds / `.pdb` | ~49 MiB | **-17 MB** | 低（需确认目标平台实际加载路径） |
| 3 | 纯 renderer 依赖移入 `devDependencies` | ~60 MB | **-15 MB** | 中（须逐包核实 main 进程未引用） |
| 4 | 清理 tar 内重复副本（fs-safe / typescript / playwright-core / @larksuiteoapi） | ~46 MiB | **-13 MB** | 中（依赖引擎 runtime 的重建链） |
| | **合计** | **~220 MB** | **-55 ~ -65 MB** | |

预期结果：安装包 **545 MB → 约 480 ~ 490 MB**。

### 5.2 条件性项（触及上游契约，仅供评估，不建议动作）

| 项 | 大小 | 前置条件 | 收益 | 代价 |
| --- | --- | --- | --- | --- |
| `claude.exe`（引擎一级依赖，见第 4 节） | 322 MiB | 需引擎侧改 `openclaw/package.json` 依赖声明，或在剪枝脚本里加针对性规则 | 安装包 **约 -110 ~ -135 MB** | 等于自行偏离上游依赖契约；一旦将来真接入 Anthropic Claude CLI 通道即失效 |

> 按用户要求，**本轮不删除任何插件**。此项仅作为已验证事实记录。

### 5.3 不可动项

| 项 | 大小 |
| --- | --- |
| `gateway.asar` + `gateway-bundle.mjs`（引擎网关） | 212 MiB |
| `mingit`（PortableGit，9/28 为修「Windows 装完 Git Bash 不可用」引入） | 311 MiB |
| Electron 本体 exe | 238 MB |
| `python-win`（内置 Python 运行时） | 34 MiB |

## 6. 取证方法（可复现）

```bash
# 1) 各版本安装包体积时间线
ls -la release/*.exe

# 2) 解压态构成
du -sm release/win-unpacked/resources/*
du -sm release/win-unpacked/resources/mingit/*

# 3) tar 清单与聚合
tar -tvf build-tar/win-resources.tar > /tmp/tarlist.txt
wc -l /tmp/tarlist.txt

# 4) 解析 app.asar 头部统计条目体积（Node 直接读 asar header）
#    header 偏移：先读 16 字节，offset 4 = JSON 长度，offset 12 = header 大小
#    详见本文件分析过程中使用的内联脚本
```

**判定「排除规则是否生效」的快捷方法**：解析 `app.asar` 后按路径统计 `.map` / `README` / `.d.ts` 数量 —— 若 `node_modules` 下为 0 而 `dist` 下非 0，即为「显式 `from/to` filter 屏蔽全局排除」这一根因。

**判定某个大二进制「能不能裁」的方法**（本次即用此法定位 `claude.exe`）：

1. 看它的父包在**哪一层**被声明 —— 引擎根 `package.json` 的 `dependencies`（裁不掉）还是扩展自己的 `package.json`（随扩展被裁）
2. 看它有没有**运行时触发路径** —— 搜 `spawn(` / `require(` 的调用点
3. 看**我方配置**是否可能命中该触发路径 —— 在主项目全量 grep 相关配置键

## 7. 相关文件

| 文件 | 作用 |
| --- | --- |
| `electron-builder.json` | `files` / `extraResources` / `asarUnpack` 配置，`.map` 排除失效所在 |
| `scripts/electron-builder-config.cjs` | 配置合并与平台覆写入口 |
| `scripts/setup-mingit.js` | PortableGit 下载、解压、裁剪（`DIRS_TO_PRUNE`） |
| `scripts/run-windows-openclaw-runtime.cjs` | 引擎 runtime 准备，产出 `build-tar/win-resources.tar` |
| `scripts/prune-openclaw-runtime.cjs` | 引擎 runtime 裁剪；`BUNDLED_EXTENSIONS_TO_KEEP` 白名单 + Step 2c 注释（第 4.6 节） |
| `openclaw/package.json` | 引擎一级依赖声明，`@anthropic-ai/claude-agent-sdk` 所在（第 4.2 节） |
| `openclaw/dist/extensions/anthropic/` | `provider-contract-api.js`（三条鉴权路）、`agent-sdk.runtime.js`（spawn 点） |