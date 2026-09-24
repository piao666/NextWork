# web-search 内置 Bridge Server 启动必失败 —— 定位与交接

> 写给：接手修复的开发者 chenjing
> 日期：2026-09-23
> 关联：`docs/0917-websearch链路问题定位-给chenjing.md`（那篇讲的是**模型侧**走两条链的辨析，
> 本文讲的是**app 主进程侧**启动这个 Bridge Server 必失败。两者指向同一个
> `SKILLs/web-search/dist/server/index.js`，但故障层次完全不同，别混。）

---

## 一、现象

诊断包（`nwfinal-out.txt:256`）原文，**每一次启动、必现**：

```
[2026-09-23 10:36:21.994] [error] [SkillServices] Failed to start Web Search service: Error: Web-search runtime is incomplete and npm is not available to repair it
```

- 用户侧表现：web-search 技能链的 Express Bridge Server（`127.0.0.1:8923`）从来没起来过，
  模型按 `SKILL.md` 的 HARD RULES 跑 `search.sh` 时无服务可用（0917 文档 §二 的坑之一）。
- 频次：每次冷启动必现，日志里堆成 error 计数（诊断包里同类 error 累计 30+ 条）。
- **不是偶发、不是环境脏**，是设计层面的死路。

注意报错行号：`dist-electron/main/skills/skillServices.js:231` → 对应源码
`src/main/skills/skillServices.ts:251`（tsc 编译后行号偏移约 20 行，看源码别按 dist 行号找）。

---

## 二、调用链（逐层，行号为源码行）

```
src/main/main.ts:590                     import { SkillServiceManager }
src/main/main.ts:~17695                  skillServiceManager.startAll()
  └─ skillServices.ts:274  startAll
       └─ skillServices.ts:303  startWebSearchService
            ├─ :305  getWebSearchPath()            ← 决定用哪一份 SKILLs/web-search
            ├─ :312  isWebSearchServiceRunning()   ← 8923 端口探活
            └─ :319  startWebSearchServiceProcess(skillPath)
                 └─ :342  startWebSearchServiceProcess
                      └─ :346  ensureWebSearchRuntimeReady(skillPath)   ★ 就是这里抛
                           ├─ :234  isWebSearchRuntimeHealthy()      → false
                           ├─ :238  repairWebSearchRuntimeFromBundled()  → 静默 return（无日志）
                           ├─ :246  hasCommand('npm')
                           └─ :251  throw '...npm is not available to repair it'
                      （下面 :361 spawn 根本没执行到）
```

`startWebSearchServiceProcess` 后面还有 `:323–336` 轮询 `.server.pid` 的逻辑，
**这次全部没走到**——抛点在 spawn 之前，所以 `.server.pid` / `.server.log` 都不会生成。
这也是为什么用户机器上连一个"起了又挂"的痕迹都看不到。

---

## 三、什么叫「健康」——6 项判据，缺一即不健康

`isWebSearchRuntimeHealthy()`（`skillServices.ts:182-192`）要求以下**全部**成立：

| # | 判据 | 位置 | 说明 |
|---|---|---|---|
| 1 | `scripts/start-server.sh` 存在 | `:184` | |
| 2 | `scripts/search.sh` 存在 | `:185` | |
| 3 | `dist/server/index.js` 存在 | `:186` | Bridge Server 入口 |
| 4 | `node_modules/iconv-lite/encodings/index.js` 存在 | `:187` | **运行时依赖，必须随包分发** |
| 5 | `hasWebSearchRuntimeScriptSupport()` | `:93-112` | `start-server.sh` 须含 `WEB_SEARCH_FORCE_REPAIR` + `detect_healthy_bridge_server`；`search.sh` 须含 `ACTIVE_SERVER_URL` + `try_switch_to_local_server` |
| 6 | `!isWebSearchDistOutdated()` | `:124-180` | 见下 |

第 6 项展开（`isWebSearchDistOutdated`）：以下任一成立即判为「旧」，需要重编译：
- `dist/server/index.js` 不存在；
- `hasLegacyWebSearchEncodingHeuristic()`（`:114-122`）命中——即 dist 里含
  `scoreDecodedJsonText` **且** `Request body decoded using gb18030 (score`（旧版编码启发式的标记）；
- **`server/**/*.ts` 中任何一个文件的 mtime > `dist/server/index.js` 的 mtime**（`:170`）。

**最后这条是全案最可疑的一条**，理由见 §六。

---

## 四、为什么必失败：三道闸全断

`ensureWebSearchRuntimeReady`（`:233-269`）的补救顺序是三段式，**三段全断**：

### 第 1 段：健康检查 → 失败

必然失败（否则第一步 `:234` 就 return 了）。到底是 6 项里的哪一项，见 §六。

### 第 2 段：从包内自修复 → **静默跳过**

```ts
// skillServices.ts:204-225
private repairWebSearchRuntimeFromBundled(skillPath: string): void {
  if (!app.isPackaged) return;                                   // ← 打包环境才跑

  const candidates = [
    path.join(process.resourcesPath, 'SKILLs', 'web-search'),     // ← 候选 A
    path.join(app.getAppPath(), 'SKILLs', 'web-search'),          // ← 候选 B
  ];

  const bundledPath = candidates.find(candidate => candidate !== skillPath && fs.existsSync(candidate));
  if (!bundledPath) return;                                       // ★ 静默返回，不打日志
  ...
}
```

**这是本案的关键缺陷。** 两个问题叠在一起：

1. **候选 B 必然是死候选**：`app.getAppPath()` 在打包后指向 `app.asar`，
   而 `SKILLs` 是走 `extraResources` 放到 `Resources/` 下的（见 §五），
   **不在 asar 内**。所以 `appPath/SKILLs/web-search` 不存在。
2. **候选 A 会被 `candidate !== skillPath` 自己过滤掉**：`getWebSearchPath()`
   （`:457-473`）在打包模式下的候选顺序是——

   ```
   userData/SKILLs/web-search      ← 第一优先
   process.resourcesPath/SKILLs/web-search   ← 第二
   appPath/SKILLs/web-search                 ← 第三（asar 内，不存在）
   ```

   取第一个存在的。**如果 userData 下没有那份（常见：全新安装、或从没拷过），
   skillPath 就等于 `resourcesPath/SKILLs/web-search`**；
   而 repair 的候选 A 也正是它——被 `!== skillPath` 过滤掉 → `bundledPath = undefined`
   → `return`，**不修、不报错、不告警**。

   日志可以证实走了这条路：诊断包里 **没有** `[SkillServices] Repaired web-search
   runtime from bundled resources` 这一行（`:221` 才打印它）。

**推论**：走到这里仍不健康的那份，**就是包内 `Resources/SKILLs/web-search` 自己**。

### 第 3 段：npm 兜底 → 产物里没有 npm

```ts
// :246-252
const npmAvailable = this.hasCommand('npm', env);
const shouldInstallDeps = !fs.existsSync(nodeModules) || !this.isWebSearchRuntimeHealthy(skillPath);
if (shouldInstallDeps) {
  if (!npmAvailable) {
    throw new Error('Web-search runtime is incomplete and npm is not available to repair it');  // ★ 就是这条
  }
  ...
}
```

- `hasCommand`（`:194-202`）用 `which` / `where` 探测系统 PATH。
- 打包产物**不附带 npm**，用户机器上一般也没有 Node 工具链
  （领导原话：「打包产物里没有 npm，所以这条永远修不好」）。
- 注意 `shouldInstallDeps` 的第二个或项：**只要 `isWebSearchRuntimeHealthy` 为 false，
  它就恒为 true**（`:248`）。所以第 2 段一旦没修好，这里必然抛 `:251` 这一条——
  **也解释了为什么抛的是 `:251` 而不是 `:260`（dist 那条）**：第一道 npm 闸先炸了。

---

## 五、打包侧实情（已核实）

- `electron-builder.json:81-114`（mac）、`:179-…`（linux）都有
  `{ "from": "SKILLs", "to": "SKILLs" }` 的 `extraResources` 条目。
  Windows 走 `win-resources.tar`，源在 `scripts/electron-builder-hooks.cjs:949-951`。
- filter 是 `**/*` 白名单式，排除项只有 `.env*` / `.venv` / `*.map` / `*.d.ts` /
  `README*` / `CHANGELOG*` / `LICENSE*` / `.eslintrc*` / `.prettierrc*` /
  `tsconfig*.json` / `*.test.*` / `*.spec.*` / `tests/` / `test/` / `__tests__/`。
  **`node_modules/` 没有被排除** → 理论上 `iconv-lite`、`dist/`、`scripts/*.sh`
  都该进包，`server/**/*.ts` 也进包。
- 另外 `scripts/electron-builder-hooks.cjs:557` 的 `installSkillDependencies`
  **只在目标缺 `node_modules` 时才装依赖**——包内已经带了就不会跑，所以不能指望
  打包期把依赖补齐。

**结论：按配置，包内那份本该是完整的。** 实际情况需要实测（见 §六），
配置对≠产物对——中间还有 filter 求值、mtime 重写、tar 打包这几道。

---

## 六、待验证的三个假设（按优先级）

用户机器已不可用，以下都需要在有产物的环境上验证。**先验证，再动手改。**

### 假设 1（最可疑）：打包把 mtime 重排，触发 `isWebSearchDistOutdated`

`isWebSearchDistOutdated` 的判定是 `server/**/*.ts` 的 mtime **大于**
`dist/server/index.js` 的 mtime。而 electron-builder 复制 extraResources
（以及 Windows 的 tar 打包/解包）**不保证保留文件 mtime**——一旦所有文件被写成
打包时刻，排序就退化成毫秒级赛跑，`server/*.ts` 极容易落在 `dist/server/index.js` 之后。

**验证**（解包后的产物里，mac 为 `Contents/Resources/SKILLs/web-search`）：

```bash
cd <产物>/SKILLs/web-search
stat -c '%y %n' dist/server/index.js
find server -name '*.ts' -newer dist/server/index.js | head
# 有任何输出 → 假设 1 成立
```

本机源码树我已实测：`dist/server/index.js` mtime = `2026-09-22 19:53:09`，
比它新的 `.ts` **0 个**，即源码树是健康的、`isWebSearchDistOutdated` 返回 false。
**所以问题出在打包环节，不在源码。**

> 附注：代码里第 6 项这个"mtime 比新旧"的判定本身就是脆的。即便打包期修好，
> 运行期任何一次触碰 `.ts`（比如增量同步、杀软扫描改 mtime）都会让它再次判旧。
> 建议改成**版本戳**（打包期写一个 `.runtime-stamp`，内容为构建 hash 或时间，
> 运行期只比对戳），或直接把这个判定限定在开发模式
> （`if (!app.isPackaged && this.isWebSearchDistOutdated(...))`）。

### 假设 2：包内 `Resources/SKILLs/web-search` 压根不存在

**验证**：直接 `ls` 产物该路径（mac `Contents/Resources/SKILLs/web-search`、
win `resources/SKILLs/web-search`）。不存在 → `repairWebSearchRuntimeFromBundled`
的候选 A、B 全空，与「静默 return」现象也自洽。

### 假设 3：`iconv-lite` 没进包

`node_modules/iconv-lite/encodings/index.js` 是必需的 4 条路径之一（`:187`）。
filter 白名单里没有排除 node_modules，但要确认 tar / 复制链路是否漏掉深层依赖目录。

**验证**：

```bash
test -f <产物>/SKILLs/web-search/node_modules/iconv-lite/encodings/index.js && echo OK || echo MISSING
```

### 一句话判定法

想让现场自己说话，在 `ensureWebSearchRuntimeReady` 第 2 段加一条诊断日志即可
（**注意：这是诊断代码，也要按纪律验证，别只加不管**）：

```ts
// 插在 ensureWebSearchRuntimeReady 的 :238 之前（afterRepair=false）与 :239 之后（afterRepair=true）
private dumpWebSearchRuntimeDiag(skillPath: string, afterRepair: boolean): void {
  const requiredPaths = [
    path.join(skillPath, 'scripts', 'start-server.sh'),
    path.join(skillPath, 'scripts', 'search.sh'),
    path.join(skillPath, 'dist', 'server', 'index.js'),
    path.join(skillPath, 'node_modules', 'iconv-lite', 'encodings', 'index.js'),
  ];
  const candidates = [
    path.join(process.resourcesPath, 'SKILLs', 'web-search'),
    path.join(app.getAppPath(), 'SKILLs', 'web-search'),
  ];
  console.log('[SkillServices][diag]', JSON.stringify({
    afterRepair,
    skillPath,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    candidates: candidates.map(c => [c, fs.existsSync(c), c === skillPath]),
    requiredPaths: requiredPaths.map(p => [p, fs.existsSync(p)]),
    scriptSupport: this.hasWebSearchRuntimeScriptSupport(skillPath),
    legacyEncodingHeuristic: this.hasLegacyWebSearchEncodingHeuristic(
      path.join(skillPath, 'dist', 'server', 'index.js'),
    ),
    distOutdated: this.isWebSearchDistOutdated(skillPath),
    npmAvailable: this.hasCommand('npm', this.skillEnv as NodeJS.ProcessEnv ?? process.env),
  }));
}
```

调用方式：`:238` 之前 `this.dumpWebSearchRuntimeDiag(skillPath, false);`、
`:241` 之后（也就是 repair 跑完再测一次）`this.dumpWebSearchRuntimeDiag(skillPath, true);`。
两次对比就能看出 repair 到底有没有改动任何一项。

一次启动就能把假设 1/2/3 全部证伪或证实。

---

## 七、修复方向

领导给了两条方向，我的建议是**两条都做**，但它们的作用域不同：

### 方向 A：打包期把 web-search runtime 备齐（治本）

让包内 `Resources/SKILLs/web-search` 出厂即通过 6 项判据。要点：

1. 打包期显式跑一次 web-search 的依赖安装 + 构建（复用
   `electron-builder-hooks.cjs:557` 的 `installSkillDependencies`，但要改成
   **强制跑**而不是“缺 node_modules 才跑”，或者新增一个 web-search 专用步骤）；
2. 构建完成后**写版本戳**（见假设 1 附注），并把 `dist/server/index.js` 的 mtime
   抬到所有 `.ts` 之上，确保 `isWebSearchDistOutdated` 在产物里恒为 false；
3. 打包后加一条**校验**（类似 `verifyPreinstalledPlugins` 的写法），
   对产物里的 6 项判据逐条 assert，不通过就让构建失败——这样这类问题
   **不再可能悄悄溜到用户机器上**。

### 方向 B：把「用 npm 修」这条分支在打包环境里去掉（治标，但必须做）

现在这条分支在产物里的唯一效果就是**把一次可诊断的健康检查失败，变成一条吓人的
error 日志 + 一个永远起不来的服务**。建议改成：

- 打包环境下**不再尝试 npm**，而是把失败**结构化上报**：明确告诉上层
  「哪一项判据没过」（把 §三 的 6 项逐项结果带出来），并降级为 `warn` 而非 `error`
  ——避免污染错误计数；
- 同时**修掉第 2 段的静默 return**：`if (!bundledPath) return;` 至少要打一行 warn
  说明「没有可用的包内副本可修复」，否则现场永远是零线索。这是本次排查最大的
  时间成本来源。

### 方向 C（建议顺带做）：修 `repairWebSearchRuntimeFromBundled` 的过滤缺陷

`candidate !== skillPath` 这层过滤在「skillPath 恰好就是 resourcesPath 那份」时
会把唯一的修复源也排除掉。建议改成：候选与 skillPath 相同时，改为**从 `app.asar.unpacked`
或原始 vendor 路径取源**，或者至少显式区分「源==目标 → 无法自修复，直接报错」
而不是静默 return。

---

## 八、验收方式

1. **静态**：解包产物，对 §三 的 6 项判据逐条验证全通过（mac + win 都要）。
2. **动态**：全新 profile 冷启动，`nwfinal-out.txt` 里应出现：

   ```
   [SkillServices] Starting Web Search Bridge Server...
   [SkillServices] Web Search Bridge Server starting (PID: ...)
   [SkillServices] Web Search Bridge Server started (PID: ...)
   ```

   且**不再有** `Failed to start Web Search service` 这条 error。
3. **端到端**：`curl http://127.0.0.1:8923/api/health`（`checkWebSearchHealth`
   打的就是这个，`skillServices.ts:487+`）返回健康；
   或直接在终端跑 `bash SKILLs/web-search/scripts/search.sh "test" 1` 看有无结果。
4. **回归**：确认端口 8923 的单实例抢占问题（0917 文档 §二.3）没有被这次改动放大。

---

## 九、和 0917 文档的关系

- 0917 那篇回答的是「**模型**为什么走技能链 / 走的时候踩了哪些坑」；
- 本文回答的是「**app 主进程**为什么连技能链的服务都起不来」。
- 两条线在 `SKILLs/web-search/dist/server/index.js` + 端口 8923 交汇。
  **0917 §二.3 的「8923 单实例抢占」是在服务能启动的前提下才会出现的问题；
  本文这条修好之前，那个问题根本轮不到发生**——服务从来没起来过。
- 0917 文档里记录的「模型被迫先切 bash 再跑」「$SKILLS_ROOT 未展开」两个坑，
  与本条**互相独立**，不在本次修复范围内，别顺手一起改。