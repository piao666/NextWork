---
name: pptx
description: "Use this skill any time a .pptx or .potx file is involved in any way - as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx or .potx file (even if the extracted content will be used elsewhere, like in an email or summary); editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates (.potx), layouts, speaker notes, or comments. Trigger whenever the user mentions \"deck,\" \"slides,\" \"presentation,\" or references a .pptx or .potx filename, regardless of what they plan to do with the content afterward. If a .pptx or .potx file needs to be opened, created, or touched, use this skill."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0). nextclaw mods/§4b实测 history: references/environment-and-compat.md top §4b + Dependencies comments. -->

# PPTX creation, editing, and analysis

## 参考文件与何时必读

根 `$SKILLS_ROOT/pptx/references/`.**按触发整篇读,勿默认全读;必读读到即全篇;移走规则未丢.**
- 手写/改pptxgenjs,加模板外页型,报损坏/applyTheme错 -> **必读** [pptxgenjs-guide.md](references/pptxgenjs-guide.md)(全gotchas/禁区/structured详解/占位符/apply_theme).
- 首次填spec/查7页型字段,visual.items/品牌色/--strict-palette/fitSize错 -> [parametric-build.md](references/parametric-build.md).
- live ppt_edit,planned改XML,模板填充 -> **必读** [editing-and-templates.md](references/editing-and-templates.md)(13操作/撤销/模板/thumbnail替代).
- 逐页Content QA,qa_deck参数签名,validate/content_assert引导,渲染/PS/证据措辞 -> [qa-manual.md](references/qa-manual.md)(门槛本文).
- 脚本参数/职责/历史 -> [scripts-reference.md](references/scripts-reference.md).
- available:false/缺模块/XML/JSZip/embeddable/固有限制/上游/变更史 -> **必读** [environment-and-compat.md](references/environment-and-compat.md).
- 叙事篇幅/字体字号依据 -> [content-and-typography.md](references/content-and-typography.md).
- 可选:[design-ideas.md](references/design-ideas.md)仅灵感非规则可不读;[qa-codes.md](references/qa-codes.md)仅查代号;[upstream-legacy.md](references/upstream-legacy.md)仅换LibreOffice+Poppler环境或查上游英文清单,本机不适用.

## 顶部闸门

**先强制流程闸,再定格式**:提取/逐条核对/响应矩阵/合规审查等强制流程必做,格式仅载体.只要文字说明且无文件诉求就直接回答,不生成占位文件/.pptx,不因主题似合同/报告/演示落盘;需文件未注明默认DOCX,指定PPTX/XLSX服从;不按体裁推定.
**预检** `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次探测,以available为准不另探路;false走替代,不现场pip/npm install,下文快照会过期.
**QA触发**:每次交付前必跑`scripts/qa_deck.py`(结构/几何/图表缓存,error必修).原生渲染仅:①用户要预览/截图/看图/版式验收;②报error需看图定位/确认修复;③高风险视觉改动(母版/主题,大面积移动,替换图片图标,自定义设计).仅首次交付不触发;未原生渲染不得称视觉通过/版式已验收;Edge native:false仅HTML近似不确认版式.[Visual QA](#visual-qa).
**选路**:
- 新建:先`scripts/build_template.js`填JSON,不现写框架[Parametric build](#parametric-build);模板外版式才手写pptxgenjs仍按[structured decks](#structured-decks).
- 编辑已有:首选live `ppt_read`->`ppt_edit`(内置可打开且操作在枚举内就地改自动保存,[Editing](#editing-existing-decks-and-templates));仅planned文件级(明确改母版/主题XML,批量重构等不支持或用户选结构改动)才解包->改`ppt/slides/slideN.xml`->重打包.
- 模板新建:planned按Editing模板流程;从零仍build_template/pptxgenjs.
- 读:可编辑对象先ppt_read;不可用/仅批量文本按预检选slide_text.py(需python-pptx)或纯XML;thumbnail.py因无soffice/Windows wrapper AF_UNIX整链不可用,见[替代路径](#替代路径与引导写法windows-embeddable-python).

## Scripts

路径相对本技能目录;**引擎cwd是用户工作目录非仓库根**:一律`"$SKILLS_ROOT/pptx/..."`(Python `os.environ['SKILLS_ROOT']`);裸`SKILLs/...`仅仓库根有效.
**可执行性以预检JSON为准**:build_template.js/qa_deck.py已验证可跑;pptxgenjs(SKILLs/pptx/node_modules 4.0.1)require;apply_theme.js可用;validate.py/clean.py/add_slide.py须依[environment-and-compat.md](references/environment-and-compat.md)"引导写法(Windows embeddable Python)"引导;office-base/content_assert.py直连;slide_text.py需python-pptx,按预检recommended_python_for/python_modules选;thumbnail.py/soffice.py/LibreOffice链不可用.**不可用先实测(require/import一次)再下**;不现场装.参数/历史/去留见[scripts-reference.md](references/scripts-reference.md).

## Parametric build

**勿现写`addText`/`addShape`坐标**;填JSON给`scripts/build_template.js`:
```bash
node "$SKILLS_ROOT/pptx/scripts/build_template.js" --example > spec.json
node "$SKILLS_ROOT/pptx/scripts/build_template.js" spec.json -o deck.pptx
```
`--palettes`列色板;`--strict-palette --json`严格校验.已代做勿重写:GRID(wide 13.3333"×7.5"/16x9 10"×5.625",边距.6"/块距.33");fitSize()不足warning指出页块减字;accents[]多色分发到序号/指标卡/卡片/图标/对比;自动apply_theme.js写theme1.xml,major/minor latin+ea+script="Hans"设为fonts.head/body(默认微软雅黑+Arial);--no-theme/spec.theme:false跳过但换机主题回退漂;统一页眉页脚/页码/notes.
spec:layout(wide默认|16x9),meta{title,author,company,subject,footer},palette(默认teal-exec或colors覆盖),fonts{head,body[,headLatin,bodyLatin]},theme,slides[].7页型cover/toc/content(visual:stats|cards|icons)/chart/table/compare/conclusion必填字段,visual.items,注释,完整参数见[parametric-build.md](references/parametric-build.md)(首次必读).

### 色板(评测胜因,不得改坏)

**取值以`PALETTES`为唯一事实源**:`--palettes`列10套;本文色号与[design-ideas.md](references/design-ideas.md)三色灵感表仅快照,不一致以PALETTES为准.每套5-7强调色,一页>=3对比色是评测观感核心,三条判据:
- 一页**必须>=3对比强调色**,**绝不**退化单色系.
- **最大单色占比<50%**(qa_deck的deck.palette.max_share;同看distinct/top).
- 换色改palette/colors,**勿把accents删至<3**(--strict-palette报错).品牌色同结构覆盖bg/surface/ink/muted/line/accents[]/up/down/warn/dark{bg,ink,muted},全6位hex不带#.

硬判据另见[Avoid](#avoid-common-mistakes):**每页须有视觉元素(图/表/图标/图形),不做纯文字页;首选默认teal-exec,不退单色/3色灵感**.卡片/留白听Avoid.
**模板自带版式即合规,勿为风格不满推翻模板**:`build_template.js` 的七种页型已满足「每页有视觉元素」与 Avoid——`toc` 的编号块、`stats` 的指标卡(含 stat-rail 色条)、`conclusion` 的结论块都算视觉元素,属模板既有设计,不适用「NEVER decorative accent stripes / text-only」去否定;**不得**因「模板做不到更好看」改用手写 pptxgenjs。仅**模板覆盖不到该版式**(需时间线/证据链/矩阵等模板外图形)或模板 run 报 error 时才手写,且须先整篇读 [pptxgenjs-guide.md](references/pptxgenjs-guide.md)。

## Delivery bottom lines (no generation path may go below these)

**样式可由用户明确请求覆盖;底线任何渠道不得突破.** 字体/配色/对齐等样式服从用户;以下底线在默认/任何签名/任何要求下成立:
- **正文/项目符号>=9pt**:硬底线非建议;编写建议14-16pt与24pt正文上限(Typography/qa_deck G6-G7)不变,9pt绝对下限,屏幕展示同样适用.
- **文字不得溢出文本框/压其他文字/越出画布**:qa_deck G1越界/G2重叠/G3纵向溢出/G4-G5横向溢出与字压字;交付前跑scripts/qa_deck.py,error退出不得交付.
- **文本框几何不得退化**:cx=0/cy=0是缺陷非隐藏框,PowerPoint会撑开堆叠文字(D6b r3事故);绝不写零尺寸文本框,改生成器;G10 error.
- **图表数据须真实,绝不编造**:数值来自用户数据或引用来源,不造数填图;C1逐点核对c:numCache与内嵌workbook源数据;本条兼约束数据来源.
**用户要求低于底线(如6pt)不静默照做**:说明投影/打印不可读风险,给替代9pt usable minimum,可请确认;告知后仍坚持在交付说明写明风险,绝不静默执行后称"按需求完成".字号/几何底线不可豁免,不可读deck即交付失败.
**多轮留证**:同一交付物(新建/已有)每个交付写盘轮前(同轮多次不重复编号),按office-base《轮次快照与历史保全（xlsx / docx / pptx）》([../office-base/SKILL.md](../office-base/SKILL.md))留同目录.r0.bak/.rN.bak并逐轮回报实际路径;live自动保存/planned文件级/允许降级均适用;一次性undo不替代快照.
**真实降级**:仅allowed fallback按office-base《兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）》四条执行(_fallback命名/首行【兜底交付】/路径字面一致可读回/差距过大可拒绝);正常live/planned文件级不标兜底;细节以该节为准.

## Creating with pptxgenjs - gotchas

pptxgenjs 4.0.1已装直接require(`SKILLs/pptx/node_modules`);**本机 exec 环境会剥离 `NODE_PATH`(它在引擎 host-env 拦截名单里,`NODE_PATH=... node` 前缀无效)** —— 脚本不在技能目录时用**脚本内绝对路径 require**: `require('/…/SKILLs/pptx/node_modules/pptxgenjs')`(同 apply_theme.js 用 `__dirname` 解析);勿npm install(离线半装使应用起不来).**手写/改pptxgenjs,加模板外页型,报损坏/validate失败必先整篇读[pptxgenjs-guide.md](references/pptxgenjs-guide.md)并逐条照做;全部gotchas/坏档禁区以该文为准.** 入口高频红线:
- 先pres.layout(默认LAYOUT_16x9=10"x5.625"非13.3";WIDE=13.3"x7.5"),越界坐标写出但不在页上.颜色仅6位hex不带#/不用8位否则坏档;transparency(0-100)与opacity(0-1)区分;options/shadow勿共享;shadow offset>=0;每输出new pptxgen().
- bullet:true勿字面•;每项除末项breakLine;无placeholder每个addText设isTextBox:true;齐边margin:0;备注addNotes.
- 图表优先原生addChart(趋势线/误差线补series/OOXML;仅PowerPoint无原生形态才图片);堆叠柱条dataLabelPosition仅ctr/inEnd/inBase(outEnd坏档);次坐标组合同给valAxes/catAxes各2项,否则丢图报损坏.
- 占位符仅objects:[{placeholder:{options}}];顶层title是版式名,body不存在;addText({placeholder:"title"})出0x0幽灵框(G10 error);defineSlideMaster建layout非master;绝不重排<p:presentation>子元素.
- pres.company/master title/masterName不自动XML转义,&写&amp;.writeFile后跑validate.py,故障修生成器重建不手改XML.

## Editing existing decks and templates

### Structured decks

主题/layouts/placeholders/sections的deck可一处改主题,PowerPoint易编辑.**新deck一律如此,除非用户明确要一次性快稿.** build_template.js已实现七条;模板覆盖不到才手写,并按[pptxgenjs-guide.md](references/pptxgenjs-guide.md)七条详解.入口硬门槛:
1. Theme first:THEME colors全hex;pres.theme只接head/body两字体,后不点名;图表文本硬编码Arial,*FontFace用"+mn-lt"/"+mj-lt".
2. 颜色一律pres.SchemeColor;只收hex项(valGridLine/catGridLine/shadow.color/单系列条形invertedColors/多个chartColors)必须THEME hex,否则a:srgbClr不随主题.
3. 节首张前pres.addSection({title}),每张addSlide带sectionTitle;漏设落Default-N杂节.
4. 每帧一layout(defineSlideMaster);命名文本占位符带位置/尺寸/字重/颜色;chart/image/table占位符也设color;页脚/logo/slideNumber放layout不放slide.
5. addSlide({masterName,sectionTitle})后addText("...",{placeholder:"title"})免位置尺寸颜色,单run用[{text,options}];拼错静默失败.仅title/body/chart可凭名;addImage/Table占位符须另给w/h等尺寸;自动分页须x/y/autoPageSlideStartY(同y),layout margin避页脚,s.newAutoPagedSlides补续页标题.
6. layout是帧不是版面:卡片/图标/stat callouts/图片仍逐页搭在layout上,用scheme colors,每项带objectName.
7. writeFile后applyTheme("deck.pptx",THEME)并传fonts{head,body,headLatin,bodyLatin}(build_template已代做);applyTheme抛错不改文件,按错修复重建.

### 首选:live 原位编辑(`ppt_read` -> `ppt_edit`)

已有本地pptx且内置可用:**先ppt_read再ppt_edit就地改**;不跳内置解包,不因thumbnail不可用/未打开/未试跳过.ppt_read返回revision/页尺寸pt/页号版式备注/形状id name kind占位符角色位置尺寸文字表格单元格/选区;expectedRevision取自它,过期重读.
ppt_edit仅**十三操作**(逐字枚举,不承诺枚举外):文本set_text(换文字保格式,换行起段,前导Tab定级),replace_text(精确短语保周围格式,省略slide/shape搜全页),format_text(粗/斜/下划线/删除线/颜色/字号/字体),format_paragraph(对齐/项目符号层级);表格形状set_table_cell(行列1起),set_bounds(位置宽高pt),delete_shape,add_text_box;页备注add_slide,duplicate_slide,delete_slide,move_slide,set_notes(替换).页号1起按当前顺序,shape用read id;edits按序,后项基于前项生效后.图片/图表数据/批注/母版主题XML等枚举外不在能力.
**保存撤销**:即时可见自动保存;一次ppt_edit(含整批)一步撤销;任一无效整批不应用.主题/版式/动画/未触碰内容只按工具声明保留,不夸大任意/所有/无条件.正常live首选非兜底.
**异常**:"无效整批不应用"!=超时/保存异常有回滚保证.超时/保存错/结果不明/拒绝:先重read或核对实际文件结果确认已生效/已保存再决定;不假设回滚/原件不动,undo不代备份.只读/权限/安全拒绝报告原因,不绕过/清保护/伪装降级.仅非保护限制(不可用/超能力闸/重试仍失败)且文件级可达同目标才可降级,如实报原因/输出路径/验证;正常planned不标兜底.

### Planned 文件级:仅限明确结构需求或新建模板产物

解包->改XML->重打包是**planned文件级**,非已有deck默认.仅:1用户明确改母版/主题XML或批量重构(批量增删/重排页/改版式等)不支持或主动选结构改动;2全新或基于模板新建;3内置未提供/不可用/超能力闸等非保护限制且允许降级(先核对现场;保护拒绝不绕行).模板填充/XML结构改动均planned;多轮同交付物每写盘轮前按office-base"轮次快照与历史保全"留.rN.bak并回报.高风险视觉改动按[Visual QA](#visual-qa)触发原生复核.
**执行前必读[editing-and-templates.md](references/editing-and-templates.md)**.门槛:
- 结构增删重排**先于内容**;add_slide原样复制,改后再复制克隆已改内容;clean.py删不在<p:sldIdLst>的页(含新写),须定稿后跑.**绝不手工复制slide**;add_slide登记_rels/[Content_Types].xml/sldIdLst;直接改.pptx须-o out.pptx;复制页仍共享源页chart/SmartArt/内嵌对象.
- 改XML用defusedxml.minidom;不用xml.etree.ElementTree往返(损命名空间前缀).**模板槽位!=源内容项**:多出槽位删整个组(图片+文本框)不留孤儿.
- 每列表项一个<a:p>不合并多项;复制同级<a:pPr>保间距;强调/标签<a:rPr>加b="1".项目符号继承layout,仅覆盖buChar/buAutoNum(编号)/buNone,绝不打字面•;首尾空格<a:t>加xml:space="preserve".
- Legacy .ppt须先转换;本机无soffice不能自动转,让用户用PowerPoint/WPS另存.pptx(不为此建COM).potx重打包输出保留.potx;模板validate.py必带--original src.pptx.

### Typography

**字体由打开它的PowerPoint/WPS渲染,非本环境.** 原生触发走render_preview.ps1三级(以RENDER_SUMMARY的renderer为准):powerpoint-com/wps-com为**本体**,所见即所得,溢出判定可信(WPS行距或差1-2%可接受);edge-html**非本体**(native:false),系统字体近似,不加载deck字体,换行/溢出不可信,只粗看文字齐全顺序,不能断言版面/字体/位置无问题.

#### 中文字体(本客户端主场景)

中文deck一律:标题/节标题 微软雅黑+Arial 36-44pt bold/20-24pt bold;正文 微软雅黑+Arial 14-16pt;图注/页脚 微软雅黑+Arial 10-12pt/9pt.
- **不得用Arial/Times New Roman/Cambria承载中文**(无中文字形->回退宋体/SimSun-ExtB/方块,行高偏离致溢出截断).
- **fontFace同时写latin/ea/cs**(pptxgenjs无单独ea选项),不能latin Arial中文另配;中文deck head/body同用微软雅黑,西文由自带西文字形承担;严格等宽数字生成后改XML a:ea,或用signatures/general-deck.json的headingLatin/bodyLatin后处理.
- **不默认Aptos**(旧Office/多数WPS无,回退不可控).可用性在客户机:Win雅黑/Arial恒有不必探测;用户点名他字体(思源黑体/苹方)先确认客户机有,无则提示,**不静默替换**.
上游西文安全字体表本机不适用(本机COM本体);见[upstream-legacy.md](references/upstream-legacy.md)第一节.

#### 字号基线与三层口径

编写建议:标题36-44pt bold/节标题20-24pt bold/正文14-16pt/图注10-12pt muted/页脚9pt,可下调至9pt.
**三层**:①交付底线正文>=**9pt不可破**(用户强求须告知风险,人工判);②编写建议见上;③门禁qa_deck.py:G6 **<10pt->warning不阻断**(白名单kicker/footer/page-num/source/meta);G7 **>24pt->error阻断**(标题/大字报不判上限,30pt stat-value/26pt目录序号白名单).**<9pt才是底线问题**由人工;勿靠调大正文做大字报.--min-font-pt/--max-font-pt优先于签名;用户指定版式用--signature <用户签名>.json整体切换;依据见signatures/general-deck.json的qaGate.note/rationale与[content-and-typography.md](references/content-and-typography.md).

### Avoid (Common Mistakes)

- **Don't repeat the same layout** - vary columns/cards/callouts.
- **Don't end a slide title with a period.**
- **Don't let titles drift between same-type slides** - top-title content slides same position/font/size/alignment every slide; other slide types (mid-slide title section divider) may differ.
- **Don't change chart label look between charts** - axis/data labels same color/font/size every chart; vary only where needed (second axis, highlighted series, label on dark bar).
- **Don't center body** - left-align paragraphs/lists, center only titles.
- **Don't skimp on size contrast** - titles 36pt+ vs 14-16pt body.
- **Don't default to blue** - colors reflect topic.
- **Don't mix spacing randomly** - pick 0.3" or 0.5" gaps, use consistently.
- **Don't style one slide and leave rest plain** - commit fully or keep simple throughout.
- **Don't create text-only slides** - add images/icons/charts/visuals, not just title+bullets.
- **Don't forget text box padding** - aligning lines/shapes to text edges: margin:0 or offset shape.
- **Don't use low-contrast elements** - icons AND text strong contrast; avoid light-on-light/dark-on-dark.
- **NEVER accent lines under titles** - AI hallmark; use whitespace/background.
- **NEVER decorative color bars/accent stripes** - header/footer bars across width, vertical sidebar stripes, thin accent stripes on card/content edge, "single-side borders" on rectangles; read as AI filler; separate card with subtle tint/drop shadow/icon, not edge stripe.
- **Don't default cream/beige backgrounds** - unspecified use white FFFFFF or user brand palette; avoid warm-neutral F5F5DC/FAF0E6/FAEBD7/FFF8E1.
- **Don't ship text overflowing shape** - if it doesn't fit reduce font/split slides/enlarge container; never cut/spill. **Authoring targets, not the hard floor**: body14-16pt/captions10-12pt for new decks; at target cut words/enlarge/split before lowering. **9pt is the absolute hard floor, never breached**; editing existing/template may match its sizes, still >=9pt.

## QA (Required)

仅触发原生或实际已渲染才据实图与几何报告修,且只重渲染受影响页/失败项;不做仪式渲染,不因首次交付强制.始终改生成器/源文件重跑qa_deck,不做"看->猜->改->看"无界循环.
**交付前必跑** `python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx`:串S1/S2,G1-G12,C1;**有error退1**,必须修完全部error,不得只跑部分冒充已QA.代号查[qa-codes.md](references/qa-codes.md).门槛:G6 <10pt warning不阻断(装饰白名单);G7 >24pt error(标题/大字报不判上限);G12真值复算需--truth,**涉百分比/比率交付必须带**;G11仅查内部自洽,错值入真值源.参数/自定义签名(如28pt正文extends:"general-deck"改qaGate.maxBodyFontPt;CLI --min/max-font-pt优先)见[qa-manual.md](references/qa-manual.md).零额外依赖仅标准库+lxml;**指定解释器**:PATH python可能缺包,用preflight recommended_python_for/随包resources/python-win/python.exe;缺lxml换解释器,**不pip install**.
**warning 处置边界(防过度返工)**:`qa_deck` 只要 **error=0 即达标**;G2/G6/G8/G9 等 **warning 不阻断交付**。已用 `build_template.js` 生成且 error=0 时,**不得为消除 warning 推翻模板、改写版式或改用手写 pptxgenjs**——最多在 spec 内小改(如换 visual 类型/减字)后重跑;**若用户任务已满足且产物可交付,直接交付并如实报 warning 数即可**。只有:① error;② 模板确实覆盖不到所需版式;③ 用户明确要求改版面 —— 才值得改结构/手写。不要陷入「修 warning → 换版式 → 再发现新问题 → 再重做」的循环。

### Content QA (required)

S2只查有无内容;**文字错误,顺序,占位符残留必须另核**.每次交付逐页导出可见文本并查模板残留(xxx/lorem ipsum/TODO/[insert/this slide layout等);命令见[qa-manual.md](references/qa-manual.md)"Content QA (required)".任何残留/错误在宣布成功前修.

### File QA (required)

qa_deck的S1已跑`$SKILLS_ROOT/office-base/validate.py`;明细/单独校验见[qa-manual.md](references/qa-manual.md)"File QA (required)".office-base为四类OOXML共用底座(相对注入技能根非仓库根;自带vendor/defusedxml,lxml由解释器提供).**模板deck必须--original src.pptx**基线化schema/slide检查,避模板自身XSD错冒充实测回归;relationships/content types/charts仍报模板继承问题.**还必须单独** `python "$SKILLS_ROOT/office-base/content_assert.py" output.pptx`:`validate`通过!=有效(漏PowerPoint会修复的图表问题,放过零页deck),两者都跑.pptxgenjs可产PowerPoint拒开而别工具接受的chart XML(XSD能过);失败生成器修重建;从模板删动画形状同时删该页<p:timing>否则PowerPoint提示修复.

### Visual QA

1. 几何:每次必跑qa_deck G1-G12(不依赖渲染),修完全部error.
2. 触发原生才用render_preview.ps1(Windows PowerShell;PowerPoint COM->WPS COM->无才Edge HTML;不承诺其他平台).位置式Path/OutDir非-Deck,-ExecutionPolicy Bypass必需,中文注释.ps1须UTF-8 BOM.RENDER_SUMMARY以renderer为准:powerpoint-com/wps-com原生可下视觉结论;edge-html native:false仅文字/顺序近似,不还原版面/字体/图片/位置,不能断言排版/确认修复/验收,不得当本体.只Close自己文稿绝不退Office.细则[qa-manual.md](references/qa-manual.md)"Visual QA".
3. 人工清单仅真实原生渲染后按需:按Avoid复查几何未覆盖项,需看图+读生成代码.直接read PNG;view_image拒工作区路径换read,严禁手抄base64(撞输出上限,E1事故,见office-base"渲染目检工具纪律").
**未触发或原生不可用照常交付不放弃**:未触发修完结构+几何error可报"结构,几何与图表缓存检查通过",不得称视觉通过/版式已验收,提视觉写"未做原生视觉复核".触发但原生不可用(PowerPoint/WPS COM均无或Edge也起不来)修完error并注明"未做原生视觉复核,请用PowerPoint/WPS打开确认版面";用户要预览/截图还说明原生不可用.不得虚称看图,不拿XML/Edge冒充;只影响措辞不影响交付.
缺陷处理:按Avoid与qa-manual清单复查(溢出/截断先查;重叠/页脚撞正文/间距<0.3"/页边<0.5"/列不齐/低对比/装饰错位/碎行/同类标题不一/数字单位拆行/占位符残留);改生成器/源文件,重跑qa_deck;只重渲染受影响页/失败项,不无界循环;soffice->pdftoppm本机不可用勿抄.

## 本客户端环境约束(nextclaw 注入)

> **nextclaw撰,非上游.** pip/apt-get/npm install -g不可用.**以preflight.py --json available为准非本文**;主路径pptxgenjs/build_template不受影响,辅助缺绝不放弃,false仅走替代,不现场装.Node用SKILLs/pptx/node_modules(pptxgenjs 4.0.1)require;Python解释器/包按预检recommended_python_for/python_modules选.详见[environment-and-compat.md](references/environment-and-compat.md).

### 硬规则:绝不退出 Office COM

**绝不**创建Office COM(New-Object -ComObject PowerPoint/Word/Excel.Application,GetTypeFromProgID,CreateObject)后再**Application.Quit()**.Windows这些是单实例COM,用户已开PPT时附着其正在用的实例,Quit关用户窗口并丢失正在编辑/未保存文稿(2026-11-18真实事故).正确:
- 已有默认live不需本技能建COM;仅planned/允许文件级走OOXML.
- 预览优先render_preview.ps1(Windows PS;COM->WPS->Edge);仅确需HTML近似或脚本不可用才直调Edge(msedge用绝对路径或预检system.msedge.path);**Edge非本体native:false不得当本体**,仅文字/顺序近似不还原版面字体图片位置.
- 真需COM只对自己文稿Presentation.Close(),**绝不Application.Quit()**;先GetActiveObject探测,已有实例只操作自己文稿.
- **并发**:共享实例并行互相影响,一方崩/关簿殃及他方(E2事故:两会话共用KET实例0x800706BA五连崩).并发渲染用render_preview.ps1 ... -PrivateInstance(已实测);手写COM建私有实例用完只Close自己文稿,无用户残留由系统回收,仍不写Quit()同命令.见office-base"并发与COM实例纪律".
执行层已强制:Office COM创建与Quit写同一条命令运行前拒绝.

### 替代路径与引导写法(Windows embeddable Python)

ppt_read不可用/仅批量文本:读slide XML/notes XML(标准库zipfile+ET或node jszip);planned解包用zipfile,先改<p:sldIdLst>再动内容,绝不手工复制slide.Python embeddable(_pth)脚本目录不入sys.path/PYTHONPATH忽略,裸导入失败;**引导/JSZip读写/add_slide输出/不用python -m validate或-m slide_text/随包解释器PermissionError见[environment-and-compat.md](references/environment-and-compat.md)(执行或遇导入错误必读)**.

### 上游文档与脚本的可用性说明

上游gotchas/Structured/Design Ideas可用(pptxgenjs+apply_theme.js实测),**首选build_template填JSON不从零写**;渲染按[Visual QA](#visual-qa)触发走render_preview.ps1.clean.py/add_slide.py/validate.py可用需引导;slide_text.py需python-pptx;thumbnail.py不可用.用户坚持完整视觉设计稿须说明:本机能生成改稿/结构内容几何校验;原生预览仅Windows且PowerPoint/WPS COM在位可用(不承诺macOS等),仅Edge为HTML近似native:false不确认版式.要预览/截图而原生不可用如实说明,不拿结构/Edge冒充;仍完成结构QA交付PPT并注明"未做原生视觉复核",不得放弃.
