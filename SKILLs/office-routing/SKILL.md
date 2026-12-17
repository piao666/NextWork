---
name: office-routing
nameZh: 文档编排
description: "Word/Office 任务分流层（L2）：先判强制任务闸（提取要求、逐条核对、投标响应矩阵、合规/合同风险审查走 requirements_* 台账）和格式/文件诉求（纯文字咨询直接答不造文件），再分生成/编辑/阅读族；生成按 S1 content.md / S2 layout.html / S3 DOCX 与版式签名，编辑已有 Word 首选 word_read → word_edit live，阅读用 accepted view。用户要写合同、协议、公文、红头文件、标书、报告、方案、制度、纪要，或审查合同风险、核对招标要求与投标响应、按规范排版交付 Word 时使用。只管 .docx；pptx/xlsx/pdf 走各自技能；不做 docx 转 PDF。"
descriptionZh: "Word 文档编排层：意图判别 + S1创作/S2排版/S3转换链路 + 版式签名（通用/合同/标书/公文国标）"
version: 1.0.0
official: true
---

# office-routing —— Word 文档编排层

> 先预检(F-09): python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json; 以JSON为准不探路; 模块看recommended_python_for; 全缺才替代, 不现场pip/npm install.
> 路径: cwd=用户目录; SKILLs/...→$SKILLS_ROOT/...(bash双引号; Python用os.environ['SKILLS_ROOT']+os.path.join); $SKILLS_ROOT=注入技能根(Windows正斜杠); signatures/, tokens/, rules/, references/ 均为 $SKILLS_ROOT/office-routing/<子路径>.

编排者只判族/定链路/选版式; 执行交L1 docx/html-to-docx(npm)/pptxgenjs/L0 office-base/.

按需参考(相对本技能目录, 禁默认全读): 写S2 HTML前必读rules/engine-constraints.md; 要求提取必读domain/<文种>/{manifest.json,workflow.md}; 其余仅触发时读references/: stage0-details.md(进入Stage0变体/编辑披露前必读); s1-content-format.md(需S1示例时); s2-layout-recipes.md(配置S2 CSS/override/页脚时); s3-conversion-and-postprocess.md(执行S3/§4.1或排查转换前); gates-environment-and-repair.md(环境失败/CLI/手工版心时).

## 〇、铁律（违反任何一条，产物就是废的）
1. 创作后必排版, 禁S1直连S3: 写content.md直调convert.mjs=无样式Markdown冒充正式文档; 必过S2.
2. S3只搬运不做设计: 只转格式/注页码/跑门禁; 版式不对回S2改HTML, 不在S3后手改docx(改了须重跑全部门禁).
2b. layout.html是S3输入非参考稿; 写完必跑convert.mjs, 禁手工复刻/绕路: 禁python-docx直出, 自写html-to-docx/docx拼接或另写生成器; 绕过门禁/signature=未验证不得交付.
3. 图表/图片S2就位: S3后无通道补图; 要图在layout.html用base64 <p><img></p>.
4. 门禁脚本判不用LLM: validate.py+content_assert.py退出码0才通过.
5. 通过≠有效: validate.py空包也报All validations PASSED!(Paragraphs:0); 必须再跑content_assert.py.
6. 通用层只持物理事实, 领域判据外置signature(signatures/*.json); 加领域=加signature不改SKILL.md.
7. 改已有文档不走S1/S2/S3: 编辑族首选word_read→word_edit live, 不默认解包改XML; 仅主动文件级需求(修订留痕/批注/页眉页脚等)才走文件级新产物(office-base"编辑交付通道"); 走HTML冲掉原样式.

## 一、Stage0 意图判别（先过强制闸，再定格式与文件诉求，最后判族）
### 先定格式与文件诉求（在选任务族之前）
先过强制闸(要求提取/合同). 纯文字答复→直接答,不造占位文件; 需文件未指定格式→默认DOCX; 只要xlsx/pptx/PDF→对应技能. 生成链路: 有md/文字/大纲/上版表格素材→S2→S3(跳S1不重写); 仅主题无素材→S1→S2→S3; 上版换数据→S1只改数据段→S2→S3(复用signature); 旧docx换版式→读旧件→S1转content.md→S2新signature→S3重排.
### 编辑族 —— 已有 docx，改内容
改条款/名称/加条款/挪前: 默认live(原地自动保存)word_read→word_edit, 内置编辑器可接管且在真实能力内直接live; 不解包, 不走S1/S2/S3/HTML; live非兜底不标_fallback.
- 写盘前快照(live也要): 每轮首次写前复制原件为快照(命名/序号见office-base轮次快照,已有不覆盖); 完成后列原件/生效输出/快照路径. 先读再改: word_read取accepted view可见段落id/文本, 隐藏已删段落/行/单元格不替用户接受修订; 提交用这些id, expectedRevision与已授权范围.
- 七种真实编辑(替换文本/整段设置/增删段落/文本格式/段落格式/插表, 默认direct; 未列能力不承诺): 保护边界: review未启用, mode: tracked拒绝且不写, word_resolve_revisions不可用不试; 新增修订留痕→直接planned新件; 已有修订/批注/只读或安全保护不重写OOXML, 不绕不降级; 目标段有pending tracked revision→pending-revision跳过其余照常, 不自动接受/拒绝/清除.
- 失败/降级: 预检或副本预演拒绝不写live; live批量可能部分生效, 失败/超时先重读word_read核对, 不盲重试; 可live但因非保护限制(>2 MiB TooLarge/editor打不开)经允许才从稳定副本按office-base"编辑交付通道"文件级兜底, 不覆盖原件; 实际以结果和读回为准.
文件级planned(不走live,正常命名新文件): 仅明确修订留痕/批注/页眉页脚等XML结构编辑或其他内置不支持且文件级能完成者; 按docx仅限planned文件级流程(保留normalize→validate→content_assert旧链); 用geometry.py Docx.iter_paragraphs()定位, 不按索引猜; 输出新文件, 不标_fallback/兜底交付, 回复说明方式原因; 不伪造tracked/绕pending. 见references/stage0-details.md.
### 阅读族 —— 不改，只读
阅读/提取/查金额→word_read读accepted view可见段落/文本/修订元数据→直接答. 只读投影: pending插入/替换按接受后显示, 已删段落/行/单元格隐藏; 不替用户接受修订, pending另列, 不先解包XML. 仅批量文本分析/需原始包(页眉/脚注/评论/未投影XML)才用jszip/geometry.py/XML并说明与accepted view区别. 阅读不产文件; 明确"整理成摘要Word"→生成族(S2→S3,S1可并入).
### 要求提取任务 —— 走领域包 + 要求台账（2026-12-10 登记）
"提取招标要求""逐条核对""响应矩阵"非普通阅读: 须产出带原文证据的结构化台账并走领域包.
1. 招标/投标→domain/bid/(合同/学术包P3起); 先读domain/<文种>/manifest.json与workflow.md. 用requirements_start_task/requirements_submit_requirements/requirements_get_report(office-requirements MCP, 主进程应答)建任务, 交要求, 取报告; 枚举/状态见domain/bid/output-schema.md.
2. 任务隔离: 单次要求/评分映射/章节顺序只存<cwd>/.office-requirements/<taskId>/; signatures/*.json只读通用基线禁写回; 领域包只载通用判据流程; docx/pdf技能遇此类任务同指本节.
3. 覆盖缺口(缺页/缺附件/截断/扫描件)/冲突/待确认必须展示, 不自动判废标. 落盘前与最终回复前重读最新requirements_get_report: task.status非completed, requirementStats.needs_review非零, needsReview/deliveryGate.gaps非空或verificationSummary未验证时, 台账/交付文档/最终回复须写明实际状态, 待复核项与原因, 被拒提交或校验错误, 区分已确认/待人工复核及未验证范围; 偏离项标"原文阅读初步判断,待人工复核". 不得称核对完成/全门禁通过或笼统"语义人工复核"; DOCX门禁通过≠台账通过. 字段/披露见references/stage0-details.md.
4. 格式边界: .doc/.wps/.rtf先requirements_start_task登记原件及不支持原因, 如实报"暂不支持,请提供docx/pdf"; 禁textutil/libreoffice/pandoc转换冒充来源. 格式/字号/边距核对只走requirements_verify, 禁exec手写脚本判格式; signatures/*.json是生成基线非合规标准, 不得否定用户文档; 扫描件/无文本层PDF先登记reviewPages缺口, 禁绕台账用OCR/pypdf/pdfplumber等exec读取. 披露/特例见references/stage0-details.md.
### 合同请求分流（先强制闸，普通咨询不自动落盘）
"合同"非运行requirements_*充分条件,也非自动产文件理由;先识性质,边界模糊先提一个聚焦澄清问题不猜测.
- 提取/逐条核对/响应/响应矩阵/合规审查→强制要求任务: 先requirements_*出事实台账/报告,Word只是载体;不得用咨询/阅读替代.
- 看问题/风险无文件诉求→普通风险咨询直接文字答(四段),不默认新建DOCX/改原合同;明确要意见书/风险报告/Word→生成族新建DOCX只载意见,正常命名,非_fallback,不改原合同,缺失事实写待核实/未约定.
- 只问某条含义/付款条件→阅读族只读摘录解释;明确改某条→编辑族按格式技能能力/边界选live或主动文件级留痕新件,不自动生成新合同;审查+修改混合→先拆分授权,审查≠修改,先确认是否授权/范围/是否接受无痕编辑,未澄清只审查.
答复/意见书四段: 问题→依据条款→风险与后果→修改建议;依据定位原文条款编号/标题/短引文,区分事实/推断,不编造未写期限/地点/条件;建议≠已修改事实. docx顶部强制及修订advisory提示仍有效. 细则见references/stage0-details.md.

### 多格式任务强制编排（≥2 种格式必须进本技能，禁止单格式各自为战）
判据: 产出≥2种Office格式或同任务跨文件数值需一致→以office-routing为门面统一编排. 先冻结共享指标(shared metrics): 开工前把跨格式一致的数值/口径(总额/增长率/日期/单位/定义)做成冻结清单(如<slug>.metrics.md); 各子任务只取值,不重算/四舍五入,冲突回清单裁决. 每个docx子任务仍走S1→S2→S3, pptx/xlsx走各自链路; 冻结口径由本技能持有,交付前逐份核对. 运行时只注入单格式技能(本技能未进候选)也须按本节编排: 建清单→逐格式产出→跨文件核对; 路由只选一个非理由,要求几种交几种,缺一不可. 交付前跨文件一致性是门禁: 每指标逐份产物grep/断言值一致,任一不一致不得交付. 反例见references/stage0-details.md.

## 二、S1 创作 → content.md
目标: 纯内容零样式; 不拟字号/边距/表格线(属S2), 不混做以免为排得下删条款. 输入=素材/主题/上一版+signature内容大纲(checklist/clause.numberingRules/sections). 输出严格: # 文档标题→元信息HTML注释+--- YAML(signature/title/parties)→## 第一条 ...正文→### (一)...款→## 表格: ...标准Markdown表→## 签署写见 signature.signatureBlock. 范例/细则见references/s1-content-format.md.
### 规则
标题只到三级: #标题/##条款章/###款, 四级以下1./(1)手写正文不用####. 表格用标准Markdown表(S2转<table>, Markdown不排宽度); 图片只写占位![图1 系统架构](path/to.png)+图注, S2负责base64与摆放. 编号写死在文本("第一条""(一)""1."), 不依赖<ol>自动编号. 不写任何样式(颜色/字号/加粗/居中), 强调用文字说清由S2定. 不删内容凑页数: 排不下是S2的事(调字号/行距/拆表), 非删条款理由.
### 内容保真（S1 通用，违反即判编造；清单见 office-base 矩阵）
原文没有的事实一字不加, 不给原文条款加条件或改期限; 自查逐句如实; "可筛选"须有真实结构.  只从参考件改写: 未指派的人不补名, 未完成不写已完成, 未写字段留空或注明"原文未注明"; 行业新增单独成条标"补充条款"; 称"无改动"前逐句核对"自...起/后/内/之日起/付清"等条件词. 完整判据, 正反边界与触发时机按S1-1～S1-4(含可筛选须真实带autoFilter/tableParts); 完整权威表见 $SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md(office-base/SKILL.md同名节为稳定锚点与速查); 不另存可漂移正文. S1仅用于Word生成/据材料改写, 不外推正常live或其他格式门禁.

## 三、S2 排版 → layout.html
### 3.1 版式决策：选 signature
默认general-doc(报告/方案/纪要/制度/说明); contract合同/协议/承诺书/授权书; bid投标/响应; gongwen党政公文(GB/T9704). 拿不准用general-doc, 不硬套公文; 细表以signatures/<id>.json为准, 判据/配方见references/s2-layout-recipes.md.
### 3.1b 双通道优先级与底线守卫（风格可覆盖，底线永不覆盖）
优先级: 用户显式要求 > 参考附件风格签名 > 默认基线, 只管风格:
- 部分覆盖: --override只补点名字段, 其余按基线; 不为一项整换签名/弃基线.
- 底线永不覆盖: 正文≥9pt, 四边距≥5mm, 页码域有效(有footer part必含PAGE域, 有footer无PAGE域=FAIL; 全无footer=WARN(内部短文档合法)), 文件可打开(zip有效/关键part齐).
- 要求跌破底线: 必须告知风险+给替代方案(如9pt/5mm), 可询问确认, 不得静默照做后称已按要求. 明确不要页码可豁免(整去footer, 不留无域页脚); 字号/边距不豁免.
- QA: 改版式时apply-signature.py与assert_layout.py须传同一--override; --override切换assert_layout.py的风格基准, 仅其assert_bottom_line(dimension:"bottomLine")不参考override或签名期望值, 任一FAIL整体passed:false, 不得绕过.
- 显式版式≠绕路: 从零生成正式Word或planned文件级重排/重做版式, 显式参数(字号/边距/行距)=override输入, 仍须S1→S2→S3+assert_layout.py; "throwaway直写"仅限未提版式的临时件. 已有Word普通文字/字符/段落格式仍走word_read→word_edit live, 不因点名版式强制重生成; 仅按新签名整份重做/planned重排才进生成流程.
- 下沉不替代: 底线虽入docx/xlsx/pptx, 本节override与assert_layout.py仍是正式路径强制项; 任何生成/文件级写出DOCX(含兜底直写)必跑; 正常word_edit live不套生成流水线; 完整权威表见 $SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md(office-base/SKILL.md同名节为稳定锚点与速查). 完整口径见references/s2-layout-recipes.md.

### 3.2 注入 design-token
不手抄数值: 用emit-layout-css.py按签名+token生成CSS, 字面量内联进layout.html各元素style=""(不认<style>/CSS变量); 手抄必漂移. HTML text-indent/margin-top不认, 首行缩进/段前距由§4.1补; font-size/line-height/text-align/margin-bottom认. 标题font-size未指定时引擎写死32/28/26(convert.mjs:264-266), 指定时内联会落下; 均与签名脱钩, 最终由§4.1按heading.hN.fontSizePt覆写, S2不挑标题字号. 命令/正反例见references/s2-layout-recipes.md.
### 3.3 必须遵守的引擎约束
完整清单rules/engine-constraints.md, S2写HTML前必读. 五条最易踩:
1. 无flex/grid/float: 并排/居中/左右布局一律<table>.
2. <img>必须包在<p>, src必须base64 data URI; 远程图离线静默丢弃; 宽≤540px(版心146.6mm≈554px).
3. CSS只认静态内联白名单(见必读rules/engine-constraints.md); var()/calc()/rem/em/伪元素/@media无效; %除line-height(须同元素内联font-size,否则w:line=0;推荐签名无单位倍数)外无效. text-indent/margin-top无效(margin-left才是整段左缩进;margin简写偶发不可赖), 首行缩进/段前距由§4.1补; 正文margin-bottom强加6pt与spaceAfterPt:0冲突仍需§4.1归位.
4. 字体两参数: --font管中文w:eastAsia, --font-latin管西文w:ascii/w:hAnsi; CSS font-family对中文无效. 标题保留<h1>/<h2>/<h3>语义(导航/目录/w:outlineLvl要它, 不用<p>+inline模拟), 字体由§4.1按fonts.headingN落地.
5. 标题字号不归S2管: convert.mjs:264-266写死32/28/26(16/14/13pt)无参数; 内联font-size同样脱钩, 一律由§4.1按heading.hN.fontSizePt覆写(gongwen三级同16pt,合同条款12pt).
### 3.4 落盘结构
中间产物必须带任务前缀, 禁多任务共用content.md/layout.html/footer.html(固定名覆盖产废品且门禁查不出). <cwd>/<slug>.content.md(S1可跳), <slug>.layout.html(S2→S3), <slug>.footer.html(页码占位符在此), <slug>.header.html(可选), <slug>.docx(S3); 下文裸名同此替换.
第4道标题断言(交付前必跑): "$PY" "$SKILLS_ROOT/office-base/content_assert.py" <slug>.docx --expect-title "<标题关键片段>", 校验包内开头文本含该片段, 不含→passed:false退出码1.
footer.html按signature footer.template: 通用/合同/标书<p style="text-align:center;font-size:9pt">第 {PAGE} 页 / 共 {TOTAL_PAGES} 页</p>; 公文<p style="text-align:center;font-size:14pt">— {PAGE} —</p>. {PAGE}/{TOTAL_PAGES}只在页眉页脚生效(S3替换为Word域; 写正文是死文本).
### 3.4b 轮次产物存续（F-14 技能侧：每轮留快照，旧轮文件只增不删）
多轮改同一交付物: 每写盘轮前按office-base"轮次快照与历史保全"留快照, 逐轮列产物与快照路径, 历史只增不删(生成后文件级/手改XML/live多轮同); 细则见references/s2-layout-recipes.md.
### 3.5 S2 自检（写完 layout.html 立刻过）
写完即按office-base"交付保真检查清单(按作用域)"过S2-1～S2-7, 全过才进S3; 完整权威表见 $SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md(office-base/SKILL.md同名节为稳定锚点与速查).

## 四、S3 转换 → .docx
唯一入口: $SKILLS_ROOT/office-base/s3/convert.mjs; 禁自调html-to-docx或其他生成器直出正式文档(convert兜住Letter默认, sectPr/XSD序, {TOTAL_PAGES}等).
```bash
node "$SKILLS_ROOT/office-base/s3/convert.mjs" <slug>.layout.html <slug>.docx --title "<标题>" --font <字体> --font-size <half-point> --font-latin "Times New Roman" --footer-html <slug>.footer.html
```

### 参数（按 signature 取值）
--font/--font-size: general-doc宋体/21(10.5pt), contract与bid宋体/24(12pt), gongwen仿宋_GB2312/32(16pt); --font-latin均Times New Roman; --orientation均portrait; 另有--title/--footer-html/--header-html(可选)/--base-dir(一般省). --font-size是half-point; --font-latin管w:ascii/w:hAnsi, --font落w:eastAsia; 标题字体不归二者(heading1/2/3写死黑体), 必须跑§4.1. 三档命令/完整参数见references/s3-conversion-and-postprocess.md.
成功stdout {"ok":true,"bytes":N,"paragraphs":N}退出码0; 失败stderr给失败门禁+原始输出, 退出码1(用法错2). 失败不重试同命令. 开箱即用不备环境: 依赖随技能打包, Python由客户端注入(LOBSTERAI_PYTHON_ROOT); 不设NODE_PATH/PYTHONPATH(均不可靠), 不npm install, 不因此改用其他生成方式; 真失败按stderr定位或如实报环境故障.
### 4.1 版式补丁（signature 落不到引擎默认值的六件事）
六类S2无通道, 必须convert后跑PYTHON="<python>" python "$SKILLS_ROOT/office-routing/scripts/apply-signature.py" out.docx out.docx --signature <id>; 完整字段/开关/JSON/配方见references/s3-conversion-and-postprocess.md.
1. 页面几何: 按签名写sectPr pgSz/pgMar, 仅唯一sectPr(多个报错不猜分节); 是否需补取决于签名(通用/合同同引擎默认, bid/gongwen要补, 数值见signature).
2. 标题字体: 按fonts.heading1/2/3/headingLatin写styles.xml Heading1-3的w:rFonts, 删*.Theme但保留<w:outlineLvl>大纲级.
3. 标题前分页: 按heading.hN.pageBreakBefore写w:pageBreakBefore(仅bid h1=true), 所有h1一律写, 不特判首个.
4. 缩进/段距/字段来源: heading/body按签名写w:ind/@w:firstLine, w:spacing/@w:before/@w:after(twips=pt×20;标题段距同步styles.xml HeadingN). "未规定"≠"规定为0": 字段缺SKIP不写也不写0; 显式0(general-doc body.spaceAfterPt)写字面0; gongwen缺heading段距→SKIP保留引擎值,正文仍写0. 字段唯一来源: 有headingLevelMap.headingN时字号/段距/缩进全取clause.hN,无映射取heading.hN(同assert_layout); contract三级标题均12pt(half-pt24).
5. 标题字号: 每run写w:sz+w:szCs(half-point=pt×2, 缺一混排回退)并同步Heading1-3, 取值同源映射. 幂等: w:sz已等目标不重写记alreadyCorrect; 缺fontSizePt记skipped(SKIP不清原值).
### 4.2 环境限制（与四份格式技能口径一致，不要探测）
三条死路不要试: 1) 无LibreOffice/soffice: docx→PDF做不到, 如实告知. 2) 无pandoc: 不能用它读docx; 普通内容用word_read accepted view(隐藏结构删除,不替用户接受修订); 仅批量纯文本或需原始包结构才用geometry.py/解包XML并说明原始视图区别. 3) 绝不Quit()Office COM: Windows Word/Excel/PowerPoint单实例, 会关用户窗口丢未保存文档(真实事故). 更多见references/gates-environment-and-repair.md.

## 五、门禁（交付前必须全绿）
### 5.0 固定流水线顺序（不要调换）
顺序: convert.mjs→apply-signature.py→assert_layout.py. 补丁须在convert后(引擎重写w:rFonts/w:ind/w:spacing; fixEastAsiaFont尊重已有显式w:eastAsia,不覆盖标题字体); 断言须最后验补丁后成品,提前跑报未落地不是bug.
### 5.1 五道门禁
```bash
PY="$PYTHON"   # 或 "%APPDATA%/*/runtimes/python-win/python.exe"
# 1) 子元素序归一化(convert.mjs与apply-signature.py已内跑;手改过docx必须自己跑)
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx
# 2) XSD校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx
# 3) 内容量断言(防空包假通过)
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx
# 4) 标题断言(防串写)
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx --expect-title "<标题关键片段>"
# 5) 版式断言(逐维度含底线守卫; 风格基准参考override, 底线守卫不参考)
"$PY" "$SKILLS_ROOT/office-base/assert_layout.py" out.docx --signature <id>
```

assert_layout.py <docx> --signature <id> [--override '<json>'] [--json] [--tolerance N]: id为general-doc/contract/bid/gongwen; override与apply-signature同补丁同语义; tolerance默认取签名margins.toleranceMm. 退出码: 0全过/1有FAIL/2用法错或包损坏. 核对字体(docDefaults+各级标题)/字号/行距/段距/首行缩进/页面几何/底线(bottomLine); 末尾总计 N: PASS x / FAIL y / WARN z / SKIP w. SKIP不是失败(该维度无从判定, 如未用h3或签名未规定公文heading段距), FAIL 0即可交付; 但未规定≠0, 输出skipped不是通过写入. 判据是退出码, 五个都0才算通过.

### 5.1b 文件级数值/文本修复必须全件扫描 + 修后全件复验（禁止只修可见页面）
文件级修复或脚本后处理的数值/文本错误(改错数/统一口径/替换名称)必须:
1. 扫描包内全部XML part, 不只可见页面: docx还含footnotes/endnotes/comments/页眉页脚/文本框(w:txbxContent); pptx还含notesSlides/notesSlide*.xml/图表缓存(charts/chart*.xml的c:numCache/c:strCache)/母版版式; xlsx含xl/sharedStrings.xml+所有xl/worksheets/sheet*.xml+图表缓存+批注comments*.xml, 不只活动sheet.
2. 修后对全件重跑对应断言: validate.py+content_assert.py(xlsx编辑加--baseline)+assert_layout.py(docx)对修复后整包; 并全part复查被修旧值零残留(grep命中0或逐处确认合法保留).
3. 禁只修可见页面就称已修复: 备注/脚注/批注/图表缓存旧值同样被用户看到或参与重算. 正常内置live修改按各格式技能真实能力/逐条结果/读回核对汇报, 不自动套本节整包脚本门禁, 也不得仅改可见对象就称整包旧值已清; 仅用户要求全包一致, 其他part需同步或按格式规则选文件级路线时执行并如实报覆盖. 反例见references/gates-environment-and-repair.md.
### 5.2 手工复核版心（assert_layout.py已覆盖，保留作交叉验证）
仅需交叉验证时读references/gates-environment-and-repair.md, 其中给出只读版心脚本(heredoc <<'PY'内必须os.environ取路径).

## 六、按 signature 的交付前核对
逐条过签名checklist: 可程序判项用脚本, 人判项(编号/金额/日期)逐条读不跳. 四易翻车: ①合同金额大小写与数字一致; ②公文成文日期用"2026 年 11 月 26 日"式(不补零/非ISO/中文数字); ③标书封面项目名称/招标编号须与招标文件逐字一致; ④E5(2026-12-02): 改写/扩写合同称"无改动"前逐条件词核对(自...起/后/内/之日起/付清), 实测易偷加时间条件; 扩写禁抄旧件签订地点/编号/甲方信息(无关留空或标"原文未注明"). 完整自检/合同特例见$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md(office-base/SKILL.md同名节为稳定锚点与速查)及签名checklist.
## 八、与其它技能的边界
| 技能 | 关系 |
|---|---|
| docx | 底层能力: 生成族常规走本技能S3(html-to-docx); 已有DOCX默认word_read→word_edit live(七种真实操作,受保护不绕行); 仅主动planned文件级需求(修订留痕/批注/页眉页脚XML)或允许的真实降级才用文件级脚本,见docx与office-base"编辑交付通道" |
| office-base | L0底座, 本技能只调用不修改 |
| pptx/xlsx/pdf | 各自格式独立链路, 本技能不接管 |
| domain/bid/(领域资源,P1起) | L3领域判据默认落本技能domain/bid/(2026-12-10裁决,P0验证可达性,不可靠按结果调整); signatures/bid.json判据槽填通用判据; 单次任务要求/评分映射/章节顺序存任务工作区, 禁写回共享基线 |
