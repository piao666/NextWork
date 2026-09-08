# 启动卡死 / Invalid config / 未响应 / 深色主题闪白 —— 修复交接（→ chenjing）

> 日期：2026-08-14 · 分支：`v0.3.1-test`
> 本文档是给 chenjing 的交接速览，自包含；同批 S1~S5 的完整方案/证据链记录在
> 本地 `docs/engine-diagnostics/2026-08-14-bundled-plugin-sync-lazy-fix.md`（该目录不入仓库）。

---

## 一、引擎启动同步链路修复（主进程，S1 + S2 + S4 + S5）

围绕 chenjin 的 commit `d9df3cf9`「fix: refresh bundled openclaw extensions on startup」展开——
需求合理（升级后把新版本 bundled 插件同步进用户目录并清理旧目录），但执行时机与强度有三个缺陷：

| # | 缺陷 | 修复 |
|---|---|---|
| A/B | 每次启动都在 `ensureReady` 关键路径无条件 `rmSync + 全量重拷` => 低配机（512MB 显存、磁盘紧张）启动卡死 | **S1**：从 `ensureReady` 移除 bundled 同步调用；**S2**：版本门控 + `startGateway` running 后 fire-and-forget 后台 lazy 同步（读 `userData/last-bundled-sync-version.json`，升级后首次启动才同步一次） |
| C | `copyExtensionDirCleanly` 先 rm 后全拷非原子，拷大目录中途中断 => 只删不补、目录残缺 => 网关把 config 判为 `Invalid config` 拒绝启动 | **S4**：`healBrokenThirdPartyExtensionDirs()` 启动路径 stat 级检查，残缺目录**只补缺、绝不删**（critical manifest 强制覆盖，其余 skip），在网关读 config 前自愈 |
| S5 | 开发模式下 local sync + esbuild precompile 每次启动无条件全量 rm+拷 / buildSync => 二次启动文件全重写、主进程忙死、UI「未响应」 | **S5**：`localExtensionDirUpToDate()`（source↔target 递归 mtime）先查后写 + precompile mtime guard，未变化的插件跳过 => **二次启动零写入** |

### 行为变化（用户可感知）

- 普通启动不再有同步卡顿（`[OpenClaw] refreshed bundled…` 日志消失）。
- 升级后首次启动：后台同步一次，不阻塞 `ready`，失败下次启动重试。
- 中断残留的残缺目录下次启动自动补全，`Invalid config` 死锁闭环。
- 开发模式二次启动零写盘，UI 不再短暂「未响应」。

### 关键代码速查

```text
openclawEngineManager.ts:565    ensureReady 内 heal（启动路径；bundled 同步已移除）
openclawEngineManager.ts:992    startGateway running 后 → scheduleBundledThirdPartySync()（lazy 触发）
openclawLocalExtensions.ts:111  copyExtensionDirCleanly（chenjin 原实现，保留）
openclawLocalExtensions.ts:130  localExtensionDirUpToDate（S5：mtime 先查后写）
openclawLocalExtensions.ts:365  precompileThirdPartyExtensionDir（S5：out 比源新 → 跳 buildSync）
openclawLocalExtensions.ts:514   syncLocalOpenClawExtensionsIntoRuntime（S5：upToDate → skip）
openclawLocalExtensions.ts:552   syncLocalOpenClawExtensionsIntoThirdPartyDir（S5：upToDate → skip）
openclawLocalExtensions.ts:586   syncBundledThirdPartyOpenClawExtensionsIntoThirdPartyDir（chenjin 原实现，保留）
openclawLocalExtensions.ts:634   healBrokenThirdPartyExtensionDirs（S4：stat 级只补不删）
openclawLocalExtensions.ts:887   scheduleBundledThirdPartySync / last-bundled-sync-version.json（S2）
```

### 明确不做 / 待拍板

- S3（`copyExtensionDirCleanly` 本体 skip-if-same 下沉）未做——S5 已在调用侧拿到「二次启动零写入」核心收益；bundled 侧仍每次升级全量 rm+拷，若需进一步可做 content/hash 比较，改动面大，**待拍板**。
- 客户端安装报错（`OpenClaw entry file is missing`，`unpack-cfmind` 相关）单独一条线，未混入。

---

## 二、深色主题 + AI换肤 启动闪白修复（renderer 侧）

### 现象

引擎启动进度条阶段，**设置了深色主题（尤其用了 AI换肤）** 的用户会看到整屏瞬间变白 ~1s 再恢复。内置背景色主题不复现。

### 根因（两层）

1. **基础层**：`data-theme` 在 `themeService.initialize()`（约 +300ms）之前未设置，`themes.css` `:root` 是浅色兜底变量 => 深色用户首帧全浅色，初始化后整屏翻深。
2. **皮肤层**：AI换肤背景图（当前 Nebula 皮肤 1792×1008 / 1.78MB 全窗口 `<img>` + 两个全屏渐变层 + 粒子）在启动 splash 期间就常驻渲染——虽然被 z-100 不透明 splash 盖住看不见，但 GPU 仍要为它建全窗口大纹理 + 多层合成，低配机上与进度条动画抢合成器 => 整窗闪白 1 秒。内置主题没有这个大纹理，所以不闪。

### 三处改动

| 文件 | 改动 |
|---|---|
| `src/renderer/services/theme.ts` | 新增 `applyPersistedThemeNow()`：首帧前同步读 localStorage 钉 `data-theme` + html 明暗类（幂等，`initialize()` 之后按 config 校正） |
| `src/renderer/main.tsx` | `ReactDOM.createRoot().render()` **之前**调用 `applyPersistedThemeNow()` |
| `src/renderer/App.tsx` | `themeService.initialize()` 提前到 `configService.init` 后立即执行（比原来约早 ~200ms） |
| `src/renderer/components/cowork/CoworkView.tsx` | `SkinBackdrop` / `SkinAmbientEffects` 挂到 `isEngineReady`（引擎 `running`/`ready` 后）才挂载 => 启动关键帧零皮肤大纹理 |

两道防线互补：皮肤图是触发点，延迟挂载把它移出启动期；万一 GPU 仍打嗝重绘，`data-theme` 已提前钉住，body 背景是深色而非白底。

---

## 三、验证

1. `npx tsc --project tsconfig.json --noEmit` / `npx tsc --project electron-tsconfig.json --noEmit` → exit 0。
2. `npm run electron:dev:test` GUI 实测：
   - 低配机启动不再卡死、`Invalid config` 不再出现、二次启动无「未响应」；
   - 深色主题 + AI换肤重启，进度条阶段不再整窗闪白。
3. `openclawLocalExtensions.test.ts` 6/6 通过（mtime 增量跳过 / 源变更重拷 / heal 只补不删 / heal 完整目录 no-op 等）。

---

## 四、本次代码提交范围

- 主进程：`src/main/libs/openclawEngineManager.ts`、`src/main/libs/openclawLocalExtensions.ts`、`src/main/libs/openclawLocalExtensions.test.ts`
- renderer：`src/renderer/services/theme.ts`、`src/renderer/main.tsx`、`src/renderer/App.tsx`、`src/renderer/components/cowork/CoworkView.tsx`
- 文档：`docs/development/2026-08-14-startup-fixes-handover.md`（本交接文档）；`docs/engine-diagnostics/2026-08-14-bundled-plugin-sync-lazy-fix.md` 为本地草稿（该目录不入仓库）

**未提交（不属本次范围）**：`SKILLs/technology-news-search/scripts/vendor/rss-parser.bundle.js`（CRLF 无关变更）、`.claude-backup/`（本地 Claude 备份）。
