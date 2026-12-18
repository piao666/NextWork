---
name: office-base
description: OOXML 共享底座(校验/归一化/内容断言/几何)。供 docx,pptx,xlsx 技能内部调用(pdf 仅用 validate.py 的头尾检查),不直接面向用户,用户不应单独触发。
---

# office-base

OOXML 文档四类确定性工具的共享底座。**这不是用户技能**,docx/pptx/xlsx 通过相对路径调用本目录脚本,避免重复携带 XSD 与校验器。

> **对 `pdf` 只有一项能力:`validate.py` 头尾健全性检查。** PDF 非 OOXML,`content_assert.py`/`assert_layout.py`/`normalize_ooxml.py` **都不接受 `.pdf`**(实测 `unsupported extension: .pdf`);pdf 只用 `validate.py`(+`preflight.py`),不享有与 docx 同级门禁栈。

## 何时使用

仅当上层技能需要以下能力时调用:
| 需求 | 入口 |
|---|---|
| 交付前校验 XML 合规 | `validate.py` |
| 修 XSD sequence 顺序错误 | `normalize_ooxml.py` |
| 防"空包假通过" | `content_assert.py` |
| DOCX 版式断言+底线(DOCX交付前必跑)| `assert_layout.py` |
| xlsx 版式门禁:网格线/隔行底纹/冻结/字体/字号(xlsx交付前必跑)| `assert_sheet_layout.py` |
| 存盘前查 WPS 单元格图片丢失风险 | `xlsx_probe.py` |
| 算版心、查 rels 指向 | `geometry.py`(import)|
| 填模板:防"数据没有却自己填" | `assert_field_sources.py` |
| 不能看图:几何验收替代目检 | `assert_render_geometry.py` |
| 含目录:防悬空书签/页码错 | `assert_toc.py` |
| 写交付说明前:防"一句总结盖过没做的事" | `assert_delivery_claims.py` |
| 从既有件提取版式(未给参数)| `extract_layout_facts.py` |

## 参考文件与何时必读(按需读,禁止默认先读全部)
路径相对 `$SKILLS_ROOT/office-base/`;除必读触发外仅需细节时按节读,不预读全部:
- **`references/delivery-fidelity-checklist.md`(完整权威断言表)**:任务触发 S1/S2/G/H/SIG 任一行、写交付说明或汇报"检查通过/目检/保真/已验收"、按所选 DOCX 签名核对前,**必须整篇读并逐条执行**;完整 21 条+SIG-1、计数/边界以它为准。
- **`references/scripts-reference.md`(脚本手册/目录)**:仅查完整选项、输出/JSON、13/15项明细、X1–X7含义、五件套示例、geometry import、目录树时按节查;默认路径/门槛在本文件。
- **`references/environment-and-selfcheck.md`**:仅查依赖/vendor 引导、smoke/gate_probe 全命令与六态/反向案例、preflight 三来源/判定细节时读;硬规则见「依赖」。
- **`references/history-and-incidents.md`**:仅需规则由来/事故背景数值/判断同类时读;历史非门禁,不得当步骤执行。
- **`references/e12-bid-failures.md`**:真实标书失败 few-shot,非规则;仅对照案例/判断同类缺陷时按需读;判据以本入口硬规则及 `references/delivery-fidelity-checklist.md` 完整权威表为准。

## 脚本清单与硬门槛速查
脚本在 `$SKILLS_ROOT/office-base/`;完整参数/输出/断言明细见 `references/scripts-reference.md`(按需查)。
- **`validate.py`** `python "$SKILLS_ROOT/office-base/validate.py" <file>`:能力 docx/dotx 13项、pptx/potx 15项、xlsx/xltx 仅XML良构、pdf 仅头尾;exit 0过/1校验失败/2用法或文件错;XSD离线(含Dublin Core),禁联网取schema。`--auto-repair`仅工具能力,纪律见「注意」;旧包报错见手册。
- **`normalize_ooxml.py`** `python normalize_ooxml.py <in.docx> <out.docx>`:仅修XSD sequence乱序(不修类型/非法属性值),输入输出须不同路径(同路径拒绝,exit 2)。
- **`content_assert.py`** `python content_assert.py <file>`:必与validate配套(上游对空包假通过);默认docx/pptx `parts≥8,paragraphs≥1,text_chars≥1`,xlsx `parts≥5,text_chars≥1`;exit 0过/1不达标/2用法错。
- **`content_assert.py --baseline`** `python content_assert.py <产物.xlsx> --baseline <原.xlsx>`:`media`、`xl/drawings/drawing*.xml`、`xl/charts/chart*.xml`数只增不减,原有`xl/cellimages.xml`须仍在(防丢件计数检查,不做范围外 part 逐字节/哈希比对);任一减少即`passed:false`/`actual.baseline_diff`/exit 1;仅xlsx族(docx/pptx exit 2);可叠加`--min-parts`/`--expect-title`,全过才PASS。
- **`xlsx_probe.py`** `python xlsx_probe.py <file.xlsx>`:动保存前查WPS单元格图(`DISPIMG`+全局`xl/cellimages.xml`+`xl/media/*`);openpyxl/SheetJS全量重写会全丢;单行JSON,exit 0(风险在`warnings`)/1打不开。**`warnings`非空→只能保part(应用内编辑器/zip级只增不改),保存后必跑`content_assert.py --baseline <原文件>`。**
- **`assert_layout.py`** `python assert_layout.py <file.docx> --signature general-doc [--json]`:`--signature`必填`general-doc`/`contract`/`bid`/`gongwen`;断言字体/字号/行距/段距/缩进/页面几何并强制执行`bottomLine`(正文≥9pt/四边≥5mm/页码域有效/可打开)。`--json`无值直接输出单行JSON;`--override`仅收JSON字符串,须与office-routing `apply-signature.py --override`同补丁,底线不接override;exit 0全过/1有FAIL/2用法或包损坏,SKIP非失败,`FAIL 0`可交,跌破不得交付。**任何生成或文件级写出的DOCX交付前必跑**(含直写/降级),底线不受签名/通道影响。
- **`assert_sheet_layout.py`** `python assert_sheet_layout.py <file.xlsx>`:默认`general-sheet`;X1微软雅黑、X2正文11pt、X2b字号≥9pt底线(不接override)、X3 `showGridLines=0`、X4/X4b表头`F2F2F2`加粗、X5 `F7F9FC`隔行偶数数据行、X6冻结首行(`pane state=frozen,ySplit≥1`)、X7指定列每格`<f>`(需`--check-formulas --formula-column 金额`)。`--json`必须带文件路径(无值exit 2);`--override`仅JSON字符串,改既有文件以原约定为准(`override.existingFileConventionsWin`),用户显式要求才override。exit 0全过/1有FAIL/2用法或包错。**任何新建xlsx交付前必跑**;文件级按专属规则,渲染目检(压字/截断/变形)互补。实际`excel_edit` live仅在该格式当前放行且适用边界内按工具结果与XLSX规则执行,不自动套新建门禁;XLSX强制渲染不因通道取消。
- **`geometry.py`**(import):`Docx("a.docx")`的`page`从`sectPr`实算版心,`rels("document")`查指向;缺`sectPr`时`page=None`不抛错;不硬编码`14.65cm`等魔法数字;示例见手册。

### 交付自检五件套(2026-12-04 新增)
`assert_field_sources.py`/`assert_render_geometry.py`/`assert_toc.py`/`assert_delivery_claims.py`/`extract_layout_facts.py` 对应 H-1/H-2/H-4/H-5/H-3。**完整通用判据见 `references/delivery-fidelity-checklist.md` H-1~H-5,真实案例按需看 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`**;参数/示例见手册。**共同约定**:exit 0 过/1 不达标/2 用法或文件错;stdout 单行 JSON(`passed`/`code`/`actual`),以退出码为准非文字。**PDF 后端**:优先 `pymupdf`;缺它 `assert_toc.py` 退 `pdfplumber`(`confidence: low`),`assert_render_geometry.py` 返回 `PDF_SUPPORT_MISSING` 并提示改传 `.docx` 走文本级回落;`pymupdf`实测可用。

## 依赖

- Python 3.11(随包 `resources/python-win` 实测 3.11.9;旧文档 3.12 是笔误)。**脚本兼容下探到 Python 3.9**:`SKILLs/**/*.py` 已去掉 `match`(3.10+ 语法)并给 PEP 604 注解补 `from __future__ import annotations`,故 macOS 系统 Python 3.9 也能跑 `preflight.py`/`validate.py`/`qa_deck.py` 等(回归见 `office-base/test_py39_compat.py`);但 `lxml`/`openpyxl`/`xlsxwriter` 等仍按 `preflight.py` 的 `recommended_python_for` 选带包的解释器。
- `lxml`(必需,XSD 与树操作都靠它)。
- `defusedxml` **已随包 vendored 在 `vendor/`**,无需 pip 安装。`validate.py` 在 import 前把 `vendor/` 插入 `sys.path`;自行调用 `validators/` 或 `helpers/` 子模块时须同样确保 `vendor/` 在 `sys.path`,否则 import 会找系统包。

### smoke.py / gate_probe.py — 文档-实现一致性自检（改文档后必跑）

**非交付门禁,是改完SKILL.md后的验文档工具**。smoke.py验各脚本能否按应有方式加载(--help/空跑),改完任一SKILL.md后必跑、无需样本;gate_probe.py验门禁脚本按**文档参数形态**能否出结论,改了门禁调用示例后跑、需样本产物。**必须用随包Python**(系统Python缺包会假失败):

```bash
PY="$SKILLS_ROOT/../resources/python-win/python.exe"
"$PY" "$SKILLS_ROOT/office-base/scripts/smoke.py"
"$PY" "$SKILLS_ROOT/office-base/scripts/gate_probe.py" --docx out.docx --xlsx out.xlsx --pptx deck.pptx --pdf out.pdf --outdir .
```

smoke.py六态仅OK/NO_HELP正常;NEEDS_BOOTSTRAP缺sys.path引导→文档必须写引导、不裸跑;MISSING_DEP缺包装不上→标注本机不可用+替代路径;ENV_LIMIT宿主权限拒绝→环境问题非脚本缺陷,真机复验;OTHER优先查。--only/--update、六态表/反向案例见`references/environment-and-selfcheck.md`。两者为Windows+随包Python+真样本本地开发工具;CI(ubuntu)无这些Office依赖,build-skills只验打包不验可执行性。

### Python 解释器:唯一权威是 `preflight.py` 的输出

常有**2份以上**Python:客户端用户级`%APPDATA%/*/runtimes/python-win/python.exe`(**优先**,可写任意用户目录,模块较少);随包`<安装目录>/resources/python-win/python.exe`(模块全,**只能写仓库内目录**,写用户目录报`PermissionError`);`$PYTHON`/`$LOBSTERAI_PYTHON_ROOT`(引擎注入时权威)。**判定(不猜、不写死产品名)**:
1. 先跑`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`;通配`%APPDATA%/*/runtimes/...`+安装盘符扫描发现全部候选。
2. 看`recommended_python_for.<模块名>`,任一解释器带该模块即用其路径;**全部解释器都缺该模块**才走替代(如降级SheetJS)。
3. 写路径用通配`%APPDATA%/*/runtimes/python-win/python.exe`,不写`%APPDATA%/NextWork/...`或`NextWorkTest/...`。
4. 已有`$PYTHON`直接用,它是引擎实际选定者。

**绝对不要**:裸`python`(PATH上可能版本不对或缺`lxml`);现场`pip install`/`npm install`。

## 推荐调用顺序
**DOCX正式路径(office-routing,固定不可换序)**:
```
生成 → normalize_ooxml.py → validate.py → content_assert.py
     → apply-signature.py(office-routing)→ assert_layout.py → 交付
```
**任何生成或文件级写出的DOCX交付前(含直写/兜底)必须跑底线**:
```bash
python "$SKILLS_ROOT/office-base/assert_layout.py" <产物.docx> --signature general-doc --json
```
`bottomLine`(正文≥9pt/四边≥5mm/页码域有效/可打开)不受`--override`影响,`run()`无条件执行;跌破即FAIL,不得交付。不走routing的直写用`general-doc`兜底,底线同样生效。顺序不可颠倒:断言须在最后写盘后、apply-signature.py之后,验补丁后成品。
**整包复验与多轮门禁**:文件级生成/编辑需复验时,content_assert.py --baseline与assert_layout.py须验修复后整包(最后写盘后的完整产物),非旧件或只抽查被改part;多轮文件级产物按各格式门禁逐轮复验,不只验最后一轮。轮次见「轮次快照与历史保全」;完整保真判据/作用域见 `references/delivery-fidelity-checklist.md`。生成/文件级检查不外推到正常内置live(按工具结果、支持能力与各格式专属规则)。

## 编辑交付通道（跨格式：xlsx / docx / pptx）
按是否改已有文件/工具真实能力/写盘方式分通道,三格式共用;操作名以当前声明为准。本处为通道、命名与声明唯一规范源,各格式只留自己的操作与专属门禁,不另立兜底口径。
- **A. Live原地(格式当前适用范围内优先)**:已有目标、内置编辑器可打开接管;请求在已声明能力与格式当前验证/放行范围内且未被保护阻断。边界以各格式为准:Word/PPT沿各自规则;XLSX宿主尚未验收,仅按该技能证据边界条件性选简单live,不把复杂簿当已放行/已保留。用word_edit/ppt_edit/excel_edit正常就地保存,保留原文路径自动保存;不标_fallback、不写【兜底交付】、不脚本另存。回复实际保存文件与变化对象/状态、本轮写前快照实际路径;失败/只读/部分失败/待核对如实写。
- **B. Planned文件级**:从零生成;用户主动选文件级;需修订留痕/批注/页眉页脚/母版/主题XML等内置做不到的改动;格式验证边界明确分流文件级的类别;或按规则选非live新文件。用正常业务名输出新文件,默认不覆盖原件,不用_fallback/【兜底交付】。track_replace.py出修订留痕新文件是典型planned非降级。仅用户明确要求改原文件且方法安全、先备份时脚本才可改原件。回复文件级方式、为何非live、新文件实际路径、原件是否保持、做了哪些验证。语义/内容差距过大按质量底线拒绝,不包装成功。
- **C. Fallback降级兜底**:本应且本可试live,但工具确未提供/不可用、超能力闸、允许重试后仍打不开等非保护原因,且文件级能完成同一目标。从稳定副本或未污染原件另存<原名>_fallback.<原扩展名>;冲突追加-2/-3占新名,绝不覆盖原件或历史。正常新生成/主动planned不得冒充。回复首行固定【兜底交付】,随后实际路径、可复核具体原因、实际方式;路径字面读回。适用下方「兜底交付约定」。
- **X. 保护阻断(不产生绕行输出)**:目标段落有pending tracked revisions;权限/安全只读、禁操作、强制校验拒绝;必需输入缺失等。不写盘、不自动接受/拒绝/删除修订、不清理批注、不以解包重写绕过,不称允许降级。仅目标受保护时,同批其他可编辑目标仍按实际结果处理。回复被阻断目标、具体保护原因、合规下一步(改选可编辑目标、由用户处理保护状态等)。不推荐当前构建不存在的resolve能力或不可用tracked模式。
**三条边界。**①内置不声明支持的结构需求(修订留痕、改母版/主题XML)或已分流文件级的类别属planned,不先试必败live再宣布fallback;"本应live却因大小闸/未挂载/打开失败等非保护限制"才是真降级。②live失败/超时先重读实际文件/结果:word_edit批量可能部分已生效,不假定整批回滚;已生效部分先记录、保留可恢复状态,确需文件级兜底从稳定副本生成,不拿半改文件静默覆盖。PowerPoint/Excel声明无效批次整批不应用、每批一次撤销,但超时与保存异常仍须核对;一次undo不替代跨轮快照/自动备份。③"保留未触碰内容/格式、主题等"是设计口径,非对损坏输入或所有特性的无限保证;成功/失败/是否保存只依实际工具状态(applied/proposed/outcomes等)与必要读回,不夸称完美保留。

## 轮次快照与历史保全（xlsx / docx / pptx）
三格式live与文件级输出均适用。属助手时序纪律,不承诺运行时自动版本库/事务回滚。
1. **按交付轮非每次工具调用**:一次向用户交付可打开产物的回合为一轮;同轮多次调用/批量edits/失败后同轮修正重写不重复编号,不为未交付中间稿另建备份;下一轮写盘前才产生下个rN。快照复制写盘前磁盘真实状态,含上轮部分失败后的产物。
2. **命名**:直接放产物同目录(不隐藏子目录)。改已有交付物:首次写盘前原件复制<名>.r0.bak;第N≥1次后续交付轮写前将上一轮产物复制<名>.rN.bak。<名>为不含扩展名业务名,原扩展名插在扩展名前(报价单.r0.bak;报价单.xlsx.r1.bak错)。不覆盖/挪藏既有备份;编号占用取下一未占用序号并回报实际路径。**从零新建**首轮写前无对象可复制,直接写新文件,不伪造r0/预建rN;下一交付轮写前复制<名>.r1.bak。
3. **逐轮回报实际路径**:已有文件首轮写前生成r0,回复列实际原件、生效输出与r0;第二轮写前r1,回复列r1,依次类推。从零新建首轮列生效输出,第二轮起列写前快照rN。多产物逐一对应;不只称"已备份"不给路径,不列未创建备份。
4. **历史只增不删**:任何清理不得擅自删除/移走隐藏/覆盖原件、.bak、旧轮输出或历史;仅用户明确授权且目标确定时可清理,并列明删了什么。符合适用范围的live自动保存是正常通道,同样不授权抹历史;快照也不授权文件级脚本覆盖用户原件。
专属边界:XLSX文件级脚本默认另存新文件,快照非直接覆盖原件许可;用户明确要求文件级就地改须先备份且方法允许。DOCX修订留痕等文件级输出也每轮写前留档;不把rN误解为仅脚本通道需要。

## 兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）
> 仅「编辑交付通道」C的真实降级适用;正常新生成、主动planned、修订留痕、live自动保存不用;保护阻断不是兜底。
仅已有文件本应且本可试live,却因未提供/不可用、超能力闸、重试仍无法打开接管等非保护限制,且文件级可完成同一目标,才**允许**降级。须同时满足四条,**缺一不合格**:
1. **文件名 `_fallback`**:从稳定副本另存 `<原名>_fallback.<原扩展名>`;冲突追加`-2`/`-3`占新名;不覆盖原件/历史/正常交付名。
2. **回复首行声明**:【兜底交付】,含实际路径、可复核具体降级原因、实际方式。
3. **路径字面一致**:声称与实际落盘逐字符相同;交付前用同一路径串读回。
4. **差距过大可拒绝**:结构保真/就地编辑语义无法满足时说明取舍并拒绝,不硬凑文件。
首行固定格式(跨三格式,只换尖括号):
```
【兜底交付】本文件非编辑器live产物,实际经 <保part重写|zip级只增不改|从零重建|定点OOXML改写|脚本另存新产物> 生成;
降级原因:<具体到可复核的事实,如「桥接无应答,工具连续超时60s」>。
交付路径:<与实际落盘逐字符一致的路径>
```
按实际方式汇报,不把planned硬套"降级成功"。原因须可复核,"环境限制""不可用"等空话视为未声明。**禁止跨任务、跨产品目录复制既有产物充当本题交付物**(正/反例见`references/history-and-incidents.md`)。
**兜底DOCX同样必须过底线**:交付前 `python "$SKILLS_ROOT/office-base/assert_layout.py" <产物.docx> --signature general-doc --json`,确认`bottomLine`(正文≥9pt/四边≥5mm/页码域/可打开)无FAIL。跌破须在【兜底交付】声明**写明具体维度、风险与用户确认情况**(是否告知/明确坚持),不得静默交付;字号/边距跌破原则上拒绝(office-routing §3.1b不豁免)。
各格式可更严(如xlsx保part门禁),但**不得放宽**四条。

## 交付保真检查清单（按作用域）
**本节仅稳定锚点+速查;完整权威断言表:`$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`。触发任一情形必须整篇读并逐条执行:任务触发S1/S2/G/H/SIG任一行;写交付说明或汇报"检查通过/目检/保真/已验收";按所选DOCX签名核对前。仅查特定行可只读该行及边界,不得默认省略。** 下表为高频硬门槛速查;完整断言/计数/边界以权威表为准,不取代各技能命令;有脚本以退出码/输出为准,模型/人工项留核对依据,不写成"程序已判"。
- **S1源内容保真**(模型/人工;源定稿后、排版前):原文无的事实一字不加,人名/负责人/地点/日期/编号/状态以原文为准,未指派/完成/注明不补成事实,缺年份等保留并注明;不加条件、不改起算点/期限,行业惯例等新增单列标"补充条款";自查逐句如实,称无改动前核对条件词,失实按编造;"可筛选"跟踪表/清单须实带autoFilter或tableParts(DOCX表不行用XLSX,交付前解包确认)。
- **S2 HTML排版约束**(模型/人工;排版后、转DOCX前):layout.html禁display:flex/grid、float、var(--)、em/rem;图片在段落内、data:image base64、宽≤540px;并排用表格;signature必需字段齐全;footer.html含PAGE与TOTAL_PAGES且页码可解析。
- **G DOCX生成五道门禁**(生成/计划内文件级手改;不套正常live;仅DOCX):G-1手改必亲跑normalize_ooxml.py并用其结果验后续;G-2 validate.py过XSD/结构;G-3 content_assert.py防空壳;G-4 --expect-title防标题串写;G-5补丁后成品跑assert_layout.py --signature逐维过(含不可override底线)。
- **H五道硬闸**(源自DOCX;H-1/3/4/5按触发,交付前逐条查权威表):H-1外部数据填模板:交付前交字段来源表data/template/inferred/blank;inferred默认不通过,仅任务卡明确授权逐字段白名单;blank逐条列;assert_field_sources.py。H-2 DOCX需读图验收或模型不能读图:能读图逐页看;不能读图改用机器几何判据,不得跳过/虚称,可视与几何替代不得互冒,只报实际覆盖;assert_render_geometry.py先--baseline,无PyMuPDF按提示换输入。H-3从参考件提版式:语义分组取主流值,占比<80%须再分子类并报分布,表格文字单组;extract_layout_facts.py。H-4含目录/指导修目录:交付即可用,按无/静态/域+书签齐全/缺失分支;悬空域不得让用户按F9了事,修后核实际页码/书签;assert_toc.py(pdfplumber回退confidence: low须复核)。H-5写说明/汇报:不得超出实际检查,可核断言与交付物一致,整体断言须有证据否则限定/改写;assert_delivery_claims.py须同查说明与对话回复。
- **SIG-1签名动态清单**(选定签名后、交付前):signatures/<id>.json checklist逐项过;机械项配assert_layout.py;语义项(条款编号连续/金额大小写/日期/逐字字段)人工/模型逐条读,不跳。
**计数/边界**:固定S1四+S2七+G五+H五=21条,另加动态SIG-1。S1/S2/G/SIG源自Word生成,不外推XLSX/PPTX;G不套正常live。H-1/3/4/5按触发,其他格式同类沿用原则但不冒用DOCX工具。**H-2几何替代仅DOCX可视验收;XLSX仍按专属规则强制渲染与门禁;PPTX必须跑qa_deck.py并按条件原生渲染区分结构/几何通过、原生视觉复核、未做原生视觉,本矩阵不新增强制取图。** 三格式专属探查/保part/公式重算/版式签名/渲染归各格式;跨格式共享编辑通道、轮次快照、真实降级、如实声明。

## 渲染目检工具纪律（跨格式共用）

只规定**已按适用规则渲染、需要看图时**的读图/用工具,不新增强制门槛:DOCX/XLSX强制取图按各技能,PPTX仅原生视觉复核时用。渲染PNG/JPEG逐页目检,**只用`read`直接读图片文件**:
```
read {"path":"<产物目录>/preview/page-01.png"}
```
**不打扰桌面红线**(本地产物预览/截图):只用各格式专用脚本或**后台无头 CLI**(有预检字段用`system.headless_browser.path`);禁交互式`browser`/`computer-use`、可见/最小化/抢焦点窗口或切桌面;禁为本地产物起`http.server`等本机 HTTP 服务供截图/展示。无可用无头路径则跳过取图,如实写未渲染/未目检,不阻断交付,不冒称视觉通过。
**禁止绕路**:❌手抄base64进`view_image` data URI(几十KB占满单轮输出,length截断,**任何情况下严禁手抄**);❌起本机HTTP服务喂`view_image` URL(SSRF拦回环);❌`not under an allowed directory`后重试(白名单不含工作区,**换read不换姿势**)。`view_image`仅限图片本在其白名单目录。

## 并发与 COM 实例纪律（跨格式共用）

- **多任务/多子代理并发期间,COM一律`New-Object -ComObject`新建私有实例**;用完只`Close()`自己打开的文稿/工作簿并释放引用;**仍不得`Application.Quit()`**(Office COM单实例服务器,New-Object也可能附着用户活实例;执行层会拒绝创建+Quit同命令,见各格式「硬规则」)。`GetActiveObject`抓共享活实例仅限确认全机只有本会话操作Office的单会话。
- 共享实例任一方`Quit`/崩溃会杀死其他会话操作;症状`0x800A01A8`对象丢失、`0x800706BE` RPC失败、`0x800706BA` RPC服务器不可用。见三码先疑并发争用,不反复重试同一实例。
- 重算/导PDF等短操作优先zip级方案或独立实例;编辑器桥接超时按各技能降级阶梯走,不在同一COM实例无限重试。

## 注意

- 上游校验器对**空包假通过**,永不只跑`validate.py`就交付。
- `--auto-repair`会**原地修改**输入(打包文件直接写回)。这是**工具能力**非**任务纪律**:交付任务「不得覆盖用户源文件」(docx/xlsx均有)优先——不要为修xml:space改源文件。正确顺序:另存副本→对副本`--auto-repair`→校验→交付副本。确需原地修先备份,并在交付说明写明改了什么。
- xlsx/pdf分支能力远弱于docx/pptx,报告不要称「已XSD校验」。
- 编辑器路径降级走兜底时,四条兜底约定(`_fallback`文件名/首行声明/路径字面一致/差距过大可拒绝)逐条适用,见「兜底交付约定」。
- 本目录schema与校验器来自anthropics/skills(Apache-2.0),修改处见NOTICE。
