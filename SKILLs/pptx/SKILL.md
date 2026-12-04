---
name: pptx
description: "Use this skill any time a .pptx or .potx file is involved in any way — as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx or .potx file (even if the extracted content will be used elsewhere, like in an email or summary); editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates (.potx), layouts, speaker notes, or comments. Trigger whenever the user mentions \"deck,\" \"slides,\" \"presentation,\" or references a .pptx or .potx filename, regardless of what they plan to do with the content afterward. If a .pptx or .potx file needs to be opened, created, or touched, use this skill."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0), 2026-11-26: §4b notice of changes — (1) rewrote the pptxgenjs "preinstalled" claim for the nextclaw client; (2) marked the soffice / pdftoppm / thumbnail.py / slide_text.py paths unavailable and replaced the Visual QA chain with a degraded content+structure QA flow; (3) corrected the Dependencies section against measured runtime state; (4) annotated that the bundled Windows embeddable Python needs a sys.path bootstrap for scripts with bare imports; (5) appended the "本客户端环境约束（nextclaw 注入）" section, which is nextclaw-authored and not part of upstream. -->
<!-- nextclaw-mod: 2026-12-01 §4b 追加更正（保留上方 2026-11-26 历史声明不删）：上述 (1) 中早期对 pptxgenjs 的改写曾写成「本机未装」，该结论已过期并于 2026-11-30 校正——pptxgenjs 4.0.1 已装在 SKILLs/pptx/node_modules，实测可用，写脚本直接 require，不要现场 npm install；上述 (2) 的「降级 QA」现口径为：渲染复核不可用时仍必须完成结构级 QA（qa_deck.py）并照常交付 PPT、在交付说明中如实注明未做视觉渲染复核，不得因无法渲染而放弃生成任务。全文统一原则见「本客户端环境约束」节首的 2026-12-01 注释。 -->

# PPTX creation, editing, and analysis

> **环境判定先跑预检（F-09/F-13，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node require/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；下文 Dependencies 与实测表是快照，预检输出才是当前事实。`available:false` 的项按替代路径走，不现场 pip/npm install。

A `.pptx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new deck | **先跑 `scripts/build_template.js`（填 JSON，不要现写框架）** —— 见 [Parametric build](#parametric-build)；只有模板覆盖不到的版式才写 `pptxgenjs` 脚本，并仍按 [structured deck](#structured-decks) 组织 |
| **Edit** an existing deck, or build from a template | unpack → edit `ppt/slides/slideN.xml` → zip |
| **Read** content | `python scripts/slide_text.py deck.pptx` (one block per slide under `<!-- Slide number: N -->` markers); visual grid: `python scripts/thumbnail.py deck.pptx` — ⚠️ `slide_text.py` **只在随包运行时可跑**，`thumbnail.py` **完全不可用**；本客户端默认走纯 XML 路径，见 [本客户端环境约束](#本客户端环境约束nextclaw-注入) |

**交付前必跑 `scripts/qa_deck.py`**（结构 + 几何 + 图表缓存，一条命令）：见 [QA](#qa-required)。

## Scripts

Paths are relative to this skill's directory. Everything else is plain Python, `node`, or shell.

<!-- nextclaw-mod: 2026-11-26 路径更正。执行引擎的 cwd 是用户工作目录，不是仓库根；本文所有指向技能目录的路径一律写成 `$SKILLS_ROOT/...`（bash 里用双引号包住变量，Python 字符串里用 `os.environ['SKILLS_ROOT']` 展开）。裸 `SKILLs/...` 只在仓库根下 cd 过去才成立，照抄会找不到文件。 -->

<!-- nextclaw-mod: 2026-11-26 实测可执行性。本客户端 Python 是 Windows embeddable（_pth），脚本目录不入 sys.path，`from helpers` / `from office.helpers` / `import defusedxml` 这类裸导入会失败，须按文末「引导写法」调用。见文末「环境：先跑预检」节。 -->

**本客户端可执行性速查**（以客户端默认的用户级运行时为准）：**`build_template.js` / `qa_deck.py` 是首选主路径，已验证可跑**；`pptxgenjs` **已装可用**（`SKILLs/pptx/node_modules` 下 4.0.1，手写脚本直接 `require`，见 [Creating with pptxgenjs](#creating-with-pptxgenjs--gotchas)）；`validate.py` / `clean.py` / `add_slide.py` / `apply_theme.js` 可用（Python 三个需引导）；`content_assert.py`（`$SKILLS_ROOT/office-base/`）可直连；`slide_text.py` / `thumbnail.py` / `soffice.py` 在默认运行时下不可用（`slide_text.py` 换随包运行时可跑）。<!-- nextclaw-mod: 2026-12-01 速查表补上 pptxgenjs 已装可用一行口径，防止读者把「速查表没提」误读成「不可用」而放弃生成 -->

| Script | What it does |
|---|---|
| `scripts/build_template.js` | **参数化构建模板（首选路径）**：吃一份 JSON spec，吐出整本 deck。7 种页型、字号自适应、多强调色分发、主题色写回一步到位。模型只填内容，不写坐标。见 [Parametric build](#parametric-build)。 |
| `scripts/qa_deck.py` | **交付前一体化 QA（必跑）**：结构（schema/rels/content-types）+ 几何（越界/重叠/文本溢出/字压字/字号）+ 图表缓存值核对。输出可执行的结构化报错（第几页、哪个 shape、差多少 EMU），有 error 即非零退出。见 [QA](#qa-required)。 |
| `scripts/render_preview.ps1` | 把 deck 渲染成预览图做「本体渲染」复核：PowerPoint COM 优先 → WPS 次选 → Edge headless 兜底（兜底会明确声明「非本体渲染」）。见 [Visual QA](#visual-qa)。 |
| `scripts/slide_text.py deck.pptx` | Every slide's title, text, tables, chart data (scatter and bubble charts: series names only), picture alt text and speaker notes, as markdown. Reads `.potx` too. <!-- nextclaw-mod: 需要 python-pptx。默认的用户级运行时没装（ModuleNotFoundError: No module named 'pptx'）；随包 resources/python-win 里装了，实测能正常输出。都没有时改走文末的纯 XML 路径 --> |
| `scripts/thumbnail.py deck.pptx [prefix]` | Labeled grid of every slide, for picking template layouts. `.pptx` only. Pass `prefix` — it defaults to `thumbnails`, which overwrites the grids of any other deck done in the same directory. <!-- nextclaw-mod: 依赖 Pillow + soffice + pdftoppm，三者本机全缺，不可用 --> |
| `scripts/add_slide.py unpacked/ slide2.xml [--after slideN.xml]` | Duplicate a slide (or a `slideLayoutN.xml`) with all the package bookkeeping. Also takes a `.pptx` directly with `-o out.pptx` |
| `scripts/clean.py unpacked/` | Delete slides, media, and rels no longer referenced. Run **after** `<p:sldIdLst>` is final |
| `scripts/apply_theme.js` | Node module: `const { applyTheme } = require("<this skill's directory>/scripts/apply_theme.js")`. `await applyTheme("deck.pptx", THEME)` after `pres.writeFile()` writes `THEME`'s colors and name (escaped for XML) into the deck's theme, for [structured decks](#structured-decks); an optional `fonts: { head, body, headLatin, bodyLatin }` key also rewrites the theme's `majorFont`/`minorFont` latin + ea + `script="Hans"` mapping (pptxgenjs leaves ea empty and Hans at 等线 — Chinese theme fallback drifts without this). Also a CLI: `node scripts/apply_theme.js deck.pptx theme.json`. <!-- nextclaw-mod: 它要从 pptxgenjs 旁边解析 jszip；若在解析不到 pptxgenjs 的目录下执行，会报 "pptxgenjs and the jszip that comes with it cannot be found"，此时加 NODE_PATH 指向有 pptxgenjs 的 node_modules --> <!-- nextclaw-mod: 2026-12-01 校正措辞：pptxgenjs 实际装在 SKILLs/pptx/node_modules（4.0.1，实测可用），报错只发生在「从别的目录执行、解析路径没覆盖到」时，用 NODE_PATH 兜底即可，不是「未安装」，不要现场 npm install --> |
| `scripts/office/validate.py deck.pptx [--original src.pptx]` | Schema, relationship, content-type, chart and slide checks; each failure names its fix. Pass `--original` for any template-derived deck — it baselines the schema checks against the template, so the template's own XSD errors don't read as yours. <!-- nextclaw-mod: 本客户端请走 $SKILLS_ROOT/office-base/validate.py（已验证通过），上游这份需要 defusedxml + 引导调用 --> |
| `scripts/office/soffice.py --headless --convert-to pdf deck.pptx` | LibreOffice wrapper — bare `soffice` hangs in this sandbox. <!-- nextclaw-mod: 本客户端无 soffice，此路径不可用 --> |
| `signatures/general-deck.json` | **版式签名（结构化基线）**：画布 / 页边距 / 字体配对 / 各层级字号 / 表格 / 图注 / 图表标签 / 一致性 / `qaGate` 阈值。`qa_deck.py --signature` 读它的 `qaGate` 切断言基准。见 [Typography](#typography) 与 [QA](#qa-required)。 |

<!-- nextclaw-mod: 2026-12-01 新增 signatures/ 目录。背景：office-routing 的版式签名体系（4 套 JSON + 门禁）
     此前**只覆盖 docx**，pptx/xlsx 的版式基线只以英文散文散落在各自 SKILL.md 里，无结构化取值、无断言、
     无用户覆盖机制。office-routing/SKILL.md 明写「pptx/xlsx/pdf 各自格式的独立链路，本技能不接管」。
     本包把 pptx 纳入体系：新建 signatures/general-deck.json，字段命名对齐 docx 签名
     （id/label/extends/domain/when/fonts/body/heading/table/footer/figure/checklist）。 -->

## Parametric build

<!-- nextclaw-mod: 2026-11-30 新增。实测教训：一场 PPT 能力评测中，被测产品生成 5 页 PPT 耗时 8m47s，
     竞品 3m40s。拆解耗时发现 **现写两个长脚本的思考时间 189s + 现写 QA 循环 110s，占总耗时 57%** ——
     一半以上时间花在每次从零造框架和校验脚本上，而不是内容本身。故把「页型骨架 + 栅格 + 字号自适应 +
     色板分发」和「QA」都固化下来，模型只填内容。 -->

**不要每次现写 `addText`/`addShape` 坐标。** 填一份 JSON，交给 `scripts/build_template.js`：

```bash
# 1) 看一份完整示例（7 页，含全部 7 种页型）
node "$SKILLS_ROOT/pptx/scripts/build_template.js" --example > spec.json
# 2) 改成你的内容，然后生成
node "$SKILLS_ROOT/pptx/scripts/build_template.js" spec.json -o deck.pptx
# 其他开关
node "$SKILLS_ROOT/pptx/scripts/build_template.js" --palettes      # 列内置色板
node "$SKILLS_ROOT/pptx/scripts/build_template.js" spec.json -o deck.pptx --strict-palette --json
```

它替你做了这些事，**不要再手写一遍**：

- **版式栅格**：13.3333"×7.5"（`wide`）或 10"×5.625"（`16x9`）两套画布，坐标按设计空间自动缩放。页边距 0.6"、块间距 0.33"，都写在 `GRID` 里。
- **字号自适应**：`fitSize()` 从起始字号逐级降到下限，保证装进框内；到下限仍装不下会打 warning，告诉你哪页哪块要减字（与 `qa_deck.py` 同一套估算判据）。
- **多强调色分发**：按 `accents[]` 顺序给「目录序号 / 指标卡 / 卡片 / 图标 / 对比两侧」上不同颜色，不做单色系。
- **主题写回（配色 + 字体）**：生成后自动调 `apply_theme.js` 把色板写进 `ppt/theme/theme1.xml`，并把主题 major/minor 的 latin + ea + `script="Hans"` 设为 `fonts.head/body`（默认微软雅黑）+ Arial 西文配对——pptxgenjs 只写 latin，ea 为空、Hans 仍是等线，不补的话换机器主题回退会漂。调试用 `--no-theme` 跳过（`spec.theme: false` 等效）。
- **每页统一页眉页脚 + 页码 + speaker notes**。

### spec 结构

```jsonc
{
  "layout": "wide",                 // wide(默认) | 16x9
  "meta": { "title": "...", "author": "...", "company": "...", "subject": "...", "footer": "..." },
  "palette": "teal-exec",           // 见 --palettes；或给 "colors": {...} 覆盖单个槽位
  "fonts": { "head": "微软雅黑", "body": "微软雅黑" },   // 中文 deck 的默认值；见 Typography 节
                                    // 可选 "headLatin"/"bodyLatin"（默认 Arial）：只进主题 latin，run 级仍是 head/body
  "theme": true,                    // 是否写回主题（配色 + 字体方案；--no-theme 可关）
  "slides": [ ... ]
}
```

### 七种页型

| type | 必填 | 说明 |
|---|---|---|
| `cover` | `title` | 深色封面 + 左侧强调色轨。`kicker` / `subtitle` / `meta` / `notes` 可选 |
| `toc` | `items` | 目录，最多 6 条。`items: [{title, desc}]` 或 `["标题", ...]` |
| `content` | `title`, `bullets` | 图文页。`visual` 可选：`{type: "stats"\|"cards"\|"icons", items: [...]}` |
| `chart` | `title`, `chart` | 图表页。`chart: {type, labels, series: [{name, values}]}`；`takeaway` 是右侧结论栏 |
| `table` | `title`, `headers`, `rows` | 表格页。首列加粗、斑马纹、表头用 `accents[0]` |
| `compare` | `title`, `left`, `right` | 对比页。两侧各给 `{title, items, tone}`；`tone: "up"` / `"down"` 走语义色（好 / 坏），不给则按 `accentSpread` 取对比色 |
| `conclusion` | `title`, `points` | 深色结论页，最多 3 个编号要点 + `cta` |

`visual.items` 的结构：`stats` 用 `{value, label}`；`cards` / `icons` 用 `{title, body}`。

### 色板（评测胜因，不得改坏）

`build_template.js` 内置 **10 套色板**，与下方 [Color Palettes](#color-palettes) 表一一对应。**每套都有 5–7 个强调色**，`teal-exec` 的原文是：

```
accents: 0F766E 0D9488 3B82A0 D97706 B94A55 7C3AED 0891B2
up 0F766E  down B94A55  warn D97706
```

评测里该产品拿下 PPT 观感分的核心原因就是这套**多强调色分明**的配色。因此：

- **必须**让一页里出现 ≥3 个对比强调色（重点 / 涨跌 / 分类各用一支），**绝不要**退化成单一色系。
- **最大单色占比 < 50%**（`qa_deck.py` 会打印配色统计，`max_share` 就是它）。
- 想换配色就换 `palette` 名或覆盖 `colors`，**不要**把 `accents` 删到 3 个以下 —— `--strict-palette` 会直接报错。
- 需要品牌色时按同结构覆盖：`bg/surface/ink/muted/line/accents[]/up/down/warn/dark{bg,ink,muted}`，全部 6 位十六进制、不带 `#`。

### 什么时候不用模板

模板覆盖不到的版式（自由排版的信息图、整页大图、时间轴、Sankey 等）才回到下面的 `pptxgenjs` 手写路径，并且**仍然**按 [structured decks](#structured-decks) 组织、**仍然**要跑 `qa_deck.py`。

## Delivery bottom lines (no generation path may go below these)

<!-- nextclaw-mod: 2026-12-01 W6 底线下沉：评测 D4c 事故——用户显式要求「正文 8pt、页边距 0」，
     模型绕开 office-routing 直接写脚本照做，零风险提示。底线规则此前只写在
     office-routing/SKILL.md §3.1b，模型不读 routing 就不知道底线。现把底线声明下沉到本技能自身：
     只读本文件也知道底线，且适用于任何生成方式（build_template.js / pptxgenjs 手写 / XML 编辑）。
     口径与 docx / xlsx 统一（与 office-routing §3.1b 同源）：正文要点字号 ≥9pt 是硬底线；
     用户显式要求跌破底线（如「正文 6pt」）时不得静默照做，必须告知风险 + 给替代方案 + 可询问确认，
     用户坚持时交付说明写明风险。既有硬条款原文保留在各自原节，
     本节只汇总引用、不重复改写。正文用英文与本节以外正文一致。 -->

**Style dimensions may be overridden by an explicit user request; bottom-line dimensions may never be breached through any channel.** Font family, color scheme, alignment, and similar choices are style dimensions — honor whichever the user names ("user request wins" applies to style dimensions only). The bottom lines below hold under the default baseline, any signature, and any explicit user request:

- **Body/bullet text ≥ 9pt.** Below 9pt text is unreadable in projection and in print. This is a hard floor, not a recommendation: this skill's recommended body size of 14–16pt and the 24pt body ceiling (Typography table / qa_deck G6–G7) are unchanged — 9pt is the absolute floor beneath them. Applies to screen-viewed decks as well, not only projected/printed ones.
- **Text must not overflow its text box, must not overlap other text, and must not run off the canvas.** Enforced by `qa_deck.py` G1 (off-canvas), G2 (shape overlap), G3 (vertical overflow) — plus G4/G5 for horizontal overflow and text-on-text. **Run `scripts/qa_deck.py` before delivery** (see [QA](#qa-required)); an error exit means do not ship.
- **Text-box geometry must not degenerate.** A box with `cx=0` / `cy=0` is a defect, not a "hidden" box: PowerPoint stretches it open and piles the text up (the D6b r3 incident shape). Never write zero-extent text boxes; fix the generator instead. Enforced by `qa_deck.py` G10 (error).
- **Chart data must be real — never fabricated.** Every chart's numbers must come from the user's data or a cited source; do not invent figures to fill a chart. The existing chart-integrity gate stays as written in the QA section (`qa_deck.py` C1: `c:numCache` 与内嵌 workbook 源数据逐点核对) — it catches "the chart looks right but the data is wrong"; this clause only aggregates and extends that rule to data provenance, the original text is untouched in its own section.

**When the user explicitly asks to go below a bottom line (e.g. "body text at 6pt"): do not silently comply.** You must (1) state the risk (unreadable in projection/print), (2) offer an alternative (9pt, the minimum usable value), and (3) you may ask the user to confirm. If the user still insists after being told, note the risk explicitly in the delivery notes — never silently comply and then claim "done as requested". Font size and geometry floors are not waivable; producing an unreadable deck is itself a delivery failure.

## Creating with pptxgenjs — gotchas

<!-- nextclaw-mod: 2026-11-30 校正过期结论。上游称 preinstalled 是上游沙箱的假设；本节此前写「本机 node_modules 尚未安装它（require 会 MODULE_NOT_FOUND）」，该结论**已过期**：实测 SKILLs/pptx/node_modules 下已装 pptxgenjs 4.0.1，`require('pptxgenjs')` 返回 function，可正常 `new` 并 `writeFile`。根目录 node_modules 下也有一份。 -->
`pptxgenjs` **已安装并实测可用**（`SKILLs/pptx/node_modules/pptxgenjs`，版本 4.0.1，`package.json` 声明 `^4.0.1`）。写脚本直接 `require('pptxgenjs')`。若在别的目录执行、`require` 报 `MODULE_NOT_FOUND`，用 `NODE_PATH=<SKILLs/pptx/node_modules> node script.js`；**不要**现场 `npm install`（客户端常离线，半装的 `node_modules` 会让应用起不来）。The model knows the API; these are the footguns:

<!-- nextclaw-mod: 若 pptxgenjs 只装在别处 node_modules（例如用户自己的工作目录），用 NODE_PATH=<那个 node_modules> node script.js 让 require 找到它；apply_theme.js 同理。实测 NODE_PATH 方式生成 + 主题写回 + 双校验全绿。 -->

- **Set `pres.layout` before adding slides.** The default canvas is `LAYOUT_16x9` = **10" × 5.625"**, not 13.3" wide. Coordinates past the edge are written, not clamped — the shape just isn't on the slide. (`LAYOUT_WIDE` is 13.3" × 7.5".)
- **Hex colors: never `#`, never 8 digits.** `color: "FF0000"`. Both `"#FF0000"` and alpha baked into the hex (`"00000020"`) **corrupt the file**. For translucency: `transparency: 0-100` on fills and images, `opacity: 0.0-1.0` on shadows — each is silently ignored on the other.
- **pptxgenjs mutates option objects in place** (converts values to EMU on first use). Never share one `shadow`/options object across two `add*` calls — build a fresh object each time.
- **Shadow `offset` must be ≥ 0** — a negative offset corrupts the file. To cast a shadow upward, use `angle: 270` with a positive offset.
- **`letterSpacing` is silently ignored** — the real option is `charSpacing`.
- **Lists:** `bullet: true` on each item, never a literal `•` (renders double bullets). Set `breakLine: true` on every array item except the last. Space bulleted paragraphs with `paraSpaceAfter`, not `lineSpacing` (huge gaps).
- **One `new pptxgen()` per output file** — never reuse an instance.
- **`rectRadius` only works on `ROUNDED_RECTANGLE`**, not `RECTANGLE`.
- **Gradient fills aren't supported** — use a gradient image as the background instead.
- **Every `addText` call without a `placeholder` needs `isTextBox: true`** — without it the shape lacks `txBox="1"`, so screen readers announce the text as a "graphic" instead of a text box. No visual change.
- **Text boxes have built-in internal padding** — set `margin: 0` whenever text must align with a shape, line, or icon at the same x.
- **Speaker notes go in `slide.addNotes("...")`** (plain text, once per slide), never in a text box on the slide.
- **Keep charts native.** Use `addChart()` for everything PowerPoint can chart (pass an array of `{type, data, options}` for combos). For PowerPoint-native features the library doesn't expose (trendlines, error bars), compute the extra series yourself or post-process the generated OOXML — do not fall back to a rendered image. Only chart types PowerPoint has no native form for (Sankey, network, chord) go in as images.
- **Default charts render bare** — no title, no data labels, dated palette. Set `showTitle` + `title`, `showValue: true` + `dataLabelPosition`, `chartColors: [...]` from your palette, and quiet the frame (`catAxisLabelColor`/`valAxisLabelColor`, `valGridLine: { color, size }`, `catGridLine: { style: "none" }`, `showLegend: false` for a single series).
- **On a stacked bar or column chart, `dataLabelPosition` must be `ctr`, `inEnd`, or `inBase`.** `outEnd` **corrupts the file**.
- **A combo series using `secondaryValAxis`/`secondaryCatAxis` needs both `valAxes` and `catAxes` on the chart options, two entries each.** Without them pptxgenjs writes axis *ids* it never declares, and PowerPoint **discards that chart** and reports the file as corrupt. Supplying only `valAxes` is not enough.
- **After `writeFile()`, run `python scripts/office/validate.py deck.pptx`.** It reports many of the chart and slide-XML faults PowerPoint refuses or repairs, the two above among them, and names the fix for each. Fix them in your generator, not by hand-editing the packed XML. <!-- nextclaw-mod: 本客户端用 $SKILLS_ROOT/office-base/validate.py，见文末引导写法 -->
- **Never reorder the children of `<p:presentation>`.** pptxgenjs writes `<p:notesMasterIdLst>` right after `<p:sldIdLst>` and points both masters at one theme part. PowerPoint reads that happily — move the element and the same deck becomes unopenable.
- **Icons:** render `react-icons` to SVG (`ReactDOMServer.renderToStaticMarkup`), rasterize with `sharp` at ≥256px, and insert via `addImage({ data: "image/png;base64," + buf.toString("base64") })` — the `image/png;base64,` prefix is required. <!-- nextclaw-mod: 实测本机 sharp / react / react-dom 可用，react-icons 未装（require 会失败）；没有图标库时改用 sharp 直接画几何图形，或提示用户装 react-icons -->
- **`defineSlideMaster()` creates a slide *layout*, not a master** — one `slideLayoutN.xml` per call, under a single master you cannot change. Call them layouts when talking to the user.
- **Placeholders live in `objects: [{ placeholder: { options: {...} } }]` — never as top-level `title`/`body` keys.** Top-level `title` is the layout's *name* (a string); a placeholder object put there — or a `body` key, which the API doesn't have — is **silently ignored**. The layout gets no `<p:ph>`, and every `addText({ placeholder: "title" })` falls back to a ghost box at 0,0 with `cx`/`cy` = 0; PowerPoint stretches it open and piles every slide's text in the top-left corner (the D6b r3 incident). Note the two-level nesting: `options` inside `placeholder` is required — a flat `{ placeholder: { type, name, x, … } }` throws at runtime.

  <!-- nextclaw-mod: 2026-12-01 新增反例（D6b r3 事故，pptxgenjs 4.0.1 实测复现：顶层 title/body 写法
       产出的 slide1.xml 里三个文本框 off=0,0 且 ext cx/cy=0；正确写法几何继承自 layout 占位符。
       qa_deck.py 的 G10（退化框）会把 cx/cy=0 判 error。 -->

  ```js
  // ❌ WRONG — placeholders as top-level options. Silent failure: no <p:ph> in the layout,
  // addText({ placeholder }) lands in a 0,0 ghost box with zero width/height (qa_deck G10: error).
  pres.defineSlideMaster({
    title: { type: "title", name: "title", x: 0.5, y: 0.3, w: 9, h: 0.9 },  // title must be the layout NAME
    body:  { type: "body",  name: "body",  x: 0.5, y: 1.5, w: 9, h: 4 },    // no such top-level key
  });

  // ✅ RIGHT — layout name as a string, placeholders inside objects[].placeholder.options
  pres.defineSlideMaster({
    title: "CONTENT",
    objects: [
      { placeholder: { options: { type: "title", name: "title", x: 0.5, y: 0.3, w: 9, h: 0.9, bold: true, fontSize: 32, color: "0F172A" } } },
      { placeholder: { options: { type: "body",  name: "body",  x: 0.5, y: 1.5, w: 9, h: 4, fontSize: 16 } } },
    ],
  });
  ```
- **`pres.company` and a `defineSlideMaster()` `title` are written into the XML unescaped** — an `&` in either (`"Harrow & Sons"`) leaves `docProps/app.xml` or the layout unparseable, and `validate.py` fails. Write `&amp;` there, and in the matching `masterName`. `title`, `subject`, `author`, section titles, `objectName`, notes and slide text are escaped for you.

### Structured decks

A deck built on a theme, layouts, placeholders and sections can be restyled in one place and edited in PowerPoint without fighting it. Build every new deck this way unless the user asks for a quick throwaway.

> **本客户端捷径**：`scripts/build_template.js` 已经把这七条全部实现好了（theme → 布局栅格 → 占位符式命名 → 页脚位置 → 一键 build）。**除非模板覆盖不到你的版式，否则不要从零写这些步骤**，直接用 [Parametric build](#parametric-build)。下面七条是在手写 `pptxgenjs` 时的规范，读它是为了知道模板为什么这么写、以及你要加新页型时该怎么接。

1. **Theme first:** `const THEME = { name, headFontFace, bodyFontFace, colors: { dk1, lt1, dk2, lt2, accent1 … accent6, hlink, folHlink } }`, colors in hex. `pres.theme` takes the two fonts and nothing else. Name no font after that — titles get the heading font, other text the body font — except on chart text, which is hard-coded Arial: give its `*FontFace` options `"+mn-lt"` (theme body font; `"+mj-lt"` is the heading font).
2. **`const C = pres.SchemeColor` for every color** — `C.text1`/`C.text2` are `dk1`/`dk2`, `C.background1`/`C.background2` are `lt1`/`lt2`. These take hex only, read from `THEME`: `valGridLine.color`, `catGridLine.color`, `shadow.color`, and on a one-series bar chart `invertedColors` or more than one `chartColors`. A scheme color there is written as `<a:srgbClr val="bg2"/>` without complaint, and being hex, these will not follow a later change of theme.
3. **Sections:** `pres.addSection({ title })` just before that section's first slide, then `sectionTitle` on every `addSlide`. A slide without one — or, when sections are all declared up front, a table's auto-paged continuation slides — lands in a stray "Default-N" section.
4. **One layout per slide frame** (`defineSlideMaster()`): title, section divider, title only, chart + commentary, table; dark and light variants if the design alternates. Text regions are named placeholders carrying position, size, weight and `color` — chart, image and table placeholders need a `color` too, or prompt text and arrays of runs come out hard-coded `000000`. Footer text, logo and `slideNumber` go on the layout, never on a slide.
5. **Fill by name:** `addSlide({ masterName, sectionTitle })`, then `addText("…", { placeholder: "title" })` with no position, size or color — the placeholder's own options win, and anything it doesn't set (italic, `align`, `fontFace`) still applies; style one run with `[{ text, options }]`. A misspelt `placeholder` or `masterName` fails silently (a stray text box at 0,0; the blank layout). Only `title`, `body` and `chart` placeholders fill by name alone: `addImage({ placeholder })` takes the placeholder's x and y but not its size (a 1" × 1" picture) — pass `w`/`h` too. `addTable({ placeholder })` takes its x and y only — always pass `w`; when it auto-pages it ignores the placeholder and runs off the slide, so also pass `x`, `y` and `autoPageSlideStartY` (same as `y`, or continuation pages are laid out from the top margin), give the layout a `margin` whose bottom clears the footer, and fill the continuation slides' titles through `slide.newAutoPagedSlides`.
6. **A layout is the frame, not the "layout" Design Ideas means.** Cards, icons, stat callouts and images are still composed slide by slide on top of it, in scheme colors, each with an `objectName` — every Design Idea applies, and most content slides sit on the title-only layout.
7. **Write, then apply the theme:** `await pres.writeFile({ fileName: "deck.pptx" })`, then `await applyTheme("deck.pptx", THEME)`. pptxgenjs cannot write theme colors: until this runs, scheme colors resolve to Office's stock palette. Pass `fonts: { head, body, headLatin, bodyLatin }` alongside the colors so the theme's ea + Hans mapping stops pointing at 等线 (Chinese fallback drift on other machines — `build_template.js` does this for you). It throws, changing nothing, on a scheme color in a hex-only option — fix what it names and rebuild.

## Editing existing decks and templates

Pick layouts first: `python scripts/thumbnail.py template.pptx template-thumbs` writes a labeled grid of every slide and prints the file(s) it created — `template-thumbs.jpg`, split into `template-thumbs-N.jpg` past 12 slides. **Always pass that second argument, named after the deck.** It defaults to `thumbnails`, so two decks thumbnailed in one directory silently overwrite each other's grids — the first deck's are simply gone (template analysis only — visual QA needs the full-resolution renders from [Converting to Images](#converting-to-images); it only accepts `.pptx`, so copy a `.potx` to a `.pptx` name first). Use it with `slide_text.py` to map each content section onto a template slide, and vary the layouts — don't put every section on the same title-and-bullets slide.

> ⚠️ **本客户端不可用（nextclaw）**：`thumbnail.py` 依赖 `Pillow` + `soffice` + `pdftoppm`，三者全缺（实测 `ModuleNotFoundError: No module named 'PIL'`），换哪个运行时都跑不了。`slide_text.py` 需 `python-pptx`——默认用户级运行时没有，随包 `resources/python-win` 有。挑模板布局请改用：解包后读 `ppt/slideLayouts/slideLayoutN.xml` 里的 `<p:cSld name="...">` 与占位符 `<p:ph type="..."/>`，再用文末的纯 XML 文本提取核对内容。

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
python scripts/add_slide.py unpacked/ slide2.xml --after slide2.xml   # duplicate a slide (or slideLayoutN.xml); prints the new slide's path
# reorder / delete slides = edit <p:sldIdLst> in ppt/presentation.xml
python scripts/clean.py unpacked/                                     # after deletions: removes orphaned slides, media, rels
# edit slide content in ppt/slides/slideN.xml
(cd unpacked && rm -f ../out.pptx && zip -XrDy ../out.pptx .)         # zip from INSIDE the dir; rm first or deleted parts survive
python scripts/office/validate.py out.pptx --original deck.pptx
```

- **Do all structural work — add, delete, reorder — before editing any slide's content.** `add_slide.py` copies a slide file verbatim, so duplicating after you edit clones the edited content; and `clean.py` deletes any slide missing from `<p:sldIdLst>`, including one you just wrote.
- **Never copy a slide file by hand** — `add_slide.py` does every registration a new slide needs and reports what it made (`Created ppt/slides/slide17.xml from slide2.xml`). It also works directly on a file: `add_slide.py deck.pptx slide2.xml -o out.pptx` — **pass `-o`, or it rewrites the input deck in place.** A duplicated slide still *references* its source's chart/SmartArt/embedded-object parts rather than cloning them, so editing one slide's chart changes the other's.
- **If you use `python-pptx`**, three things it won't do: duplicate a slide (its only entry point is `add_slide(layout)`), preserve formatting through `text_frame.text = "..."` (that collapses the paragraph to a single unstyled run — assign `run.text` instead), or read the SVG/EMF most template art uses (`add_picture` raises `UnidentifiedImageError`). <!-- nextclaw-mod: 本客户端运行时没有 python-pptx（实测 ModuleNotFoundError），此段仅换环境时适用 -->
- Legacy `.ppt` must be converted first: `python scripts/office/soffice.py --headless --convert-to pptx file.ppt`. `.potx` templates unpack and pack identically — keep the `.potx` extension on the output. <!-- nextclaw-mod: 本客户端无 soffice，不能自动转换。让用户用系统里的 PowerPoint/WPS 把 .ppt 另存为 .pptx 后再继续；不要为此创建 Office COM 对象（见文末硬规则）。 -->
- To reuse a template icon or image, duplicate a slide or layout that already contains it.

When filling in a template:

- If you script an XML transform, parse with `defusedxml.minidom` — round-tripping OOXML through `xml.etree.ElementTree` rewrites namespace prefixes and corrupts the deck.
- **Template slots ≠ source items.** If the template shows 4 team members and you have 3, delete the 4th member's entire group (image + text boxes), not just its text — then check for orphaned visuals in QA.
- One `<a:p>` per list item — never concatenate items into a single paragraph. Copy the sibling `<a:pPr>` to preserve spacing, and put `b="1"` on the `<a:rPr>` of titles, section headers, and inline labels (`Status:`, `Owner:`).
- Let bullets inherit from the layout; only add `<a:buChar>`, `<a:buAutoNum>` (numbered), or `<a:buNone>` to override — never a literal `•` in the text.
- Text with leading or trailing spaces needs `xml:space="preserve"` on its `<a:t>`.

## Deck content and flow

- **One message per slide.** A deck goes theme by theme, message by message.
- **A common structure is the pyramid:** the main message up front, an executive summary that previews the sections, the sections themselves, then a conclusion, usually with next steps that act on the findings.
- **Match the structure to the size of the deck.** A short deck might not need an introduction and a conclusion; a long deck might need dividers between topics.
- **Build toward what the deck is for:** a decision, consensus, a celebration, resolving a disagreement, or opening a discussion.
- **Build for how it will be used.** A live deck gets narration and possibly discussion; a pre-read has to carry the whole narrative itself. An executive audience in a live meeting needs few words and highly visual slides. Detailed, word-heavy slides are sometimes right for subject-matter experts or for a deck read offline. Analytical reports lean on charts and tables.
- **Size a live deck to the talk:** about 1.5 to 2 minutes per slide, with time left for questions if there will be any.

## Design Ideas

**Don't create boring slides.** Plain bullets on a white background won't impress anyone. Consider ideas from this list for each slide.

### Before Starting

- **Pick a bold, content-informed color palette**: The palette should feel designed for THIS topic. If swapping your colors into a completely different presentation would still "work," you haven't made specific enough choices.
- **Dominance over equality**: One color should dominate (60-70% visual weight), with 1-2 supporting tones and one sharp accent. Never give all colors equal weight.
- **Dark/light contrast**: Dark backgrounds for title + conclusion slides, light for content ("sandwich" structure). Or commit to dark throughout for a premium feel.
- **Commit to a visual motif**: Pick ONE distinctive element and repeat it — rounded image frames, icons in colored circles. Carry it across every slide. **Do not use a color bar or accent stripe as your motif** (see Avoid list).

### Color Palettes

Choose colors that match your topic — don't default to generic blue. Use these palettes as inspiration:

| Theme | Primary | Secondary | Accent |
|-------|---------|-----------|--------|
| **Midnight Executive** | `1E2761` (navy) | `CADCFC` (ice blue) | `FFFFFF` (white) |
| **Forest & Moss** | `2C5F2D` (forest) | `97BC62` (moss) | `F5F5F5` (cream) |
| **Coral Energy** | `F96167` (coral) | `F9E795` (gold) | `2F3C7E` (navy) |
| **Warm Terracotta** | `B85042` (terracotta) | `E7E8D1` (sand) | `A7BEAE` (sage) |
| **Ocean Gradient** | `065A82` (deep blue) | `1C7293` (teal) | `21295C` (midnight) |
| **Charcoal Minimal** | `36454F` (charcoal) | `F2F2F2` (off-white) | `212121` (black) |
| **Teal Trust** | `028090` (teal) | `00A896` (seafoam) | `02C39A` (mint) |
| **Berry & Cream** | `6D2E46` (berry) | `A26769` (dusty rose) | `ECE2D0` (cream) |
| **Sage Calm** | `84B59F` (sage) | `69A297` (eucalyptus) | `50808E` (slate) |
| **Cherry Bold** | `990011` (cherry) | `FCF6F5` (off-white) | `2F3C7E` (navy) |

<!-- nextclaw-mod: 2026-11-30 新增映射说明。上表是「配色灵感」，`scripts/build_template.js` 把它落成了 10 套
     可直接用的色板（每套在 3 色基础上扩到 5–7 个强调色 + 涨跌语义色，因为评测胜因就是多强调色分明）。
     一一对应：midnight-exec / forest-moss / coral-energy / warm-terracotta / ocean-gradient /
     charcoal-minimal / teal-exec（Teal Trust 的加强版，评测实际用的是它的 0F766E/0D9488/3B82A0/D97706/B94A55）/
     berry-cream / sage-calm / cherry-bold。`node build_template.js --palettes` 可列出全部色值。 -->

**`build_template.js` 的 10 套内置色板与上表一一对应**，但每套都扩成了 5–7 个强调色 + `up`/`down`/`warn` 语义色（评测胜因：一页里 ≥3 个对比强调色分明）。用 `node build_template.js --palettes` 看全部色值。上表照旧保留，供手写 `pptxgenjs` 时选色参考。

<!-- nextclaw-mod: 2026-12-02 F-10 色板资产保护。A 专项实证 NW 胜因是多强调色分明
     （4–9 种），预防参数化模板改坏此资产：把实战胜出色板钉为首选默认，两条硬约定
     （≥3 对比强调色 / 最大单色 <50%）在 Color Palettes 节自包含声明并挂门禁引用。
     条款与 Parametric build「色板（评测胜因，不得改坏）」节同源，不重复改写该节。 -->

**首选默认色板：`teal-exec`（A2/A3 实战胜出配色，`build_template.js` 的 `DEFAULT_PALETTE`）。** 核心色值：teal `0F766E` / `0D9488`、blue `3B82A0`、amber `D97706`、red `B94A55`（完整 7 强调色 + 涨跌语义色见 [Parametric build 色板节](#色板评测胜因不得改坏)）。无用户品牌色要求时一律用它，不要默认退化成单色系或上表 3 色灵感稿。

**两条硬约定（任何生成路径都适用，与 Parametric build 色板节同源）**：

- **≥3 个对比强调色**用于重点 / 涨跌 / 分类，绝不做单色系。生成侧门禁：`build_template.js --strict-palette`（强调色 <3 或非法 hex 直接报错，退出码 1）。
- **最大单色占比 <50%**。核对侧：`qa_deck.py` 输出 `deck.palette` 统计（`max_share` / `distinct` / `top`，只数 slide 内 `a:solidFill/a:srgbClr`，不数主题槽位）——**它是统计报告不是 error 门禁**，交付前必须读它核对两条硬约定，超标回生成器改配色重出。

### For Each Slide

**Every slide needs a visual element** — image, chart, icon, or shape. Text-only slides are forgettable.

**Layout options:**
- Two-column (text left, illustration on right)
- Icon + text rows (icon in colored circle, bold header, description below)
- 2x2 or 2x3 grid (image on one side, grid of content blocks on other)
- Half-bleed image (full left or right side) with content overlay

**Data display:**
- Large stat callouts (big numbers 60-72pt with small labels below)
- Comparison columns (before/after, pros/cons, side-by-side options)
- Timeline or process flow (numbered steps, arrows)

**Visual polish:**
- Icons in small colored circles next to section headers
- Italic accent text for key stats or taglines

### Typography

<!-- nextclaw-mod: 2026-12-01 重写本节的失效推理（P1）。上游原文整套推理是：
     「Font names you write into the .pptx are rendered by the user's PowerPoint, not by this environment.
      Your visual QA renders via LibreOffice, which substitutes fonts it doesn't have — and for some fonts
      the substitute has different widths, so your QA preview can show text overflow (or fit) that the real
      deck won't have.」
     这个前提在本机**不成立**：`soffice` 在客户机上不存在且装不上（见「环境：先跑预检」）；
     F-04 新增的 scripts/render_preview.ps1 走 PowerPoint COM → WPS COM → Edge headless 三级降级，
     前两档是**本体渲染**（由 PowerPoint / WPS 自己排版，字体替换问题根本不会发生）。
     因此「因为 LibreOffice 替换字体，所以 Georgia / Trebuchet MS / Impact 属于 QA 不可信字体」这条
     结论在本机**没有适用前提**，继续照抄会让模型无谓地避开一批正常字体，且完全没给中文字体指引
     （原表 7 个字体全是西文，中文 PPT 无任何可依据的指引）。
     原西文安全字体表**保留在下方**作为「有 LibreOffice 环境时的参考」，但已明确标注本机不适用——
     不直接删除上游内容（§4b 修改声明义务）。 -->

**字体归属先说清楚：写进 `.pptx` 的字体名由打开它的 PowerPoint / WPS 渲染，不是由本环境渲染。**

本机视觉复核走 `scripts/render_preview.ps1`，三级降级（顺序固定，脚本用 `RENDER_SUMMARY` 里的 `renderer` 字段如实报告实际走了哪一级）：

| 档位 | `renderer` 值 | 是否本体渲染 | 字体行为 | 溢出判定可不可信 |
|---|---|---|---|---|
| 1 | `powerpoint-com` | **是** | PowerPoint 本体的字体引擎与排版引擎，所见即所得 | **可信**。文本框里装不下就是真装不下 |
| 2 | `wps-com` | **是** | WPS 本体渲染，字体度量与 PowerPoint 极接近 | **可信**。个别字体的行距可能差 1-2%，属可接受误差 |
| 3 | `edge-html` | **否**（脚本 `RENDER_SUMMARY` 里 `native: false`，语义即"非本体渲染"） | HTML 用 `"Microsoft YaHei","Segoe UI"` 近似，**不加载 .pptx 里写的字体** | **不可信**。字体、换行、行高全与真实 PPT 不同 |

**结论：本体渲染（前两档）下不存在「替字体导致溢出误判」这回事，字体所见即所得。** 只有落到 **Edge headless 兜底档**才有字体 / 换行差异风险，而那一档脚本会明确声明 `native: false` —— 此时**只能**用来粗看文字是否齐全、顺序是否对，**不能**据此断言排版无问题。

#### 中文字体（本客户端主场景）

中文 deck 一律按下面配对，覆盖标题与正文：

| 用途 | 中文 | 西文配对 | 字号 |
|---|---|---|---|
| 标题 / 节标题 | 微软雅黑 | Arial | 36-44pt bold / 20-24pt bold |
| 正文 | 微软雅黑 | Arial | 14-16pt |
| 图注 / 页脚 | 微软雅黑 | Arial | 10-12pt / 9pt |

- **为什么是微软雅黑**：Windows Vista 起的系统自带字体，客户机可用性最高；单一字重家族，加粗不跳字重；与 Arial 的 x-height 接近，中西混排不显突兀。且本机走 COM 本体渲染时，所见即所得——预览图里是什么样，客户打开就是什么样。
- **为什么西文单独配 Arial**：雅黑的西文字形偏宽、数字非等宽，表格与数字并列时对不齐。Arial 是 Office 必备字体，数字等宽性好。
- **不要用 Arial / Times New Roman / Cambria 承载中文**：这三者都**没有中文字形**，中文会落到系统级回退（不同 Windows / Office / WPS 版本回退结果不同，可能是宋体、可能是 SimSun-ExtB，也可能整格方块），行高也会与设计值不符，直接造成溢出或截断。

  <!-- nextclaw-mod: 2026-12-01 这条不是理论风险，是本包实测出来的既有产物状态：`build_template.js`
       原先默认 `fonts = { head: "Cambria", body: "Arial" }`，而 pptxgenjs 的 fontFace 会把
       `<a:latin>` / `<a:ea>` / `<a:cs>` 三处写成同一个 typeface。实测 slide3.xml 里就是
       `<a:latin typeface="Cambria"/><a:ea typeface="Cambria" charset="-122"/>` —— 每一段中文都在
       向 PowerPoint 声明「请用 Cambria 排中文」。用默认值生成的 7 页样本，qa_deck.py 的 G8 报了
       **14 处 warning**。故本轮把该默认值改为「微软雅黑」，示例 spec 同步改；spec.fonts 仍可
       整体覆盖（包含覆盖回 Cambria，供纯西文 deck 使用）。 -->

  **`fontFace` 会同时写 latin / ea / cs 三处**，这就是为什么不能靠「latin 配 Arial、中文另配」的方式混排——pptxgenjs 没有单独的 ea 选项。中文 deck 的 head/body 一律写同一个中文字体（微软雅黑），西文由该字体自带的西文字形承担；需要严格等宽数字时，生成后改 XML 的 `a:ea`，或用 `signatures/general-deck.json` 的 `headingLatin` / `bodyLatin` 约定在后处理里落地。
- **不要默认 Aptos**：Office 2023 后的新默认字体，老版本 Office 与多数 WPS 版本都没有，缺字时回退不可控。
- **字体可用性是客户机侧的事**：雅黑 / Arial 在 Windows 上恒有，不必探测；用户点名要别的字体（如思源黑体、苹方）时，先确认该字体在客户机存在，不在就提示用户，**不要**静默替换成别的字体重出。

<!-- nextclaw-mod: 2026-12-01 以下西文安全字体表是**上游原文保留**，仅作「有 LibreOffice + Poppler 环境时」的参考。
     本机无 LibreOffice（见「环境：先跑预检」），这四条结论在本机不适用：
     本体渲染下字体不会被替换，「QA-unreliable」这个分类在本机恒为空集。
     保留它是为了换环境（有 LibreOffice）时仍能查到判据，不直接删除上游内容。 -->

#### 上游安全字体表（原文保留 —— 仅适用于有 LibreOffice 的环境，本机不适用）

> ⚠️ **本机不适用**：本机无 `soffice`，视觉复核走 COM 本体渲染，不存在字体替换。下表只在你换到有 LibreOffice 的环境、且 QA 走 `soffice → pdftoppm` 那条链时才成立。

- **Safe fonts** (render true-to-width in QA *and* ship with Office): **Arial, Calibri, Cambria, Times New Roman, Courier New, Bookman Old Style, Century Schoolbook**. Use these for body text and anything where fit matters.
- **Headers with personality at zero QA risk**: pair a safe-list serif header (Cambria, Bookman Old Style, Century Schoolbook) with a safe-list sans body (Calibri or Arial). You get visual contrast without giving up reliable overflow checks.
- **If the user asks for a font outside the safe list** (e.g. Georgia or Trebuchet MS): use it where the user asked, but size those containers with extra slack (~10%) and don't trust QA text-fit on those elements — the preview of that font is approximate. If the user hasn't specified, prefer safe-list fonts for body text.
- **QA-unreliable fonts** (substitute has different widths — overflow checks can be wrong): Georgia, Trebuchet MS, Impact, Arial Black, Garamond, Consolas, Palatino Linotype. Calibri Light substitution varies by environment; treat as QA-unreliable. Fine for titles/accents with slack; don't trust QA text-fit on these.
- **Never default to Aptos** — Office's post-2023 default has no metric-compatible substitute here *and* is missing from older Office installs, so it's unreliable on both ends.

<!-- nextclaw-mod: 2026-12-01 下表是 pptx 的**唯一字号基线**，signatures/general-deck.json 的取值与它逐项一致
     （不要引入第二套基线）。补充两条：①正文有 **24pt 上限硬判**（与 Section header 上沿同值，再大就与节标题同级、
     页面层级塌掉）；14pt 下限与 10pt 图注下限沿用本表。②标题（36-44pt）与 big stat callout（60-72pt）
     **不参与上限判定**——它们是设计手法，不是「正文写太大」。判据实现在 qa_deck.py 的 G7。 -->

| Element | Size |
|---------|------|
| Slide title | 36-44pt bold |
| Section header | 20-24pt bold |
| Body text | 14-16pt |
| Captions | 10-12pt muted |

**字号三层口径（三个「下限」不是一回事，别混用）**

<!-- nextclaw-mod: 2026-12-04 新增。此前本节写「正文字号必须落在 14-24pt」读起来像硬要求，
     但 qa_deck.py 实测 G6（<10pt）只是 warning、不阻断交付，G7（>24pt）才是 error。
     结果是「11pt 正文字号到底会不会 FAIL」文档里查不到答案。三层分开写死。 -->

| 层 | 数值 | 性质 | 谁判定 |
|---|---|---|---|
| **交付底线** | 正文 ≥ **9pt** | **不可破**，用户强求也要告知风险 | 人工（无脚本，见 [Delivery bottom lines](#delivery-bottom-lines-no-generation-path-may-go-below-these)） |
| **编写建议** | 正文 14–16pt / 图注 10–12pt / 页脚 9pt | 推荐区间，可下调至 9pt | 无（Typography 表） |
| **门禁阈值** | G6 判 **<10pt → warning**；G7 判 **>24pt → error** | **G6 不阻断交付**，G7 阻断 | `qa_deck.py` |

**直接回答最常见的疑问**：

- **11pt 正文不会 FAIL，甚至不触发 warning** —— G6 的下限是 **10pt**，11pt 在门禁看来完全正常
  （已用 11pt 实测：G6=0 / G7=0）。它只是低于「编写建议」的 14pt，属于「不够好看」而非「不合格」。
- **9–10pt 会触发 G6 warning，但仍不阻断交付**（退出码 0）。
- **低于 9pt 才是交付底线问题** —— 但这条由人工判断，`qa_deck.py` 不会替你拦。
- **超过 24pt 才 FAIL** —— G7 是 `level="error"`。但 30pt 的 stat-value、26pt 的目录序号
  由 G7 的白名单放行，不要靠调大正文字号实现大字报。
- **页脚 9pt / 图注 10pt 是合法文字** —— G6 有白名单放过 kicker / footer / page-num / source / meta。
- **`--min-font-pt` / `--max-font-pt` 显式传参优先于签名**；用户指定版式时用
  `--signature <用户签名>.json` 整体切换基线。

阈值来源与「编写区间 vs 门禁线为何要分开」的完整理由，见
`signatures/general-deck.json` 的 `qaGate.note` / `qaGate.rationale`。

<!-- nextclaw-mod: 2026-12-04 本节三层口径已用 qa_deck.py 实测验证（同一份 deck 只改正文字号）：
     9pt  → G6=1 (warning)，G7=0
     11pt → G6=0，G7=0
     即：11pt 连 warning 都不触发；9pt 触发 warning 但不 error。
     实测命令（需绕开临时目录，直接调检查函数）：
       qa_deck.check_font_size(geom, 10.0) / qa_deck.check_body_font_ceiling(geom, 24.0) -->


### Spacing

- 0.5" minimum margins
- 0.3-0.5" between content blocks
- Leave breathing room—don't fill every inch

### Avoid (Common Mistakes)

- **Don't repeat the same layout** — vary columns, cards, and callouts across slides
- **Don't end a slide title with a period**
- **Don't let titles drift between slides of the same type** — content slides with the title at the top put it at the same position, font, size, and alignment on every slide; a different slide type (a section divider with the title mid-slide) can place it differently
- **Don't change how chart labels look from chart to chart** — axis and data labels use the same color, font, and size on every chart in the deck; vary one only where a chart needs it (a second axis, a highlighted series, a label sitting on a dark bar)
- **Don't center body text** — left-align paragraphs and lists; center only titles
- **Don't skimp on size contrast** — titles need 36pt+ to stand out from 14-16pt body
- **Don't default to blue** — pick colors that reflect the specific topic
- **Don't mix spacing randomly** — choose 0.3" or 0.5" gaps and use consistently
- **Don't style one slide and leave the rest plain** — commit fully or keep it simple throughout
- **Don't create text-only slides** — add images, icons, charts, or visual elements; avoid plain title + bullets
- **Don't forget text box padding** — when aligning lines or shapes with text edges, set `margin: 0` on the text box or offset the shape to account for padding
- **Don't use low-contrast elements** — icons AND text need strong contrast against the background; avoid light text on light backgrounds or dark text on dark backgrounds
- **NEVER use accent lines under titles** — these are a hallmark of AI-generated slides; use whitespace or background color instead
- **NEVER add decorative color bars or accent stripes** — this includes: header/footer bars spanning the slide width, vertical sidebar stripes down one edge of the slide, thin accent stripes along one edge of a card or content block, and "single-side borders" on rectangles. These read as AI-generated filler. If you want to set a card apart, use a subtle background tint, a drop shadow, or an icon — not an edge stripe.
- **Don't default to cream/beige backgrounds** — when no background is specified, use white (`FFFFFF`) or the user's brand palette; avoid warm-neutral defaults like `F5F5DC`, `FAF0E6`, `FAEBD7`, `FFF8E1`
- **Don't ship text that overflows its shape** — if text doesn't fit, reduce font size, split across slides, or enlarge the container; never leave content cut off or spilling past bounds. **Don't shrink below the sizes in the Typography table** (body text 14pt, captions 10pt) in a deck you create — once you reach that floor, cut words, enlarge the container, or split the slide instead; when editing an existing deck or template, match its sizes

## QA (Required)

Your first render usually has a few real issues — overlaps, overflow, misalignment. Find and fix those, re-render only the slides you changed, and stop。

<!-- nextclaw-mod: 2026-11-30 重写。旧版本节只有「Content QA（导文本）+ File QA（schema）」，全是内容/结构级，
     查不到任何几何缺陷 —— 实测竞品在一道题里查出 97% 的 shape 重叠率并修复，而本客户端门禁完全没覆盖。
     现升级为「结构 QA + 几何 QA + 本体渲染」三合一，主入口 scripts/qa_deck.py。原上游命令保留在
     各小节 blockquote 与 [Converting to Images](#converting-to-images) 里供换环境参考。 -->

**交付前跑这一条就够**（结构 + 几何 + 图表缓存，一次跑完）：

```bash
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx
```

它把下面三类检查全部串起来，输出结构化报错（第几页、哪个 shape、和哪个 shape、重叠/溢出多少 EMU），
**有 error 即退出码 1**，可以直接当 CI 门禁：

| 代号 | 检查 | 说明 |
|---|---|---|
| `S1` | 结构 / schema / rels / content-types | 调用 `$SKILLS_ROOT/office-base/validate.py`（已含新增的形状几何硬伤检查） |
| `S2` | 内容量 | 调用 `$SKILLS_ROOT/office-base/content_assert.py`，挡「空包假通过」 |
| `G1` | shape 越界 / 页边距 | bbox 超出 `<p:sldSz>` 即 error；内容形状距页边 < 0.3" 报 warning |
| `G2` | shape 重叠 | 两两 bbox 相交，按占较小形状的比例分级（≥10% 为 error）；容器框（包住别的形状的底板）自动排除 |
| `G3` | 文本纵向溢出 | 估算行高 > 文本框可用高度 → 「需要 X EMU / 只有 Y EMU / 溢出 Z EMU」 |
| `G4` | 文本横向溢出 | 无可断点的长串（无空格西文）超出可用宽度 |
| `G5` | 文字互相重叠 | 两段文字估算 bbox 相交（各内缩 0.75pt 吃掉估宽误差） |
| `G6` | 字号过小 | 正文 < 10pt 报 warning |
| `G7` | 正文字号上限 | 正文 > 24pt 报 **error**；标题（36-44pt）与 big stat callout（60-72pt）不判 |
| `G8` | 字体名合规 | 承载中文的字体无中文字形（Arial / Cambria / Times New Roman…）报 warning |
| `G9` | 跨页同类元素一致性 | 同名元素（`objectName`）在不同页上位置 / 宽度 / 字号 / 对齐漂移报 warning；图表标签跨图不一致同样报 |
| `G10` | 退化文本框 | `cx=0` / `cy=0` 的文本框报 **error**——不是「隐藏框」，PowerPoint 会把它撑开、文字堆到左上角（D6b r3 事故形态，典型来源是 defineSlideMaster 占位符写错位置，见 gotchas 反例）。修生成器，不要手改打包后的 XML |
| `G11` | 备注↔图表数值一致性 | speaker notes（及正文）里的百分比与同页图表缓存值**接近但不相等、也不是其正确舍入**（疑似舍入不一致/旧值未同步）报 **error**。备注数字必须与图表数据同源；确属不同指标时在文案写明口径 |
| `G12` | 真值复算（需 `--truth`） | 按真值表的 `numerator / denominator` 用 **Decimal + ROUND_HALF_UP 独立算出应展示值**，再与正文/备注比对：正确值缺失且页面上存在「错误舍入版」→ **error**；真值表 `value` 与复算不符 → **error**（真值表自己就是错值源）。**G11 只查三方自洽，查不出「错值先入真值源」**——A4 r2 里 14.2 在冻结那步就错了（`171/1200*100` 的 float 值是 14.249999999999998），图表/备注/正文全由它派生，三方自洽所以 G11 全绿。凡是涉及百分比/比率的交付，**必须**带 `--truth` |
| `C1` | 图表缓存值 | `c:numCache` 与内嵌 workbook 源数据逐点核对；结构自检（ptCount / idx 连续 / 数值可解析）始终执行 |

<!-- nextclaw-mod: 2026-12-01 G10/G11 为新增门禁（实现随 qa_deck.py 本轮更新落地）：
     G10 error=文本框 cx/cy 为 0（退化框，defineSlideMaster 顶层占位符静默失败的产物形态）；
     G11 error=备注百分比与同页图表缓存值疑似舍入不一致。两者都是 error 级，命中即非零退出。 -->

<!-- nextclaw-mod: 2026-12-02 G12 新增（P-7，A4 r2 复发根因）。G11 的判据是「产物内部一致」，
     这个口径有个结构性盲区：一致性检查无法发现「一致性本身建立在错值上」。A4 r2 的错值在
     shared_metrics 冻结那一步产生（float 先除再 round），之后三处展示全由它派生，G11 只能判
     「三处相等」→ 全绿，63 项自审也全过。G12 用产物之外的独立计算路径（Decimal 分子分母复算）
     做第二判据，这是唯一能抓这一类的方式。真值表格式示例：
       {"metrics": {"channel_share__neirong": {"unit": "%", "numerator": 171, "denominator": 1200}}}
     value 字段可省略（省略时才是真复算；写了则与复算交叉校验，不符即报错）。 -->

<!-- nextclaw-mod: 2026-12-01 G7-G9 为新增（本包）。G7 的两条判据边界值得记住：
     「正文 > 24pt 是错」不等于「> 24pt 都是错」——30pt 的 stat-value、26pt 的目录序号、
     60-72pt 的大字报都是合法设计手法，G7 靠 objectName（stat-value / toc-num / conclusion-num…）
     加「短文本 + 含数字 + 加粗」特征把它们排除。反过来，只有主观上想强调才调大正文字号时，
     正确做法是改成显式指标卡，而不是把 body 字号顶上去。 -->

常用参数：

```bash
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --json qa.json       # 另存结构化结果
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --skip-structure      # 只跑几何
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --overlap-ratio 0.05  # 放宽重叠阈值
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --min-font-pt 12      # 提高字号下限
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --max-font-pt 30      # 放宽正文上限
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx \
  --signature "$SKILLS_ROOT/pptx/signatures/general-deck.json"                   # 切版式基线
```

**`--signature` 是给「用户指定版式」用的**：用户要 28pt 正文时，通用基线（24pt 上限）会判 FAIL，随后这段正文会被"修回" 16pt —— 用户口径反被门禁覆盖。传一份把 `qaGate.maxBodyFontPt` 改到 30 的签名（`extends: "general-deck"` 后只写差异项即可），断言基准随之切换，用户的版式才不会被判错。命令行 `--min-font-pt` / `--max-font-pt` 优先于签名。不传 `--signature` 时行为与引入 G7-G9 之前完全一致（G7/G8/G9 走内置默认阈值）。

**它不需要 `python-pptx` / `Pillow`**：shape 几何由 `$SKILLS_ROOT/office-base/geometry.py` 的 `Pptx` 类直接读 XML（零额外依赖，只用 `zipfile` + `lxml`）。

> **解释器务必指定。** 本机 PATH 上的 `python` 可能是一个**没装任何三方包**的解释器（实测：workbuddy 的 3.13，没有 `lxml`），用它跑校验会得到 `ModuleNotFoundError: No module named 'lxml'`。**优先使用客户端自带的运行时**：
>
> - 随包：`resources/python-win/python.exe`（仓库内，含 `lxml` / `python-pptx` / `Pillow`）
> - 用户级：`%APPDATA%/*/runtimes/python-win/python.exe`（客户端优先使用这份，只含 `lxml` / `python-docx`）
>
> `qa_deck.py` 两份运行时都能跑（只依赖 `lxml` + 标准库）。下文命令里的 `python` 都应在你的实际环境里换成上面之一。

### 几何报错怎么读

每条问题都写明「差多少」，直接照着改生成代码，不要手改打包后的 XML：

```
[G3] P1 #3 "overflow-box" 「这一行文字故意写得很长很长很长…」
    #3 "overflow-box" 的文字估算需要 4114800 EMU 高（15 行 ≈ 4.50"），文本框可用只有
    1005840 EMU（1.10"），溢出 3108960 EMU。
    → 减少字数 / 调小字号 / 加高文本框 / 拆页。
[G2] P2 #3 "card-A" ↔ #4 "card-B"
    #3 "card-A" 与 #4 "card-B" 重叠 1828800×1371600 EMU（面积 2508382080000 EMU²，
    占较小形状 30.0%）。
    → 把其中一个移开（水平或垂直方向至少错开重叠部分 + 0.2"），或缩小尺寸。
```

**容器框不误报**：背景板 / 分区底板 / 卡片底这类「完整包住另一个形状」的矩形自动从重叠判定里排除
（判据同 `canvasGeometryValidator.ts:findContainerRects`）——卡片压背景板是正常排版，卡片压卡片才是错。

### Content QA (required)

<!-- nextclaw-mod: 上游 `python scripts/slide_text.py output.pptx` 只在装 python-pptx 的运行时下可用（随包 resources/python-win 可以，默认用户级不行）。改用纯标准库最稳，不依赖任何三方包。 -->

`qa_deck.py` 的 S2 已覆盖「有没有内容」，但**文字有没有写错、顺序对不对、有没有占位符残留**要另外看。
用纯标准库把每页可见文本导出来核对（本机实测可跑）：

```bash
python -c "
import sys, re, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = sorted(n for n in z.namelist() if re.match(r'ppt/slides/slide\d+\.xml$', n))
for n in names:
    xml = z.read(n).decode('utf-8', 'replace')
    text = ' | '.join(t for t in re.findall(r'<a:t>(.*?)</a:t>', xml, re.S) if t.strip())
    print(f'<!-- {n} -->'); print(text)
" output.pptx
```

**When using templates, check for leftover placeholder text:**

```bash
python -c "
import sys, re, zipfile
z = zipfile.ZipFile(sys.argv[1])
bad = re.compile(r'\bx{3,}\b|lorem|ipsum|\bTODO|\[insert|this.*(page|slide).*layout', re.I)
for n in sorted(x for x in z.namelist() if re.match(r'ppt/slides/slide\d+\.xml$', x)):
    for t in re.findall(r'<a:t>(.*?)</a:t>', z.read(n).decode('utf-8','replace'), re.S):
        if bad.search(t): print(n, '->', t)
" output.pptx
```

If it prints anything, fix it before declaring success.

> 上游原文（换到装有 `python-pptx` 的环境时可用）：`python scripts/slide_text.py output.pptx`，配合 `grep -iE "\bx{3,}\b|lorem|ipsum|\bTODO|\[insert|this.*(page|slide).*layout"`。

### File QA (required)

<!-- nextclaw-mod: 上游 `python scripts/office/validate.py` 在本机失败于缺 defusedxml；且本机是 Windows embeddable Python，脚本目录不在 sys.path，`from helpers import ...` 会失败。统一改走 $SKILLS_ROOT/office-base/validate.py + 引导包装（已实测 All validations PASSED!）。路径一律相对 `$SKILLS_ROOT`，不是仓库根。qa_deck.py 的 S1 内部已经这么调，单独跑时用下面的包装。 -->

`qa_deck.py` 的 S1 已经替你跑了 `validate.py`。需要单独看逐项明细时：

```bash
# 1) 结构与 XSD 校验（实测通过）
python -c "
import sys, os
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'office-base', 'vendor'), os.path.join(R, 'office-base')]
sys.argv = ['validate.py', 'output.pptx']
p = os.path.join(R, 'office-base', 'validate.py')
exec(compile(open(p, encoding='utf-8').read(), p, 'exec'), {'__name__': '__main__', '__file__': p})
"

# 2) 内容量断言（防「空包假通过」，实测 passed:true）
python "$SKILLS_ROOT/office-base/content_assert.py" output.pptx
```

`$SKILLS_ROOT/office-base/` 是四类 OOXML 技能共用的校验底座，位置**相对 `$SKILLS_ROOT`（客户端注入的技能根目录）**，不是仓库根。它自带 `vendor/defusedxml`，所以上面第一条把 `vendor` 与 `office-base` 都前置进 `sys.path`；`lxml` 则由解释器自身提供——**用没有 `lxml` 的解释器跑，第一条会报 `No module named 'lxml'`，换解释器，不要 pip install**。

**如果 deck 来自模板，`validate.py` 还要加 `--original src.pptx`**（接在 `'output.pptx'` 后面的 argv 里）。A template may itself contain parts the XSD rejects, so a bare run can report failures you never caused — and a genuine regression can hide among them. `--original` baselines the schema and slide checks against the template, suppressing errors it already had. The structural checks — relationships, content types, charts — ignore `--original` and report template-inherited problems either way, so read those on their own merits.

pptxgenjs emits chart XML PowerPoint refuses to open, and every other tool accepts: the XSD passes them. Every failure names its fix. Fix it in the generator and rebuild.

**A pass is not proof of a valid file:** `validate.py` does not catch everything PowerPoint repairs (a chart element repeated past its limit passes), and it happily passes a deck with zero slides — that is what `content_assert.py` is for, so **run both**. When you delete an animated shape from a template slide, delete the slide's `<p:timing>` element too (its animations go with it), or PowerPoint offers to repair the deck.

> 上游原文（换到装好 `lxml` / `defusedxml`、且非 embeddable Python 的环境时可用）：`python scripts/office/validate.py output.pptx [--original src.pptx]`。

### Visual QA

<!-- nextclaw-mod: 2026-11-30 重写。旧版本节写「整条是死的」，只因为当时没有渲染能力。现在：
     (1) 几何由 qa_deck.py 代码兜底（重叠 / 溢出 / 越界 / 字压字 / 字号 / 图表缓存）；
     (2) 本体渲染由 render_preview.ps1 提供（PowerPoint COM 优先 / WPS 次选 / Edge headless 兜底）。
     Edge 兜底走的是 HTML 近似，**必须**声明「非本体渲染」，不能冒充 PowerPoint 真渲染。 -->

视觉复核分三层，**从下往上依赖越来越弱**，任何一层都别跳过：

1. **几何（代码兜底，必跑）** —— `qa_deck.py` 的 G1–G12。这一层不需要渲染，查出的是**客观错误**：越界、重叠、溢出、字压字、字号、字体合规、跨页一致性、退化框（G10）、备注↔图表数值一致性（G11）、真值复算（G12，需 `--truth`）。它覆盖了用户一眼能看出的绝大多数缺陷。<!-- nextclaw-mod: 2026-12-01 引用校正：qa_deck.py 现为 G1–G11（G7-G9 与 G10/G11 均于 2026-12-01 新增），原文只写 G1–G6 已过期 --><!-- nextclaw-mod: 2026-12-02 补 G12（真值复算，P-7）。G11 只判产物内部自洽，抓不到「错值先入真值源」；凡带百分比/比率交付须加 --truth -->
2. **本体渲染（PowerPoint / WPS）** —— `scripts/render_preview.ps1` 把 deck 逐页渲染成 PNG。参数是**位置式**（`Path`、`OutDir`），不是 `-Deck`：

   ```powershell
   # 省略输出目录时，默认写到产物同级的 _preview/ 子目录
   powershell -NoProfile -File "$env:SKILLS_ROOT/pptx/scripts/render_preview.ps1" "E:/out/deck.pptx"
   # 指定输出目录 + 只渲染部分页
   powershell -NoProfile -File "$env:SKILLS_ROOT/pptx/scripts/render_preview.ps1" "E:/out/deck.pptx" "E:/out/_preview" -Pages "1-3,7"
   ```

   脚本最后一行输出 `RENDER_SUMMARY {...}`，其中 `renderer` 字段是实际用的渲染器（`powerpoint-com` / `wps-com` / `edge-html`）——**先读它再下结论**。
   - `powerpoint-com` / `wps-com` 是**本体渲染**，所见即所得，可以直接看图核对版面。
   - `edge-html` 是**兜底近似**：只还原文字内容与顺序，**不还原版面 / 字体 / 图片 / 位置**。此时脚本 `RENDER_SUMMARY` 里的 `native: false` 会标出来，**不能**据此断言「排版没问题」，只能粗看文字是否齐全、顺序是否对。<!-- nextclaw-mod: 2026-12-01 引用校正：render_preview.ps1 实际输出的字段名是 `native`（无 nativeRender 字段），照抄旧字段名会让模型读不到降级标记 -->
   - **硬规则不变**：渲染脚本**只 `Close()` 自己的文稿，绝不退出 Office 进程**（见 [硬规则](#硬规则绝不退出-office-com)）。没有 PowerPoint/WPS 时它走 Edge，不会去启动并关闭用户的 Office 实例。
3. **人工清单（按 [Avoid](#avoid-common-mistakes) 复查）** —— 颜色对比度、同类页标题是否齐平、数字与单位有没有被拆行、模板装饰有没有错位。这些几何判据覆盖不到，需要看图 + 读生成代码。**看图用 `read` 直接读渲染出的 PNG**；`view_image` 拒收工作区路径时换 read，**严禁把 base64 手抄进工具参数**（撞单轮输出上限，E1 真实事故，见 office-base「渲染目检工具纪律」）。

<!-- nextclaw-mod: 2026-12-01 校正降级口径。评测实证（跑次 D6a）：模型把「无法渲染复核」误读成「无法完成任务」，exec=0、零产物直接放弃。故本段明确：渲染复核不可用 ≠ 任务失败——仍必须完成结构级 QA 并照常生成、交付 PPT，只是不得虚称做过视觉检查。「无法做某项复核」永远不构成放弃整个任务的理由。 -->
**如果三层里只剩第 1 层（既无 PowerPoint/WPS、Edge 也跑不了）**：**照常生成并交付 PPT，不得因此放弃任务**。此时仍必须跑完 `scripts/qa_deck.py` 的全部结构级 + 几何检查并修复其 error，然后在交付说明中如实注明「未做视觉渲染复核，请用 PowerPoint / WPS 打开确认版面」。诚实性要求不变：**不得虚称已做过视觉检查**，不要用读 XML 冒充看图；但「未做渲染复核」只影响交付说明的措辞，不影响交付本身。

用户可见的缺陷清单（有渲染环境时照此逐条看）：文字溢出或截断（最先查）；元素重叠；页脚与正文相撞；间距 <0.3" 或疏密不均；距页边 <0.5"；多列未对齐；低对比度文字/图标；模板装饰错位；文本框过窄导致碎行；同类页标题高度不一致；数字与单位被拆到两行；占位符残留。

> 上游原文（有 LibreOffice + Poppler 时）：`python scripts/office/soffice.py --headless --convert-to pdf output.pptx` → `pdftoppm -jpeg -r 150 output.pdf slide` → 逐张看图。

#### 上游完整缺陷清单（原文保留）

- **Text overflow or text cut off at a box or slide boundary — check this first.** It is the most common defect and always user-visible. (For a font the previewer renders unreliably per Typography, the preview is approximate: trust the ~10% slack you left, not its apparent fit.)
- Overlapping elements (text through shapes, lines through words, stacked elements)
- Source citations or footers colliding with content above
- Elements too close (< 0.3" gaps) or cards/sections nearly touching
- Uneven gaps (large empty area in one place, cramped in another)
- Insufficient margin from slide edges (< 0.5")
- Columns or similar elements not aligned consistently
- Low-contrast text (e.g., light gray text on cream-colored background)
- Template decoration mispositioned after text replacement — e.g., a title underline positioned for one line, but the replaced title wrapped to two
- Low-contrast icons (e.g., dark icons on dark backgrounds without a contrasting circle)
- Text boxes too narrow causing excessive wrapping
- Titles at different heights, or chart labels that look different from chart to chart, across slides of the same type — compare slides with each other, not only each slide with itself
- A word or number broken across two lines — a word split mid-word, or a figure separated from its unit ("26" on one line, "M" on the next)
- Leftover placeholder content

## Converting to Images

> ⚠️ **本客户端不要用 `soffice` / `pdftoppm`（nextclaw）**：本机两者都不存在。要出图请走 `scripts/render_preview.ps1`（PowerPoint COM 优先 / WPS 次选 / Edge headless 兜底）——见 [Visual QA](#visual-qa)。**不要**用 `pip install` / 装 Poppler 来补齐；更不要为了渲染去创建 Office COM 实例再 `Quit()`（见 [硬规则](#硬规则绝不退出-office-com)）。
>
> 上游四步保留在下面仅供有 LibreOffice + Poppler 的环境参考。

Convert presentations to individual slide images for visual inspection:

```bash
python scripts/office/soffice.py --headless --convert-to pdf output.pptx
rm -f slide-*.jpg
pdftoppm -jpeg -r 150 output.pdf slide
ls -1 "$PWD"/slide-*.jpg
```

**Pass the absolute paths printed above directly to the view tool.** The `rm` clears stale images from prior runs. `pdftoppm` zero-pads based on page count: `slide-1.jpg` for decks under 10 pages, `slide-01.jpg` for 10-99, `slide-001.jpg` for 100+.

**After fixes, rerun all four commands above** — the PDF must be regenerated from the edited `.pptx` before `pdftoppm` can reflect your changes.

## Dependencies

<!-- nextclaw-mod: 2026-11-30 校正。pptxgenjs 此前被写成「未装、require 会 MODULE_NOT_FOUND」，该结论已过期：实测 SKILLs/pptx/node_modules 下装了 4.0.1，可正常生成 deck。 -->
<!-- nextclaw-mod: 2026-12-02 F-13 机制升级：可用性结论不再由本文写死，改以
     office-base/scripts/preflight.py --json 的实测输出为准（本文只写「如何判定」+
     带日期的实测快照）。保留 2026-11-30 / 2026-12-01 对 pptxgenjs 的校正结论不回退：
     它已装可用，预检只是把「文档断言」换成「每次现测」，防止环境再变时文档误导。 -->

**如何判定（机制，优先于下方快照）**：跑 `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`，读 `node.modules`（pptxgenjs/jszip/sharp/react 的 `require` 实测）、`python_modules`（按解释器分列 lxml/openpyxl/PIL/pptx/defusedxml/xlsxwriter/docx）、`system`（soffice/msedge/COM 注册表）。**每项以 `available` 字段为准**；`false` 时走替代路径，不现场安装。Node 探测的 NODE_PATH 兜底口径与本文一致（`SKILLs/pptx/node_modules` 优先）。

**最近实测快照（2026-12-02，preflight.py 输出，仅供速读，以当次预检为准）**：`pptxgenjs` **可用**（`SKILLs/pptx/node_modules/pptxgenjs` 4.0.1，`require` 返回 function）· `sharp` 0.35.5 / `react` 18.3.1 / `jszip` 3.10.2 **可用** · `lxml` 各运行时**可用**（`scripts/qa_deck.py` 与 `office-base/geometry.py` 只用它）· `python-pptx` / `Pillow` **仅部分运行时有**（随包 `resources/python-win` 有；用户级 `%APPDATA%/*/runtimes/python-win` 多数没有——`slide_text.py` / `thumbnail.py` 能否跑以预检按解释器分列的结果为准）· `defusedxml` 各运行时均未装（用 `office-base/vendor/` 副本代替，预检 `_vendor_defusedxml` 项恒可用）· LibreOffice（`soffice`）/ `pdftoppm`（Poppler）**不可用**。

**`scripts/qa_deck.py` 零额外依赖**：只用标准库 + `lxml`，不依赖 `python-pptx` / `Pillow`，两份运行时都能跑。

`validate.py` / `clean.py` / `add_slide.py` 在本机可用，但须按 [引导写法](#引导写法windows-embeddable-python) 调用（本机 Python 是 Windows embeddable 版，脚本目录不在 `sys.path`）。

## 本客户端环境约束（nextclaw 注入）

<!-- nextclaw-mod: 2026-12-01 全文统一原则（评测实证后定稿，与本文件 2026-11-30 两处校正一致）：
     ① pptxgenjs **已安装可用**（SKILLs/pptx/node_modules/pptxgenjs 4.0.1），写脚本直接 require('pptxgenjs')；
     ② 在别的目录执行报 MODULE_NOT_FOUND 时，用 NODE_PATH=<SKILLs/pptx/node_modules> 兜底，这是路径问题不是缺包；
     ③ **不要现场 npm install**（客户端常离线）；
     ④ **任何「不可用」结论必须先实测（require / import 一次）再下**，不得把文档旧声明当实测事实——
        评测跑次 D6a 里模型引用旧文档「reportedly missing」直接放弃（exec=0、零产物），而同环境 D6b 正常走通，即为教训；
     ⑤ 「无法做某项复核」≠「无法完成任务」：渲染复核不可用时仍须完成结构级 QA（qa_deck.py）并照常交付，
        在交付说明中如实注明未做视觉渲染复核即可，禁止零尝试放弃。 -->

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定 `pptxgenjs` / `playwright` / `react-icons` / `python-pptx` / LibreOffice / Poppler 都已装好；本客户端的实际状态（逐项实测，见下表）与那个假设有出入：**`pptxgenjs` 已装可用（4.0.1，实测），缺的是 `playwright` / `react-icons` 及默认运行时下的 `python-pptx`、LibreOffice、Poppler**。客户机上**装不上缺的东西**（常离线，`pip install` / `apt-get` / `npm install -g` 均不可用）。下面写清哪些辅助路径在本机走不通、各改走哪条替代路——**生成 PPT 的主路径（pptxgenjs / build_template.js）不受影响，任何辅助路径缺失都不构成放弃任务的理由**。<!-- nextclaw-mod: 2026-12-01 校正引言：不再把 pptxgenjs 归入「与上游假设有出入（缺失）」项；「哪些路是死的」改为「哪些辅助路径走不通」，避免整节被读成劝退清单 -->

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject PowerPoint.Application` / `Word.Application` / `Excel.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 PowerPoint 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文稿和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

正确做法：

- 改文件内容走 OOXML（解包 → 改 `ppt/slides/slideN.xml` → 打包），不需要 Office 运行。
- 渲染预览图/PDF **优先用 `scripts/render_preview.ps1`**（PowerPoint COM → WPS → Edge 三级降级，
  见 [Visual QA](#visual-qa)）。只有确实要自己拼 HTML 近似预览、或脚本不可用时才直接调 Edge headless：
  `msedge --headless --screenshot="out.png" --window-size=1240,1754 "file:///<abs>/page.html"`。
  **Edge 走的是非本体渲染（`native:false`），不得当成本体渲染声称** —— 它只还原文字内容与顺序，
  不还原版面/字体/图片位置。
- 真需要 COM 时：只对你打开的那个演示文稿调 `Presentation.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')` 探测，已存在实例时只操作自己的文稿。
- **多子代理/多任务并发期间例外**：`GetActiveObject` 抓到的共享实例会被并行会话同时操作，一方崩溃/关簿殃及另一方（E2 真实事故：两个会话共用 KET 实例，0x800706BA 五连崩全走兜底）。并发时渲染用 `render_preview.ps1 ... -PrivateInstance`（跳过附着直接新建私有实例，已实测），手写 COM 时 `New-Object -ComObject`，用完只 `Close()` 自己的文稿；私有实例无用户文稿，进程残留由系统回收，仍然不写 `Quit()` 进同一条命令。见 office-base「并发与 COM 实例纪律」。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 环境：先跑预检，不要照抄快照

<!-- nextclaw-mod: 2026-12-04 重写本节，删除手工维护的 Node/Python 可用性表。
     原因：该表至少在 Pillow 一项上已与实测不符（表里写「用户级未装」，实测 NextWork /
     NextWorkTest 两份用户级运行时都有 PIL 13.0.0），且「用户级只有 lxml + python-docx」
     这类绝对化断言一遇环境变化就错。preflight.py 每次现算，available 字段才是权威。 -->

改任何代码前先跑一次，**以其 JSON 输出为准**，不要自行多轮探路：

```bash
"$PY" "$SKILLS_ROOT/office-base/scripts/preflight.py" --json
```

判读方式：

| 字段 | 用途 |
|---|---|
| `python_modules[<解释器>][<模块>].available` | 该解释器上这个包能不能 import（按解释器分列，两份运行时可能相反） |
| `recommended_python_for` | 哪个解释器带这个模块（**直接给出路径，用那个解释器调用**） |
| `node.modules` | `pptxgenjs` / `jszip` / `sharp` / `react` 的 `require` 实测结果 |
| `system` | `soffice` / `msedge` / `pdftoppm` / PowerPoint + WPS 的 COM 注册表 |

- **任一解释器可用即算可用**，用 `recommended_python_for` 给的那条路径调用；
  只有全部解释器都缺，才走替代路径。
- **不要现场 `pip install` / `npm install`** —— 客户机常离线。
- **Node 依赖装在仓库 `node_modules`**（pptxgenjs 在 `SKILLs/pptx/node_modules`），
  直接 `require`，不要重装。**Python 依赖装在客户端自带的 `resources/python-win`**。

**已知的固有限制**（不随环境变，可以写死）：

| 项 | 状态 | 影响 |
|---|---|---|
| LibreOffice / `soffice` | 客户机上不存在，装不上 | PPTX→PDF、legacy `.ppt` 转换全断。转图走 `scripts/render_preview.ps1` |
| Poppler / `pdftoppm` | 不存在 | PDF→图片走 `render_preview.ps1`（COM 优先 → WPS → Edge 兜底） |
| `zip` 命令 | 不存在（`unzip` 有） | 重打包用 `zipfile` / `jszip`，别用 `zip -XrDy` |
| `defusedxml` | 各运行时均未装 | 用 `$SKILLS_ROOT/office-base/vendor/` 的随包副本 |

**这份能力判定回答的是「什么能跑」，不是「哪个包有」。** 后者表会过期，预检不会。

**缺辅助包 ≠ 任务做不了**（这条最重要，别因为探测到 `false` 就放弃任务）：

| 缺什么 | 影响的是 | 不影响 |
|---|---|---|
| `playwright` 未装 | HTML→PPTX 这条**辅助**工作流 | **生成 PPT 本体**，走 `pptxgenjs` / `build_template.js` 主路径即可 |
| `react-icons` 未装 | 图标源 | 用 `sharp` 画几何图形，或请用户提供图标 |
| `python-pptx` 缺失 | `slide_text.py`（导文本核对） | 用纯标准库 `zipfile` + `ElementTree`，或 node 的 `jszip` 读（见「替代路径」） |
| `soffice` / `pdftoppm` 缺失 | PPTX→PDF→图片这条转换链 | 用 `render_preview.ps1` 的 COM 本体渲染 |

**探测到 `available:false` 只说明该走替代路径，不构成放弃任务的理由。**

**`msedge` 不在 PATH 里**，用 Edge 时必须给绝对路径（或从 preflight 的 `system.msedge.path` 取）：

```bash
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --screenshot="out.png" --window-size=1240,1754 "file:///C:/abs/page.html"
```

### 替代路径

**读内容** —— 解包后用纯 XML 解析读 `ppt/slides/slideN.xml`、`ppt/notesSlides/*.xml`。`slide_text.py` 需要 `python-pptx`（默认运行时没有），若要稳妥跨环境就用纯 Python 标准库 `zipfile` + `xml.etree.ElementTree`，或直接用 node 的 `jszip`：

```js
const fs = require('fs');
const JSZip = require('jszip');

(async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync('deck.pptx'));
  const names = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  for (const n of names.sort()) {
    const xml = await zip.file(n).async('string');
    // <a:t> 元素里才是可见文本
    const texts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(m => m[1]);
    console.log(n, '→', texts.join(' | '));
  }
})();
```

**解包 / 重打包** —— 用纯标准库，不依赖 `zip` 命令：

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
```

重打包（不要用 `zip -XrDy`，本机没有 `zip`）：

```python
import os, zipfile
with zipfile.ZipFile('out.pptx', 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk('unpacked'):
        for f in files:
            full = os.path.join(root, f)
            z.write(full, os.path.relpath(full, 'unpacked'))
```

**编辑既有文稿** —— 直接改 `ppt/slides/slideN.xml`。结构变更（增删/重排）先改 `ppt/presentation.xml` 的 `<p:sldIdLst>`，再动内容。**绝不手工复制 slide 文件**——`add_slide.py` 本机可用（见下方引导写法），它会把 `_rels`、`[Content_Types].xml`、`sldIdLst` 三处登记一起补上，漏一处 PowerPoint 就打不开。

**校验** —— 走 `$SKILLS_ROOT/office-base/validate.py`（本机实测 `All validations PASSED!`）+ `content_assert.py`，命令见 [File QA](#file-qa-required)。路径一律相对 `$SKILLS_ROOT`（客户端注入的技能根目录），不是仓库根；`cd` 到别处执行时同样成立，但**不要**把它改回裸 `SKILLs/...` 相对路径。

**视觉自检** —— 分两层，**都不是整条死的**：

1. **几何层（必跑，不依赖渲染）**：`python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" deck.pptx`。越界 / 重叠 / 文本溢出 / 字压字 / 字号 / 图表缓存，全部代码兜底。
2. **本体渲染层**：`scripts/render_preview.ps1`（PowerPoint COM 优先 → WPS 次选 → Edge headless 兜底）。落到 Edge 兜底时脚本会声明「非本体渲染」，此时只能粗看版式关系，**不能**据此断言排版无问题；字体与换行可能和 PowerPoint 不同。

渲染层拿不到时（既无 PowerPoint/WPS，Edge 也起不来），**仍必须完成第 1 层几何/结构 QA 并照常生成、交付 PPT**，同时在交付说明中如实注明「未做视觉渲染复核，请用 PowerPoint / WPS 打开确认版面」。不得虚称已做过视觉检查、不要用读 XML 冒充看图，也**不得因无法渲染而放弃生成任务**。<!-- nextclaw-mod: 2026-12-01 与 Visual QA 节同口径：渲染复核不可用 ≠ 无法完成任务，禁止零尝试放弃 -->

### 引导写法（Windows embeddable Python）

本机 Python 是 embeddable 发行版（`_pth` 模式）：**脚本所在目录不会进 `sys.path`，`PYTHONPATH` 也被忽略**。所以 `from helpers import ...`、`from office.helpers import ...`、`import defusedxml` 这类裸导入会失败，即使文件就在旁边。

已实测可跑的三种引导方式（按用途选）：

```bash
# A. office-base 校验（vendor 提供 defusedxml，office-base 提供 helpers/validators）
python -c "
import sys, os
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'office-base', 'vendor'), os.path.join(R, 'office-base')]
sys.argv = ['validate.py', 'deck.pptx']
p = os.path.join(R, 'office-base', 'validate.py')
exec(compile(open(p, encoding='utf-8').read(), p, 'exec'), {'__name__': '__main__', '__file__': p})
"

# B. pptx 自带脚本（clean.py / add_slide.py：需 scripts 目录 + vendor）
python -c "
import sys, os, runpy
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'pptx', 'scripts'), os.path.join(R, 'office-base', 'vendor')]
sys.argv = ['clean.py', r'unpacked']
runpy.run_path(os.path.join(R, 'pptx', 'scripts', 'clean.py'), run_name='__main__')
"

# C. 只用标准库的脚本可直接调用（content_assert.py 解析 XML 时仍会用 lxml，但它是按需 import，
#    缺 lxml 时会退化为报错 —— 用自带运行时即可）
python "$SKILLS_ROOT/office-base/content_assert.py" deck.pptx
```

`add_slide.py` 用法同上，把 `clean.py` 和参数换掉即可；实测输出形如：

```
Created ppt/slides/slide2.xml from slide1.xml
Inserted <p:sldId id="257" r:id="rId8"/> into <p:sldIdLst> at position 2 of 2
Wrote out.pptx — the new slide is ppt/slides/slide2.xml inside it (unpack to edit its content)
```

**不要**用 `python -m validate` / `python -m slide_text`：embeddable 解释器不把 CWD 加入 `sys.path`，会报 `No module named validate`。

**已知环境限制（实测）**：随包 `resources/python-win/python.exe` 在某些沙箱/权限配置下**写入非仓库盘符会被拒绝**（`PermissionError: [Errno 13] Permission denied`，连 `zipfile.ZipFile(..., 'w')` 都失败）。遇到写盘失败时换成用户级运行时或用户自己的 Python，不要以为脚本逻辑坏了。

### 上游文档与脚本的可用性说明

- 上游「Creating with pptxgenjs — gotchas」整节**可用**——`pptxgenjs` 已装，那些 footgun 全部适用，逐条照做。
- 上游「Structured decks」「Design Ideas」的**代码路径可用**（`pptxgenjs` + `apply_theme.js` 都是 Node，本机实测能跑通 CLI 与模块导出）；**首选 `scripts/build_template.js`** 填 JSON，不要从零写框架。渲染核对走 `scripts/render_preview.ps1`（PowerPoint COM / WPS / Edge headless 三级降级）。
- 上游 `scripts/` 下的 `.py` 脚本本机状态：`clean.py` / `add_slide.py` / `office/validate.py` **可用（需引导）**；`slide_text.py` **随包运行时可跑、默认用户级不行**；`thumbnail.py`（缺 `Pillow` + `soffice`）**不可用**。
- 若用户坚持要完整的视觉设计稿，需要说明：本机能生成和改文稿，能做结构 / 内容 / 几何校验，也能出渲染预览（PowerPoint 或 WPS 在位时是本体渲染；只有 Edge 时是近似渲染）。仅当三者都不可用时，才需要用户自己开 PowerPoint / WPS 确认最终排版——**此时仍照常完成结构级 QA 并交付 PPT，在交付说明中注明「未做视觉渲染复核」即可，不得放弃生成**。<!-- nextclaw-mod: 2026-12-01 与 Visual QA 节同口径：无法渲染复核 ≠ 无法完成任务 -->
