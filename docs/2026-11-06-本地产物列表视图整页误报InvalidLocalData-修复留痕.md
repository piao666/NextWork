# 本地产物列表视图整页报 InvalidLocalData — 根因与修复留痕

日期：2026-11-06
现场：客户机（Windows，NextWork **Test 1.1.1.0**，E:\TWT\NextWork Test，库 nextclaw.sqlite 78MB / 1814 产物，大量手动/磁盘导入产物）。

## 一、现象

1. 「我的文件-本地产物」打开即报错条：**「本地产物数据暂时无法读取，请重试」**；点「重试」无反应（重试后错误条复现）。
2. 关键观察（用户）：**预览（网格视图）有数据，tab 切到列表视图才没数据**——同一 IPC、同一主进程数据源，两条渲染路径分叉。

## 二、取证过程（远程、零侵入客户机）

主日志里查不到任何 listLocal 判词——主进程 IPC catch 与 renderer setError 都不打日志，判词只在 IPC 信封里（已双确认，本身也是个排障盲区，见「未覆盖」）。改走实跑取证：

1. **静态重放**（ELECTRON_RUN_AS_NODE + 客户机自带 Electron 当 node 跑 better-sqlite3，SQL 落 .js 文件不裸给 PowerShell）：直接照 `.list()` 的 SQL 手工重放，List/网格两条 SQL 都全绿（app 退出态+运行态各一次）——**假阴性**：手写 SQL 漏了 renderer 校验器的 `relatedSessionCount >= 1` 判据，两轮全绿只证明主进程 SQL 健康。
2. **CDP 注入**失败弃用：单实例锁让带 `--remote-debugging-port` 的新实例退出、`cmd start` 参数被当文件名、Ctrl+C 误杀带端口实例——Windows 客户机上这条路不稳，别再走。
3. **出厂代码实跑（定案手段）**：解析客户机 app.asar 头（实测布局：u32@4=dataStart-8、JSON 在 byte16、长度 u32@12），抽出 `dist-electron/main/library/` 与 `dist-electron/shared/` 到临时目录，`Module._resolveFilename` 重定向 `better-sqlite3` 到包内原生模块，用**出厂的** `LibraryLocalStore` 跑**真实的**客户库：
   - `list()` OK、`cursorMatchesTail` PASS；`listTaskGroups()` OK——**主进程彻底洗清**；
   - tail 行暴露线索：首页 24 行末尾是 `sid=library-local-files` 的哨兵产物（manual，`su=0`，排尾部）。
   - 坑：ELECTRON_RUN_AS_NODE 下 `fs.openSync` 对 `.asar` 路径会被 Electron asar wrapper 拦截报 ENOENT——`Copy-Item app.asar appasar.bin` 读副本绕过。

## 三、根因

**列表视图校验器漏了 manual 产物的 relatedSessionCount 豁免，与网格校验器判据不一致。**

- manual（手动添加/磁盘导入/自动巡检回收）产物没有 `library_artifact_sessions` 关系行，主进程 hydrate 时补哨兵会话 `library-local-files`（su=sc=0，排尾部），`relatedSessionCount` 恒为 0（`libraryLocalStore.ts:943` 的 `?? 0`）。
- 网格校验器 `libraryTaskGridValidation` 的 `validateItems` 在 729445efb（「自动巡检工作目录，回收重装后遗留的产物」）**已对 manual 豁免**该判据；列表校验器 `validateLibraryLocalPage` 没跟着改，仍无条件要求 `relatedSessionCount >= 1`。
- 27a6d1403 把默认视图 Grid→List——正是它让 1.1.1 用户一进来就落进列表视图。客户机 1814 产物中 manual 众多，首页 24 行必含哨兵产物 → 整页判 `InvalidLocalData` → 报错条。**网格视图同一数据全过**，与现象分叉完全吻合。
- 开发机不复现：首页 24 行全是会话产物，不含哨兵行。
- 「重试没反应」= 主进程数据持续合法返回、renderer 校验持续拒绝，重试必然重现错误条——不是重试链路坏了。

## 四、修复（已落地）

`src/renderer/components/library/libraryWindowRefresh.ts:168-174`——判据镜像网格豁免：

```ts
|| !Number.isSafeInteger(value.relatedSessionCount)
|| (Number(value.relatedSessionCount) < 1 && value.origin !== LibraryOrigin.Manual)
```

manual 产物放行（可见性由哨兵会话保证），会话产物 count<1 仍拒绝（真正的数据坏行照报）。

配套回归：`libraryWindowRefresh.test.ts` 新增
「accepts manual artifacts with zero relations, but still rejects conversation ones」——哨兵 manual 行 + count 0 → Success；conversation origin + count 0 → 仍 Failure。

验证：vitest 20/20 绿；`compile:electron` 通过。

## 五、客户机处置

- **旧 build 不会自愈**：客户机需装含本修复的下一个测试包。
- 取证遗留文件已列清单待清理（C:\Users\TWT\ 下）：`lib-forensics.cjs`、`lib-f2.cjs`、`lib-grid-f3.cjs`、`lib-cdp.cjs`、`scan-asar.cjs`、`lib-real.cjs`、`appasar.bin`、`lib-cdp-out.txt`、`asar-out.txt`。

## 本轮没有覆盖

1. **零日志链路本身没修**：listLocal 的主进程 IPC catch 与 renderer setError 仍不打日志，下个客户机案例还会重演「主日志无线索」。建议后续给 IPC 失败信封补 `electron.log` 落痕。
2. 静态 SQL 重放不含 renderer 校验器判据的教训只进了 memory，没有沉淀成「实跑出厂代码优先」的排查规约文档。
3. 客户机取证文件清理与升级动作需要用户线下执行，本轮未完成闭环。
