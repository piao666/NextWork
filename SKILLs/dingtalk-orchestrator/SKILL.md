---
name: dingtalk-orchestrator
description: |
  通过钉钉 mcp-gw 网关把跨多个钉钉产品的日常动作串成一句话编排链。当用户想"下班前收尾"、"周一 HR routine"、"PM 周五风险扫描"、"Leader 清审批排节奏"、"销售周末客户跟进+复盘"等岗位级多步流程时启用。底层工具是 dingtalk_call / dingtalk_list_servers（NextWork 自带的 stdio MCP 翻译桥，直接调钉钉 mcp-gw，不依赖本机 dws CLI），覆盖待办、群聊、日历、AI表格、文档、钉盘、听记、通讯录、审批、考勤、日志、DING 等产品。
official: true
version: 1.2.0
nameZh: 钉钉岗位编排
descriptionZh: |
  通过钉钉 mcp-gw 网关把跨多个钉钉产品的日常动作串成一句话编排链，覆盖下班收尾、HR 周一 routine、PM 周五风险扫描、Leader 清审批排节奏、销售周末跟进复盘五条岗位链路。
---

# 钉钉岗位编排技能

## 何时启用

用户用一句话描述一个**跨多个钉钉产品**的岗位级流程，且希望 Agent 自动衔接各步、人只在关键节点确认。典型触发短语：

- "下班前帮我收尾今天的事"（→ 链 1）
- "我是 HR，周一早上 routine"（→ 链 2）
- "我是 PM，周五出周报 + 扫风险"（→ 链 3）
- "清一下待我审批，再排团队节奏"（→ 链 4）
- "周末前清客户跟进 + 出业务复盘"（→ 链 5）

若用户只提单产品单动作（如"建一个待办"），不要启用本技能，直接调 `dingtalk_call` 即可。

## 前置条件

1. NextWork 内已在 MCP 市场点过"连接钉钉"并完成扫码授权（NextWork 用自己的 token 直接调钉钉 mcp-gw，**客户机无需安装 dws、无需本机 `dws auth login`**）。
2. 本技能工具来自 NextWork 内置的 `dingtalk-mcp-gateway` stdio MCP server；它会自动注入，无需用户配置。
3. 若工具调用报鉴权错（token 失效），提示用户回 NextWork「MCP 市场」重新扫码连接钉钉。

## 工具

| 工具 | 用途 |
|------|------|
| `dingtalk_list_servers` | **每次编排先调它**。枚举钉钉 mcp-gw 全部产品 server 及各自暴露的 MCP 工具（工具名 + 描述 + `inputSchema`）。返回 `[{server, tools:[{name, description, inputSchema}]}]`。结果在本进程内缓存，只调一次。 |
| `dingtalk_call` | 调一个钉钉 MCP 工具。入参 `server`（mcp-gw server id，从 `dingtalk_list_servers` 拿）+ `tool`（snake_case 工具名）+ `args`（参数对象）。 |

**关键工作流**：工具名和参数都不能凭猜——`dingtalk_list_servers` 先拿到实时目录，按产品/描述找到对应工具名，**同时读该工具返回的 `inputSchema`**，严格按 schema 里的参数名、类型、required 构造 `args`，再 `dingtalk_call`。禁止穷举参数排列重试：一次 `dingtalk_call` 失败说明 args 不符合 schema，应回去核对 `inputSchema` 修正后最多重试一次，而非换字段名/换收件人字段反复试。下文五条链给出的是**产品 + 意图**，具体 tool 名以 `dingtalk_list_servers` 实时目录为准。已知工具名（待办产品）：`get_user_todos_in_current_org`（列待办）、`create_personal_todo`（建个人待办）。其余产品的工具名从目录里按描述匹配。

## 安全契约（必须遵守）

1. **写操作先亮明**：任何 create/update/send/delete/agree/reject 类工具，调用前先把「将在哪个 server、调哪个 tool、传什么 args」完整列给用户看。mcp-gw 没有 dry-run，改用"先报方案后人确认"。
2. **人确认后再执行**：用户说"可以/执行/同意"后，才真正 `dingtalk_call` 执行。
3. **敏感项必须等人确认**：审批同意/驳回、发 offer、发群消息、建群拉人、改项目状态等涉及对外可见或不可逆的动作，**每条**单独等用户确认，不批量自动通过。
4. **金额/人事/合同/付款阈值**：审批中金额 >5000 或涉人事/合同/付款的，标注"⚠️ 需你确认"，不自动通过。
5. **只读操作可直接执行**：list/get/search/summary/busy 等只读工具无需预确认，直接调。

## 通用执行模式

对每条编排链：

0. **先调 `dingtalk_list_servers`** 拿到产品→server id + 工具目录，缓存住。
1. 调只读工具收集上下文（听记/待办/日历/表格/群聊）。
2. 整理出"将要做的事"清单，写操作逐条把 server+tool+args 摆给用户。
3. 用户确认后串行执行（前一步的输出 id 喂给下一步，如听记 id→建待办、user_id→建群/排会）。
4. 每步执行后简报结果，全部完成后给总结。

---

## 链 1 · 通用员工下班收尾链

触发：「读一下今天的 X 听记，把我答应的事建待办；把方案文档归档到项目钉盘并发项目群；约个复盘会；更新项目状态表；根据今天工作生成日报提交；拉产品和研发核心建个 X 执行群，把结论文档发进去。执行前先给我看方案。」

步骤（每步 tool 名以目录为准，从对应产品的 server 调）：
1. minutes server 的「列出听记」工具 → 定位当天目标听记 → minutes 的「取听记详情/提取待办」工具
2. 对每条待办 → todo server 调 `create_personal_todo`（args: title/dueTime 等）
3. drive server 的「建文件夹/上传文件」工具归档方案文档
4. chat server 的「机器人发群消息」工具（发文件/文本到项目群）
5. calendar server 的「查空闲」工具找空档 → 「建日程」工具排复盘会（attendees/title/time）
6. aitable server 的「更新记录」工具把项目状态字段改已跟进
7. calendar「列日程」+ todo `get_user_todos_in_current_org`（按已完成/今天筛）汇总 → report server 的「建日报」工具提交
8. contact server 的「搜索用户」工具找产品/研发核心 → chat「建群 + 加成员」 → chat「发群消息」发结论文档

## 链 2 · HR 周一晨间 routine 链

触发：「① 上周考勤异常汇总发 HR 群，给每个当事人建补卡待办；② 新人 X 今天入职，建入职群拉导师和 HR、发 welcome 文档、排明天入职培训、把办工牌/领设备列成待办；③ 给候选人 Y 安排面试，找两个面试官排下周时间，通过就建发 offer 待办。每步执行前先给我看你要做什么。」

步骤：
1. attendance server 的「考勤汇总/记录」工具筛异常 → chat「机器人发群消息」发 HR 群 → 对每人 todo `create_personal_todo`（补卡-姓名）
2. contact「搜索用户」找新人/导师/HR → chat「建群+加成员」建入职群 → doc「上传文档」发 welcome → calendar「建日程」排入职培训 → 对工牌/设备/手册各 todo `create_personal_todo`
3. contact「搜索用户」找面试官 → calendar「查空闲」→ calendar「建日程」排面试 →（面试后）aitable「建记录」写面试评价 → 若通过 todo `create_personal_todo`（发 offer-候选人，敏感项必等确认）

## 链 3 · PM 周五收尾 + 风险扫描链

触发：「总结本周日历、会议、待办、项目群讨论生成周报并提交，把完成和逾期同步到项目状态表发项目群；顺带扫项目表里所有逾期/阻塞记录，发预警到项目群、给每条建风险待办、约明天复盘会。动手前先给我看方案。」

步骤：
1. calendar「列日程」+ todo `get_user_todos_in_current_org`（已完成/逾期）+ chat「列消息」捞讨论 → report「建周报」提交
2. aitable「更新记录」同步项目状态 → chat「发群消息」发周报摘要
3. aitable「列记录」（筛逾期/阻塞）→ chat「发群消息」发风险摘要 → 对每条 todo `create_personal_todo`（风险跟进-事项）→ calendar「建日程」约复盘

## 链 4 · Leader 周一清审批 + 排团队节奏链

触发：「① 列所有待我审批，常规项直接过，金额>5000 或涉人事/合同/付款的标出来让我确认；② 汇总团队本周周报看进度，给每个直接下属排下周 1:1，把卡住的事列跟进待办；③ 拉我过去两周日历，按 1:1/项目同步/团队例会打标签写进一张看板。审批和建日程前先给我看方案，敏感审批项必须等我确认。」

步骤：
1. oa server 的「列待审批」工具 → 对每条「读审批明细/操作记录」读金额/类型 → 打标：✅建议通过 / ⚠️需确认 → 用户确认后常规项「同意审批」、驳回项「驳回审批」（敏感项逐条等确认）
2. report「列收到周报」汇总 → chat「列群成员」/contact 取下属 → calendar「查空闲」→ calendar「建日程」排 1:1 → 对卡点 todo `create_personal_todo`（跟进-卡点）
3. calendar「列日程」（2 周）→ 按标题/参会人分类打标签 → aitable「建多维表/建数据表/建记录」写看板

## 链 5 · 销售周末前客户跟进 + 业务复盘链

触发：「把客户表里所有『待跟进』客户拉出来，给每个建拜访待办并约下周拜访，重点客户动态发业务群；再根据本周客户会、群里商机讨论和业绩表生成周业务复盘并提交，发摘要到业务群。执行前先给我看方案。」

步骤：
1. aitable「列记录」（客户表，筛待跟进）→ 对每个 todo `create_personal_todo`（拜访-客户）→ calendar「查空闲」→ calendar「建日程」排拜访 → chat「发群消息」发重点动态
2. chat「列消息」捞商机 → calendar「列日程」（本周，按客户关键词）→ aitable「列记录」（业绩表）→ report「建周复盘」提交 → chat「发群消息」发复盘摘要

---

## 输出纪律

- 执行前：调 `dingtalk_list_servers` 拿目录后，把完整方案（每步将调的 server+tool+args）整理成清单给用户。
- 执行中：每步完成后简报（建了几个待办、发了哪条消息、排了什么会）。
- 执行后：给一句话总结 + 下一步建议（如"复盘会已排周五 14:00，风险待办已建 3 条"）。
- 任何一步报鉴权错：提示用户回 NextWork「MCP 市场」重新扫码连接钉钉，把错误原文和已完成的步骤告诉用户，不要静默跳过。

## 回执保真

- 给用户回执里展示的接收人/群/文档/文件/日程等任何对象名称，必须来自命令真实返回字段，不得用名称相似的其他对象、最近会话/记录里的对象或列表第一条替换用户指名的对象。
- 回执对象与用户指名不一致时，必须显式标出差异（如"用户指名 NextWork协同群，实际解析到 企业AI工作台协同群"），禁止隐瞒替换。
- 不得仅凭退出码宣称成功；部分结果、未知投递状态与失败项必须如实保留。
- 一次 `dingtalk_call` 失败说明 args 不符合该工具 `inputSchema`，应回去核对 `inputSchema` 修正后最多重试一次；禁止换字段名/换收件人字段反复穷举重试。
