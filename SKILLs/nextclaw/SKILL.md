---
name: nextclaw
description: '适用于：本平台的人员管理（员工查询、新建、改资料、停用/启用、删除）、账单统计（消费概览、按员工/按产品汇总、明细、用量与余额），以及当前登录账号的身份与企业管理权限查询。仅在用户问本企业有多少人、某员工账号资料、公司花了多少钱、谁用量最高、我是谁、我有没有企业管理权限时使用，走云平台 Agent-CLI。本企业人数与账单以此技能为唯一来源，钉钉通讯录给不出完整人数。不适用：查找钉钉同事、发钉钉消息、钉钉部门与群成员，那些走 dingtalk-*。'
official: true
version: 1.0.0
---

# 企业人员与账单(NextClaw Admin CLI)

- 本技能调用云平台 Agent-CLI `nextclaw`,负责**当前登录企业**的人员管理与账单统计。凭证(accessToken、服务地址、AES 密钥)由客户端在启动时自动注入,用户不可见、也**不要**向用户索取。

  ## 何时使用

  用在这些请求上:

  - 「我们公司现在有多少人」「查一下张三的手机号」「把李四手机号改成 138…」
  - 「新建一个员工,账号 z3,密码 …」「停用/启用 xxx」
  - 「上个月公司一共花了多少钱」「谁的用量最高」「xxx 产品的消费明细」「本月 tokens 用了多少」
  - 「我有没有管理权限」

  **不要**用于:钉钉/企业微信通讯录、个人日程、邮件收发、网页端已有的报表导出。那些走各自的技能。

  ## 命令定位

  脚本与本 SKILL.md 同目录,在 `scripts/` 下。先 Read 本文件拿到它的绝对路径,再拼出 `scripts/nextclaw.mjs`;引擎环境里也提供了 `$SKILLS_ROOT`:

  ```bash
  node "$SKILLS_ROOT/nextclaw/scripts/nextclaw.mjs" whoami --json
  ```

  Windows PowerShell 下记得给路径加引号,中文参数用单引号:

  ```powershell
  node "$env:SKILLS_ROOT\nextclaw\scripts\nextclaw.mjs" user update 157 '--nickname' '张三' --json
  ```

  不要自己去连 `zs-admin*.maas.com.cn`,也不要去读脚本源码翻凭证 —— 一律通过本 CLI。

  ## 命令面

  ```
  nextclaw whoami
  nextclaw user  <list|get|create|update|enable|disable|delete>
  nextclaw bill  <overview|user-summary|app-summary|detail>
  ```

  常用参数:

  - `user list [--username] [--nickname] [--mobile] [--status 0|1] [--page N] [--size N]`
  - `user get <id>`
  - `user create --username <账号> --nickname <姓名> --mobile <手机号> --password <密码> [--email] [--role-id N] [--remark]`
  - `user update <id> [--nickname] [--mobile] [--email] [--sex] [--remark]`(增量修改,没传的字段保持原值)
  - `user enable <id>` / `user disable <id>`
  - `user delete <id> --yes`
  - `bill overview [--start 'yyyy-MM-dd HH:mm:ss'] [--end '...']`
  - `bill user-summary [--employee] [--app] [--model] [--min-quota] [--max-quota] [--asc|--desc] [--start/--end]`
  - `bill app-summary [同上]`
  - `bill detail [同上] [--user-id] [--page N] [--size N]`

  补充说明:

  - 全部 `user`/`bill` 命令都可选 `--dept-id N`,只有超管(见 `whoami` 的 `scope=all`)能用;企业管理员传别家 `dept-id` 会直接失败。不确定就不传,默认就是本企业。
  - `--start`/`--end` 不传 = 全部历史;时间格式 `yyyy-MM-dd HH:mm:ss`,**自己按当前日期写好字面量**,不要用 shell 变量或 `$(date)` 拼接。
  - `--min-quota`/`--max-quota` 与输出里的金额单位都是**元**。
  - `--file data.json` 可作为载荷基线,显式参数会覆盖文件里的同名字段。
  - 拿不准参数时先跑 `nextclaw --help`(不需要凭证)。
  - **本 CLI 查不到「账户余额 / 剩余额度」**。`bill` 系列(overview / user-summary / app-summary / detail)全是**消费**口径:字段 `quota`、`totalQuota` 指的是**已消费金额**(表格里的标签就是「消费(元)」),不是可用余额。用户问「还剩多少钱 / 账户余额 / 还有多少额度」时,**直接说明本技能只能给出累计消费**,并附上 `bill overview` 的数字;不要换命令反复试探,也不要承诺「去后台看」之类的第三方途径。

  ## 输出

  **要解析、过滤、二次计算时加 `--json`**。如果答案就是**把清单/明细原样展示给用户**(如「列出员工和状态」),用默认的**中文表格**更稳 —— 它已经把 `status` 这类数字码翻成中文,不需要自己翻译。`--json` 是固定信封:

  ```json
  { "code": 0, "data": { }, "meta": { "pageNo": 1, "pageSize": 10, "total": 37 } }
  ```

  - `code` 恒为 0;失败不会以 JSON 返回,而是走退出码 + stderr。
  - `meta` 只出现在分页命令(`user list`、`bill detail`)上。
  - **id 是字符串**(雪花号很长,超出 JS 安全整数范围,脚本已刻意保留为字符串):原样回传,不要做数值运算、不要去掉引号。
  - tokens 用量请用原始数值 `totalPromptTokens`/`totalCompletionTokens`(汇总)与 `promptTokens`/`completionTokens`(明细):`tokens` 这个拼好的展示串字段实测为 `null`,不要依赖它。
  - 出参里的时间(`createTime`、`consumptionTime`)实测是 **epoch 毫秒**数字;表格模式已转成本地时间,`--json` 保留原值,需要可读时间时自己换算。
  - **`status` 是数字码,而且与直觉相反:`0` = 启用/正常,`1` = 停用/禁用**。它不是布尔值,不要按「0 就是假、就是停用」去理解。`--json` 原样输出数字,只有表格模式才翻成中文;转述给用户前必须按这个映射翻译。入参 `--status 0|1` 同理。

  ## 退出码

  | exit | 含义 | 要对用户说什么 |
  |---|---|---|
  | 0 | 成功 | 正常转述结果 |
  | 1 | 业务失败 | **原样转述 stderr 里的服务端提示**(如「手机号已存在」「参数不合法」),不要自己改写、不要归因给网络 |
  | 2 | 权限不足 | 「当前账号没有企业管理权限(需要企业管理员或超级管理员),或该企业不属于当前账号」 |
  | 3 | 登录态失效 | 「登录状态可能已过期,请在客户端重新登录后再试」 |
  | 4 | 网络/环境问题 | 「连不上公司管理服务」或「客户端运行环境未就绪」;**不要反复重试同一条命令** |

  stderr 里以 `用法:` 开头的提示表示**你自己参数写错了** —— 用 `--help` 核对,不要报给用户说是服务端的问题。

  ## 安全约束

  - 任何输出、任何回复里都不得出现 accessToken、AES 密钥或 `Authorization` 的值;不要为了「检查配置」去跑 `env` / `Get-ChildItem env:`。
  - 写操作先讲清楚要改什么: `create`/`update`/`enable`/`disable` 说明目标与改动点;**`delete` 不可撤销,必须用户明确同意后才执行**,并且必须带 `--yes`。
  - 不要修改脚本返回的数字:账单金额、人数、调用次数一律照实转述,不要自行重算。
  - `whoami` 的 `scope=own` 表示只能操作本企业,不要试图用 `--dept-id` 试探别家。

  ## 已知行为

  - 凭证由客户端注入引擎进程,并且**换账号或重新登录时客户端会自动重启引擎刷新凭证**,不需要用户手动重启客户端。若仍以 exit 3 失败,多半是登录态在服务端真的已失效,按上表解释即可。
  - 客户端当前按「非正式环境」连接测试地址。若报 exit 4 且长期不通,提示用户确认客户端版本与网络/代理设置。