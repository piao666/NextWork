---
name: pptx
description: "Use this skill any time a .pptx or .potx file is involved in any way — as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx or .potx file (even if the extracted content will be used elsewhere, like in an email or summary); editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates (.potx), layouts, speaker notes, or comments. Trigger whenever the user mentions \"deck,\" \"slides,\" \"presentation,\" or references a .pptx or .potx filename, regardless of what they plan to do with the content afterward. If a .pptx or .potx file needs to be opened, created, or touched, use this skill."
license: Complete terms in LICENSE.txt
---
<!-- Modified from anthropics/skills (Apache-2.0), 2026-11-26: §4b notice of changes — (1) rewrote the pptxgenjs "preinstalled" claim for the nextclaw client; (2) marked the soffice / pdftoppm / thumbnail.py / slide_text.py paths unavailable and replaced the Visual QA chain with a degraded content+structure QA flow; (3) corrected the Dependencies section against measured runtime state; (4) annotated that the bundled Windows embeddable Python needs a sys.path bootstrap for scripts with bare imports; (5) appended the "本客户端环境约束（nextclaw 注入）" section, which is nextclaw-authored and not part of upstream. -->

# PPTX creation, editing, and analysis

A `.pptx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new deck | Write a `pptxgenjs` script — see gotchas below — and build it as a [structured deck](#structured-decks) unless the user asks for a quick throwaway |
| **Edit** an existing deck, or build from a template | unpack → edit `ppt/slides/slideN.xml` → zip |
| **Read** content | `python scripts/slide_text.py deck.pptx` (one block per slide under `<!-- Slide number: N -->` markers); visual grid: `python scripts/thumbnail.py deck.pptx` — ⚠️ `slide_text.py` **只在随包运行时可跑**，`thumbnail.py` **完全不可用**；本客户端默认走纯 XML 路径，见 [本客户端环境约束](#本客户端环境约束nextclaw-注入) |

## Scripts

Paths are relative to this skill's directory. Everything else is plain Python, `node`, or shell.

<!-- nextclaw-mod: 2026-11-26 路径更正。执行引擎的 cwd 是用户工作目录，不是仓库根；本文所有指向技能目录的路径一律写成 `$SKILLS_ROOT/...`（bash 里用双引号包住变量，Python 字符串里用 `os.environ['SKILLS_ROOT']` 展开）。裸 `SKILLs/...` 只在仓库根下 cd 过去才成立，照抄会找不到文件。 -->

<!-- nextclaw-mod: 2026-11-26 实测可执行性。本客户端 Python 是 Windows embeddable（_pth），脚本目录不入 sys.path，`from helpers` / `from office.helpers` / `import defusedxml` 这类裸导入会失败，须按文末「引导写法」调用。见文末「本机实测可用 / 不可用」表。 -->

**本客户端可执行性速查**（以客户端默认的用户级运行时为准）：`validate.py` / `clean.py` / `add_slide.py` / `apply_theme.js` 可用（Python 三个需引导）；`content_assert.py`（`$SKILLS_ROOT/office-base/`）可直连；`slide_text.py` / `thumbnail.py` / `soffice.py` 在默认运行时下不可用（`slide_text.py` 换随包运行时可跑）。

| Script | What it does |
|---|---|
| `scripts/slide_text.py deck.pptx` | Every slide's title, text, tables, chart data (scatter and bubble charts: series names only), picture alt text and speaker notes, as markdown. Reads `.potx` too. <!-- nextclaw-mod: 需要 python-pptx。默认的用户级运行时没装（ModuleNotFoundError: No module named 'pptx'）；随包 resources/python-win 里装了，实测能正常输出。都没有时改走文末的纯 XML 路径 --> |
| `scripts/thumbnail.py deck.pptx [prefix]` | Labeled grid of every slide, for picking template layouts. `.pptx` only. Pass `prefix` — it defaults to `thumbnails`, which overwrites the grids of any other deck done in the same directory. <!-- nextclaw-mod: 依赖 Pillow + soffice + pdftoppm，三者本机全缺，不可用 --> |
| `scripts/add_slide.py unpacked/ slide2.xml [--after slideN.xml]` | Duplicate a slide (or a `slideLayoutN.xml`) with all the package bookkeeping. Also takes a `.pptx` directly with `-o out.pptx` |
| `scripts/clean.py unpacked/` | Delete slides, media, and rels no longer referenced. Run **after** `<p:sldIdLst>` is final |
| `scripts/apply_theme.js` | Node module: `const { applyTheme } = require("<this skill's directory>/scripts/apply_theme.js")`. `await applyTheme("deck.pptx", THEME)` after `pres.writeFile()` writes `THEME`'s colors and name (escaped for XML) into the deck's theme, for [structured decks](#structured-decks). Also a CLI: `node scripts/apply_theme.js deck.pptx theme.json`. <!-- nextclaw-mod: 它要从 pptxgenjs 旁边解析 jszip；pptxgenjs 不在仓库 node_modules 时会报 "pptxgenjs and the jszip that comes with it cannot be found"，此时加 NODE_PATH 指向有 pptxgenjs 的 node_modules --> |
| `scripts/office/validate.py deck.pptx [--original src.pptx]` | Schema, relationship, content-type, chart and slide checks; each failure names its fix. Pass `--original` for any template-derived deck — it baselines the schema checks against the template, so the template's own XSD errors don't read as yours. <!-- nextclaw-mod: 本客户端请走 $SKILLS_ROOT/office-base/validate.py（已验证通过），上游这份需要 defusedxml + 引导调用 --> |
| `scripts/office/soffice.py --headless --convert-to pdf deck.pptx` | LibreOffice wrapper — bare `soffice` hangs in this sandbox. <!-- nextclaw-mod: 本客户端无 soffice，此路径不可用 --> |

## Creating with pptxgenjs — gotchas

<!-- nextclaw-mod: 上游称 preinstalled 是上游沙箱的假设。本客户端把 pptxgenjs 写成根 package.json 依赖，但本机 node_modules 尚未安装它（require 会 MODULE_NOT_FOUND）——此时报告用户，不要现场 npm install。 -->
`pptxgenjs` is a dependency of this app's root `package.json`. Write the script and `require('pptxgenjs')` directly. If that require fails with `MODULE_NOT_FOUND`, the dependency is not installed in this build — **report that to the user instead of running `npm install` in the middle of a task** (this client is often offline, and a half-installed `node_modules` breaks the app). The model knows the API; these are the footguns:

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
- **`pres.company` and a `defineSlideMaster()` `title` are written into the XML unescaped** — an `&` in either (`"Harrow & Sons"`) leaves `docProps/app.xml` or the layout unparseable, and `validate.py` fails. Write `&amp;` there, and in the matching `masterName`. `title`, `subject`, `author`, section titles, `objectName`, notes and slide text are escaped for you.

### Structured decks

A deck built on a theme, layouts, placeholders and sections can be restyled in one place and edited in PowerPoint without fighting it. Build every new deck this way unless the user asks for a quick throwaway.

1. **Theme first:** `const THEME = { name, headFontFace, bodyFontFace, colors: { dk1, lt1, dk2, lt2, accent1 … accent6, hlink, folHlink } }`, colors in hex. `pres.theme` takes the two fonts and nothing else. Name no font after that — titles get the heading font, other text the body font — except on chart text, which is hard-coded Arial: give its `*FontFace` options `"+mn-lt"` (theme body font; `"+mj-lt"` is the heading font).
2. **`const C = pres.SchemeColor` for every color** — `C.text1`/`C.text2` are `dk1`/`dk2`, `C.background1`/`C.background2` are `lt1`/`lt2`. These take hex only, read from `THEME`: `valGridLine.color`, `catGridLine.color`, `shadow.color`, and on a one-series bar chart `invertedColors` or more than one `chartColors`. A scheme color there is written as `<a:srgbClr val="bg2"/>` without complaint, and being hex, these will not follow a later change of theme.
3. **Sections:** `pres.addSection({ title })` just before that section's first slide, then `sectionTitle` on every `addSlide`. A slide without one — or, when sections are all declared up front, a table's auto-paged continuation slides — lands in a stray "Default-N" section.
4. **One layout per slide frame** (`defineSlideMaster()`): title, section divider, title only, chart + commentary, table; dark and light variants if the design alternates. Text regions are named placeholders carrying position, size, weight and `color` — chart, image and table placeholders need a `color` too, or prompt text and arrays of runs come out hard-coded `000000`. Footer text, logo and `slideNumber` go on the layout, never on a slide.
5. **Fill by name:** `addSlide({ masterName, sectionTitle })`, then `addText("…", { placeholder: "title" })` with no position, size or color — the placeholder's own options win, and anything it doesn't set (italic, `align`, `fontFace`) still applies; style one run with `[{ text, options }]`. A misspelt `placeholder` or `masterName` fails silently (a stray text box at 0,0; the blank layout). Only `title`, `body` and `chart` placeholders fill by name alone: `addImage({ placeholder })` takes the placeholder's x and y but not its size (a 1" × 1" picture) — pass `w`/`h` too. `addTable({ placeholder })` takes its x and y only — always pass `w`; when it auto-pages it ignores the placeholder and runs off the slide, so also pass `x`, `y` and `autoPageSlideStartY` (same as `y`, or continuation pages are laid out from the top margin), give the layout a `margin` whose bottom clears the footer, and fill the continuation slides' titles through `slide.newAutoPagedSlides`.
6. **A layout is the frame, not the "layout" Design Ideas means.** Cards, icons, stat callouts and images are still composed slide by slide on top of it, in scheme colors, each with an `objectName` — every Design Idea applies, and most content slides sit on the title-only layout.
7. **Write, then apply the theme:** `await pres.writeFile({ fileName: "deck.pptx" })`, then `await applyTheme("deck.pptx", THEME)`. pptxgenjs cannot write theme colors: until this runs, scheme colors resolve to Office's stock palette. It throws, changing nothing, on a scheme color in a hex-only option — fix what it names and rebuild.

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

**Font names you write into the .pptx are rendered by the user's PowerPoint, not by this environment.** Your visual QA renders via LibreOffice, which substitutes fonts it doesn't have — and for some fonts the substitute has different widths, so your QA preview can show text overflow (or fit) that the real deck won't have. To keep your QA trustworthy:

- **Safe fonts** (render true-to-width in QA *and* ship with Office): **Arial, Calibri, Cambria, Times New Roman, Courier New, Bookman Old Style, Century Schoolbook**. Use these for body text and anything where fit matters.
- **Headers with personality at zero QA risk**: pair a safe-list serif header (Cambria, Bookman Old Style, Century Schoolbook) with a safe-list sans body (Calibri or Arial). You get visual contrast without giving up reliable overflow checks.
- **If the user asks for a font outside the safe list** (e.g. Georgia or Trebuchet MS): use it where the user asked, but size those containers with extra slack (~10%) and don't trust QA text-fit on those elements — the preview of that font is approximate. If the user hasn't specified, prefer safe-list fonts for body text.
- **QA-unreliable fonts** (substitute has different widths — overflow checks can be wrong): Georgia, Trebuchet MS, Impact, Arial Black, Garamond, Consolas, Palatino Linotype. Calibri Light substitution varies by environment; treat as QA-unreliable. Fine for titles/accents with slack; don't trust QA text-fit on these.
- **Never default to Aptos** — Office's post-2023 default has no metric-compatible substitute here *and* is missing from older Office installs, so it's unreliable on both ends.

| Element | Size |
|---------|------|
| Slide title | 36-44pt bold |
| Section header | 20-24pt bold |
| Body text | 14-16pt |
| Captions | 10-12pt muted |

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

Your first render usually has a few real issues — overlaps, overflow, misalignment. Find and fix those, re-render only the slides you changed, and stop.

<!-- nextclaw-mod: 2026-11-26 实测重写本节命令。上游的 slide_text.py / validate.py / soffice+pdftoppm 三层链路在本机分别缺 python-pptx、缺 defusedxml+包内裸导入、缺 LibreOffice/Poppler。下面把三条命令换成实测可跑的等价路径，上游原文保留在各小节末尾的 blockquote 里供换环境时参考。 -->

> **解释器务必指定。** 本机 PATH 上的 `python` 可能是一个**没装任何三方包**的解释器（实测：workbuddy 的 3.13，没有 `lxml`），用它跑校验会得到 `ModuleNotFoundError: No module named 'lxml'`。**优先使用客户端自带的运行时**：
>
> - 随包：`resources/python-win/python.exe`（仓库内，含 `lxml` / `python-pptx` / `Pillow`）
> - 用户级：`%APPDATA%/NextWork/runtimes/python-win/python.exe`（客户端优先使用这份，只含 `lxml` / `python-docx`）
>
> 下文命令里的 `python` 都应在你的实际环境里换成上面之一。

### Content QA (required)

<!-- nextclaw-mod: 上游 `python scripts/slide_text.py output.pptx` 只在装 python-pptx 的运行时下可用（随包 resources/python-win 可以，默认用户级不行）。改用纯标准库最稳，不依赖任何三方包。 -->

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

Check for missing content, typos, wrong order.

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

<!-- nextclaw-mod: 上游 `python scripts/office/validate.py` 在本机失败于缺 defusedxml；且本机是 Windows embeddable Python，脚本目录不在 sys.path，`from helpers import ...` 会失败。统一改走 $SKILLS_ROOT/office-base/validate.py + 引导包装（已实测 All validations PASSED!）。路径一律相对 `$SKILLS_ROOT`，不是仓库根。 -->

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

### Visual QA — 本客户端不可用

> ⚠️ **这一节在本客户端整条是死的，别浪费轮次。** 上游把 PPTX 转图靠 `soffice`（LibreOffice）+ `pdftoppm`（Poppler），本机两者都不存在（`command -v soffice` / `command -v pdftoppm` 均无输出）；`thumbnail.py` 还额外缺 `Pillow`。没有「把幻灯片渲染成图片」的能力，就无法用眼睛核对版面。
>
> **因此：交付前必须明确告诉用户「未做视觉复核，请用 PowerPoint / WPS 打开确认版面」。** 不要声称已经检查过排版，也不要用读 XML 冒充看图。

能做的替代检查（只能覆盖内容与结构，覆盖不到重叠/溢出/对齐）：

1. 上面 Content QA 的文本导出 —— 确认每页该有的文字都在、顺序对、没有占位符残留。
2. 逐页算一遍元素边界，找明显越界与重叠：解包后读每个 slide 的 `<a:off x= y=>` / `<a:ext cx= cy=>`（单位 EMU，1" = 914400），与 `ppt/presentation.xml` 的 `<p:sldSz cx= cy=>` 比对，任何 `x + cx > sldSz.cx` 或 `y + cy > sldSz.cy` 都是越界。
3. 按 [Avoid](#avoid-common-mistakes) 清单人工复查生成代码（边距 ≥0.5"、字号下限、不要 accent 条等）。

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

> ⚠️ **本客户端整节不可用（nextclaw）**：`soffice` 与 `pdftoppm` 都不存在，无法把 PPTX 转成图片。上游四步保留在下面仅供有 LibreOffice + Poppler 的环境参考；本机不要执行，也不要尝试用 `pip install` / 装 Poppler 来补齐。替代做法见 [Visual QA — 本客户端不可用](#visual-qa--本客户端不可用)。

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

<!-- nextclaw-mod: 上游这一行按「pip/npm 都装好」写；本客户端实测状态见下。 -->

`pptxgenjs` (npm — 已列入本客户端根 `package.json` 依赖) · `sharp` / `react` / `react-dom` / `jszip` (npm — 本机已装) · `lxml` (Python — 两份运行时都有) · **默认不可用**：`python-pptx`（`slide_text.py` 需要；仅随包 `resources/python-win` 里有）、`Pillow`（`thumbnail.py` 需要；同上）、`defusedxml`（用 `office-base/vendor/` 副本代替）、LibreOffice（`soffice`）、`pdftoppm`（Poppler）。

`validate.py` / `clean.py` / `add_slide.py` 在本机可用，但须按 [引导写法](#引导写法windows-embeddable-python) 调用（本机 Python 是 Windows embeddable 版，脚本目录不在 `sys.path`）。

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定 `pptxgenjs` / `playwright` / `react-icons` / `python-pptx` / LibreOffice / Poppler 都已装好；本客户端的实际状态（2026-11-26 逐项实测，见下表）与那个假设有出入，且客户机上**装不上缺的东西**（常离线，`pip install` / `apt-get` / `npm install -g` 均不可用）。下面写清哪些路是死的、改走哪条。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject PowerPoint.Application` / `Word.Application` / `Excel.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 PowerPoint 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文稿和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

正确做法：

- 改文件内容走 OOXML（解包 → 改 `ppt/slides/slideN.xml` → 打包），不需要 Office 运行。
- 渲染预览图/PDF 用 Edge headless：`msedge --headless --screenshot="out.png" --window-size=1240,1754 "file:///<abs>/page.html"`。
- 真需要 COM 时：只对你打开的那个演示文稿调 `Presentation.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')` 探测，已存在实例时只操作自己的文稿。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 本机实测可用 / 不可用（2026-11-26）

这张表是逐项跑出来的，**不要凭直觉改**。两个维度要分开看：Node 依赖装在仓库 `node_modules`；Python 依赖装在客户端自带的 `resources/python-win`（Windows embeddable，`_pth` 模式）。

**Node（仓库 `node_modules`，`require` 实测）**

| 包 | 状态 | 用途 |
|---|---|---|
| `sharp` | 可用 | 图像处理 / SVG 栅格化 |
| `jszip` | 可用 | 解包 / 读 XML（替代 `unzip`） |
| `react` / `react-dom` | 可用 | 配合 `react-icons` 渲染 SVG |
| `pptxgenjs` | 已列入根 `package.json` 依赖，但**当前 `node_modules` 里没有**（`require` 报 `MODULE_NOT_FOUND`） | 生成新演示文稿的主路径。缺失时报告用户，不要现场 `npm install` |
| `react-icons` | 未装 | 图标源。没有时用 `sharp` 画几何图形，或请用户装 |
| `playwright` | 未装 | HTML→PPTX 工作流整条断掉 |

**Python —— 两份运行时，能力不同，别混**

本机存在两份 Windows embeddable Python，同一段 `import` 结果可能相反：

| 模块 | 随包 `resources/python-win` | 用户级 `%APPDATA%/NextWork/runtimes/python-win`（客户端优先使用） |
|---|---|---|
| `lxml` | 可用 | 可用 |
| `python-pptx` | **可用** | **未装** |
| `Pillow` | **可用** | **未装** |
| `defusedxml` | 未装（`$SKILLS_ROOT/office-base/vendor/` 有随包副本） | 未装（同上） |

**这意味着：** 用随包解释器时 `slide_text.py` 能跑（实测输出正常 markdown）；用用户级解释器时报 `No module named 'pptx'`。文档正文按**用户级那份**（客户端默认）写，所以正文标注 `slide_text.py` 不可用；若你确认调用的是随包那份，它可以跑。

**系统级工具**

| 工具 | 状态 | 影响 |
|---|---|---|
| LibreOffice / `soffice` | **不存在** | PPTX→PDF 转换、legacy `.ppt` 转换全断 |
| Poppler / `pdftoppm` | **不存在** | PDF→图片，视觉自检整条断 |
| `zip` 命令 | 不存在（`unzip` 有） | 重打包用 `zipfile` / `jszip`，别用 `zip -XrDy` |

**盘上还有第二份 Python**：`$SKILLS_ROOT/office-base` 与部分运行路径用的是 `%APPDATA%/NextWork/runtimes/python-win`（用户级，`appendPythonRuntimeToEnv` 会把它排在随包版本前面），两者内容不同：用户级那份只有 `lxml` + `python-docx`，随包那份还有 `python-pptx` + `Pillow` + `pypdf` 等。**判断「能不能跑」请以你实际调用的那个解释器为准，不要只测一个就下结论。**

**`msedge` 不在 PATH 里**，用 Edge 时必须给绝对路径：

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

**视觉自检** —— 整条路是死的（`soffice` + `pdftoppm` 都没有），别浪费轮次。只能靠读 XML 文本 + 检查占位符残留来替代，并如实告知用户未做视觉复核。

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

- 上游「Creating with pptxgenjs — gotchas」整节**可用**——只要 `pptxgenjs` 装好，那些 footgun 全部适用，逐条照做。
- 上游「Structured decks」「Design Ideas」的**代码路径可用**（`pptxgenjs` + `apply_theme.js` 都是 Node，本机 `apply_theme.js` 实测能跑通 CLI 与模块导出）；只有「渲染后肉眼核对」那部分做不了。
- 上游 `scripts/` 下的 `.py` 脚本本机状态：`clean.py` / `add_slide.py` / `office/validate.py` **可用（需引导）**；`slide_text.py` **随包运行时可跑、默认用户级不行**；`thumbnail.py`（缺 `Pillow` + `soffice`）**不可用**。
- 若用户坚持要完整的视觉设计稿，需要说明：本机能生成和改文稿，也能做结构/内容校验，但**无法渲染核对版面**，最终排版要用户自己开 PowerPoint / WPS 看。
