# DOCX 五硬闸 · 本地命令、参数语义与示例

> **何时必读（仅按需）**：只有当任务需要执行或核对 DOCX 五条硬闸（H-1~H-5）的本地命令、参数语义、输出示例、已知局限或交付声明措辞时才读本文件。普通 `word_read` → `word_edit` live 编辑、普通阅读和正式生成族的默认流程不需要先读。
> **路径**：`$SKILLS_ROOT/docx/references/hard-gates.md`。`$SKILLS_ROOT` 是客户端注入的技能根目录；当前执行 cwd 是用户工作目录，不是技能目录，文中命令按原样使用绝对根路径。
> **规则位置**：是否触发、断言、执行载体、责任与作用域边界，完整权威断言表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`（H-1~H-5、SIG-1）；`office-base/SKILL.md` 同名节仅稳定锚点与速查，不另立规则。真实案例原始数值与链接见 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`。本文只保存入口移出的 DOCX 本地命令、用法、示例与局限，不新增或外推规则，也不能外推到 XLSX/PPTX 或正常 live。

## DOCX 五条硬闸：本地命令、用法与案例

**判定口径不在本节重复。** 五条硬闸的断言、执行载体、触发时机、责任与作用域边界，完整权威断言表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`；`office-base/SKILL.md` 同名节仅稳定锚点与速查，不另立规则。
闸一对应 **H-1**、闸二 **H-2**、闸三 **H-3**、闸四 **H-4**、闸五 **H-5**；选定签名后的逐项要求见 **SIG-1**。
本节只保留 DOCX 本地命令、参数语义、操作示例与已知局限。S1/S2/G/SIG 的适用范围以矩阵为准，
不因本节引用而外推到 XLSX/PPTX 或正常 live；判据有脚本的以实际退出码／输出为准。
真实案例的原始数值、上下文与案例链接见 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`。

### 闸一（H-1）：字段来源对照的本地命令与表格处理

是否触发、来源类型、放行条件与通过判据见矩阵 H-1。本地命令示例：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_field_sources.py" out.sources.json \
      --data 输入数据.json --doc out.docx
# 仅当任务卡明确授权某字段可推算时，才逐名列白名单（只写字段名，不写理由）：
"$PY" "$SKILLS_ROOT/office-base/assert_field_sources.py" out.sources.json \
      --data 输入数据.json --allow-inferred 服务期限
```

本地用法：`--doc` 会校验 `data` 类字段能否在交付文档正文中检索到；脚本的失败码与退出结果
用于定位具体字段（回查失败会报 `FIELD_NOT_IN_DATA`，留空项在 `blanks` 中回报），
是否豁免、如何声明及交付说明义务仍按矩阵 H-1 与脚本 `--help`。

#### 表格行数：不足要加，**多余要裁**

「按实际数据条数决定表格行数」是一个动作的两面，只做一面等于没做。

| 情形 | 必须做什么 |
|---|---|
| 数据条数 **>** 可用空行 | 按原行样式增行（深拷贝 `trPr`/`tcPr`，不许手搓） |
| 数据条数 **<** 可用空行 | **裁掉多余空行**，不留空壳 |

**为什么不许留空行**：交付物是要发出去的正式文件。表格里留一片空行，
接收方第一反应是「漏填」而不是「模板有富余」。
**保持的是样式结构（边框/行高/字体），不是空壳行数。**

**唯一例外**：任务是填空式表单（打印后手填），此时保留全部空行才对，
且应在交付说明写明理由。

### 闸二（H-2）：渲染几何验收的本地命令与能力边界

是否触发、何时以几何验收替代读图及声明责任见矩阵 H-2。渲染出 PDF/PNG 后，
若模型不能读图（首次读图返回 `[Current model does not support images]`），本地改跑：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_render_geometry.py" out.pdf \
      --baseline 模板.pdf \
      --check-table-continuation \
      --forbid-text "错误!未定义书签" "Error! Bookmark"
```

本地脚本参数语义：

- `--baseline <模板渲染体>` 用于排除模板固有排版问题、只报**新增项**；脚本按**内容指纹**
  匹配而非计数（内容增删会让页码漂移，计数相等会漏报）。
- `--check-table-continuation` 检查跨页表头续显；`--forbid-text` 定向拦截禁词。
  脚本判据码包括 `BLANK_PAGE`、`TEXT_OVERFLOW`、`BOTTOM_CLIPPED`、`ORPHAN_CHAR_SPLIT`、
  `HEADER_NOT_REPEATED`、`FORBIDDEN_TEXT`，命中含义以脚本输出为准。

**口径边界**：本闸只证明「没有可机检的排版硬伤」，证明不了「好看」；可视／不可视的
声明的措辞边界见矩阵 H-2，两者不可互相冒充。

**已知能力边界（本脚本尚未实现）**：中文被压成竖排（如「持续有效」→「已通/过复/审」）
靠几何特征判不了 —— 「短片段」既是挤压的表现，也是表格正常短值（年/万元/是）的形态，
坐标上没有区别。要判得准需做「列宽 vs 该列最长文本所需宽度」的语义比较。
遇到这类可疑现象，用 `--forbid-text` 定向禁词或人工目检。

### 闸三（H-3）：版式归纳的本地命令与报告示例

触发条件、分组统计、占比阈值与报告义务见矩阵 H-3。本地命令：

```bash
"$PY" "$SKILLS_ROOT/office-base/extract_layout_facts.py" 模板.docx \
      --from-chapter 第X章 -o layout-facts.json
```

工具输出每组的主流值、占比与 `mixed` 告警；遇到告警按矩阵 H-3 继续分组，不要直接取主流值。
以下是本地报告格式的概念示例（占位符不是可抄的版式数值）：

**反例（不许这样写报告）**：
> 正文首行缩进 <某个值> ≈ 2 字符

一句话、一个数、无分布 —— 这是取样不是归纳。

**正例（格式示范，值用占位符）**：
> 首行缩进按语义分四类：正文 <A>（x/y）/ <B>（y/y，编号条款）、
> 节标题 <C>（n/n）、表下注释 <D>（x/y）、落款 <E>（x/y）。
> 本次新写正文统一用 <B>（与模板编号条款一致），表格注释用 <D>。

这些数值只示范「报分布 + 说明选值理由」；真实案例的原始数值与链接见
`$SKILLS_ROOT/office-base/references/e12-bid-failures.md`。

### 闸四（H-4）：目录检查的本地命令与悬空域处理

何时触发、各目录形态的判定、失败码与声明要求见矩阵 H-4。本地命令：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_toc.py" out.docx --pdf out.pdf
```

**本地陷阱**：只看 XML 文本查「错误!未定义书签」查不出来（XML 里通常没有这几个字，
那是重算域时才产生的），必须查书签定义。书签缺失时更新域反而会让缓存页码变成错误域，
不能让用户按 F9 了事；判定与 `TOC_DANGLING_BOOKMARKS` 等结果以矩阵 H-4 和脚本输出为准。

**处理悬空域的完整动作**（照顺序做，不要只做一半）：

1. 删掉整组失效域代码（`fldChar begin/separate/end` + `instrText`），
   **保留条目的文字、层级、缩进、点线右对齐制表位**；
2. 页码改成静态数字，值取**导出 PDF 后页脚的实际值**（不是原缓存的旧值）；
3. 分页会因内容增删而变 → **迭代到页码稳定**；
4. 交付说明写明「目录为静态文本，页码已核；后续若再改正文需手工修正」。

**域目录且书签齐全的本地声明**：确需用户更新域时，交付说明写明「需按 F9 更新页码」
（与矩阵 H-4 的声明边界一致；静态文本或悬空域不得照搬此声明）。

**PDF 后端（本地实测）**：页码核验优先用 `pymupdf`（见 `python-skill-requirements.json`）。
缺它时脚本自动退回 `pdfplumber`，结论带 `confidence: low`、
报错码是 `TOC_PAGE_UNVERIFIED`（存疑）而非 `TOC_PAGE_MISMATCH`（确定失败）。
看到 `low` 就换环境用 pymupdf 复核，别直接定性。
（实测对照：同一份产物 39 条目录页码，pymupdf 39/39，pdfplumber 36/39。）

### 闸五（H-5）：交付声明的本地命令与措辞示例

何时触发、可机检／不可机检断言的判定与责任见矩阵 H-5。本地命令：

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_delivery_claims.py" 交付说明.md \
      --doc out.docx --render-dir work/preview --reply reply.md
```

本地脚本分别以 `CLAIM_CONTRADICTED`、`CLAIM_UNBACKED` 报告可机检的具体断言对不上、
不可机检的整体断言无依据；**以下措辞只作示例，判据与措辞义务以矩阵 H-5 为准**：

| 可以写 | 不可以写 |
|---|---|
| 「已逐页目检 N 页，修掉第 X 页…」（**有渲染件为证**） | 「所有验证通过」 |
| 「未做人工目检，已用几何验收替代」 | 「已逐页目检」但没真看 |
| 「本说明仅核数据一致性，排版未经检查」 | 「版式完全保真」但没做 baseline 比对 |
| 「以下 N 项已核：…（逐项列）」 | 「全部检查已通过」 |

**`--reply` 的本地用法**：交付说明可能写得克制，违规只发生在最后一句汇报里，文件审核
查不出对话虚报，所以 `--reply` 不是可选项。命令应同时传入 `--doc`、实际 `--render-dir`
与 `--reply`，结果只按脚本实际退出码／输出声明。

> 这条闸不能自动判断「你有没有真的看图」。它能做的是：
> 一旦写了整体断言，就要求拿证据或改措辞。
> **过闸不等于真看过；但不过闸说明你的说法没有依据。**

页码：用户明确不要页码可豁免（整个去掉 footer，内部短文档合法；不要留一个没有 PAGE 域
的空页脚）；**字号与边距不豁免**——照做出不可读 / 印不出来的件本身就是交付失败。
