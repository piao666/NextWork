# 维护历史、实测证据与旧口径（仅追溯用）

> 本文件收集原入口中的历史记录/注释，仅用于追溯规则由来、事故证据与维护口径，不是执行工作流，也不要求默认读取。现行硬规则以 [SKILL.md](../SKILL.md) 与权威清单为准。

## 原第 6 行附近 · 上下文：文首

<!-- Modified from anthropics/skills (Apache-2.0): appended nextclaw environment-degradation section, 2026-11-26. -->

## 原第 13 行附近 · 上下文：XLSX creation, editing, and analysis

> <!-- 历史观察（特定环境，不构成通用首选或保证）：曾出现「编辑器路线单任务反复崩溃 vs zip 级零崩溃」，具体时长与次数属该次环境特有，不作为通用阈值；编辑通道以上面的证据受限口径与 MCP 节为准。 -->

## 原第 18 行附近 · 上下文：XLSX creation, editing, and analysis

> <!-- nextclaw-mod 2026-12-02 E3 教训：%APPDATA% 运行时缺 openpyxl ≠ 环境没有 openpyxl——
>      安装目录 resources/python-win 才带全套业务包，旧 preflight 发现不到它，模型误降级
>      SheetJS 丢了筛选。新 preflight 已补安装目录发现 + recommended_python_for 推荐。 -->

## 原第 29 行附近 · 上下文：XLSX creation, editing, and analysis

<!-- nextclaw-mod: 2026-12-01 上游表内 pandas / markitdown 两行加探测前提：随包 python 未预装这两个包（见文首依赖口径），不得假设存在、不得现场 pip install。 -->

## 原第 34 行附近 · 上下文：XLSX creation, editing, and analysis

<!-- nextclaw-mod: 2026-11-27 初版；2026-12-17 随任务表拆分同步：
     原「Create or edit → openpyxl」混合行已拆为「从零新建纯数据」「从零新建带样式」「编辑已有工作簿」三行。
     xlsxwriter 只能从零新建，不能改已有文件；编辑已有工作簿按顶部证据受限规则判断：
     仅简单、独立的数值／公式／基础格式且实际可编辑接管、目标操作在真实枚举内时可选用 live（excel_read → excel_edit），
     并按实际返回与读回核对；图表数据源／公式及未验收结构默认 planned 文件级并验证缓存／保留。
     只有选择文件级路径（openpyxl 读改写 / zip 重构 / 脚本另存等，含正常 planned 与仅符合规则的 allowed fallback）才在写代码前跑
     `$SKILLS_ROOT/office-base/xlsx_probe.py` 探查；实际接管成功的 live 按真实返回判断，不需先解包探查，但不等于打包宿主验收。
     文件级探查若发现 WPS 私有图片（DISPIMG / xl/cellimages.xml），openpyxl 保存会丢图 —— 见
     「改已有 xlsx（文件级路径）：先探查，再动手（强制）」。 -->

## 原第 44 行附近 · 上下文：XLSX creation, editing, and analysis

<!-- nextclaw-mod: 2026-12-01 推翻上游「openpyxl, pandas, markitdown are preinstalled — do not run pip install first」的无条件断言。
     实测：随包 python（resources/python-win/python.exe）带 openpyxl 3.1.5 / xlsxwriter 3.3.1 等 16 个业务包
     （钉住清单见仓库 scripts/python-skill-requirements.json，打包时由 setup-python-runtime.js 校验/补齐）；
     **pandas 与 markitdown 未预装**。评测 test 包曾因构建机残留缺失而缺 openpyxl，旧断言把 import 失败的模型
     误导去现场 pip install（客户端常离线，装不上）。改为实测口径 + 随包 python 权威发现路径。 -->

## 原第 58 行附近 · 上下文：XLSX creation, editing, and analysis

> <!-- nextclaw-mod: 2026-11-26 路径更正：本客户端执行引擎的 cwd 是用户工作目录，不是仓库根。凡指向技能目录的路径都要写成 `$SKILLS_ROOT/xlsx/...`（bash 双引号包住变量；Python 字符串用 `os.environ['SKILLS_ROOT']` 展开）。裸 `scripts/...` / `SKILLs/...` 只有 cd 到技能目录或仓库根时才成立。 -->

## 原第 62 行附近 · 上下文：交付底线（任何通道不得跌破）

<!-- nextclaw-mod: 2026-12-01 W6 底线下沉：评测 D4c 事故——用户显式要求「正文 8pt、页边距 0」，
     模型绕开 office-routing 直接写脚本照做，零风险提示。底线规则此前只写在
     office-routing/SKILL.md §3.1b，模型不读 routing 就不知道底线。现把底线声明下沉到本技能自身：
     只读本文件也知道底线。口径与 docx / pptx 统一（与 office-routing §3.1b 同源）。
     结构底线各条为既有硬条款，原文保留在各自原节，本节只汇总引用、不重复改写。 -->

## 原第 96 行附近 · 上下文：轮次快照与历史保全（xlsx / docx / pptx）

<!-- nextclaw-mod: 2026-12-01 初版下沉（B4 评测：三轮改同一 xlsx，R3 改名输出后 R1/R2 交付物全盘消失、无快照不可回滚）；
     2026-12-17 WP-04 收敛：完整规范统一见 office-base「轮次快照与历史保全（xlsx / docx / pptx）」，
     本节不再复制四条全文，也不另立旧的 `.r<N>.bak` 命名或清理许可。保留 XLSX 另存红线与 live 非兜底边界。 -->

## 原第 104 行附近 · 上下文：轮次快照与历史保全（xlsx / docx / pptx）

<!-- 专属边界仍有效：B4 只说明不保留历史会丢交付物；它不授权文件级脚本覆盖用户原件。xlsx 的 `openpyxl` 全量重写风险与 WPS 私有图片保护仍见「不动原始数据」及「openpyxl gotchas」。 -->

## 原第 108 行附近 · 上下文：「不动原始数据」= 范围外 sheet 字节级不动

<!-- nextclaw-mod: 2026-12-04 S-01 判据单点定义。此前「只增不减 / 不得全量重写」
     这条判据在文件里被复述了 12 次（Requirement / 探查 / SheetJS 分流 / gotchas /
     zip 级实现 / 兜底交付 …），改一处要改 12 处，且没有一处是「定义」。
     现在在这里给出唯一完整定义，其余位置只引用本节。 -->

## 原第 126 行附近 · 上下文：「不动原始数据」= 范围外 sheet 字节级不动

<!-- nextclaw-mod: 2026-12-02 specE E2 实锤：任务只要求改汇总/筛选 sheet，
     产物却把原始数据 sheet 全量重写——浮点尾数 88.48999→88.49 等 312 处值漂移 +
     样式重排。语义"无损"不等于履约：用户说不动就是字节不动。 -->

## 原第 167 行附近 · 上下文：与本节相邻但**不属于**保 part 的两条要求

<!-- nextclaw-mod: 2026-12-04 这两条原本混排在「不动原始数据」节末尾，容易被读成
     「保 part 判据的一部分」。实际它们判的是「内容完整性」与「功能可用性」，
     与「字节是否不变」是三件不同的事。移为独立小节，标题写明不属于保 part。 -->

## 原第 173 行附近 · 上下文：文件级数值/文本修复必须全 part 扫描（禁止只修当前 sheet）

<!-- nextclaw-mod: 2026-12-01 P-1 教训下沉。评测 A4 实证：数值修复只扫
     slide/chart 漏 notesSlides（图表修了 14.3、备注漏 14.2）。xlsx 同口径：
     修复扫描面必须是整包。与 office-routing/SKILL.md §5.1b 同源，自包含。 -->

## 原第 187 行附近 · 上下文：Requirements for every output

<!-- nextclaw-mod: 2026-12-01 推翻上游字体条款（P1）。原文：`- **Professional font** (Arial, Times New Roman) throughout, unless the user says otherwise.` 该条对中文是错的：Arial 与 Times New Roman **都没有中文字形**，中文单元格会落到系统级回退字体（不同 Windows / Office / WPS 版本回退结果不同，可能是宋体、可能是 SimSun-ExtB，也可能整格方块），且回退字体的行高与设计值不符，直接导致行高不足、文字被裁——这正是本文件「产物本体渲染门禁」要拦的那类缺陷，却由本条自己制造。上游写这条时的语境是纯西文工作簿。
     改为中文优先口径：中文「微软雅黑」11pt，西文配对 Arial。保留上游「unless the user says otherwise」的用户优先语义。完整取值（表头 / 隔行底纹 / 对齐 / 冻结 / 列宽约定 / 既有文件优先）见 `signatures/general-sheet.json`。 -->

## 原第 190 行附近 · 上下文：Requirements for every output

<!-- nextclaw-mod: 2026-12-01 新增 signatures/ 目录（本包）。xlsx 此前**没有**结构化的版式基线：
       「专业字体 Arial / 关闭网格线 / 冻结首行 / 隔行底纹」这些只以散文散落在本文件各处，无取值、
       无断言、无覆盖机制；office-routing 的 4 套签名只覆盖 docx。新建 general-sheet.json 把表格
       版式登记成结构化取值，字段命名对齐 docx 签名风格（id/label/extends/domain/when/fonts/body/
       heading/table/footer/figure/checklist）。其中 override 节落实本文件第 42 行
       「Editing an existing file: match its conventions exactly」——既有文件的约定优先于签名。 -->

## 原第 196 行附近 · 上下文：Requirements for every output

- **Zero formula errors.** <!-- nextclaw-mod: 2026-12-04 上游原文是「Never ship while `recalc.py`
  reports `errors_found`」——但 recalc.py 依赖 soffice，本机没有且装不上，这条等于要求一个
  跑不起来的步骤。改为「读回自检」，这是本机唯一能证明公式没坏的路径。上游原文保留在
  「Recalculate」节供换环境参考。 -->

## 原第 209 行附近 · 上下文：Requirements for every output

- **文件级脚本不要原地覆盖用户源文件。** <!-- nextclaw-mod: 2026-11-27 实测：脚本 wb.save(PATH) 直接写回
  E:\N-log\out\Q3全渠道销售分析报表.xlsx（用户原始素材），无备份、无告知。openpyxl 保存是
  全量重写，会丢它不认识的部件（WPS 的 xl/cellimages.xml、DISPIMG、部分绘图锚点）。 -->

## 原第 216 行附近 · 上下文：Requirements for every output

- **清洗 / 筛选 / 排除行必须可审计。** <!-- nextclaw-mod: 2026-11-27 新增。事故形态：清洗时按「排除异常行」直接 dropna / 按条件 drop 掉几十行，交付只说「清洗后 998 行」，用户无从判断被排除的是真异常还是有效数据。 -->

## 原第 220 行附近 · 上下文：Requirements for every output

- **仅 allowed fallback 时按规范源执行四条硬约定。** <!-- nextclaw-mod: 2026-11-30 新增（B3：编辑器路径失败后模型复制上一题产物充当本题交付物，文件名/声称路径/实际内容不一致；兜底允许，冒充不允许）；2026-12-17 WP-04 改为引用 office-base，不再本地复制四条全文。 -->

## 原第 225 行附近 · 上下文：产物本体渲染门禁（必做，与结构校验并列）

<!-- nextclaw-mod: 2026-11-30 新增（F-04）。评测结论：Office 专项题里本产品三题 0/3
     渲染过自己的产物，QA 全部停在 XML / 哈希 / schema 级结构检查；竞品每题都是
     「渲染成图 → 肉眼看 → 发现问题 → 修 → 重渲染」。下文「校验替代」只能证明公式是公式、
     包是良构，证明不了那一页打开来好不好看。缺的是「用眼睛看」，不是数据。 -->

## 原第 317 行附近 · 上下文：Recalculate (mandatory whenever the file contains formulas)

<!-- nextclaw-mod: 2026-12-04 本节原含 45 行 recalc.py 的 JSON 输出说明
     （status / total_errors / error_summary / locations_truncated / not_computed /
     _xlfn 前缀白名单）。这些在本机永远不会产生，通读时纯属噪声。
     已迁至 references/legacy-recalc.md，仅在「换到有 LibreOffice 的环境」时需要读。
     主文档只保留一句：无缓存值这个事实 + 本机怎么办。 -->

## 原第 332 行附近 · 上下文：openpyxl gotchas

- **`data_only=True` on a file openpyxl just wrote returns `None` everywhere.** <!-- nextclaw-mod: 2026-12-04 上游原文是「run `recalc.py` first」，本机没有 soffice 跑不了，改为本机可行的读回自检。 -->

## 原第 368 行附近 · 上下文：Dependencies

<!-- nextclaw-mod: 2026-12-01 与文首口径同步：删除「preinstalled — install only if an import fails」断言。
     pandas/markitdown 随包 python 未装；openpyxl/xlsxwriter 等已带（清单 scripts/python-skill-requirements.json）；
     不得现场 pip install（客户端常离线）。LibreOffice 本机没有，见「公式重算：这条路是死的」。 -->

## 原第 379 行附近 · 上下文：Dependencies

> <!-- nextclaw-mod: 2026-12-04 原句列了「已带 openpyxl 3.1.5 / xlsxwriter 3.3.1 / …」
>      与「pandas/markitdown 未预装」，是第 3 份包清单（文首已有一份）。已收敛为
>      「以 preflight 为准」+ 只保留两条不随环境变的固有限制。 -->

## 原第 385 行附近 · 上下文：本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定 `openpyxl` / `pandas` / `markitdown` / LibreOffice 都已装好。<!-- nextclaw-mod: 2026-12-01 更正旧版「本客户端一个都没有」：随包 python 实测已带 openpyxl 3.1.5 / xlsxwriter 3.3.1 等 16 个业务包（清单 scripts/python-skill-requirements.json，打包时由 setup-python-runtime.js 校验/补齐）；pandas / markitdown / LibreOffice 确实没有，且客户机常离线装不上（`pip install` / `apt-get` 均不可用）。 -->实测口径：**随包 python 有 openpyxl / xlsxwriter 等，没有 pandas / markitdown / LibreOffice**，缺的在客户机上装不上。下面写清死路与替代路径。

## 原第 395 行附近 · 上下文：硬规则：绝不退出 Office COM

- <!-- nextclaw-mod: 2026-12-01 原「改文件内容用 xlsx（SheetJS）」一刀切改为分流：社区版 xlsx ^0.18.5 无样式能力，编辑已有文件全量重写丢样式/公式/私有部件。 -->改文件内容按「SheetJS 与 Python 的分流」节走：从零新建纯数据可用 `xlsx`（SheetJS）或 `openpyxl`；从零新建带样式以 `xlsxwriter` 为主（可用性以预检为准，缺时按技能规定的既有替代路径处理并说明）；编辑已有工作簿按顶部证据受限口径判断：仅简单、独立数值／公式／基础格式且实际可接管、目标操作在真实枚举内时可选用 live（`excel_read` → `excel_edit`）并读回核对，图表数据源／公式及未验收结构默认 planned 文件级并验证缓存／保留。选择文件级路径时才先探查再用 `openpyxl`／保 part 等实现，`xlsxwriter` 不能改已有文件。这些路径都不需要 Excel 运行。

## 原第 403 行附近 · 上下文：环境：先跑预检，不要照抄清单

<!-- nextclaw-mod: 2026-12-04 重写本节，删除手工维护的「本机实测可用/不可用」快照表。
     原因：该表在 2026-11-27 与 2026-12-01 两次被环境变化打脸（pandas 先说可用后说未装、
     Pillow 在不同运行时上结论相反），每次都要回改文档。preflight.py 每次现算，
     输出的 available 字段才是权威。表会过期，预检不会。 -->

## 原第 438 行附近 · 上下文：改已有 xlsx（文件级路径）：先探查，再动手（强制）

<!-- nextclaw-mod: 2026-11-27 新增强制条款；2026-12-17 限定为文件级路径。实测事故：WPS 表格用 DISPIMG 公式 +
     全局 xl/cellimages.xml 存单元格图片，openpyxl wb.save / SheetJS writeFile 全量重写后
     738 张图全部消失，图片列退化成 #NAME? / #REF!，产物直接报废。
     这类风险**在文件里看不出来**（图片不在 cell 里，而在独立 part 中），文件级路径必须先用
     xlsx_probe.py 探查计数，保存后再用 content_assert.py --baseline 比对，
     否则「看起来正常」的产物其实已经丢了一半内容。 -->

## 原第 447 行附近 · 上下文：改已有 xlsx（文件级路径）：先探查，再动手（强制）

<!-- nextclaw-mod: 2026-11-27 解释器变量沿用文末 content_assert 示例的 `"$PY"` 写法；
     若当前环境只注入了 `$PYTHON`，同义替换即可 —— 两者都指客户端默认 python-win 解释器，
     不要退化成裸 `python`（PATH 上那份没有 openpyxl/pandas）。 -->

## 原第 490 行附近 · 上下文：zip 级只增不改：多 sheet 编辑的保 part 实现

> <!-- nextclaw-mod: 2026-12-04 本节原为 85 行内联实现代码，已迁至 references/part-preserving.md。
>      理由：判据（「只增不改」）留在主文档，实现（write_package + part 清单）属细节，
>      只在特定场景需要，通读全文时是噪声。 -->

## 原第 510 行附近 · 上下文：`lobster-excel` MCP（live）：证据受限的编辑通道，不是所有已有工作簿的通用首选

<!-- nextclaw-mod: 历史事故记录（旧环境观测，非通用阈值/禁令）：同一文件 excel_read 曾连调 5 次，超时 60000ms（[SheetAgent] Tool excel_read timed out）；原因与 officeAgentBridge 转发到渲染进程里活着的编辑器、没有应答方有关。当前接管状态以宿主与工具真实返回为准。 -->

## 原第 526 行附近 · 上下文：降级兜底交付（仅 allowed fallback；XLSX 专属提示与示例）

<!-- nextclaw-mod: 2026-11-30 新增 B3 真实评测事故（No Excel editor is handling this file 后，模型 Copy-Item 复制 B1 产物充当 B3 交付，文件名/声称路径/实际内容互不一致）；
     2026-12-17 WP-04 改为引用 office-base 规范源，删除四条硬约定与固定首行模板的重复全文，只保留 XLSX 专属注意、正反例与降级输出流程，避免两处规则漂移。 -->

## 原第 562 行附近 · 上下文：SheetJS 与 Python 的分流（只管从零新建与文件级实现；证据允许并实际接管的 live 不在此列）

<!-- nextclaw-mod: 2026-12-01 改写原标题「用 Node + SheetJS，不要用 Python」的一刀切锁死。
     事实依据：SKILLs/xlsx/package.json 只有社区版 xlsx ^0.18.5，**无样式能力**——不能写字体、
     填充、边框、数字格式、列宽行高、冻结窗格、合并单元格样式。原一刀切把模型锁死在无样式的
     SheetJS 上，凡版式需求必然不合格。改为分流：纯数据从零新建仍可用 SheetJS（下方示例保留）。
     2026-12-17 随新建/编辑分流同步修订：本节只覆盖「从零新建」与「已有文件的文件级实现选择」；
     证据允许的简单独立改动若实际经 excel_read → excel_edit 接管，live 不在此列；也不再写「编辑已有必须 Python」。
     保留 2026-11-27 的两条正确约束：本节示例只适用于从零新建；禁止 XLSX.writeFile() 覆写已有文件。 -->

## 原第 578 行附近 · 上下文：SheetJS 与 Python 的分流（只管从零新建与文件级实现；证据允许并实际接管的 live 不在此列）

> **⚠️ 限定：下方 SheetJS 示例只适用于从零新建纯数据工作簿。** <!-- nextclaw-mod: 2026-11-27 新增限定。
>      实测依据：SheetJS 0.18.5 用 `XLSX.readFile` 读入含 `xl/cellimages.xml` 的 WPS 包，
>      再 `XLSX.writeFile` 写出后，该 part 与整个 `xl/media/` 全部消失，DISPIMG 公式退化为
>      `#NAME?`；样式、图表、绘图锚点同样不保留。-->

## 原第 606 行附近 · 上下文：公式重算：这条路是死的

<!-- nextclaw-mod: 2026-11-27 推翻本节原有的「能写死值就写死值」。那条建议与上游红线
     「Use formulas, never hardcoded results」直接冲突，且把「没有缓存值」误当成
     「不能用公式」。实测事故：新增「单价明细」sheet 全表 0 个公式，单价列写死
     371/398/41（=13727/37 算好后填的），用户改销量或销售额后单价不更新 —— 交付即废。
     没有 LibreOffice 只影响**缓存值**，不影响写公式本身；Excel/WPS 打开会自动重算。 -->

## 原第 649 行附近 · 上下文：数据清洗前的类型审计

<!-- nextclaw-mod: 2026-11-27 新增（P3）。上游只要求「文档化假设」，没要求审计被排除的行。
     本轮教训：清洗时 dropna 顺手去掉几十行，交付只说「清洗后行数」，用户无法复核。
     清洗的每一步都必须是别人能重放的。 -->

## 原第 690 行附近 · 上下文：上游脚本与文档的可用性说明

<!-- nextclaw-mod: 2026-12-04 精简本节：删掉「哪个包可用/不可用」的论断（那属于环境事实，
     以 preflight.py 输出为准，见「环境：先跑预检」）。本节只保留「上游脚本的行为与
     本仓替代」——这些是固定事实，不随环境变。
     历史教训：本节曾三次写错可用性结论（「validate.py 跑不起来」「openpyxl 仅随包有」
     「pandas 两份都未装」），每次都导致模型放弃正路、自写 PowerShell 拆 OOXML zip。 -->

## 原第 697 行附近 · 上下文：上游脚本与文档的可用性说明

<!-- nextclaw-mod: 2026-11-27 第 4 道门禁 --expect-title 对 xlsx 的口径说明（实测假阴性修复）：
       xlsx 的开头文本按「工作簿 sheet 顺序 + 行列序」取（首 sheet 通常是总览，不是明细），
       与 docx 取首段同理。多 sheet 工作簿传首 sheet 标题片段（如「销售分析报表」），
       不要传只出现在后面 sheet 的词（如「单价」在单价明细表）——那会按串写误杀真品。
       旧实现只读 sharedStrings，xlsxwriter 产物无该 part 时恒空串误报，已修。 -->

## 原第 714 行附近 · 上下文：插图 anchor：必须 oneCellAnchor + 显式 ext（禁止裸 twoCellAnchor）

<!-- nextclaw-mod: 2026-12-02 F-07 新增。C3 评测实证：xlsxwriter 默认插图写
     twoCellAnchor 且无 xdr:ext（产物实测 twoCell×10 / ext×0），图片尺寸由 from/to
     两个单元格锚点推导——用户改列宽/行高，图片跟着拉伸变形。object_position:1
     只防 UI 手动拖拽，防不住行列尺寸变化。修复脚本 scripts/fix_image_anchors.py
     把无 ext 的 twoCellAnchor 原位转为 oneCellAnchor + 显式 ext（尺寸优先取
     pic/spPr/a:xfrm/a:ext 的生成器设计值，无则按当前行列尺寸反算），幂等、
     只改 drawings part、默认另存不覆盖源。 -->

## 原第 744 行附近 · 上下文：版式签名：`signatures/general-sheet.json`（QA 断言基准）

<!-- nextclaw-mod: 2026-12-01 新增引导小节。general-sheet.json 已随包存在（版式签名），
     但正文此前只在字体条款处顺带链接过，没有说明它是 QA 断言基准、要先读再写。 -->

## 原第 757 行附近 · 上下文：版式签名：`signatures/general-sheet.json`（QA 断言基准）

> <!-- nextclaw-mod: 2026-12-04 S-02 唯一事实源。此前取值在正文 7 处重复（字体条款 /
>      签名节 / X4+X5 门禁表 / references 落地码），改一次签名要改 7 处。 -->

## 原第 784 行附近 · 上下文：三条最常漏的签名项（只读本文不读 json 就会漏）

> <!-- nextclaw-mod: 2026-12-04 本节原为 70 行（含 openpyxl + xlsxwriter 两套落地码，
>      色值硬编码在代码里）。已迁至 references/signature-code.md：
>      判据与边界留在主文档，落地代码属细节。 -->

## 原第 791 行附近 · 上下文：交付前跑版式门禁（X1–X7，可执行断言）

<!-- nextclaw-mod: 2026-12-02 新增（P2/D7 签名消费补全）。此前 xlsx 的版式取值
     只有散文描述、没有任何代码门禁，D7 里 X3/X5/X6 三项缺失无人发现——「写了规则
     但没写检查」等于没写。本门禁与 docx 的 assert_layout.py 并列，是 xlsx 侧的第 5 道门禁。 -->
