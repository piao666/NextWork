<!-- nextclaw reference split: scripts-reference.md。触发条件见下；不读不影响默认路径。 -->
# scripts-reference.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/scripts-reference.md`（即本文件所在目录下的 `references/scripts-reference.md`）。需要脚本完整参数、职责、调用示例或历史变更背景时按需读；默认入口已给命令与可执行性，不须预读。本文件保留全部脚本手册，不替代入口门禁。

---

## Scripts

**上游路径口径**：下表及上游脚本手册中的相对路径（如 `scripts/...`）相对技能目录。**本客户端实际命令不要照搬 cwd 相对路径或裸脚本名**：统一展开为 `$SKILLS_ROOT/pptx/scripts/...`（bash 用双引号包住变量，Python 用 `os.environ['SKILLS_ROOT']`，Node 用 `process.env.SKILLS_ROOT`），参数与其余调用口径仍按下列上游说明。 Everything else is plain Python, `node`, or shell.

<!-- nextclaw-mod: 2026-11-26 路径口径。执行引擎的 cwd 是用户工作目录，不是仓库根。下表保留上游“相对技能目录”写法便于对照脚本；客户端实际调用统一展开为 $SKILLS_ROOT/pptx/scripts/...（bash 用双引号包住变量，Python 用 os.environ['SKILLS_ROOT']，Node 用 process.env.SKILLS_ROOT）。裸 SKILLs/... 只在仓库根下 cd 过去才成立，照抄会找不到文件。 -->

<!-- nextclaw-mod: 2026-11-26 实测可执行性。本客户端 Python 是 Windows embeddable（_pth），脚本目录不入 sys.path，`from helpers` / `from office.helpers` / `import defusedxml` 这类裸导入会失败，须按 environment-and-compat.md 的「引导写法（Windows embeddable Python）」节调用；先按同文「环境：先跑预检，不要照抄快照」节跑预检。 -->

**本客户端可执行性速查**（解释器与包以预检 JSON 的 `recommended_python_for` / `python_modules` 为准，不硬编码随包或用户级清单）：**`build_template.js` / `qa_deck.py` 是首选主路径，已验证可跑**（`qa_deck.py` 只需 lxml 与标准库，不依赖 python-pptx/Pillow）；`pptxgenjs` **已装可用**（`$SKILLS_ROOT/pptx/node_modules` 下 4.0.1，手写脚本直接 `require`，见 [Creating with pptxgenjs](pptxgenjs-guide.md)）；`validate.py` / `clean.py` / `add_slide.py` / `apply_theme.js` 可用（Python 三个需按 environment-and-compat.md 的引导调用）；`content_assert.py`（`$SKILLS_ROOT/office-base/`）可直连；`slide_text.py` 是否可跑以预检 `recommended_python_for` / `python_modules` 为准（它需要 python-pptx），不可用走 environment-and-compat.md 的「替代路径」纯 XML/JSZip；`thumbnail.py` / `soffice.py` 本机不可用（无 soffice；Windows wrapper 的 AF_UNIX 整链不可用，与 Pillow 无关）。<!-- nextclaw-mod: 2026-12-01 速查表保留 pptxgenjs 已装可用口径，防止误读为不可用而放弃生成；解释器可用性以预检为准 -->

**本客户端命令**：下表保留上游相对路径作索引；实际调用把 `scripts/...` 展开为 `$SKILLS_ROOT/pptx/scripts/...`（或各 nextclaw-mod 注指定的 `$SKILLS_ROOT/office-base/...`），不要从 cwd 直接照抄。

| Script | What it does |
|---|---|
| `scripts/build_template.js` | **参数化构建模板（首选路径）**：吃一份 JSON spec，吐出整本 deck。7 种页型、字号自适应、多强调色分发、主题色写回一步到位。模型只填内容，不写坐标。见 [Parametric build](../SKILL.md#parametric-build)。 |
| `scripts/qa_deck.py` | **交付前一体化 QA（必跑）**：结构（schema/rels/content-types）+ 几何（越界/重叠/文本溢出/字压字/字号）+ 图表缓存值核对。输出可执行的结构化报错（第几页、哪个 shape、差多少 EMU），有 error 即非零退出。见 [QA](qa-manual.md#qa-required)。 |
| `scripts/render_preview.ps1` | 需要原生渲染复核时（按 [Visual QA](qa-manual.md#visual-qa) 触发），在 Windows 上用 PowerShell 把 deck 渲染成预览图：PowerPoint COM 优先 → WPS COM 次选 → Edge headless 降级（Edge 为 HTML 近似，`native:false`，不能确认版式；不承诺其他平台原生可用）。 |
| `scripts/slide_text.py deck.pptx` | Every slide's title, text, tables, chart data (scatter and bubble charts: series names only), picture alt text and speaker notes, as markdown. Reads `.potx` too. <!-- nextclaw-mod: 需要 python-pptx；是否可跑以预检 recommended_python_for 与 python_modules 为准（PATH/用户级可能没有，随包 resources/python-win 是候选）。没有可用解释器时改走 environment-and-compat.md 的「替代路径」纯 XML/JSZip 读内容 --> |
| `scripts/thumbnail.py deck.pptx [prefix]` | Labeled grid of every slide, for picking template layouts. `.pptx` only. Pass `prefix` — it defaults to `thumbnails`, which overwrites the grids of any other deck done in the same directory. <!-- nextclaw-mod: 2026-12-04 更正归因：卡点是 soffice（Windows 上 wrapper 的 socket.AF_UNIX 直接崩），不是 Pillow —— PIL/fitz 实测可用也无济于事。无 soffice/该 wrapper 整链不可用 ⇒ thumbnail.py 路径不可用 --> |
| `scripts/add_slide.py unpacked/ slide2.xml [--after slideN.xml]` | Duplicate a slide (or a `slideLayoutN.xml`) with all the package bookkeeping. Also takes a `.pptx` directly with `-o out.pptx` |
| `scripts/clean.py unpacked/` | Delete slides, media, and rels no longer referenced. Run **after** `<p:sldIdLst>` is final |
| `scripts/apply_theme.js` | Node module: `const { applyTheme } = require("<this skill's directory>/scripts/apply_theme.js")`. `await applyTheme("deck.pptx", THEME)` after `pres.writeFile()` writes `THEME`'s colors and name (escaped for XML) into the deck's theme, for [structured decks](../SKILL.md#structured-decks); an optional `fonts: { head, body, headLatin, bodyLatin }` key also rewrites the theme's `majorFont`/`minorFont` latin + ea + `script="Hans"` mapping (pptxgenjs leaves ea empty and Hans at 等线 — Chinese theme fallback drifts without this). Also a CLI: `node scripts/apply_theme.js deck.pptx theme.json`. <!-- nextclaw-mod: 它要从 pptxgenjs 旁边解析 jszip；若在解析不到 pptxgenjs 的目录下执行，会报 "pptxgenjs and the jszip that comes with it cannot be found" --> <!-- nextclaw-mod: 2026-12-01 校正措辞：pptxgenjs 实际装在 SKILLs/pptx/node_modules（4.0.1，实测可用），报错只发生在「从别的目录执行、解析路径没覆盖到」时，不是「未安装」，不要现场 npm install；2026-12-17 校正：NODE_PATH 可能被剥离或由 shim 注入，前缀与裸 require 不可靠，脚本内用绝对路径或 path.join(__dirname,…) 解析到 SKILLs/pptx/node_modules --> |
| `scripts/office/validate.py deck.pptx [--original src.pptx]` | Schema, relationship, content-type, chart and slide checks; each failure names its fix. Pass `--original` for any template-derived deck — it baselines the schema checks against the template, so the template's own XSD errors don't read as yours. <!-- nextclaw-mod: 本客户端请走 $SKILLS_ROOT/office-base/validate.py（已验证通过），上游这份需要 defusedxml + 引导调用 --> |
| `scripts/office/soffice.py --headless --convert-to pdf deck.pptx` | LibreOffice wrapper — bare `soffice` hangs in this sandbox. <!-- nextclaw-mod: 本客户端无 soffice，此路径不可用 --> |
| `signatures/general-deck.json` | **版式签名（结构化基线）**：画布 / 页边距 / 字体配对 / 各层级字号 / 表格 / 图注 / 图表标签 / 一致性 / `qaGate` 阈值。`qa_deck.py --signature` 读它的 `qaGate` 切断言基准。见 [Typography](content-and-typography.md#typography) 与 [QA](qa-manual.md#qa-required)。 |

<!-- nextclaw-mod: 2026-12-01 新增 signatures/ 目录。背景：office-routing 的版式签名体系（4 套 JSON + 门禁）
     此前**只覆盖 docx**，pptx/xlsx 的版式基线只以英文散文散落在各自 SKILL.md 里，无结构化取值、无断言、
     无用户覆盖机制。office-routing/SKILL.md 明写「pptx/xlsx/pdf 各自格式的独立链路，本技能不接管」。
     本包把 pptx 纳入体系：新建 signatures/general-deck.json，字段命名对齐 docx 签名
     （id/label/extends/domain/when/fonts/body/heading/table/footer/figure/checklist）。 -->
