# DOCX 技能历史修改注记与规则背景（仅供追溯）

> **何时必读（仅按需）**：仅当维护本技能、追溯某条规则/提示为何存在，或需要原始事故背景与修改注记时读；正常生成、编辑、阅读、校验任务不需要先读，也不得把历史注记当操作步骤或绕过入口规则的依据。
> **路径**：`$SKILLS_ROOT/docx/references/change-history.md`。

以下注记原文移出改版后的入口，按原出现顺序排列；编号只为追溯，不是执行步骤。注记内“本文件/下文/下方/上文/那节”等位置指代均保留当时原文语境，只用于追溯原事故，不是当前文件导航或操作指令；现行规则一律以入口及 `$SKILLS_ROOT/docx/references/environment-compat.md` 为准。

## 注记 1

> Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26.

## 注记 2

> nextclaw-mod: 2026-11-27 生成族收口到 L2。实测事故：路由把「起草合同」判给 docx（Selected docx），
>      模型照下表「Create → 写 docx npm 脚本」自己写 python-docx 直出，S1/S2 走了但 S3 被整个跳过，
>      三道门禁（normalize/validate/content_assert）零执行。产物那次侥幸对是因为模型手抄了 signature
>      参数，不是机制保证；同一环境上一轮就漂成 US Letter。故生成族必须先转 office-routing。

## 注记 3

> nextclaw-mod: 2026-12-01 W6 执行缺口：底线条款下沉。评测 D4c 实证：模型只读本文件、
>      未读 office-routing，§3.1b 的「底线永不覆盖」物理不可达，于是照做 8pt/0 边距且零风险
>      提示。底线必须在本文件内自包含，任何通道（含 throwaway 直写）都够得着。
>      口径与 office-routing/SKILL.md §3.1b 及 office-base/assert_layout.py 的
>      assert_bottom_line 同源。

## 注记 4

> nextclaw-mod: 2026-12-01 P-2/F-14 曾在此下沉轮次快照正文。历史反例：B4 评测
>      三轮改同一 xlsx，R3 改名输出后 R1/R2 交付物全盘消失、无快照不可回滚。现按 WP-04
>      单点化到 office-base「轮次快照与历史保全（xlsx / docx / pptx）」；本节只保留要点与
>      引用，历史说明不另立规则。

## 注记 5

> nextclaw-mod: 2026-12-01 P-1 教训下沉。评测 A4 实证：数值修复只扫
>      slide/chart 漏 notesSlides（图表修了 14.3、备注漏 14.2）。docx 同口径：
>      修复扫描面必须是整包。与 office-routing/SKILL.md §5.1b 同源，自包含。

## 注记 6

> nextclaw-mod: 2026-12-01 W6 执行缺口：判族逃逸硬口径。评测 D4c 实证：模型把「用户给了
>      显式版式参数」误当成「无版式要求 / 非正式」，援引下表 throwaway 行绕开 office-routing，
>      直写 docx npm 照做 8pt/0 边距。显式参数是 override 通道的输入，绝不是绕开理由。

## 注记 7

> nextclaw-mod: 2026-12-01 W6 执行缺口：throwaway 行收窄。原「无版式要求」被模型解读为
>      「用户给了显式参数但非正式签名」也能援引；现收窄为「用户未提任何版式参数」，显式参数
>      一律走 override 通道。编辑族 / 阅读族两行不受影响。

## 注记 8

> nextclaw-mod: 2026-11-26 路径更正：本客户端的执行 cwd 是用户工作目录，技能目录必须写成 `$SKILLS_ROOT/docx/...`（bash 用双引号包住变量）。上游示例里的裸 `scripts/...` 只在技能目录内 cd 过去才成立，照抄会找不到文件。

## 注记 9

> nextclaw-mod: 2026-11-27 S3 收口硬约束。见文首「先判族」节的事故说明。

## 注记 10

> nextclaw-mod: 2026-11-27 替换上游渲染校验段。原文让模型跑 soffice + pdftoppm，本机两者都没有，
>      模型试一遍失败后容易连校验一起放弃。改为直连 office-base 三道门禁（实测两份运行时均可跑）。

## 注记 11

> nextclaw-mod: 2026-11-30 新增（F-04）。评测结论：Office 专项题里本产品三题 0/3
>      渲染过自己的产物，QA 全部停在 XML / 哈希 / schema 级结构检查；竞品每题都是
>      「渲染成图 → 肉眼看 → 发现问题 → 修 → 重渲染」。上文的四道门禁只能证明包是合法、
>      文本齐全，证明不了那一页排得好不好看。缺的是「用眼睛看」这一步，不是数据。
>      上一版把「转图片」判为整条死路，是漏了 Windows 上 Word / WPS COM 导出这条路。

## 注记 12

> nextclaw-mod: 2026-11-27 历史记录（说明当时为何改走文件级脚本，不压现行首选口径）：
>      原文那条链在本机是**断的**，模型试不通就退化成纯文本替换（实测 replace-text.js，
>      产物 w:ins=0 / w:del=0，用户看不出改了哪里）：
>        · `zip -XrDy` —— 本机没有 zip 命令；
>        · `scripts/office/soffice.py` —— 本机没有 LibreOffice；
>        · `merge_runs.py` / `comment.py` 的 `from office.helpers import ...`
>          —— 工具迁到 office-base 后 import 未同步，ModuleNotFoundError（已修）。
>      当时改为：解包/打包走 Python（office-base 的 safe_extract / rezip），
>      留痕替换走 track_replace.py，校验走 office-base/validate.py。
>      这些文件级脚本保留用于 planned 文件级新产物或经允许的降级，不再是一般编辑的默认路线。
>      现行规则以下方首选 callout 为准：已有文档的普通编辑 word_read → word_edit live。

## 注记 13

> nextclaw-mod: 2026-11-27：accept_changes.py 依赖 office.soffice（LibreOffice），本机不可用。
>      下面关于 pandoc / accept_changes 的行为差异保留作换环境参考，本机两条路都是死的。

## 注记 14

> nextclaw-mod: 2026-11-26 核验方实测更正：原文「Python 脚本全不可用（lxml/defusedxml 未装）」不成立。两份客户端 embeddable Python 均有 lxml；defusedxml 由 $SKILLS_ROOT/office-base/vendor/ 随包提供。

## 注记 15

> nextclaw-mod: 2026-11-26 路径更正。执行引擎的 cwd 是用户工作目录，不是仓库根，本文里所有技能目录路径一律相对 `$SKILLS_ROOT`（客户端注入的技能根目录，Windows 下已是正斜杠），不要再写成裸相对路径 `SKILLs/...`。

## 注记 16

> nextclaw-mod: 2026-11-27：三者已内置 _bootstrap_office_base()，自己定位 office-base
>        并前置其目录与 vendor/。此前 comment/merge_runs 的 `from office.helpers import ...`
>        是断链（ModuleNotFoundError: No module named 'office'），整条编辑留痕链失效。

## 注记 17

> nextclaw-mod: 2026-12-04 原句写「用户级有 lxml/python-docx/openpyxl/pandas」，
>        实测 2026-12-04 该份用户级运行时：openpyxl 与 pandas **都没有**，但有 PIL。
>        这类绝对化清单必然会过期，改指 preflight。

## 注记 18

> nextclaw-mod: 2026-11-26 核验方实测更正：原文「在本机跑不起来」不成立，见上文「Python 脚本可用」节。

## 注记 19

> nextclaw-mod: 2026-11-27 更正：accept_changes.py 实际不可用（依赖 office.soffice）；
>      comment/merge_runs 已内置 office-base 引导，不再需要 runpy。新增 track_replace.py。
