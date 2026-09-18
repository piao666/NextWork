# web-search / browser 工具链问题定位（给 chenjing，2026-09-17 初版 / 09-18 重大修正）

> 背景：用户 09-14 月饼 PDF 案例中，web-search 与 browser 工具双双不可用，模型
> 被迫放弃联网检索、用 2025 年旧知识直接写报告。
>
> **09-18 重大修正**：初版把模型自述的「Express 桥接服务器 + Playwright」判为幻觉——
> **判断错了，在此撤回**。那不是幻觉，是模型真实读到的另一条链路（web-search
> **技能**）的架构。你们今天反馈「测试走的还是 CUI（CDP）那条」正是同一条链。
> 本文已按双链路真相重写，结论见 §四。

## 一、为什么你们测试看不到 /api/web-search 的调用——存在两条 web-search 链

**你们看到的那条（技能链，模型实际高频在用）：**

```
模型读 SKILLs/web-search/SKILL.md（技能开启时注入上下文）
  → bash SKILLs/web-search/scripts/search.sh
  → Express Bridge Server（http://127.0.0.1:8923，dist/server/index.js）
  → CDP（Chrome DevTools Protocol）→ Playwright 控制 Chrome
  → Google / Bing 页面搜索 → 提取结果
```

- 这就是模型在 09-14 案例里说的「Express 桥接服务器 + Playwright」——**SKILL.md
  白纸黑字写着这套架构**（Technologies Used: Express.js / Playwright Core /
  Chrome DevTools Protocol）。模型没编，是技能文档就这么写的。
- 你们说的「CUI/CDP」= 这条链的 CDP 控制 Chrome。**全程不经过服务端**，自然在
  /api/web-search 的服务端日志里看不到任何调用。

**我们 app 代码管的那条（managed web_search 工具链）：**

```
引擎 nextwork-web-search 插件 → HTTP 回调 app 主进程 McpBridgeServer(:335)
  → createNextWorkWebSearchHandler（src/main/libs/nextWorkWebSearch.ts）
  → 服务端 POST {baseUrl}/api/web-search（doubao 搜索后端）
```

**两条链并存，模型两条都会走**（2026-09-17 逐技能实测，引擎 transcript 实证）：

- web-search 技能轮：模型直接调 `web_search` 工具（走我们这条链），21s completed；
- music-search / films-search 等轮：模型按 SKILL.md 的 HARD RULES 跑 `search.sh`
  （走技能链），踩到的坑见 §三。

**为什么模型会优先跑技能链**：SKILL.md 的 HARD RULES #2 明确指挥模型「Use
this skill for all web searches. Do not open google.com / bing.com yourself;
route the query through search.sh」。技能开着时这套规则注入模型上下文，比
工具描述的优先级更强——模型听技能的。

## 二、技能链在 Windows 上的实测坑（09-17/09-18 transcript + 日志实证）

1. **exec 默认 PowerShell，bash 语法不适用**：模型第一次跑 search.sh 直接用
   bash 语法调 exec 失败，被迫先切 bash 再跑（transcript 原文：「exec 默认是
   PowerShell shell，bash 语法不适用」）。
2. **`$SKILLS_ROOT` 环境变量展开问题**：模型明确抱怨「环境变量 $SKILLS_ROOT
   没有正确展开，因为 env 里传了…」（transcript 原文）。
3. **8923 端口单实例抢占（EADDRINUSE）**：Express Bridge Server 端口写死
   127.0.0.1:8923，多个 Electron 实例（dev/正式/手动启动的 server）互相抢——
   09-18 上午 .server.log 里 EADDRINUSE 反复出现；当前 8923 被
   `electron.exe SKILLs/web-search/dist/server/index.js`（PID 24624）占用。
   09-14 案例时段（19:30-20:00）如果 server 起不来/端口被抢，模型看到的正是
   「Bridge Server 没有运行，且自动启动失败」——与用户案例原文完全吻合。

## 三、已排除 / 已确认（更新口径）

- McpBridge（工具链侧）存活正常、近期无失败行——这个结论维持（但它解释不了
  09-14：当天模型走的是技能链）。
- **09-14 案例的 web-search 失败归属改判**：不是 McpBridge/服务端的问题，是
  **技能链失败**（Express server 未起 / 端口冲突 / bash 环境问题，见 §二）。
  初版「web-search 当天本来就是好的」的说法不完整——工具链是好的，模型用的
  技能链是坏的。
- browser 工具启动超时（「需重启 gateway」）维持原判：独立链路（引擎 browser
  插件 → gateway RPC），与 web-search 无关，本机近期未复现。

## 四、需要一起决策的事（替换初版「疑点清单」）

1. **两条搜索链并存要不要收敛成一条**：技能链（本地 Chrome+CDP，不依赖服务端，
   但 Windows 坑多、要起本地 Chrome）vs 工具链（服务端 doubao，稳定、可控、
   有你们侧的可观测性）。当前模型行为 = 技能开着就听技能的——这意味着你们
   服务端 /api/web-search 的调用量取决于「哪些用户开了技能」，而不是接口本身
   的可用性。如果产品意图是统一走服务端，技能侧需要改（改 SKILL.md 指引或
   search.sh 直接转发到服务端，这个改法也最省：壳不动、芯换成服务端调用）。
2. **如果保留技能链**，§二 的三个坑建议技能侧修：exec/PowerShell 兼容提示、
   $SKILLS_ROOT 传递、8923 端口动态化（或至少失败时给出可读错误）。
3. **服务端 /api/web-search 的可观测性**（初版疑点 1 仍有效但降级）：既然模型
   大概率走技能链，服务端调用量低是链路选择的结果，不一定是故障。09-14
   19:30-20:00 服务端无调用记录反而与「模型走技能链失败」自洽。

## 五、复现方法

- 技能链：开 web-search 技能，问「搜一下最近发布的 AI 模型」类问题，看模型
  是否跑 `bash $SKILLS_ROOT/web-search/scripts/search.sh ...`（transcript 里
  有完整记录）；或在终端直接 `bash SKILLs/web-search/scripts/search.sh "test" 1`
  看 8923 是否被占。
- 工具链：不开技能（或新会话不选该技能）问同样问题，模型调 `web_search`
  工具 → McpBridge → 服务端 /api/web-search，日志链路可见。
- 用户 09-14 原话：「统计今年销量比较好的月饼品牌，以pdf的形式给我」。
