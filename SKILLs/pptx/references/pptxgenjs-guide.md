<!-- nextclaw reference split: pptxgenjs-guide.md。触发条件见下；不读不影响默认路径。 -->
# pptxgenjs-guide.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/pptxgenjs-guide.md`（即本文件所在目录下的 `references/pptxgenjs-guide.md`）。手写或修改 pptxgenjs 生成器、扩模板外页型、遇 PowerPoint 报损坏/validate.py 失败/applyTheme 报错时必须整篇读并逐条照做；只跑默认 build_template 不读。入口 gotchas 与 Structured decks 节只列红线，本文件保留全部 gotchas、坏档禁区、structured 七条完整代码/占位符/主题后处理与历史说明。

---

## Creating with pptxgenjs — gotchas

<!-- nextclaw-mod: 2026-11-30 校正过期结论。上游称 preinstalled 是上游沙箱的假设；本节此前写「本机 node_modules 尚未安装它（require 会 MODULE_NOT_FOUND）」，该结论**已过期**：实测 SKILLs/pptx/node_modules 下已装 pptxgenjs 4.0.1，`require('pptxgenjs')` 返回 function，可正常 `new` 并 `writeFile`。根目录 node_modules 下也有一份。 -->
`pptxgenjs` **已安装并实测可用**（`SKILLs/pptx/node_modules/pptxgenjs`，版本 4.0.1，`package.json` 声明 `^4.0.1`）。写脚本直接 `require('pptxgenjs')`。若在别的目录执行、`require` 报 `MODULE_NOT_FOUND`：`NODE_PATH` 可能被 host exec 剥离（它在引擎 `host-env-security-policy` 的 `blockedEverywhereKeys` 里），也可能由客户端经 LOBSTERAI_SKILL_NODE_PATH + node shim 注入并保留已有前缀；故 `NODE_PATH=... node` 前缀与裸 require 都不可靠、不要依赖。**统一在脚本内用绝对路径 / `__dirname` require**：`const PptxGenJS = require('/…/SKILLs/pptx/node_modules/pptxgenjs')`（或 `require(path.join(__dirname,'…','node_modules','pptxgenjs'))`）；`apply_theme.js` 同理。**不要**现场 `npm install`（客户端常离线，半装的 `node_modules` 会让应用起不来）。The model knows the API; these are the footguns:

<!-- nextclaw-mod: 2026-12-17 校正：此前写「用 NODE_PATH=... node script.js 兜底」不可靠——host 可能剥离 NODE_PATH，打包态也可能由客户端经 LOBSTERAI_SKILL_NODE_PATH + node shim 注入（shim 会前置已有 NODE_PATH），裸 require 或前缀可能偶然可用但不要依赖；统一支持口径是脚本内绝对路径/__dirname require。 -->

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
- **After `writeFile()`, run `python "$SKILLS_ROOT/office-base/validate.py" deck.pptx`.** It reports many of the chart and slide-XML faults PowerPoint refuses or repairs, the two above among them, and names the fix for each. Fix them in your generator, not by hand-editing the packed XML. <!-- nextclaw-mod: 本客户端用 $SKILLS_ROOT/office-base/validate.py（不要照搬上游 cwd 相对的 scripts/office/validate.py）；实际 Python 解释器以预检 recommended_python_for 为准，Windows embeddable 的引导调用见 environment-and-compat.md 的「引导写法（Windows embeddable Python）」节 A 段 -->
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

> **本客户端捷径**：`scripts/build_template.js` 已经把这七条全部实现好了（theme → 布局栅格 → 占位符式命名 → 页脚位置 → 一键 build）。**除非模板覆盖不到你的版式，否则不要从零写这些步骤**，直接用 [Parametric build](../SKILL.md#parametric-build)。下面七条是在手写 `pptxgenjs` 时的规范，读它是为了知道模板为什么这么写、以及你要加新页型时该怎么接。

1. **Theme first:** `const THEME = { name, headFontFace, bodyFontFace, colors: { dk1, lt1, dk2, lt2, accent1 … accent6, hlink, folHlink } }`, colors in hex. `pres.theme` takes the two fonts and nothing else. Name no font after that — titles get the heading font, other text the body font — except on chart text, which is hard-coded Arial: give its `*FontFace` options `"+mn-lt"` (theme body font; `"+mj-lt"` is the heading font).
2. **`const C = pres.SchemeColor` for every color** — `C.text1`/`C.text2` are `dk1`/`dk2`, `C.background1`/`C.background2` are `lt1`/`lt2`. These take hex only, read from `THEME`: `valGridLine.color`, `catGridLine.color`, `shadow.color`, and on a one-series bar chart `invertedColors` or more than one `chartColors`. A scheme color there is written as `<a:srgbClr val="bg2"/>` without complaint, and being hex, these will not follow a later change of theme.
3. **Sections:** `pres.addSection({ title })` just before that section's first slide, then `sectionTitle` on every `addSlide`. A slide without one — or, when sections are all declared up front, a table's auto-paged continuation slides — lands in a stray "Default-N" section.
4. **One layout per slide frame** (`defineSlideMaster()`): title, section divider, title only, chart + commentary, table; dark and light variants if the design alternates. Text regions are named placeholders carrying position, size, weight and `color` — chart, image and table placeholders need a `color` too, or prompt text and arrays of runs come out hard-coded `000000`. Footer text, logo and `slideNumber` go on the layout, never on a slide.
5. **Fill by name:** `addSlide({ masterName, sectionTitle })`, then `addText("…", { placeholder: "title" })` with no position, size or color — the placeholder's own options win, and anything it doesn't set (italic, `align`, `fontFace`) still applies; style one run with `[{ text, options }]`. A misspelt `placeholder` or `masterName` fails silently (a stray text box at 0,0; the blank layout). Only `title`, `body` and `chart` placeholders fill by name alone: `addImage({ placeholder })` takes the placeholder's x and y but not its size (a 1" × 1" picture) — pass `w`/`h` too. `addTable({ placeholder })` takes its x and y only — always pass `w`; when it auto-pages it ignores the placeholder and runs off the slide, so also pass `x`, `y` and `autoPageSlideStartY` (same as `y`, or continuation pages are laid out from the top margin), give the layout a `margin` whose bottom clears the footer, and fill the continuation slides' titles through `slide.newAutoPagedSlides`.
6. **A layout is the frame, not the "layout" Design Ideas means.** Cards, icons, stat callouts and images are still composed slide by slide on top of it, in scheme colors, each with an `objectName` — every Design Idea applies, and most content slides sit on the title-only layout.
7. **Write, then apply the theme:** `await pres.writeFile({ fileName: "deck.pptx" })`, then `await applyTheme("deck.pptx", THEME)`. pptxgenjs cannot write theme colors: until this runs, scheme colors resolve to Office's stock palette. Pass `fonts: { head, body, headLatin, bodyLatin }` alongside the colors so the theme's ea + Hans mapping stops pointing at 等线 (Chinese fallback drift on other machines — `build_template.js` does this for you). It throws, changing nothing, on a scheme color in a hex-only option — fix what it names and rebuild.
