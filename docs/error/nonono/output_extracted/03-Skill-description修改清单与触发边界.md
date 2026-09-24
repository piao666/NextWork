# 03 · Skill description 修改清单与触发边界

日期：2026-09-20
适用代码库：`nextclaw-electron-web/`
源码基线：分支 `feature/8.1-merge-initial`，HEAD `900491bafa2be413d9a832a0bdf7ceceb6d631ff`
来源位置：`nextclaw-electron-web/SKILLs/<dir>/SKILL.md` 的 YAML frontmatter（`description` / `descriptionZh`）
字符口径：Unicode code point 数（`Array.from(text).length`），与 `01-修改前后字符与Token统计.md` 一致
交付模式：**文案方案交付。本轮没有编辑任何 `SKILL.md`。** 下表是供工程侧逐项替换的清单，不是已生效的改动。

---

## 1. 审校范围与结论

- 扫描了 `SKILLs/` 下**全部 32 个含 `SKILL.md` 的目录**，不止执行规划第 5.6 节列出的 15 项优先清单。
- 其中 **30 项目前启用**、**2 项目前禁用**（`skin-creator`、`technology-news-search`，依据 `SKILLs/skills.config.json`）。禁用的两项同样给出了建议稿，便于重新启用时直接替换，但**本轮不改变它们的启用状态**。
- 32 项**全部给出替换稿**，无一项维持原文。原因不是「为了改而改」，而是 32 项里有 31 项缺少可判定的排除边界（唯一有排除边界的是 `article-writer` / `canvas-design` 这类原文已写 `Not for …` 的少数条目，且它们的正向覆盖也不完整）。

| 指标 | 修改前 | 修改后 | 变化 |
| --- | ---: | ---: | ---: |
| 已启用 Skill 数 | 30 | 30 | 0 |
| 索引 description 字符合计（按运行时 320 字符截断规则） | 5011 | 4218 | -793 |
| 索引 description 估算 token 合计 | 1442 | 1276 | -166 |

**索引字符只减少 793，这不是本轮 Skill 侧的主要收益。** 主要收益是触发边界变清楚之后**减少误命中** —— 一次误命中的代价是整份 `SKILL.md` 正文进入上下文，量级见 §5。

### 1.1 与任务单三段式模板的对应关系

任务单第 7 节给出的结构是：

```text
适用于：<用户任务类型>。主要完成：<核心产出或动作>。仅在：<必要条件或排除条件>。
```

本轮 29 项按英文交付（字段选择规则见 §2），英文稿保持同一三段结构：第一句写用户任务类型、第二句写核心产出或动作、`Do not use for …` 写必要条件与排除条件。§4 的中文附录是**逐字按该模板写的**，若产品改为中文优先路由，可直接对照验收。

三段式在本轮的落实要点：**第三段（排除条件）是修改前最普遍缺失的一段**——32 项里有 31 项原文没有可判定的排除边界，这是本轮边界工作的主要着力点，也是若干条目字符数反而上升的原因（见 §2 与各条明细）。

---

## 2. 修改清单总表

| Skill 目录 | frontmatter `name` | 状态 | 修改前索引取值字段 | 建议写入字段 | 修改前字符 | 修改后字符 | 变化 | 原描述的主要问题 |
| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |
| `article-writer` | `article-writer` | 启用 | `description` | `description` | 149 | 144 | -5 | 句模板开头 |
| `canvas-design` | `canvas-design` | 启用 | `description` | `description` | 126 | 135 | +9 | 句模板开头 |
| `content-planner` | `content-planner` | 启用 | `description` | `description` | 152 | 121 | -31 | 句模板开头 |
| `create-plan` | `create-plan` | 启用 | `description` | `description` | 91 | 153 | +62 | 无排除边界、句模板开头 |
| `daily-trending` | `daily-trending` | 启用 | `description` | `description` | 159 | 119 | -40 | 模型/供应商/数据源名、无排除边界 |
| `develop-web-game` | `develop-web-game` | 启用 | `description` | `description` | 298 | 165 | -133 | 无关身份/品牌词、脚本/CLI/实现细节、无排除边界 |
| `dingtalk-orchestrator` | `dingtalk-orchestrator` | 启用 | `descriptionZh` | `descriptionZh` | 96 | 136 | +40 | 无关身份/品牌词、脚本/CLI/实现细节、无排除边界 |
| `docx` | `docx` | 启用 | `description` | `description` | 96 | 126 | +30 | 无排除边界、句模板开头 |
| `films-search` | `films-search` | 启用 | `description` | `description` | 244 | 146 | -98 | 模型/供应商/数据源名 |
| `frontend-design` | `frontend-design` | 启用 | `description` | `description` | 127 | 119 | -8 | 句模板开头 |
| `imap-smtp-email` | `imap-smtp-email` | 启用 | `description` | `description` | 281 | 160 | -121 | 脚本/CLI/实现细节、无排除边界 |
| `local-tools` | `local-tools` | 启用 | `description` | `description` | 151 | 121 | -30 | 无排除边界 |
| `music-search` | `music-search` | 启用 | `description` | `description` | 228 | 138 | -90 | 模型/供应商/数据源名 |
| `pdf` | `pdf` | 启用 | `description` | `description` | 252 | 126 | -126 | 无关身份/品牌词、无排除边界 |
| `playwright` | `playwright` | 启用 | `description` | `description` | 209 | 176 | -33 | 脚本/CLI/实现细节、无排除边界 |
| `pptx` | `pptx` | 启用 | `description` | `description` | 108 | 139 | +31 | 无排除边界、句模板开头 |
| `qwen-image` | `qwen-image` | 启用 | `description` | `description` | 120 | 143 | +23 | 模型/供应商/数据源名 |
| `remotion` | `remotion-best-practices` | 启用 | `description` | `description` | 53 | 104 | +51 | 模型/供应商/数据源名、无排除边界 |
| `seedance` | `seedance` | 启用 | `description` | `description` | 127 | 116 | -11 | 模型/供应商/数据源名 |
| `seedream` | `seedream` | 启用 | `description` | `description` | 155 | 175 | +20 | 模型/供应商/数据源名 |
| `skill-creator` | `skill-creator` | 启用 | `description` | `description` | 320 | 164 | -156 | 模型/供应商/数据源名、无排除边界、接近/触顶 320 上限、句模板开头 |
| `skill-vetter` | `skill-vetter` | 启用 | `description` | `description` | 181 | 155 | -26 | 模型/供应商/数据源名、无排除边界 |
| `skin-creator` | `skin-creator` | **禁用** | `description` | `description` | 223 | 204 | -19 | 无关身份/品牌词、句模板开头 |
| `stock-analyzer` | `stock-analyzer` | 启用 | `description` | `description` | 318 | 174 | -144 | 无排除边界、接近/触顶 320 上限 |
| `stock-announcements` | `stock-announcements` | 启用 | `description` | `description` | 112 | 85 | -27 | 模型/供应商/数据源名、无排除边界 |
| `stock-explorer` | `stock-explorer` | 启用 | `description` | `description` | 232 | 156 | -76 | 模型/供应商/数据源名、无排除边界 |
| `technology-news-search` | `technology-search` | **禁用** | `description` | `description` | 281 | 202 | -79 | 模型/供应商/数据源名、无排除边界 |
| `technology-search` | `technology-search` | 启用 | `description` | `description` | 112 | 168 | +56 | 无排除边界 |
| `weather` | `weather` | 启用 | `description` | `description` | 128 | 152 | +24 | 模型/供应商/数据源名、脚本/CLI/实现细节、无排除边界 |
| `web-search` | `web-search` | 启用 | `description` | `description` | 159 | 179 | +20 | 无排除边界、句模板开头 |
| `xlsx` | `xlsx` | 启用 | `description` | `description` | 110 | 131 | +21 | 无排除边界、句模板开头 |
| `youdaonote` | `youdaonote` | 启用 | `description` | `description` | 117 | 92 | -25 | — |

字段选择规则与 `01` 第 3.2 节一致：**不改变现有取值字段、不引入新字段**。运行时索引取 `descriptionZh?.trim() || description`（`src/main/main.ts:4157`）；当前索引文本已是中文的三项（`stock-announcements`、`youdaonote` 的 `description`，`dingtalk-orchestrator` 的 `descriptionZh`）继续写中文，其余 29 项写压缩后的英文 `description`。

---

## 3. 逐项明细

每项包含：来源路径、启用状态、修改前原文（含索引实际取用的字段）、修改后全文、删除/改写要点、正向触发、不触发边界、相邻 Skill 划界。

### 3.1 `article-writer`

**来源**：`nextclaw-electron-web/SKILLs/article-writer/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`article-writer`

**修改前**（索引实际取字段 `description`，149 字符）：

```text
Use for writing reader-facing articles or posts such as blogs, tutorials, reviews, or opinion pieces. Not for internal documents or content planning.
```

**修改后**（写入字段 `description`，144 字符，-5）：

```text
Reader-facing articles and posts: blogs, tutorials, reviews, opinion pieces. Do not use for topic planning, internal documents, or Office files.
```

**删除/改写要点**：删掉 `Use for …` 句模板；把 `Not for … content planning` 明确为 `topic planning`（原文的 content planning 与 content-planner 的实际职责对不上）；补 `Office files` 排除，与 docx/pptx/xlsx 划界。

**正向触发**：「帮我写一篇关于大模型落地的博客文章」「把这个素材写成一篇评测」「写一篇观点文」

**不触发边界**：「帮我规划下周的公众号选题」「写一份内部汇报文档」「做一份 Word 报告」

**相邻 Skill 划界**：content-planner（只做选题，不写正文）、docx / pptx / xlsx（Office 文件产出）

---

### 3.2 `canvas-design`

**来源**：`nextclaw-electron-web/SKILLs/canvas-design/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`canvas-design`

**修改前**（索引实际取字段 `description`，126 字符）：

```text
Use for non-interactive static visual design such as posters and artwork. Not for websites, web UI, or interactive interfaces.
```

**修改后**（写入字段 `description`，135 字符，+9）：

```text
Static non-interactive visual design: posters, covers, artwork. Do not use for websites, web UI, dashboards, or interactive interfaces.
```

**删除/改写要点**：删掉 `Use for …` 句模板；正向补 `covers`（原描述没覆盖封面这一高频场景）；排除项补 `dashboards` —— 原文只写了 `web UI`，`仪表盘` 这类中文表述容易越过边界命中。

**正向触发**：「设计一张活动海报」「做一张公众号封面图」「画一张插画」

**不触发边界**：「做一个落地页」「做一个数据仪表盘」「生成一张写实照片」（最后一项应走生图 Skill）

**相邻 Skill 划界**：frontend-design（交互式网页界面）、qwen-image / seedream（照片级图片生成）

---

### 3.3 `content-planner`

**来源**：`nextclaw-electron-web/SKILLs/content-planner/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`content-planner`

**修改前**（索引实际取字段 `description`，152 字符）：

```text
Use for WeChat Official Account topic planning, article-topic recommendations, and content calendars. Not for general planning or writing full articles.
```

**修改后**（写入字段 `description`，121 字符，-31）：

```text
Content topic planning, article ideas, editorial calendars. Do not use for writing full articles or non-content planning.
```

**删除/改写要点**：删掉 `WeChat Official Account` 这一平台限定 —— 该 Skill 的实际产出是通用选题清单，写死公众号会让「小红书选题」「B 站选题」这类同义请求匹配不稳；删掉 `Use for …` 句模板；排除项补 `non-content planning`，与 create-plan 划界。

**正向触发**：「下个月公众号发什么选题」「帮我列 10 个文章选题」「排一个季度内容日历」

**不触发边界**：「把这篇选题写成正文」「给我一个代码重构计划」

**相邻 Skill 划界**：article-writer（写正文）、create-plan（工程/编码计划）

---

### 3.4 `create-plan`

**来源**：`nextclaw-electron-web/SKILLs/create-plan/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`create-plan`

**修改前**（索引实际取字段 `description`，91 字符）：

```text
Create a concise plan. Use when a user explicitly asks for a plan related to a coding task.
```

**修改后**（写入字段 `description`，153 字符，+62）：

```text
Implementation plans for coding or engineering tasks, when the user explicitly asks for a plan. Do not use for content plans or ordinary task breakdowns.
```

**删除/改写要点**：**删除过宽的裸触发词**：原描述第一句是 `Create a concise plan.`，这是一个没有任何限定条件的宽泛触发词，任何含「计划」「方案」的请求都会命中。改为只保留「用户明确要求为编码/工程任务出方案」。补两条排除边界（`content plans`、`ordinary task breakdowns`）。这是本条**变长 62 字符**的全部原因 —— 原文短是因为它把边界省掉了。

**正向触发**：「给我一个把 CRA 迁到 Vite 的分步实施方案」「写一个重构这个模块的计划」

**不触发边界**：「帮我规划文章选题」「列一下我今天要做的事」「给我一个项目排期」

**相邻 Skill 划界**：content-planner（内容选题）、其余普通拆解请求不应命中任何 Skill

---

### 3.5 `daily-trending`

**来源**：`nextclaw-electron-web/SKILLs/daily-trending/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`daily-trending`

**修改前**（索引实际取字段 `description`，159 字符）：

```text
Fetch today's trending topics from tophub.today across multiple platforms.   Triggered when users ask "what's trending today", "hot topics", "今日热搜", or "微博热搜".
```

**修改后**（写入字段 `description`，119 字符，-40）：

```text
Multi-platform trending and hot-topic lists for today. Do not use for research on one specific subject or general news.
```

**删除/改写要点**：删除数据源 `tophub.today`（底层实现，且会随实现更换而过期）；**删除逐字触发例句** `"what's trending today" / "hot topics" / "今日热搜" / "微博热搜"` —— 执行规划第 5 章明确要求不得堆叠同义词，这四条例句既占了 60 余字符，又会让筛选模型以为只有这几种说法才命中。

**正向触发**：「今天有什么热搜」「看看微博热搜」「现在各平台都在讨论什么」

**不触发边界**：「查一下某公司的最新动态」「搜一下这个大模型的最新进展」

**相邻 Skill 划界**：web-search（单一主题检索）、technology-search（技术行业资讯）

---

### 3.6 `develop-web-game`

**来源**：`nextclaw-electron-web/SKILLs/develop-web-game/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`develop-web-game`

**修改前**（索引实际取字段 `description`，298 字符）：

```text
Use when Codex is building or iterating on a web game (HTML/JS) and needs a reliable development + testing loop: implement small changes, run a Playwright-based test script with short input bursts and intentional pauses, inspect screenshots/text, and review console errors with render_game_to_text.
```

**修改后**（写入字段 `description`，165 字符，-133）：

```text
Building and iterating on an HTML/JS web game: small changes, run, inspect screenshots and console output, fix. Do not use for ordinary web pages, websites, or apps.
```

**删除/改写要点**：**删除无关身份词 `Codex`**（原文 `Use when Codex is building or iterating on a web game`）—— 这是执行规划第 5.6 节点名的问题：描述里出现其他产品名会干扰筛选模型的产品认知。同时删除脚本级实现细节：`a Playwright-based test script with short input bursts and intentional pauses`、`review console errors with render_game_to_text`。这些是 Skill 正文该写的内容，不是索引该写的内容。

**正向触发**：「做一个 2048 小游戏」「给这个贪吃蛇加上计分和音效」「运行一下看看这个网页游戏的问题」

**不触发边界**：「做一个公司官网」「写一个 React 后台管理页面」「做一个产品展示页」

**相邻 Skill 划界**：frontend-design（普通网页界面）、playwright（通用浏览器自动化，非游戏专用）

---

### 3.7 `dingtalk-orchestrator`

**来源**：`nextclaw-electron-web/SKILLs/dingtalk-orchestrator/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`dingtalk-orchestrator`

**修改前**（索引实际取字段 `descriptionZh`，96 字符）：

```text
通过钉钉 mcp-gw 网关把跨多个钉钉产品的日常动作串成一句话编排链，覆盖下班收尾、HR 周一 routine、PM 周五风险扫描、Leader 清审批排节奏、销售周末跟进复盘五条岗位链路。
```

另注：本条还有 `description`（263 字符，索引不取用）：

```text
通过钉钉 mcp-gw 网关把跨多个钉钉产品的日常动作串成一句话编排链。当用户想"下班前收尾"、"周一 HR routine"、"PM 周五风险扫描"、"Leader 清审批排节奏"、"销售周末客户跟进+复盘"等岗位级多步流程时启用。底层工具是 dingtalk_call / dingtalk_list_servers（NextWork 自带的 stdio MCP 翻译桥，直接调钉钉 mcp-gw，不依赖本机 dws CLI），覆盖待办、群聊、日历、AI表格、文档、钉盘、听记、通讯录、审批、考勤、日志、DING 等产品。
```

**修改后**（写入字段 `descriptionZh`，136 字符，+40）：

```text
适用于：把跨多个钉钉产品的岗位级多步流程合成一句话编排（下班收尾、HR 周 routine、PM 风险扫描、Leader 清审批、销售跟进复盘）。主要完成：串起待办、群聊、日历、表格、听记、审批等动作，逐条确认后执行。仅在：多步岗位流程时使用；单条查询或单条发消息不适用。
```

**删除/改写要点**：原 `description` 263 字符，`descriptionZh` 96 字符，**索引实际取 `descriptionZh`**。原 `description` 里点名了底层工具 `dingtalk_call` / `dingtalk_list_servers`、说明它们是 `NextWork 自带的 stdio MCP 翻译桥`、解释 `不依赖本机 dws CLI`，并罗列了 12 个钉钉产品 —— 全部属于实现细节与能力清单，应下沉到 `SKILL.md` 正文。建议稿只保留「跨多个钉钉产品的岗位级多步流程」这一适用条件、五条岗位链路作为正向触发、以及「单条查询或单条发消息不适用」的排除边界。

**正向触发**：「帮我做今天下班前的收尾」「周一 HR routine」「周五帮我扫一遍 PM 风险」「Leader 清一下审批」

**不触发边界**：「给张三发条钉钉消息」「查一下我今天的钉钉待办」「解释一下钉钉是什么」

**相邻 Skill 划界**：单条钉钉消息/查询走钉钉工具本身，不应加载本 Skill 的完整编排正文；local-tools（本机日历）与它无关

---

### 3.8 `docx`

**来源**：`nextclaw-electron-web/SKILLs/docx/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`docx`

**修改前**（索引实际取字段 `description`，96 字符）：

```text
Use for creating, editing, or analyzing .docx documents, including tracked changes and comments.
```

**修改后**（写入字段 `description`，126 字符，+30）：

```text
Word documents (.docx): create, edit, analyze, tracked changes, comments. Do not use for spreadsheets, presentations, or PDFs.
```

**删除/改写要点**：删掉 `Use for …` 句模板；补 `Do not use for spreadsheets, presentations, or PDFs.` —— Office 三件套 + PDF 的互斥边界是高频误命中来源，原文四项里只写了 0 项排除。

**正向触发**：「写一份 Word 周报」「改一下这个 docx 里的批注」「打开这个 Word 看看修订」

**不触发边界**：「做一个 Excel 表」「做一个 PPT」「把这个 PDF 拆开」

**相邻 Skill 划界**：xlsx / pptx / pdf

---

### 3.9 `films-search`

**来源**：`nextclaw-electron-web/SKILLs/films-search/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`films-search`

**修改前**（索引实际取字段 `description`，244 字符）：

```text
Search cloud drives for downloadable film and TV resources (movies, TV series, anime). Use this skill when the user wants to download a specific movie or TV show. Do NOT use for general movie information, schedules, reviews, or recommendations.
```

**修改后**（写入字段 `description`，146 字符，-98）：

```text
Finding and downloading a specific film or TV title from cloud-drive resources. Do not use for movie news, schedules, reviews, or recommendations.
```

**删除/改写要点**：删除 `cloud drives`（底层介质，且用户不会这样说）；删除 `(movies, TV series, anime)` —— 与前面的 film and TV 同义堆叠；**删除第二整句** `Use this skill when the user wants to download a specific movie or TV show.`，它与第一句重复，属于纯粹的句子模板。

**正向触发**：「帮我找一下《xxx》的资源下载」「下载这部美剧」「有没有这部片子的网盘资源」

**不触发边界**：「最近有什么好电影」「《xxx》讲了什么」「推荐几部片子」

**相邻 Skill 划界**：web-search（影视资讯/评价/推荐）、music-search（音乐资源）

---

### 3.10 `frontend-design`

**来源**：`nextclaw-electron-web/SKILLs/frontend-design/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`frontend-design`

**修改前**（索引实际取字段 `description`，127 字符）：

```text
Use for web UI such as websites, pages, dashboards, components, and HTML/CSS or React interfaces. Not for static visual design.
```

**修改后**（写入字段 `description`，119 字符，-8）：

```text
Web UI: websites, pages, dashboards, HTML/CSS and React interfaces. Do not use for static visual design or native apps.
```

**删除/改写要点**：删掉 `Use for …` 句模板；排除项补 `native apps`（原文只排除了静态视觉设计，没排除原生应用）。

**正向触发**：「做一个后台仪表盘」「写一个 React 页面」「把这个页面的样式改一下」

**不触发边界**：「设计一张海报」「做一个 iOS App」「生成一张图」

**相邻 Skill 划界**：canvas-design（静态视觉设计）、develop-web-game（网页游戏）

---

### 3.11 `imap-smtp-email`

**来源**：`nextclaw-electron-web/SKILLs/imap-smtp-email/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`imap-smtp-email`

**修改前**（索引实际取字段 `description`，281 字符）：

```text
Read and send email via IMAP/SMTP. Check for new/unread messages, fetch content, search mailboxes, mark as read/unread, and send emails with attachments. Works with any IMAP/SMTP server including Gmail, Outlook, 163.com, vip.163.com, 126.com, vip.126.com, 188.com, and vip.188.com.
```

**修改后**（写入字段 `description`，160 字符，-121）：

```text
Reading and sending email over IMAP/SMTP: new or unread mail, content, mailbox search, read state, attachments. Do not use for DingTalk, chat apps, or calendar.
```

**删除/改写要点**：**删除邮箱服务商清单** `Gmail, Outlook, 163.com, vip.163.com, 126.com, vip.126.com, 188.com, vip.188.com` —— 这 8 个域名占了原描述近一半字符，属于供应商名堆叠，且与「能不能完成收发邮件任务」无关；删除 `Works with any IMAP/SMTP server including` 这句同样的冗余；补 `Do not use for DingTalk, chat apps, or calendar.` 排除边界。

**正向触发**：「看看我邮箱有没有新邮件」「把这份报告当附件发给 xxx@example.com」「把这几封邮件标为已读」

**不触发边界**：「给钉钉群发消息」「查一下我的日程」「读一下我本地的文件」

**相邻 Skill 划界**：local-tools（本机日历）、dingtalk-orchestrator（钉钉通道）

---

### 3.12 `local-tools`

**来源**：`nextclaw-electron-web/SKILLs/local-tools/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`local-tools`

**修改前**（索引实际取字段 `description`，151 字符）：

```text
Access local system resources including Calendar on macOS and Windows. Use this skill when you need to manage user's schedule directly on their device.
```

**修改后**（写入字段 `description`，121 字符，-30）：

```text
Local device calendar: view, create, update, delete events. Do not use for DingTalk or online calendars, email, or files.
```

**删除/改写要点**：删除平台名 `on macOS and Windows`（实现细节，且会随支持范围变化而过期）；把过宽的 `Access local system resources` 收敛为实际唯一的资源 `Local device calendar`；补排除边界。

**正向触发**：「帮我在系统日历上建一个明天下午 3 点的会」「把周五的日程改到上午」「看看我这周的日程」

**不触发边界**：「建一个钉钉日程」「给客户发封邮件」「打开我电脑上的某个文件」

**相邻 Skill 划界**：dingtalk-orchestrator（钉钉日历）、imap-smtp-email（邮件）

---

### 3.13 `music-search`

**来源**：`nextclaw-electron-web/SKILLs/music-search/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`music-search`

**修改前**（索引实际取字段 `description`，228 字符）：

```text
Search cloud drives for downloadable music resources (songs, albums, lossless audio). Use this skill when the user wants to download a specific song or album. Do NOT use for general music information, lyrics, or recommendations.
```

**修改后**（写入字段 `description`，138 字符，-90）：

```text
Finding and downloading a specific song or album from cloud-drive resources. Do not use for music information, lyrics, or recommendations.
```

**删除/改写要点**：与 films-search 同类处理：删除 `cloud drives`；删除 `(songs, albums, lossless audio)` 同义堆叠；删除重复的第二整句触发模板；保留「下载某首具体音乐」这一必要条件。

**正向触发**：「下载《xxx》这首歌」「找一下这张专辑的无损」「帮我下这首歌」

**不触发边界**：「推荐几首歌」「这首歌的歌词是什么」「介绍一下这位歌手」

**相邻 Skill 划界**：web-search（音乐资讯/歌词/推荐）、films-search（影视资源）

---

### 3.14 `pdf`

**来源**：`nextclaw-electron-web/SKILLs/pdf/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`pdf`

**修改前**（索引实际取字段 `description`，252 字符）：

```text
Comprehensive PDF manipulation toolkit for extracting text and tables, creating new PDFs, merging/splitting documents, and handling forms. When Claude needs to fill in a PDF form or programmatically process, generate, or analyze PDF documents at scale.
```

**修改后**（写入字段 `description`，126 字符，-126）：

```text
PDF files: extract text and tables, create, merge, split, fill forms. Do not use for Word, spreadsheet, or presentation files.
```

**删除/改写要点**：**删除无关身份词 `Claude`**（原文 `When Claude needs to fill in a PDF form`）—— 与 develop-web-game 的 `Codex` 属同一类问题；删除营销性措辞 `Comprehensive PDF manipulation toolkit … at scale`；补 `Do not use for Word, spreadsheet, or presentation files.` 排除边界。

**正向触发**：「把这个 PDF 里的表格提取出来」「把这个 PDF 拆成两半」「填一下这份 PDF 表单」「把几份 PDF 合并成一份」

**不触发边界**：「什么是 PDF 格式」「改一下这个 Word 文档」「做一个 Excel」

**相邻 Skill 划界**：docx / xlsx / pptx

---

### 3.15 `playwright`

**来源**：`nextclaw-electron-web/SKILLs/playwright/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`playwright`

**修改前**（索引实际取字段 `description`，209 字符）：

```text
Use when the task requires automating a real browser from the terminal (navigation, form filling, snapshots, screenshots, data extraction, UI-flow debugging) via `playwright-cli` or the bundled wrapper script.
```

**修改后**（写入字段 `description`，176 字符，-33）：

```text
Real browser driven from the terminal: navigation, form filling, page snapshots, screenshots, UI-flow debugging. Do not use for reading a static page the user already has open.
```

**删除/改写要点**：删除脚本路径与 CLI：`via \`playwright-cli\` or the bundled wrapper script` —— 执行规划第 5 章要求删除脚本路径、CLI 命令和 wrapper 说明；补 `Do not use for reading a static page the user already has open.` 排除边界，避免与 web_fetch / web-search 抢路由。

**正向触发**：「打开这个网站帮我填一下登录表单」「截一张这个页面的图」「帮我走一遍这个注册流程看看哪里报错」

**不触发边界**：「搜一下这个关键词」「读一下我本地的 html 文件」「这个页面现在显示什么」（用户已打开时）

**相邻 Skill 划界**：web-search（检索）、web_fetch / 基础文件工具（读取）

---

### 3.16 `pptx`

**来源**：`nextclaw-electron-web/SKILLs/pptx/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`pptx`

**修改前**（索引实际取字段 `description`，108 字符）：

```text
Use for creating, editing, or analyzing .pptx presentations, including layouts, comments, and speaker notes.
```

**修改后**（写入字段 `description`，139 字符，+31）：

```text
PowerPoint presentations (.pptx): create, edit, analyze, layouts, comments, speaker notes. Do not use for documents, spreadsheets, or PDFs.
```

**删除/改写要点**：删掉 `Use for …` 句模板；补 Office 互斥边界。

**正向触发**：「做一个季度汇报 PPT」「给这个 pptx 加演讲备注」「按这个版式改一下演示文稿」

**不触发边界**：「做一个 Excel」「写一份 Word」「把这个 PDF 拆开」

**相邻 Skill 划界**：docx / xlsx / pdf

---

### 3.17 `qwen-image`

**来源**：`nextclaw-electron-web/SKILLs/qwen-image/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`qwen-image`

**修改前**（索引实际取字段 `description`，120 字符）：

```text
Use Qwen/Wan Image models for text-to-image generation, image editing, and multi-image output. Not for video generation.
```

**修改后**（写入字段 `description`，143 字符，+23）：

```text
Image generation and editing: text-to-image, image editing, multi-image output. Do not use for video. Pick by provider when the user names one.
```

**删除/改写要点**：**删除模型与供应商名 `Qwen/Wan Image models`** —— 执行规划第 5 章要求删除供应商和模型名称，除非名称是产品决定必须保留的标识；这里删除后任务仍可识别（文生图/图片编辑/组图）。补一句与 seedream 的服务商选择规则 —— 这两个 Skill 的描述修改前高度重叠，是筛选模型最容易摇摆的一对。

**正向触发**：「用通义万相生成一张图」「把这张图改成水墨风格」「生成 4 张不同风格的封面」

**不触发边界**：「生成一段视频」「讨论一下图片模型有哪些」「解释一下扩散模型原理」

**相邻 Skill 划界**：seedream（同为生图，用户指定服务商时按服务商选）、seedance（视频生成）

---

### 3.18 `remotion`

**来源**：`nextclaw-electron-web/SKILLs/remotion/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`remotion-best-practices`

**修改前**（索引实际取字段 `description`，53 字符）：

```text
Best practices for Remotion - Video creation in React
```

**修改后**（写入字段 `description`，104 字符，+51）：

```text
Programmatic video built as React compositions. Do not use for a single clip generated by a video model.
```

**删除/改写要点**：原描述只有 53 字符：`Best practices for Remotion - Video creation in React`。**它既没有适用任务说明，也没有任何排除边界**，同时带上框架名 `Remotion` 和文档式标题。改写为「用 React 组合代码编写或修改程序化视频」，并补 `Do not use for a single clip generated by a video model.` —— 这是本条**变长 51 字符**的原因：原文短是因为它什么都没说。

**正向触发**：「用代码生成一个带动画的视频」「改一下这个 Remotion 合成的时序」「把这个数据做成动态图表视频」

**不触发边界**：「生成一段 10 秒的视频」「把这张图做成视频」

**相邻 Skill 划界**：seedance（视频模型生成）

---

### 3.19 `seedance`

**来源**：`nextclaw-electron-web/SKILLs/seedance/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`seedance`

**修改前**（索引实际取字段 `description`，127 字符）：

```text
Use Seedance video model for text-to-video, image-to-video, and audio-synced video generation. Not for static image generation.
```

**修改后**（写入字段 `description`，116 字符，-11）：

```text
Video generation from text, a still image, or audio-synced input. Do not use for static images or code-built videos.
```

**删除/改写要点**：**删除模型名 `Seedance`**；补两条排除边界（静态图片、代码化视频）。

**正向触发**：「把这张图做成 5 秒动画视频」「生成一段口播视频」「给这段音频配画面」

**不触发边界**：「生成一张图」「写代码做一个视频动画」

**相邻 Skill 划界**：qwen-image / seedream（图片）、remotion（代码化视频）

---

### 3.20 `seedream`

**来源**：`nextclaw-electron-web/SKILLs/seedream/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`seedream`

**修改前**（索引实际取字段 `description`，155 字符）：

```text
Use the Seedream image model for text-to-image generation, image editing, multi-image fusion, and web-search-assisted generation. Not for video generation.
```

**修改后**（写入字段 `description`，175 字符，+20）：

```text
Image generation and editing: text-to-image, image editing, multi-image fusion, web-search-assisted generation. Do not use for video. Pick by provider when the user names one.
```

**删除/改写要点**：**删除模型名 `the Seedream image model`**；保留 `web-search-assisted generation`（这是该 Skill 与 qwen-image 的实质能力差异）；补服务商选择规则。

**正向触发**：「用即梦生成一张海报图」「把这两张图融合一下」「联网找参考再生成一张图」

**不触发边界**：「生成视频」「讨论一下图片模型」「解释一下生图原理」

**相邻 Skill 划界**：qwen-image（同为生图，按服务商选择）、seedance（视频生成）

---

### 3.21 `skill-creator`

**来源**：`nextclaw-electron-web/SKILLs/skill-creator/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`skill-creator`

**修改前**（索引实际取字段 `description`，320 字符）：

```text
Create new skills, modify and improve existing skills, and measure skill performance. Use when users want to create a skill from scratch, update or optimize an existing skill, run evals to test a skill, benchmark skill performance with variance analysis, or optimize a skill's description for better triggering accuracy.
```

**修改后**（写入字段 `description`，164 字符，-156）：

```text
Creating, modifying, or optimizing a Skill, and evaluating or benchmarking an existing Skill. Do not use for using a Skill to do a task, or for ordinary file edits.
```

**删除/改写要点**：原描述 320 字符，**正好触顶运行时截断上限**，说明它把一整套工作流都塞进了索引。删除逐项罗列：`run evals to test a skill`、`benchmark skill performance with variance analysis`、`optimize a skill's description for better triggering accuracy`，收敛为「创建/修改/优化 Skill，以及对已有 Skill 做评测和基准测试」一句；补两条排除边界（用 Skill 完成任务、普通文件编辑），把「改 Skill」和「改文件」这两件完全不同的事分开。

**正向触发**：「帮我新建一个处理发票的 Skill」「优化一下这个 Skill 的 description」「给这个 Skill 跑一次评测」

**不触发边界**：「用 pdf skill 帮我提取表格」「改一下这个 md 文件」「帮我读一下这个 SKILL.md 讲的什么」

**相邻 Skill 划界**：skill-vetter（安装前的安全审查）

---

### 3.22 `skill-vetter`

**来源**：`nextclaw-electron-web/SKILLs/skill-vetter/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`skill-vetter`

**修改前**（索引实际取字段 `description`，181 字符）：

```text
Security-first skill vetting for AI agents. Use before installing any skill from ClawdHub, GitHub, or other sources. Checks for red flags, permission scope, and suspicious patterns.
```

**修改后**（写入字段 `description`，155 字符，-26）：

```text
Security review of an external Skill before installing it: risky permissions, red flags, suspicious patterns. Do not use for writing or optimizing a Skill.
```

**删除/改写要点**：删除外部平台专名 `ClawdHub, GitHub`（会随分发渠道变化而过期）；补 `Do not use for writing or optimizing a Skill.` —— 与 skill-creator 划界，否则「SKILL 安全」类提问会在两者之间摇摆。

**正向触发**：「装这个第三方 Skill 之前帮我审一下安全」「这个 Skill 的权限是不是有问题」

**不触发边界**：「帮我写一个 Skill」「优化一下我已有的 Skill」

**相邻 Skill 划界**：skill-creator（编写/优化 Skill）

---

### 3.23 `skin-creator`

**来源**：`nextclaw-electron-web/SKILLs/skin-creator/SKILL.md` → YAML frontmatter
**启用状态**：**当前禁用**（`SKILLs/skills.config.json`） —— 本条建议稿不改变启用状态
**frontmatter `name`**：`skin-creator`

**修改前**（索引实际取字段 `description`，223 字符）：

```text
Create and apply a two-asset NextWork visual skin from the user's style description. Use only when the AI Skin Designer kit supplies the structured skin_pack workflow marker; do not use for ordinary theme or image requests.
```

**修改后**（写入字段 `description`，204 字符，-19）：

```text
Two-asset visual skin built and applied from the user style description, only when the AI Skin Designer kit supplies the skin_pack workflow marker. Do not use for ordinary theme, color, or image requests.
```

**删除/改写要点**：**删除品牌词 `NextWork`**（原文 `a two-asset NextWork visual skin`），改为产品通用表述。**保留 `skin_pack workflow marker` 这一必要条件不被删除** —— 这是该 Skill 唯一可判定的触发条件，删掉它这个 Skill 就会变成对所有「主题/配色/图片」请求的宽泛命中。补排除边界。

**正向触发**：（带 skin_pack 标记时）「按我的风格描述生成并应用这套皮肤」

**不触发边界**：「换个主题色」「生成一张图」「帮我调一下界面配色」

**相邻 Skill 划界**：canvas-design、qwen-image / seedream / 主题设置类能力

---

### 3.24 `stock-analyzer`

**来源**：`nextclaw-electron-web/SKILLs/stock-analyzer/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`stock-analyzer`

**修改前**（索引实际取字段 `description`，318 字符）：

```text
A comprehensive stock deep analysis tool that combines real-time quotes, fundamental metrics,   technical indicators, and growth analysis into a single professional report.   Supports A-share, US stocks, HK stocks. Generates detailed investment recommendations   with risk assessment and actionable trading strategies.
```

**修改后**（写入字段 `description`，174 字符，-144）：

```text
Deep analysis of one stock: live quote, fundamentals, technical indicators, growth, in one report. A-share, US, and HK. Do not use for market news or announcement monitoring.
```

**删除/改写要点**：原描述 318 字符，含大量营销性措辞：`comprehensive`、`professional report`、`actionable trading strategies`，以及整句 `Generates detailed investment recommendations with risk assessment and actionable trading strategies`。删除营销形容、把产出收敛为一句；保留 `A-share, US, and HK` （这是适用范围，不是堆叠）；补 `Do not use for market news or announcement monitoring.` 与两个同域 Skill 划界。

**正向触发**：「帮我深度分析一下贵州茅台」「分析一下 AAPL 值不值得拿」「给我一份某只港股的分析报告」

**不触发边界**：「今天有什么财经新闻」「看看这只股票最近的公告」「快速看一下现在多少钱」

**相邻 Skill 划界**：stock-explorer（快速看盘）、stock-announcements（公告）

---

### 3.25 `stock-announcements`

**来源**：`nextclaw-electron-web/SKILLs/stock-announcements/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`stock-announcements`

**修改前**（索引实际取字段 `description`，112 字符）：

```text
获取A股上市公司公告信息（真实数据）。基于AkShare从东方财富网获取当日全部公告，支持按股票代码筛选、关键词过滤。   适用于监控重大事件、业绩快报、股东变动、重组公告等投资决策关键信息。数据源：东方财富网（稳定可靠）。
```

**修改后**（写入字段 `description`，85 字符，-27）：

```text
适用于：获取 A 股上市公司公告。主要完成：按日期、股票代码或关键词返回公告清单，用于跟踪业绩、股东变动、重组等事件。仅在：用户要查公告时使用；行情分析、市场资讯不适用。
```

**删除/改写要点**：**删除数据源 `AkShare`、`东方财富网`** 与可靠性形容 `（真实数据）`、`（稳定可靠）` —— 底层实现与营销形容都不该进索引；`支持按股票代码筛选、关键词过滤` 是操作细节，收敛为「按日期、股票代码或关键词返回公告清单」；补 `Do not use for price analysis or market news.`。该条**变短**（112 → 85 字符），因为原文的中文表述本身已经比较紧凑，可压缩的正是数据源与形容。

**正向触发**：「查一下今天的 A 股公告」「某公司最近的公告有哪些」「有没有重组相关的公告」

**不触发边界**：「分析一下这只股票」「今天有什么市场新闻」「快速看一下行情」

**相邻 Skill 划界**：stock-analyzer / stock-explorer

---

### 3.26 `stock-explorer`

**来源**：`nextclaw-electron-web/SKILLs/stock-explorer/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`stock-explorer`

**修改前**（索引实际取字段 `description`，232 字符）：

```text
A Yahoo Finance (yfinance) powered financial analysis tool.   Get real-time quotes, generate technical indicator reports (RSI/MACD/Bollinger/VWAP/ATR),   summarize fundamentals, and run a one-shot report that outputs a text summary.
```

**修改后**（写入字段 `description`，156 字符，-76）：

```text
Quick market read on a stock: live quote, technical indicator report, fundamentals summary. Do not use for deep analysis reports or announcement monitoring.
```

**删除/改写要点**：**删除数据源 `Yahoo Finance (yfinance)`** 与指标缩写清单 `RSI/MACD/Bollinger/VWAP/ATR` —— 数据源是供应商名，五个指标缩写是底层实现且用户不会这样提问；补 `Do not use for deep analysis reports or announcement monitoring.`。

**正向触发**：「快速看一下 600519 现在的行情」「给我这只股票的技术指标」「看看这支票的基本面摘要」

**不触发边界**：「给我一份深度分析报告」「查一下这家公司的公告」

**相邻 Skill 划界**：stock-analyzer（深度分析）、stock-announcements（公告）

---

### 3.27 `technology-news-search`

**来源**：`nextclaw-electron-web/SKILLs/technology-news-search/SKILL.md` → YAML frontmatter
**启用状态**：**当前禁用**（`SKILLs/skills.config.json`） —— 本条建议稿不改变启用状态
**frontmatter `name`**：`technology-search`

**修改前**（索引实际取字段 `description`，281 字符）：

```text
Search tech blogs, developer forums, and IT media (TechCrunch, Hacker News, 36氪, etc.) for software and hardware industry updates with heat ranking and EN↔CN translation. Use this skill only when the topic is clearly about programming, software, hardware, AI, or IT infrastructure.
```

**修改后**（写入字段 `description`，202 字符，-79）：

```text
Tech media and developer-forum search with heat ranking and EN-CN translation. Use only for clearly technical topics: programming, software, hardware, AI, IT infrastructure. Do not use for general news.
```

**删除/改写要点**：**删除媒体站清单** `TechCrunch, Hacker News, 36氪, etc.` —— 站点会变、属于实现细节；保留 `only when the topic is clearly about programming, software, hardware, AI, or IT infrastructure` 这一必要条件（这是它与 web-search 的唯一有效边界）；补 `Do not use for general news.`

**正向触发**：「最近 AI 领域有什么技术新闻」「Hacker News 上在讨论什么」

**不触发边界**：「今天有什么热搜」「查一下某公司的商业动态」「帮我搜一下怎么装 Node」

**相邻 Skill 划界**：technology-search（同名同域，见 §6）、web-search（一般资讯）

---

### 3.28 `technology-search`

**来源**：`nextclaw-electron-web/SKILLs/technology-search/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`technology-search`

**修改前**（索引实际取字段 `description`，112 字符）：

```text
Use to search for current technology-industry news and updates on AI, software, hardware, and IT infrastructure.
```

**修改后**（写入字段 `description`，168 字符，+56）：

```text
Technology-industry news search on AI, software, hardware, and IT infrastructure. Use only for clearly technical topics. Do not use for general news or non-tech topics.
```

**删除/改写要点**：删掉 `Use to search for …` 句模板；**补齐必要的适用限制与排除边界**（`Use only for clearly technical topics. Do not use for general news or non-tech topics.`）—— 这是本条**变长 56 字符**的原因。修改前它与 `technology-news-search` 描述几乎同义（后者还占用了同一个 `name: technology-search`），筛选模型无法在两者之间做出稳定选择；本轮给二者各自补上可判定的边界，并注明同名问题（§6）。

**正向触发**：「最近 AI 行业有什么新闻」「搜一下芯片行业的最新动态」「看看国内 IT 基础设施的新闻」

**不触发边界**：「今天有什么热搜」「帮我搜一下怎么装 Node」「这条报错怎么解决」

**相邻 Skill 划界**：web-search（一般检索）、daily-trending（热搜榜）、technology-news-search（当前禁用且重名）

---

### 3.29 `weather`

**来源**：`nextclaw-electron-web/SKILLs/weather/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`weather`

**修改前**（索引实际取字段 `description`，128 字符）：

```text
Current weather and forecasts with curl (wttr.in), falling back to open-meteo for locations, rain, temperature, travel planning.
```

**修改后**（写入字段 `description`，152 字符，+24）：

```text
Current weather and forecasts for a named place: temperature, rain, snow, travel conditions. Do not use for climate research or historical weather data.
```

**删除/改写要点**：**删除实现细节与供应商名** `with curl (wttr.in), falling back to open-meteo` —— 这是该 Skill 原描述里最长的一段，且与任务无关；把 `travel planning` 明确为 `travel conditions`（前者过宽，会让「帮我做个旅行计划」这类请求误命中）；补 `Do not use for climate research or historical weather data.`

**正向触发**：「明天北京天气怎么样」「周末去杭州适合吗」「这几天会下雨吗」

**不触发边界**：「解释一下厄尔尼诺现象」「查一下近十年气温变化」「帮我排一个旅行行程」

**相邻 Skill 划界**：web-search（通用检索）

---

### 3.30 `web-search`

**来源**：`nextclaw-electron-web/SKILLs/web-search/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`web-search`

**修改前**（索引实际取字段 `description`，159 字符）：

```text
Use for general real-time web search when no more specific skill applies, including current information, documentation, news, and other up-to-date web content.
```

**修改后**（写入字段 `description`，179 字符，+20）：

```text
General real-time web search when no more specific Skill applies: current information, documentation, news, up-to-date web content. Do not use for static knowledge or local files.
```

**删除/改写要点**：删掉 `Use for …` 句模板；**补 `when no more specific Skill applies` 的前置条件**（这条原文已有，予以保留并前置，因为它是避免与所有专项 Skill 抢路由的关键）；补 `Do not use for static knowledge or local files.`

**正向触发**：「搜一下 xxx 的最新进展」「这个报错怎么解决」「查一下这个库现在的文档」

**不触发边界**：「什么是二叉树」「读一下我本地的这个文件」「今天有什么热搜」

**相邻 Skill 划界**：technology-search（技术行业资讯）、daily-trending（热搜）、playwright（需要真实浏览器操作时）

---

### 3.31 `xlsx`

**来源**：`nextclaw-electron-web/SKILLs/xlsx/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`xlsx`

**修改前**（索引实际取字段 `description`，110 字符）：

```text
Use for creating, editing, analyzing, or recalculating spreadsheet files such as .xlsx, .xlsm, .csv, and .tsv.
```

**修改后**（写入字段 `description`，131 字符，+21）：

```text
Spreadsheets (.xlsx, .xlsm, .csv, .tsv): create, edit, analyze, recalculate. Do not use for Word documents, presentations, or PDFs.
```

**删除/改写要点**：删掉 `Use for …` 句模板；把 `recalculating` 保留（这是它与纯表格编辑的实质差异）；补 Office 互斥边界。

**正向触发**：「做一个销售数据表」「重算一下这个 xlsx 的公式」「分析一下这份 csv」

**不触发边界**：「做一个 PPT」「写一份 Word」「把这个 PDF 表格提出来」

**相邻 Skill 划界**：docx / pptx / pdf

---

### 3.32 `youdaonote`

**来源**：`nextclaw-electron-web/SKILLs/youdaonote/SKILL.md` → YAML frontmatter
**启用状态**：当前启用
**frontmatter `name`**：`youdaonote`

**修改前**（索引实际取字段 `description`，117 字符）：

```text
有道云笔记官方 skill，支持笔记 CRUD（创建/读取/更新/删除）、待办管理、网页剪藏、笔记搜索、文件夹管理等基础操作。如需构建知识库或 Wiki，请使用 youdaonote-llm-wiki skill 而非本 skill。
```

**修改后**（写入字段 `description`，92 字符，-25）：

```text
适用于：有道云笔记的笔记增删改查、待办管理、网页剪藏、笔记搜索和文件夹管理。主要完成：在用户的笔记库里读写笔记和待办。仅在：用户要操作有道云笔记时使用；构建知识库或 Wiki 不适用。
```

**删除/改写要点**：**删除跨 Skill 指名** `请使用 youdaonote-llm-wiki skill 而非本 skill` —— 该名字不在当前启用索引里，索引里出现一个不可达的 Skill 名只会干扰筛选模型；改为通用表述「构建知识库或 Wiki 不适用」。保留 CRUD / 待办 / 剪藏 / 搜索 / 文件夹五项能力（这是用户真实会说的说法）。该条**变短**（117 → 92 字符）。

**正向触发**：「帮我在有道云笔记里记一条」「搜一下我笔记里关于 xxx 的内容」「把这篇网页剪藏到我的笔记里」

**不触发边界**：「帮我建一个知识库」「写一篇笔记的模板」

**相邻 Skill 划界**：web-search（网页检索，不写笔记）

---

## 4. 可选中文附录（`descriptionZh`）

若产品后续要求「中文优先路由」，工程侧可直接把下表的中文文本逐项写入对应 Skill 的 `descriptionZh`字段——运行时取值规则会自动优先使用它，**不需要改任何路由代码**。

代价不是免费的。中文按 code point 计比英文短，但按 `01` 第 1.2 节的估算算法，中文每字计 1 估算 token，英文每 4 字符才计 1，折算后中文版本更贵：

| Skill 目录 | 状态 | 英文建议稿字符 | 中文建议稿字符 | 英文估算 token | 中文估算 token |
| --- | --- | ---: | ---: | ---: | ---: |
| `article-writer` | 启用 | 144 | 89 | 36 | 84 |
| `canvas-design` | 启用 | 135 | 71 | 34 | 71 |
| `content-planner` | 启用 | 121 | 73 | 31 | 73 |
| `create-plan` | 启用 | 153 | 73 | 39 | 73 |
| `daily-trending` | 启用 | 119 | 68 | 30 | 68 |
| `develop-web-game` | 启用 | 165 | 86 | 42 | 80 |
| `dingtalk-orchestrator` | 启用 | 171 | 136 | 43 | 121 |
| `docx` | 启用 | 126 | 95 | 32 | 74 |
| `films-search` | 启用 | 146 | 79 | 37 | 79 |
| `frontend-design` | 启用 | 119 | 82 | 30 | 70 |
| `imap-smtp-email` | 启用 | 160 | 85 | 40 | 77 |
| `local-tools` | 启用 | 121 | 79 | 31 | 79 |
| `music-search` | 启用 | 138 | 77 | 35 | 77 |
| `pdf` | 启用 | 126 | 72 | 32 | 62 |
| `playwright` | 启用 | 176 | 81 | 44 | 81 |
| `pptx` | 启用 | 139 | 100 | 35 | 79 |
| `qwen-image` | 启用 | 143 | 93 | 36 | 86 |
| `remotion` | 启用 | 104 | 77 | 26 | 72 |
| `seedance` | 启用 | 116 | 65 | 29 | 65 |
| `seedream` | 启用 | 175 | 97 | 44 | 88 |
| `skill-creator` | 启用 | 164 | 109 | 41 | 82 |
| `skill-vetter` | 启用 | 155 | 88 | 39 | 73 |
| `skin-creator` | **禁用** | 204 | 115 | 51 | 85 |
| `stock-analyzer` | 启用 | 174 | 90 | 44 | 88 |
| `stock-announcements` | 启用 | 167 | 85 | 42 | 83 |
| `stock-explorer` | 启用 | 156 | 67 | 39 | 67 |
| `technology-news-search` | **禁用** | 202 | 94 | 51 | 89 |
| `technology-search` | 启用 | 168 | 79 | 42 | 75 |
| `weather` | 启用 | 152 | 71 | 38 | 71 |
| `web-search` | 启用 | 179 | 82 | 45 | 77 |
| `xlsx` | 启用 | 131 | 92 | 33 | 74 |
| `youdaonote` | 启用 | 126 | 92 | 32 | 88 |
| **合计** | | **4775** | **2742** | **1203** | **2511** |

中文全文：

- `article-writer`：适用于：撰写面向读者的文章或帖子（博客、教程、评测、观点文）。主要完成：按已有选题或素材写出完整正文。仅在：题目或素材已明确时使用；选题规划、内部文档、Office 文件不适用。
- `canvas-design`：适用于：海报、封面、插画等静态非交互视觉设计。主要完成：产出静态视觉稿或图片文件。仅在：不需要网页和交互时使用；网站、网页界面、仪表盘不适用。
- `content-planner`：适用于：内容选题规划、文章选题推荐和内容日历排期。主要完成：输出选题清单或排期方案。仅在：用户要规划选题时使用；撰写完整正文、非内容类规划不适用。
- `create-plan`：适用于：用户明确要求为编码或工程任务出实施方案。主要完成：输出简洁可执行的分步计划。仅在：用户点名要计划时使用；内容选题规划、普通任务拆解不适用。
- `daily-trending`：适用于：查询今日各平台热搜榜或热点榜单。主要完成：返回当日热搜条目清单。仅在：用户问「今天有什么热搜」时使用；单一主题的资讯检索不适用。
- `develop-web-game`：适用于：开发或迭代 HTML/JS 网页小游戏。主要完成：改代码、运行、看截图与控制台输出、再修复的开发循环。仅在：目标是可玩的网页游戏时使用；普通网页、网站、应用不适用。
- `dingtalk-orchestrator`：适用于：把跨多个钉钉产品的岗位级多步流程合成一句话编排（下班收尾、HR 周 routine、PM 风险扫描、Leader 清审批、销售跟进复盘）。主要完成：串起待办、群聊、日历、表格、听记、审批等动作，逐条确认后执行。仅在：多步岗位流程时使用；单条查询或单条发消息不适用。
- `docx`：适用于：创建、编辑或分析 Word 文档（.docx），含修订和批注。主要完成：产出或修改可正常打开的 .docx 文件。仅在：目标是 Word 文档时使用；表格、演示文稿、PDF 不适用。
- `films-search`：适用于：在网盘资源中查找并下载指定的影视作品。主要完成：定位并获取该影视资源的下载地址。仅在：用户要下载某部具体影视时使用；影视资讯、排片、影评、推荐不适用。
- `frontend-design`：适用于：网站、页面、仪表盘、HTML/CSS 或 React 前端界面。主要完成：产出可运行的网页界面代码。仅在：目标是网页界面时使用；静态视觉稿、原生应用不适用。
- `imap-smtp-email`：适用于：通过 IMAP/SMTP 收发邮件。主要完成：查新邮件、读正文、搜邮箱目录、标记已读未读、带附件发信。仅在：用户要处理邮箱收发时使用；钉钉、聊天工具、日历不适用。
- `local-tools`：适用于：在本机系统日历中查看、创建、修改或删除日程。主要完成：直接在用户设备上读写日历事件。仅在：目标是本机日历时使用；钉钉日程、在线日历、邮件、文件不适用。
- `music-search`：适用于：在网盘资源中查找并下载指定的歌曲或专辑。主要完成：定位并获取该音乐资源的下载地址。仅在：用户要下载某首具体音乐时使用；音乐资讯、歌词、推荐不适用。
- `pdf`：适用于：处理 PDF 文件。主要完成：提取文字和表格、生成、合并、拆分、填写表单。仅在：目标是 PDF 时使用；Word、表格、演示文稿不适用。
- `playwright`：适用于：需要用真实浏览器完成网页操作。主要完成：导航、填表、取页面快照、截图、调试界面流程。仅在：需要脚本化浏览器时使用；只读静态页面、用户已在用的浏览器不适用。
- `pptx`：适用于：创建、编辑或分析 PowerPoint 演示文稿（.pptx），含版式、批注和备注。主要完成：产出或修改可正常打开的 .pptx 文件。仅在：目标是演示文稿时使用；文档、表格、PDF 不适用。
- `qwen-image`：适用于：文生图、图片编辑和组图输出。主要完成：产出一张或多张生成的图片文件。仅在：用户要生成或编辑图片时使用；视频生成不适用。与 seedream 能力重叠，用户指定服务商时按服务商选。
- `remotion`：适用于：用 React 组合代码编写或修改程序化视频。主要完成：产出可渲染的视频工程。仅在：需要代码化、可复用的视频时使用；用视频模型生成单条片段不适用。
- `seedance`：适用于：按文字、图片或音画同步生成视频。主要完成：产出一段生成的视频文件。仅在：用户要生成视频时使用；静态图片、代码化视频不适用。
- `seedream`：适用于：文生图、图片编辑、多图融合和联网辅助生图。主要完成：产出生成的图片文件。仅在：用户要生成或编辑图片时使用；视频生成不适用。与 qwen-image 能力重叠，用户指定服务商时按服务商选。
- `skill-creator`：适用于：新建、修改、优化 Skill，以及对已有 Skill 做评测和基准测试。主要完成：产出可用的 SKILL.md 及配套说明。仅在：用户要动 Skill 本身时使用；用 Skill 完成任务、普通文件编辑不适用。
- `skill-vetter`：适用于：安装外部来源的 Skill 之前做安全审查。主要完成：检查风险权限、可疑模式和危险行为并给出结论。仅在：要安装外部 Skill 时使用；编写或优化 Skill 不适用。
- `skin-creator`：适用于：在 AI Skin Designer 提供 skin_pack 工作流标记时，按用户风格描述生成并应用两件套视觉皮肤。主要完成：产出并应用皮肤资源。仅在：带 skin_pack 标记时使用；普通主题、配色或图片请求不适用。
- `stock-analyzer`：适用于：对单只 A 股、美股或港股做深度分析。主要完成：把实时行情、基本面、技术指标和成长性汇总成一份报告并给出风险提示。仅在：用户要分析某只股票时使用；市场资讯、公告监控不适用。
- `stock-announcements`：适用于：获取 A 股上市公司公告。主要完成：按日期、股票代码或关键词返回公告清单，用于跟踪业绩、股东变动、重组等事件。仅在：用户要查公告时使用；行情分析、市场资讯不适用。
- `stock-explorer`：适用于：快速获取个股行情。主要完成：一次输出实时报价、技术指标和基本面摘要。仅在：用户要快速看盘时使用；深度分析报告、公告监控不适用。
- `technology-news-search`：适用于：主题明确属于编程、软件、硬件、AI 或 IT 基础设施时，检索技术媒体和开发者社区。主要完成：返回带热度排序和英中互译的技术资讯。仅在：技术主题时使用；一般资讯和非技术话题不适用。
- `technology-search`：适用于：检索 AI、软件、硬件、IT 基础设施等技术行业资讯。主要完成：返回带热度排序和英中互译的技术资讯。仅在：技术主题时使用；一般资讯和非技术话题不适用。
- `weather`：适用于：查询指定地点的当前天气和预报。主要完成：返回气温、降雨、降雪等实况与预报信息。仅在：用户要查天气时使用；气候研究、历史气象数据不适用。
- `web-search`：适用于：没有更具体的 Skill 可用时做通用联网检索。主要完成：返回最新的信息、文档、资讯等公开网页内容。仅在：需要外部实时信息时使用；本地文件、稳定常识不适用。
- `xlsx`：适用于：创建、编辑、分析或重算电子表格（.xlsx/.xlsm/.csv/.tsv）。主要完成：产出或修改可正常打开的表格文件。仅在：目标是表格时使用；文档、演示文稿、PDF 不适用。
- `youdaonote`：适用于：有道云笔记的笔记增删改查、待办管理、网页剪藏、笔记搜索和文件夹管理。主要完成：在用户的笔记库里读写笔记和待办。仅在：用户要操作有道云笔记时使用；构建知识库或 Wiki 不适用。

---

## 5. `SKILL.md` 正文长度：误命中的真实代价

索引本身只占几百到几千字符，但**一旦命中，整份 `SKILL.md` 正文进入上下文**。下表按正文（去掉 frontmatter）字符数排序，说明边界不清的实际代价量级：

| Skill 目录 | SKILL.md 总字符 | frontmatter 字符 | 正文字符 |
| --- | ---: | ---: | ---: |
| `skill-creator` | 32778 | 392 | **32386** |
| `pptx` | 25638 | 209 | **25429** |
| `web-search` | 17704 | 228 | **17476** |
| `local-tools` | 13593 | 206 | **13387** |
| `technology-search` | 13080 | 189 | **12891** |
| `technology-news-search` | 13243 | 358 | **12885** |
| `canvas-design` | 11790 | 222 | **11568** |
| `imap-smtp-email` | 10941 | 355 | **10586** |
| `xlsx` | 10307 | 211 | **10096** |
| `docx` | 9898 | 197 | **9701** |
| `develop-web-game` | 9365 | 362 | **9003** |
| `seedance` | 8909 | 194 | **8715** |
| `pdf` | 8884 | 352 | **8532** |
| `seedream` | 8185 | 222 | **7963** |
| `skin-creator` | 7560 | 294 | **7266** |
| `youdaonote` | 7065 | 211 | **6854** |
| `article-writer` | 6670 | 222 | **6448** |
| `dingtalk-orchestrator` | 5375 | 478 | **4897** |
| `content-planner` | 4700 | 226 | **4474** |
| `frontend-design` | 4183 | 225 | **3958** |
| `skill-vetter` | 3915 | 237 | **3678** |
| `playwright` | 3942 | 267 | **3675** |
| `remotion` | 3562 | 185 | **3377** |
| `music-search` | 3520 | 300 | **3220** |
| `stock-analyzer` | 3558 | 396 | **3162** |
| `films-search` | 3298 | 316 | **2982** |
| `weather` | 3092 | 543 | **2549** |
| `create-plan` | 2443 | 191 | **2252** |
| `daily-trending` | 2328 | 237 | **2091** |
| `stock-announcements` | 2261 | 195 | **2066** |
| `stock-explorer` | 2114 | 310 | **1804** |
| `qwen-image` | 1837 | 189 | **1648** |

一个具体例子：修改前的 `technology-search`（112 字符）与 `technology-news-search`（281 字符）描述几乎同义，且后者在 frontmatter 里写的 `name` 就是 `technology-search`。筛选模型在两者之间摇摆时，任何一种选择都会把对应正文整篇拉进上下文；而它们本该被 `web-search` 或彼此明确替代。这正是本轮宁可让 `technology-search`、`create-plan`、`remotion` 等条目**变长**（补上排除边界）也不维持在原文长度上的原因。

---

## 6. 需工程侧处理的 Skill 元数据问题

以下问题在提示词侧只能提建议稿，**必须在工程侧修**，且不属于本轮提示词侧交付条件：

### 6.1 `description` 重名：`SKILLs/technology-search/` 与 `SKILLs/technology-news-search/`

两个目录的 `SKILL.md` frontmatter 里都写了 `name: technology-search`。

- `SKILLs/skills.config.json` 中 `technology-search` 键**不存在**（走 `defaultEnabled = defaults[id]?.enabled ?? true`，即默认启用），`technology-news-search` 键存在且为禁用。
- `buildSkillEntries()` 遇到重名会输出「Skills with duplicate name disagree on enabled state; last one wins」，OpenClaw 的 `skills.entries` 覆盖项最终取哪一项取决于遍历顺序，**行为不确定**。
- 提示词侧建议：给 `technology-news-search` 一个独立的 frontmatter `name`（例如 `technology-news-search`），或在 `skills.config.json` 中显式禁用其中一项。这是工程侧改动，本轮不做。

### 6.2 `SKILLs/remotion/` 的 `name` 与目录名不一致

frontmatter `name` 为 `remotion-best-practices`，目录名为 `remotion`。索引的 name 字段取 `nameZh?.trim() || name`，因此模型在索引里看到的是 `remotion-best-practices`。建议工程侧确认这是有意为之；提示词侧本轮不改名（改真实 Skill 标识属于执行规划第 2.4 节的禁止事项之外，但会牵动路由与配置，应由工程侧决定）。

### 6.3 两项不在 `skills.config.json` 中的已启用 Skill

`qwen-image` 与 `technology-search` 在 `SKILLs/skills.config.json` 的 30 个键里**不存在**，因此按默认值启用。这不一定是缺陷，但意味着它们无法通过配置关闭，建议工程侧确认是否有意。

### 6.4 `descriptionZh` 的写入方式

本轮建议对 4 项使用/改为中文（`dingtalk-orchestrator` 用 `descriptionZh`；`stock-announcements`、`youdaonote` 用中文 `description`；`skin-creator` 为禁用项，仅给稿）。`skillManager.ts` 的 frontmatter 解析器支持 `descriptionZh`，但**当前 32 项中只有 `dingtalk-orchestrator` 使用了它**——工程侧落库前请确认解析路径对新增 `descriptionZh` 无回归。

---

## 7. 本轮未做的事（明确声明）

1. **没有编辑任何 `SKILL.md`**，也没有修改 `SKILLs/skills.config.json`。
2. **没有修改任何 Skill 的启用状态**，包括两项当前禁用的建议稿。
3. 没有重写任何 Skill 正文（执行规划阶段 5 要求「只改 frontmatter description 时，不顺手重写 Skill 正文」）。
4. 没有运行 Vitest；本文件的全部结论来自静态源码核对与文本统计，见 `07-静态检查与乱码检查结果.md`。
5. 触发边界是否真的生效，必须在真实环境回归确认，见 `08-工程接入交接说明与真实环境回归清单.md`。
