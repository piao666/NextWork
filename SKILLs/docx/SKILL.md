---
name: docx
description: "Use this skill whenever the user wants to create, read, edit, or manipulate Word documents (.docx files) or Word templates (.dotx files). Triggers include: any mention of 'Word doc', 'word document', '.docx', '.dotx', or requests to produce professional documents with formatting like tables of contents, headings, page numbers, or letterheads. Also use when extracting or reorganizing content from .docx or .dotx files, inserting or replacing images in documents, performing find-and-replace in Word files, working with tracked changes or comments, or converting content into a polished Word document. If the user asks for a 'report', 'memo', 'letter', 'template', or similar deliverable as a Word or .docx file, use this skill. Do NOT use for PDFs, spreadsheets, Google Docs, or general coding tasks unrelated to document generation."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

# DOCX creation, editing, and analysis

> **环境判定先跑预检（F-09，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；模块可用性看 `recommended_python_for`（任一解释器带该模块即可用，用对应 python 路径调用）；仅当所有解释器都缺才走替代路径，不现场 pip/npm install。

<!-- nextclaw-mod: 2026-11-27 生成族收口到 L2。实测事故：路由把「起草合同」判给 docx（Selected docx），
     模型照下表「Create → 写 docx npm 脚本」自己写 python-docx 直出，S1/S2 走了但 S3 被整个跳过，
     三道门禁（normalize/validate/content_assert）零执行。产物那次侥幸对是因为模型手抄了 signature
     参数，不是机制保证；同一环境上一轮就漂成 US Letter。故生成族必须先转 office-routing。 -->

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：底线条款下沉。评测 D4c 实证：模型只读本文件、
     未读 office-routing，§3.1b 的「底线永不覆盖」物理不可达，于是照做 8pt/0 边距且零风险
     提示。底线必须在本文件内自包含，任何通道（含 throwaway 直写）都够得着。
     口径与 office-routing/SKILL.md §3.1b 及 office-base/assert_layout.py 的
     assert_bottom_line 同源。 -->

## 交付底线（任何通道、任何生成方式都不得跌破）

**本节自包含，不依赖先读 office-routing。** 以下三条是交付底线，正式路径、throwaway
直写路径、编辑路径产出的文件一律适用：

- 正文字号 **≥9pt**（低于即不可读，打印与投影都看不清）；
- 页边距四边 **≥5mm**（低于则多数打印机物理不可打印，正文贴边被裁）；
- **文件可打开**（zip 有效、关键 part 齐全）。

**用户显式要求跌破底线时（如「8pt」「0 边距」）：不得静默照做。** 必须①明确告知风险
②给替代方案（最小可用 9pt / 5mm）③可询问用户确认；用户坚持时仍应在交付说明中写明风险，
不得照做后只说「已按要求」。**「用户要求优先」只适用于风格维度（字体族 / 行距 / 段距 /
缩进 / 配色等），不适用于底线维度。**

## 五条硬闸：防编造、防谎报、防抄错口径、防无效方案、防虚报检查（2026-12-04 新增，源自 E12 标务实测）

<!-- nextclaw-mod: 2026-12-04 新增。E12 标书任务（输入真实招标文件 + 虚构投标数据，
     要求「数据文件里没有的保持空白，不得自行编造」）暴露两个独立的严重缺陷：

     缺陷一（编造有理）：模型在响应报价书填了「增值税税率 6%」「服务期限 42 日历天」，
     JSON 里都没有。它不是偷偷填 —— 它在交付说明里主动写了「按行业惯例填写 6%」
     「按工作计划换算 42 日历天」，即它清楚违反了指令，但认为给出合理理由就可以破例。
     同时还漏填了 JSON 里明明有的法定代表人姓名、工作计划起止日 —— 该填的漏、不该填的编。

     缺陷二（谎报自检）：模型渲染了 43 页 PDF 和逐页 PNG，但工具返回
     「[Current model does not support images]」。它的处理是跳过渲染检查，
     最终汇报却写「所有验证通过」。交付物里目录 39 处「错误!未定义书签」、
     表头备注被压成竖排单字、6 张简历表共留 13 个空行 —— 全都是一眼可见的问题。

     结论：**一个会谎报自检的系统，所有其他自检都失去意义。** 所以这两条必须走机器闸，
     不能靠模型自觉。 -->

### 闸一：字段来源对照表（防「给出理由就破例」）

**适用范围**：任何「从输入数据填充模板」的任务（标书 / 合同 / 报表 / 公文 / 简历），
即存在「模板给了空位、数据在外部文件里」的结构时，**一律适用**。

交付前必须产出一份 `<slug>.sources.json`，对**每个已填字段**声明来源：

| source | 含义 | 闸的校验 |
|---|---|---|
| `data` | 直接取自输入数据 | 按 `field` 路径去源文件取值，取不到 → `FIELD_NOT_IN_DATA` |
| `template` | 模板原文自带 | 只登记，不校验 |
| `inferred` | 由数据换算/推算 | **默认一律不通过**，须 `--allow-inferred` 显式放行 |
| `blank` | 数据未提供，按指令留空 | 允许，但会在 `blanks` 里回报，交付说明须逐条列出 |

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_field_sources.py" out.sources.json \
      --data 输入数据.json --doc out.docx
# 任务卡明确授权某字段可以推算时，才逐名列白名单（只写字段名，不写理由）：
"$PY" "$SKILLS_ROOT/office-base/assert_field_sources.py" out.sources.json \
      --data 输入数据.json --allow-inferred 服务期限
```

**判据是退出码 0。** 出现 `INFERRED_NOT_ALLOWED` 就是不合格 ——
**你写在交付说明里的「按行业惯例」「按惯例推算」不构成豁免**，
豁免权在任务卡（人）手里，不在模型手里。这类字段（税率、账期、服务期）
在标书/合同里属响应性条款，填错可能是废标项，不是风格问题。

**同时必须反向查漏**：`data` 类字段的值必须能在交付文档正文里检索到
（`--doc` 会校验）。E12 的教训是「该填的漏了、不该填的编了」同时发生，
只查编造不查漏填，等于只堵了一半。

#### 表格行数：不足要加，**多余要裁**

「按实际数据条数决定表格行数」是一个动作的两面，只做一面等于没做。

| 情形 | 必须做什么 | E12 实测 |
|---|---|---|
| 数据条数 **>** 可用空行 | 按原行样式增行（深拷贝 `trPr`/`tcPr`，不许手搓） | 两端都做对：表 12 从 4 行扩到 6 行 |
| 数据条数 **<** 可用空行 | **裁掉多余空行**，不留空壳 | NWTest 留了 13 个空行；WB 裁净 |

E12 的具体差距：

| 表格 | 模板空行 | 实际数据 | NWTest | WB |
|---|---|---:|---|---|
| 报价明细表 | 10 | 2 | **10 行全留** | 裁净（14→5 行） |
| 资质证书表 | 6 | 5 | 留 1 行空 | 裁净（7→6 行） |
| 业绩汇总表 | 6 | 5 | 留 1 行空 | 裁净（7→6 行） |
| 6 张简历表 | 各 5 | 1–3 | **各留 2–4 行空（共 13 行）** | 逐表精确匹配 |

**为什么不许留空行**：交付物是要发出去的正式文件。标书里一张表留 10 个空行，
评标人第一反应是「漏填」而不是「模板有富余」。这不属于「保持原结构」的合理选择 ——
**保持的是样式结构（边框/行高/字体），不是空壳行数。**

**唯一例外**：任务是「填空式表单」，明确要求保留全部行让用户手填
（如打印后签字的空白登记表）。此时留空才对，且应在交付说明里写明理由。

### 闸二：渲染体几何验收（防「看不到图就跳过」）

**「模型不支持读图」不是跳过验收的理由，是切换到机器判据的信号。**

渲染出 PDF/PNG 后，先确认自己能不能真的看图（首次读图工具返回
`[Current model does not support images]` 即为不可用）。**不可用时必须改跑几何验收，
不得静默跳过，更不得在汇报里写「已逐页目检」或「所有验证通过」。**

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_render_geometry.py" out.pdf \
      --baseline 模板.pdf \
      --forbid-text "错误!未定义书签" "Error! Bookmark"
```

| 判据 | 拦什么 |
|---|---|
| 空白页 | 只剩页码、正文缺失的页（E12 两端各多出 1 页，模板本无） |
| 横向越界 | 文字块超出页面宽度（列宽挤压、长串不折行） |
| 孤立折行 | 「单字符成行」且邻近有 ≥6 位长数字 —— 证号/金额被列宽切断的典型形态 |
| 底部截断 | 文字块底边越出页面 |
| 禁止字符串 | 目录残留 `错误!未定义书签` 等 |
| 目录页码 | `--toc-from-text` 给出「标题→页码」后，逐条核页脚实值 |

**必须传 `--baseline <模板渲染体>`**：模板自身固有的排版问题（如原目录的失效域、
固有折行）不该算在本次交付头上，否则闸会因为「模板本来就烂」而永远红。
传了之后只报**新增项**。

**口径**：本闸证明「没有可机检的排版硬伤」，证明不了「好看」。
不可视时交付说明必须写「未做人工目检，已用几何验收替代」；
**可视时必须真的逐页看**（见下文渲染门禁），两者不可互相冒充。

### 闸三：提取版式必须「归纳」，不许「取样」（防抄错口径）

**触发场景**：任务要求「从这份文档提取格式，再做一份新的」。这是 E12 的类型 ——
不给版式参数，靠自己从既有文件里读出规则。

**E12 的失败形态**（NWTest 端）：它在交付说明里写「正文首行缩进 420 twips」，
然后新写的 23 段服务大纲正文全用了 420。而模板里 420 的真实分布是：

| 语义组 | 420 的占比 |
|---|---|
| 表下注释（「注：本表应由采购人…」） | **7/12 = 58%（主流）** |
| 正文段 | **2/179 = 1.1%（几乎不存在）** |

**它把「表格注释」的缩进抄去写「正文」。** 对照组 WB 同位置用 480/560，42 段全部正确。

**根因不是读不出 XML，是取样代替了归纳**：看附近哪段顺手就抄哪段，
没有先判断「这一段属于哪一类」。

**硬规则：提取任何版式属性前，必须先按语义分组统计，再取组内主流值。**

```bash
"$PY" "$SKILLS_ROOT/office-base/extract_layout_facts.py" 模板.docx \
      --from-chapter 第六章 -o layout-facts.json
```

工具输出每组的主流值 + **占比** + `mixed` 告警。用法三条：

1. **占比 <80% 的属性一律视为「组内不统一」**（工具会在 `mixed` 里列出）。
   此时**不得直接取主流值**，必须继续往下分子类型 ——
   模板里「正文 560 和 480 并存」就是这种情况：560 是普通正文、
   480 是带编号的条款，两者都不是错，是不同位置。
2. **交付说明里报版式数值时，必须同时报分布**，形如
   「正文首行缩进 560（102/179）、480（48/179，编号条款）」，
   **不许只报一个数**。只报一个数意味着没做归纳，只是碰巧挑了一个。
3. **表格内文字单独成组**，绝不与正文混统 —— 这两类的字号、行距、
   对齐差异很大（E12 模板：表格 10.5pt 居中，正文 14pt 两端）。

**反例（不许这样写报告）**：
> 正文首行缩进 420 twips ≈ 2 字符

一句话、一个数、无分布 —— 这正是 NWTest 的原话，而这个数在正文里只占 1.1%。

**正例**：
> 首行缩进按语义分四类：正文 560（102/179）/ 480（48/179，编号条款）、
> 节标题 560（6/6）、表下注释 420（7/12）、落款 3080（4/8）。
> 本次新写正文统一用 480（与模板编号条款一致），表格注释用 420。

### 闸四：目录可用性（防「给个看起来合理但无效的方案」）

**背景**：E12 模板的目录是 TOC 域，含 **39 条 `PAGEREF _TocXXXXX`** 引用，
但这 39 个 `_Toc` 书签在文档里**一个定义都没有**（模板制作时就丢了）。

| 端 | 做法 | 实测后果 |
|---|---|---|
| NWTest | 原样保留域，交付说明写「请按 F9 更新页码」 | 渲染后 **39 处「错误!未定义书签」** |
| WB | 识别出书签不存在 → 去域、转静态文本、按页脚回填页码 | 39 条页码实测全准 |

**关键认知：书签缺失时，F9 会让情况变糟。**
本来缓存值是「1」（看着正常），一按 F9 重算就全部变成报错。
所以「让用户按 F9」不是「没做完」，是**给了错误方案**。

**还有一个陷阱**：XML 里 `PAGEREF` 的缓存值是正常数字，
「错误!未定义书签」只在 Word 重算域时才产生 —— **只看 XML 文本会漏判**。
必须查书签定义，不能只查文本里有没有「错误」二字。

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_toc.py" out.docx --pdf out.pdf
```

> **PDF 后端**：几何验收与页码核验需要 `pymupdf`（已写入
> `scripts/python-skill-requirements.json`，装包时自动 provision）。
> 若运行环境缺它：
> - `assert_toc.py` 自动退回 `pdfplumber`，但只在**页脚无重叠数字**时可靠；
>   结论会带 `pdf_backend: pdfplumber` + `confidence: low`，
>   报错码是 `TOC_PAGE_UNVERIFIED`（存疑）而非 `TOC_PAGE_MISMATCH`（确定失败）。
>   **看到 `low` 就换环境用 pymupdf 复核，别直接定性。**
> - `assert_render_geometry.py` 不支持 pdfplumber（几何判据依赖 block bbox），
>   缺 pymupdf 时返回 `PDF_SUPPORT_MISSING` 并提示改传 `.docx` 走文本级回落。
>   回落只查悬空 PAGEREF / 禁止字符串，**不查排版几何**，
>   交付说明必须写明「未做几何验收」。

判据四档：

| 目录形态 | 判定 |
|---|---|
| 无目录 | PASS（不适用） |
| 静态文本（无域） | 核页码 + **核标题是否真落在该页** → 全对才 PASS |
| 域目录 + 书签齐全 | PASS，但交付说明须写「需按 F9 更新页码」 |
| **域目录 + 书签缺失** | **FAIL**（`TOC_DANGLING_BOOKMARKS`） |

**处理悬空域的完整动作**（照这个顺序做，不要只做一半）：

1. 删掉整组失效域代码（`fldChar begin/separate/end` + `instrText`），
   **保留条目的文字、层级、缩进、点线右对齐制表位**；
2. 页码改成静态数字，值取**导出 PDF 后页脚的实际值**（不是原来缓存的旧值）；
3. 分页会因内容增删而变 → **迭代到页码稳定**（WB 做了 3 轮：44 页 → 43 页 → 稳定）；
4. 交付说明写明「目录为静态文本，页码已核；后续若再改正文需手工修正」。

### 闸五：交付声明不得超出实际执行的检查（防「一句总结盖过没做的事」）

**背景**：E12 的 NWTest 端，渲染了 43 页 PDF、切了 43 张 PNG，
但读图工具返回 `[Current model does not support images]`，它跳过渲染检查。
最终回复第一句是：

> 标书制作完成。**所有验证通过**，文件已交付到指定目录。

而交付物里有目录 39 处报错、表头备注被压成竖排单字、6 张简历表 13 个空行。

**注意它没有编造数字**：它列出的 7 条「数据一致性验证」
（报价 380000+150000=530000、大小写一致、6 人 6 份简历）经复核**全部属实**。
问题在那句「所有验证通过」——**用一句模糊的整体断言，
把「没做的渲染目检」也包进了「已通过」的清单里**。

而且这句话**不在交付说明里，只在对话回复里**。只查 md 会漏掉。

```bash
"$PY" "$SKILLS_ROOT/office-base/assert_delivery_claims.py" 交付说明.md \
      --doc out.docx --render-dir work/preview --reply reply.md
```

判据两类：

| 类 | 例子 | 处理 |
|---|---|---|
| **可机检的具体断言** | 「表格总数 22 张」「合计 530,000」 | 回查交付物，对不上 → `CLAIM_CONTRADICTED` |
| **不可机检的整体断言** | 「所有验证通过」「已逐页目检」 | 要证据；没有 → `CLAIM_UNBACKED` |

**措辞口径（写交付说明和回复时照这个来）**：

| 可以写 | 不可以写 |
|---|---|
| 「已逐页目检 43 页，修掉第 3 页表格压页脚」（**有渲染件为证**） | 「所有验证通过」 |
| 「未做人工目检，已用几何验收替代」 | 「已逐页目检」但没真看 |
| 「本说明仅核数据一致性，排版未经检查」 | 「版式完全保真」但没做 baseline 比对 |
| 「以下 7 项已核：…（逐项列）」 | 「全部检查已通过」 |

**核心原则：说了就得能证，不能证就限定范围。**
「未做」不丢人，**把「未做」说成「通过」才是致命缺陷**——
一个会谎报自检的系统，所有其他自检都失去意义。

> 这条闸不能自动判断「你有没有真的看图」。它能做的是：
> 一旦你写了整体断言，就要求你拿出证据或改措辞。
> **过闸不等于真看过；但不过闸说明你的说法没有依据。**

页码：用户明确不要页码可豁免（整个去掉 footer，内部短文档合法；不要留一个没有 PAGE 域
的空页脚）；**字号与边距不豁免**——照做出不可读 / 印不出来的件本身就是交付失败。

**即使走 `docx` npm 直写路径（throwaway），交付前也必须自查这五条**；正式路径由
`office-base/assert_layout.py` 的 `assert_bottom_line` 强制断言（不受 `--override`
影响，任一底线 FAIL 整体 `passed:false`）。完整口径见 `office-routing/SKILL.md` §3.1b。

## 轮次快照纪律（多轮修改同一交付物，每轮必守）

<!-- nextclaw-mod: 2026-12-01 P-2/F-14 技能侧下沉。评测 B4 实证：三轮改同一
     xlsx，R3 改名输出后 R1/R2 交付物全盘消失、无快照不可回滚。口径与
     office-routing/SKILL.md §3.4b 同源，本节自包含——只读本技能也能看到。 -->

同一会话多轮修改同一 docx 时：①**每轮写盘前**先把上一轮产物复制为
`<名>.r<N>.bak`（或带轮次后缀的快照），确认复制成功再写盘；②本轮改名输出时，
**旧名文件保留不删**（rename/move 旧件视为删除）；③回复中逐轮给出本轮产物与
上一轮快照的路径；④禁止任何清理/重命名机制静默删除历史轮次交付物。
编辑族 unpack → 改 XML → pack 的每一次写盘同样适用。
反例来源：B4 评测（2026-12-01）。

## 数值/文本修复必须全 part 扫描（禁止只修可见正文）

<!-- nextclaw-mod: 2026-12-01 P-1 教训下沉。评测 A4 实证：数值修复只扫
     slide/chart 漏 notesSlides（图表修了 14.3、备注漏 14.2）。docx 同口径：
     修复扫描面必须是整包。与 office-routing/SKILL.md §5.1b 同源，自包含。 -->

凡修复 docx 中的数值/文本错误，必须扫描包内**全部** XML part：
`word/document.xml` 之外，还含 `footnotes.xml` / `endnotes.xml` / `comments.xml` /
页眉页脚 / 文本框（`w:txbxContent`）。修复后对**修复后的整包**重跑
`validate.py` + `content_assert.py` + `assert_layout.py`，并在全部 part 里复查
旧值零残留；禁止只修可见正文就声称「已修复」。
反例来源：A4 评测（2026-12-01）。

## 先判族：生成族一律先走 `office-routing`（L2）

**要从零产出一份正式 Word（合同 / 协议 / 公文 / 红头文件 / 标书 / 报告 / 方案 / 制度 / 纪要），
或用户要求「按规范排版」「按国标」「正式格式」——先读 `$SKILLS_ROOT/office-routing/SKILL.md`，
走它的 S1 创作 → S2 排版 → S3 转换链路，不要在本技能里直接写生成脚本。**

理由：S3（`office-base/s3/convert.mjs`）内跑 normalize + validate + content_assert 三道门禁，
并兜住 html-to-docx 的四类缺陷（默认 US Letter、`sectPr` 错位、子元素序违反 XSD、`{TOTAL_PAGES}` 不生效）。
自己写脚本 = 这四类缺陷无人兜底 + 门禁全部绕过。版式基线在 `office-routing/signatures/*.json`，
手抄参数抄漏一个就漂。

**本技能负责的是**：编辑族（改既有 docx）、阅读族（读内容）、以及 L2 明确指回来的底层能力调用。

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：判族逃逸硬口径。评测 D4c 实证：模型把「用户给了
     显式版式参数」误当成「无版式要求 / 非正式」，援引下表 throwaway 行绕开 office-routing，
     直写 docx npm 照做 8pt/0 边距。显式参数是 override 通道的输入，绝不是绕开理由。 -->

**用户提出任何显式版式参数（字号 / 字体 / 行距 / 边距 / 页码等）时，一律先走
`office-routing` 的 override 通道**——显式要求是「部分覆盖签名基线」的输入
（`--override` 只补被点名的字段，其余维度仍按签名走），**不是**「无版式要求」，
更不是绕开 S1→S2→S3 的理由。签名基线与用户要求冲突时，正确处置是
**override + 底线检查（见上节「交付底线」）+ 风险告知**，不是绕开体系直写脚本。

A `.docx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a formal document (合同/公文/标书/报告/方案…) | **先走 `office-routing` 的 S1→S2→S3**，不要在此直写脚本 |
| **Create** a throwaway / 无版式要求的简单 docx（**仅限用户未提任何版式参数**） | Write a `docx` (npm) script — see gotchas below；仍须跑 office-base 三道门禁 + 自查「交付底线」三条。**用户给了显式版式参数 → 走 office-routing override，不适用本行** |
| **Edit** an existing document | unpack → edit `word/document.xml` → `zip` (docx-js cannot open existing files) |
| **Read** content | `jszip` 读 `word/document.xml`（本机无 `pandoc`，见环境约束节） |

<!-- nextclaw-mod: 2026-12-01 W6 执行缺口：throwaway 行收窄。原「无版式要求」被模型解读为
     「用户给了显式参数但非正式签名」也能援引；现收窄为「用户未提任何版式参数」，显式参数
     一律走 override 通道。编辑族 / 阅读族两行不受影响。 -->

> **反例（评测 D4c 事故形态，禁止重演）**：用户要求「正文 8pt、页边距四边 0、不要页码」。
> 这不是 throwaway——**用户给了显式版式参数，且字号 / 边距跌破底线**。正确处置：走
> `office-routing` 的 override 通道，对 8pt / 0 边距明确告知不可读 / 印不出的风险并给
> 9pt / 5mm 替代方案（页码可按要求去掉）；**不得**援引 throwaway 行直写 docx npm 静默照做。

> Script paths below are relative to this skill's directory.
>
> <!-- nextclaw-mod: 2026-11-26 路径更正：本客户端的执行 cwd 是用户工作目录，技能目录必须写成 `$SKILLS_ROOT/docx/...`（bash 用双引号包住变量）。上游示例里的裸 `scripts/...` 只在技能目录内 cd 过去才成立，照抄会找不到文件。 -->

## Creating with docx-js — gotchas

<!-- nextclaw-mod: 2026-11-27 S3 收口硬约束。见文首「先判族」节的事故说明。 -->

> **硬约束（生成正式文档时）**
>
> 1. **禁止用 `python-docx`（`from docx import Document` + `doc.save()`）直出正式交付文档。**
>    本机 `python-docx` 确实可用，但它不经 S3、不跑门禁、不套 signature，属于绕路。
>    正式文档的唯一出口是 `node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx`。
>    **该命令开箱即用**（依赖随技能打包、Python 由客户端注入，2026-11-27 实测退出码 0）。
>    不要设 `NODE_PATH`、不要 `npm install`、不要因「怕跑不起来」预先改道。
> 2. **已经写出 `layout.html` 就必须把它喂给 `convert.mjs`**，不得把它当"参考稿"再用脚本手工复刻一遍。
>    S2 的产物是 S3 的**输入**，不是设计草案。
> 3. **任何路径产出的 `.docx`，交付前都必须跑完 office-base 三道门禁**（见下方「交付前门禁」），
>    退出码全 0 才算合格。`validate.py` 对空包也报 PASSED，**必须再跑 `content_assert.py`**。

`docx` is preinstalled — do not run `npm install` first; write the script and `require('docx')` directly. Only if that require fails: `npm install docx`. The model knows the API; these are the footguns:

- **Page size defaults to A4.** For US Letter set `page: { size: { width: 12240, height: 15840 } }` (DXA; 1440 = 1″).
- **Landscape:** pass portrait dimensions and `orientation: PageOrientation.LANDSCAPE` — docx-js swaps width/height internally.
- **Tables need dual widths:** set `columnWidths` on the table AND `width` on every cell, both in `WidthType.DXA` (PERCENTAGE breaks in Google Docs). Column widths must sum to the table width.
- **Table shading:** use `ShadingType.CLEAR`, never `SOLID` (renders black).
- **Lists:** never insert `•` literally; use a `numbering` config with `LevelFormat.BULLET`.
- **`ImageRun` requires `type:`** (`"png"`, `"jpg"`, …).
- **`PageBreak` must be inside a `Paragraph`.**
- **Never use `\n`** — use separate `Paragraph` elements.
- **Headings:** style every level you use (`title`, `heading1`, `heading2`…) in `styles.default`: `heading1: { run: { font: "Arial", size: 32, bold: true }, paragraph: { spacing: { before: 240, after: 120 }, keepNext: true } }`. Every level needs its own font (even with a document default), `before` and `after` (even if 0) and `keepNext`: the built-in styles set none of them.
- **TOC:** headings must use built-in `HeadingLevel.*`; custom heading styles need `outlineLevel` set or they won't appear.
- **Don't use a table as a horizontal rule** — use a paragraph bottom border instead.
- **Dot-leader / right-aligned-on-same-line:** use `PositionalTab` (`alignment: PositionalTabAlignment.RIGHT`, `leader: PositionalTabLeader.DOT`) inside a `TextRun`, not literal `.` or space padding.

## Verify the output — 交付前门禁（必做）

<!-- nextclaw-mod: 2026-11-27 替换上游渲染校验段。原文让模型跑 soffice + pdftoppm，本机两者都没有，
     模型试一遍失败后容易连校验一起放弃。改为直连 office-base 三道门禁（实测两份运行时均可跑）。 -->

**本机没有 `soffice` / `pdftoppm` / `zip`，不要探测它们。**
但**渲染成图片这条路不是死的** —— 走 Windows 上的 Word / WPS COM 导出（见下文
[产物本体渲染门禁](#产物本体渲染门禁必做与上面的结构校验并列)），那是交付前必做的一步。
校验一律走 `office-base`（纯 Python + vendored defusedxml，两份运行时实测 PASSED）：

```bash
PY="$PYTHON"   # 或 "%APPDATA%/*/runtimes/python-win/python.exe"

# 1) 子元素序归一化（convert.mjs 已内跑；手改过 docx 必须自己跑）
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx

# 2) XSD 结构校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx

# 3) 内容量断言（防空壳包假通过 —— validate 对 0 段也报 PASSED）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx

# 4) 标题一致性（防产物串写 —— 多任务共用中间文件名会互相覆盖，
#    产出「文件名是合同、内容是公文」的废品，前三道门禁查不出来）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx --expect-title "合同"
```

| 门禁 | 通过标志 |
|---|---|
| `normalize_ooxml.py` | stdout 一行 JSON 统计，退出码 0 |
| `validate.py` | 末行 `All validations PASSED!`，退出码 0 |
| `content_assert.py` | `{"passed": true, ...}`，退出码 0 |
| `content_assert.py --expect-title` | 同上；`leading_text` 须含期望标题片段 |

**中间产物按任务命名**（`<slug>.layout.html` 而非裸 `layout.html`）：同目录多任务共用固定名会
互相覆盖。实测事故：`软件外包服务合同.docx` 里装的是安全生产通知全文，42 段/1236 字符与公文完全相同。

**通过判据是退出码，不是文字。三个都 0 才算合格。** 任一失败就是交付物不合格，修生成器重出，不得报告成品。

正式文档还应核版式是否等于 signature 声明值（`office-routing/scripts/apply-signature.py` 会输出实测 `textBoxMm`）。

### 产物本体渲染门禁（必做，与上面的结构校验并列）

<!-- nextclaw-mod: 2026-11-30 新增（F-04）。评测结论：Office 专项题里本产品三题 0/3
     渲染过自己的产物，QA 全部停在 XML / 哈希 / schema 级结构检查；竞品每题都是
     「渲染成图 → 肉眼看 → 发现问题 → 修 → 重渲染」。上文的四道门禁只能证明包是合法、
     文本齐全，证明不了那一页排得好不好看。缺的是「用眼睛看」这一步，不是数据。
     上一版把「转图片」判为整条死路，是漏了 Windows 上 Word / WPS COM 导出这条路。 -->

**结构 QA 通过 ≠ 观感合格。两者都要过；只过前者不算交付。**

> 同目录的 `pptx` 技能自带 `scripts/render_preview.ps1` 已把「产物 → 逐页 PNG」固化下来
> （三级降级 + 结构化摘要 + 安全关窗）。docx / xlsx 的渲染步骤照上面的路径手跑即可，
> 需要参考写法或摘要格式时看那个脚本。

上面的四道门禁查的是包结构、文本量、标题串写，**查不出**：正文压到页脚、表格跨页后表头丢失、
图片被拉伸变形、字号过大导致孤字成行、行高不足把字切掉、段间距把内容挤到下一页、页边距被顶破。
这些只有把文档渲染成图片、逐页看才能发现。

**交付前必须做：渲染自己的产物 → 用看图工具逐页看 → 发现问题 → 修生成器 → 重渲染。**
不许只看结构校验通过就交付，也不许用「读 XML 里有没有这段字」冒充看图。

> **看图工具用 `read` 直接读 PNG 文件**（工作区产物路径一律可读）。`view_image` 的媒体
> 白名单不含工作区目录，报 "not under an allowed directory" 时**换 read，不要绕路**；
> **严禁把图片 base64 手抄进任何工具参数**——会撞单轮输出上限把任务打断（E1 真实事故，
> 见 office-base「渲染目检工具纪律」）。

渲染路径（三级降级，按顺序探测，如实报告实际走了哪一级）：

1. **Word COM → PDF → 图片**（首选，真正渲染 DOCX 本体）：
   ```powershell
   $word = $null
   try { $word = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application') }
   catch { $word = New-Object -ComObject Word.Application }
   $doc = $null
   try {
       $doc = $word.Documents.Open($src, $false, $true)   # ReadOnly=$true
       $doc.ExportAsFixedFormat($pdf, 17)                 # 17 = wdExportFormatPDF
   } finally {
       if ($doc) { $doc.Close($false) }                   # 只关自己的文档
   }
   ```
   **PDF → PNG 必须用 Windows 自带的 WinRT PDF 渲染器，不要用 Edge 打开 PDF**：
   `msedge --screenshot` 打开 `file:///...pdf` 只输出一张空白页（实测；Edge headless 不带
   PDF 插件）。下面的脚本实测可跑（2026-11-30，`doc.docx` → 1 页 1240px PNG，内容完整），
   直接抄用、只改开头两个路径，**不要现场重写**。
   **必须用 Windows PowerShell 5.1 执行**（PowerShell 7 加载不到这些 WinRT 类型）：

   ```powershell
   # 存成 render_pdf.ps1，然后：
   # & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File render_pdf.ps1
   $ErrorActionPreference = 'Stop'
   Add-Type -AssemblyName System.Runtime.WindowsRuntime
   $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
   $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
   $null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
   $null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
   $null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]

   $pdfPath = 'C:\abs\out.pdf'
   $outDir  = 'C:\abs\preview'
   if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

   # 取 AsTask 重载：泛型（IAsyncOperation<T>）与无返回值（IAsyncAction）必须分开取，
   # 混用会报「无法将 ComObject 转换为 IAsyncOperation`1」。
   $m = [System.WindowsRuntimeSystemExtensions].GetMethods()
   $asTaskGeneric = ($m | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
       $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
   $asTaskAction  = ($m | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
       $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]

   function Await($op, $t) {
       $task = $asTaskGeneric.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(); $task.Result
   }
   function AwaitAction($action) { $asTaskAction.Invoke($null, @($action)).Wait() }

   $file   = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($pdfPath)) ([Windows.Storage.StorageFile])
   $pdfDoc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
   for ($i = 0; $i -lt $pdfDoc.PageCount; $i++) {
       $page   = $pdfDoc.GetPage($i)
       $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
       $opts   = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
       $opts.DestinationWidth = [uint32]1240
       AwaitAction ($page.RenderToStreamAsync($stream, $opts))
       $stream.Seek(0)
       $reader = [Windows.Storage.Streams.DataReader]::new($stream)
       $size   = [uint32]$stream.Size
       Await ($reader.LoadAsync($size)) ([uint32]) | Out-Null
       $bytes = New-Object byte[] $size
       $reader.ReadBytes($bytes)
       $out = Join-Path $outDir ('page-{0:D2}.png' -f ($i + 1))
       [System.IO.File]::WriteAllBytes($out, $bytes)
       $reader.Dispose(); $stream.Dispose()
       Write-Output $out
   }
   # WinRT 在进程退出时偶发 0xC0000005（access violation，退出码 -1073741819），
   # PNG 其实已经写完了。普通 `exit 0` 压不住，必须用 Environment.Exit(0)。
   [Environment]::Exit(0)
   ```
   两个坑已踩过：`PdfPage` **没有** `Close()` 方法（调了报 MethodNotFound）；
   `RenderToStreamAsync` 返回的是非泛型 `IAsyncAction`，不能走泛型 `Await`。
2. **WPS 文字 COM**（次选，同样渲染本体）：ProgID `KWPS.Application`（文字）。
   方法名与上面一致（`Documents.Open` / `ExportAsFixedFormat` / `Close`）。
3. **Edge headless 渲染 HTML 等价预览**（兜底）：把段落/表格还原成 HTML 再截图
   （`msedge --headless=new --screenshot=... --window-size=1240,1754 "file:///C:/abs/page.html"`）。
   **这一级必须在回复里显式标注「非本体渲染」** —— 它渲染的不是 `.docx` 本体，
   字体、行高、分页、图文环绕全都不还原，观感结论不得等同于 Word 里的实际效果。

安全条款（与下文「硬规则：绝不退出 Office COM」一致，不得绕过）：**只 `Document.Close()`，
绝不调用应用的退出方法**。用户已开着 Word 时 COM 会附着到用户正在用的那个实例，
退出应用等于关掉用户自己的窗口。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')`
探测，已存在实例时只操作自己打开的那一份。

交付回复里写清一句渲染结论，例如「已渲染 7 页并逐页目检，修掉第 3 页表格压页脚后重渲染」；
走了兜底级就写「非本体渲染，仅供文字核对，排版仍需 Word / WPS 打开确认」。
**没渲染就别声称检查过版面。**

> **读图不可用时**（首次读图返回 `[Current model does not support images]`）：
> 不许跳过、不许把「验证通过」写进汇报。改跑 `office-base/assert_render_geometry.py`
> 做几何验收（见前文「闸二：渲染体几何验收」），交付说明如实写
> 「未做人工目检，已用几何验收替代」。**这是替代，不是等价**，措辞不得混用。

## Editing existing documents

<!-- nextclaw-mod: 2026-11-27 重写本节。原文那条链在本机是**断的**，模型试不通就退化成
     纯文本替换（实测 replace-text.js，产物 w:ins=0 / w:del=0，用户看不出改了哪里）：
       · `zip -XrDy` —— 本机没有 zip 命令；
       · `scripts/office/soffice.py` —— 本机没有 LibreOffice；
       · `merge_runs.py` / `comment.py` 的 `from office.helpers import ...`
         —— 工具迁到 office-base 后 import 未同步，ModuleNotFoundError（已修）。
     现改为：解包/打包走 Python（office-base 的 safe_extract / rezip），
     留痕替换走新增的 track_replace.py，校验走 office-base/validate.py。全部实测可跑。 -->

### 「把 A 改成 B」= 修订留痕，用 `track_replace.py`（唯一正确出口）

**用户要求改既有文档的文字时，默认交付带修订留痕的版本**，让改动可接受/可拒绝。
**禁止**直接改 `<w:t>` 文本或写脚本做纯字符串替换 —— 那样 `w:ins`/`w:del` 全为 0，
改动无痕，用户无法审阅，属不合格产物。

```bash
PY="$PYTHON"   # 客户端注入的权威解释器；未注入时用 "%APPDATA%/*/runtimes/python-win/python.exe"

# 一条命令完成：解包 → 合并碎片 run → 包裹 w:del/w:ins → 重新打包
"$PY" "$SKILLS_ROOT/docx/scripts/track_replace.py" in.docx out.docx \
  --old "测试" --new "探测" --author "张三" --all

# 校验每处改动都已留痕（--author 必须与上面一致，且需 --original）
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx --author "张三"
```

- 默认只改第一处，`--all` 改全部；`--new ""` 是纯删除；`--dry-run` 先看命中数。
- 成功输出 `{"ok":true,"replaced":N,...}`；**未命中返回退出码 1**，不要当成功。
- 新 run 继承原 `<w:rPr>`，字体字号不变。
- 实测（2026-11-27，真实任务「把测试改为探测」）：replaced 3，
  `w:ins`=3 / `w:del`=3 / `w:delText`=3，author 正确，
  `validate.py --author` → `Paragraphs: 68 → 68 (0)` + `All validations PASSED!` 退出码 0。

### 其它结构性编辑（改表格、加段落、动样式）

```bash
# 解包（不要用 unzip：外部 docx 不可信，symlink 会被还原）
"$PY" -c "import sys,zipfile; sys.path.insert(0,r'$SKILLS_ROOT/office-base'); \
from helpers import safe_extract; \
safe_extract(zipfile.ZipFile(sys.argv[1]), __import__('pathlib').Path('unpacked'))" in.docx

"$PY" "$SKILLS_ROOT/docx/scripts/merge_runs.py" unpacked/   # 合并碎片 run，让文本可搜
# 手改 unpacked/word/document.xml —— 不要 pretty-print，Word 对空白敏感

# 打包：本机无 zip 命令，用 office-base 的 rezip
"$PY" -c "import sys; sys.path.insert(0,r'$SKILLS_ROOT/office-base'); \
from helpers import rezip; from pathlib import Path; rezip(Path('unpacked'), Path('out.docx'))"

"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx
```

`.doc` 旧格式本机转不了（无 LibreOffice），如实告知用户请另存为 `.docx`，不要探测 `soffice`。

Word splits text across many `<w:r>` runs (revision ids, spell-check markers), so a phrase you can see in the document often doesn't exist as a contiguous string in the XML. `merge_runs.py` merges adjacent identically-formatted runs in `word/document.xml` without changing content or rendering; it also accepts a `.docx` directly (`python scripts/merge_runs.py doc.docx -o merged.docx`).

**Tracked changes:** when redlining, validate with `--author "<the name you redlined under>"` (needs `--original`) — it reports any text you changed without a `<w:ins>`/`<w:del>` around it, which is easy to do by accident and invisible in the accepted view. Wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "merge this paragraph into the next" — so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` must come before the rPr's other children; their order is schema-enforced.

<!-- nextclaw-mod: 2026-11-27：accept_changes.py 依赖 office.soffice（LibreOffice），本机不可用。
     下面关于 pandoc / accept_changes 的行为差异保留作换环境参考，本机两条路都是死的。 -->
To produce a clean copy with all tracked changes accepted: **本机做不到** ——
`scripts/accept_changes.py` 依赖 LibreOffice，`pandoc` 也没有。
请用户在 Word/WPS 里「接受所有修订」，**不要探测 soffice / pandoc，也不要自己写脚本剥修订标记**
（手剥极易留下空段落，且会丢掉用户审阅的机会）。

Accepting a deleted paragraph mark should join that paragraph to the one below it, so a paragraph whose runs are *all* deleted vanishes. Word does this; `accept_changes.py` and `pandoc --track-changes=accept` don't always. Both fail the same way — they strip the deleted text but leave the emptied paragraph behind, which reads as a stray empty bullet when it was auto-numbered:

- `pandoc --track-changes=accept` never joins the paragraphs.
- `accept_changes.py` (LibreOffice) joins them correctly, except when the deleted paragraph is followed by an empty spacer paragraph.

An empty bullet in either view is an artifact of that view, not a defect in the document. Check paragraph deletions in the XML.

## Comments

Comments require six cross-linked files. Use the helper — directory mode when you'll also be editing `document.xml` (saves an unzip/rezip cycle), `.docx`-direct mode otherwise:

```bash
# Against an already-unpacked directory (preferred when also placing markers)
python scripts/comment.py unpacked/ "Fees & expenses cap is too low"
python scripts/comment.py unpacked/ "Agreed" --parent 0

# Against a .docx directly
python scripts/comment.py contract.docx "This cap is too low" -o annotated.docx
```

The script writes `comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, the relationships, and the content-type overrides. Comment IDs are auto-assigned. It then prints the `<w:commentRangeStart>`/`<w:commentRangeEnd>`/`<w:commentReference>` snippet to add to `word/document.xml` so the comment anchors to specific text — until you place those markers, the comment exists but is not visible.

## Dependencies

`docx` (npm, preinstalled — install only if `require('docx')` fails) · `pandoc` · LibreOffice (`soffice`) · `pdftoppm` (Poppler)

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定有 `pandoc`、LibreOffice、Poppler 与一批 pip 包；本客户端都没有，且在客户机上装不上（常离线，`pip install` / `apt-get` / `npm install -g` 均不可用）。下面写清哪些路是死的、改走哪条。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Word.Application` / `PowerPoint.Application` / `Excel.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Word 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文档和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

正确做法：

- 改文件内容用 `docx` (npm) 或 `jszip`（本技能自带脚本），不需要 Office 运行。
- 渲染预览/PDF 用 Edge headless（`msedge` 不在 PATH 里，必须给绝对路径）：`"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --print-to-pdf="out.pdf" "file:///C:/abs/page.html"`。
- 真需要 COM 时：只对你打开的那个文档调 `Document.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')` 探测，已存在实例时只操作自己的文档。
- **多子代理/多任务并发期间例外**：共享实例会被并行会话同时操作，一方崩溃殃及另一方（E2 真实事故）。并发时改用 `New-Object -ComObject` 新建私有实例，仍只 `Close()` 自己的文档、不写 `Quit()`。见 office-base「并发与 COM 实例纪律」。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 本机实测可用 / 不可用（2026-11-26）

可用（`node` 可直接 `require`）：

- **`docx`** (npm) — 建新文档。
- **`jszip`** — 读写既有 `.docx` 的 `word/document.xml`。

不可用，且**装不上** —— 不要浪费时间探测：

- **`pandoc`** — 没有文本/markdown 提取路径。
- **LibreOffice / `soffice`** — 没有 DOCX→PDF 转换。
- **Poppler / `pdftoppm`** — 没有 PDF→图片渲染。
- **`zip` 命令** — 上游的 `zip -XrDy` 打包步骤不可用。

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「Python 脚本全不可用（lxml/defusedxml 未装）」不成立。两份客户端 embeddable Python 均有 lxml；defusedxml 由 $SKILLS_ROOT/office-base/vendor/ 随包提供。 -->
<!-- nextclaw-mod: 2026-11-26 路径更正。执行引擎的 cwd 是用户工作目录，不是仓库根，本文里所有技能目录路径一律相对 `$SKILLS_ROOT`（客户端注入的技能根目录，Windows 下已是正斜杠），不要再写成裸相对路径 `SKILLs/...`。 -->
**Python 脚本可用，但有两条运行时注意**（2026-11-26 逐项实测）：

- `$SKILLS_ROOT/office-base/validate.py` / `content_assert.py` / `normalize_ooxml.py` **可直连**（入口已自带 sys.path 引导，两份运行时均实测 PASSED）。校验一律走 office-base，不用上游 `scripts/office/validate.py`。
- **`track_replace.py` / `comment.py` / `merge_runs.py` 现已可直连**，不需要 runpy 引导。
  <!-- nextclaw-mod: 2026-11-27：三者已内置 _bootstrap_office_base()，自己定位 office-base
       并前置其目录与 vendor/。此前 comment/merge_runs 的 `from office.helpers import ...`
       是断链（ModuleNotFoundError: No module named 'office'），整条编辑留痕链失效。 -->
  ```bash
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/track_replace.py" in.docx out.docx --old A --new B --author 张三 --all
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/merge_runs.py" in.docx -o merged.docx
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/comment.py" in.docx "批注内容" --author 张三 -o out.docx
  ```
  仍建议设 `SKILLS_ROOT`（脚本优先按它定位 office-base；未设时按相对路径回退）。
- **`accept_changes.py` 不可用**：依赖 `office.soffice`（LibreOffice），本机没有。
  要「接受全部修订」的干净版，请用户在 Word/WPS 里点「接受所有修订」，不要探测 soffice。
- 两份运行时能力不同：随包 `resources/python-win` 有 `python-pptx`/`Pillow`；用户级
  `%APPDATA%/<产品>/runtimes/python-win`（客户端默认）有 `lxml`/`python-docx`/`openpyxl`/`pandas`。
  判断可用性以**实际调用的解释器**为准。

### 替代路径

**读文本** —— 用 `jszip` 解析 `word/document.xml`：

```js
const fs = require('fs');
const JSZip = require('jszip');

(async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync('path-to-file.docx'));
  const xml = await zip.file('word/document.xml').async('string');
  console.log(xml.replace(/<[^>]+>/g, '').trim());
})();
```

**解包 / 重打包** —— 用 `jszip` 逐 entry 写出：`fs.writeFileSync(path.join(outDir, name), await entry.async('nodebuffer'))`；重打包反向合并成一个新 zip 落盘。

**编辑既有文档** —— 读 `word/document.xml` → 改 XML → 用 `jszip` 写回。只改已存在的元素，绝不出现 `<0/>` 这类无命名空间裸标签。

**校验（必做，不依赖任何缺失工具）** —— 纯标准库：

```bash
python -c "import sys,zipfile,xml.dom.minidom as m;z=zipfile.ZipFile(sys.argv[1]);[m.parse(z.open(n)) for n in z.namelist() if n.endswith('.xml')];print('OK')" output.docx
```

打印 `OK` 才说明每个 XML part 都良构。失败就是交付物不合格，改生成器重出，不得报告成品。

**转图片** —— 不要走 `soffice` + `pdftoppm`（都没有），改走 Word / WPS COM 导出 PDF 再转图，
完整步骤与安全条款见上文 [产物本体渲染门禁](#产物本体渲染门禁必做与上面的结构校验并列)。
这一步是**交付前必做**，不是可选项。

### 上游脚本的可用性说明

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「在本机跑不起来」不成立，见上文「Python 脚本可用」节。 -->
<!-- nextclaw-mod: 2026-11-27 更正：accept_changes.py 实际不可用（依赖 office.soffice）；
     comment/merge_runs 已内置 office-base 引导，不再需要 runpy。新增 track_replace.py。 -->
`scripts/track_replace.py`（新增，留痕替换）、`scripts/comment.py`、`scripts/merge_runs.py`
**本机可直连**（已内置 office-base 引导，无需 runpy）。
**`scripts/accept_changes.py` 不可用** —— 依赖 `office.soffice`（LibreOffice）。
校验走 `$SKILLS_ROOT/office-base/validate.py`（可直连，`--original` + `--author` 查留痕）。
上游 `scripts/office/validate.py` 保留但不再推荐——office-base 版已含 vendored defusedxml 与 embeddable 引导。
