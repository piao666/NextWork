<!-- nextclaw reference split: parametric-build.md。触发条件见下；不读不影响默认路径。 -->
# parametric-build.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/parametric-build.md`（即本文件所在目录下的 `references/parametric-build.md`）。首次填写 build_template.js 的 spec、查 7 页型必填字段/visual.items/品牌色/--strict-palette 或 fitSize 报错时，整篇必读。入口 `$SKILLS_ROOT/pptx/SKILL.md` 的 Parametric build 节给出默认命令与硬约束；本文件保留全部字段、页型、色板、字号适配、示例与调参说明，仅属实现手册。

---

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
  "fonts": { "head": "微软雅黑", "body": "微软雅黑" },   // 中文 deck 的默认值；见 content-and-typography.md 的 Typography 节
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

<!-- nextclaw-mod: 2026-12-04 S-03 唯一事实源。此前色板信息在三处声明：
     本节（teal-exec 原文）、references/design-ideas.md（10 套 3 色表）、
     build_template.js 的 PALETTES（10 套 5-7 强调色）。
     现在明确：**取值以 build_template.js 的 PALETTES 为准**，本节只讲「为什么与怎么做」，
     不再当第二个取值来源。 -->

**取值以 `build_template.js` 的 `PALETTES` 为唯一事实源** —— 用
`node "$SKILLS_ROOT/pptx/scripts/build_template.js" --palettes` 列出全部 10 套的完整色值。
本文提到的 `teal-exec` 具体色号、以及
[design-ideas.md](design-ideas.md) 的 3 色灵感表，
都只是**当次快照**，若与前两者不一致，**以 `PALETTES` 为准**。

**为什么这套色板不能改坏**：评测里该产品拿下 PPT 观感分的核心原因，
就是这套**多强调色分明**的配色（每套 5–7 个强调色，一页里 ≥3 个对比色）。

因此这三条是**判据**（不是建议）：

- **必须**让一页里出现 ≥3 个对比强调色（重点 / 涨跌 / 分类各用一支），**绝不要**退化成单一色系。
- **最大单色占比 < 50%** 是配色设计目标，靠生成器色板与实际观感核对；`deck.palette.max_share` 仅是颜色声明次数的启发式提示，**不作验收判据**，不据此判失败或推翻模板，细节见 [qa-codes.md](qa-codes.md)。
- 想换配色就换 `palette` 名或覆盖 `colors`，**不要**把 `accents` 删到 3 个以下 —— `--strict-palette` 会直接报错。

**需要品牌色时**按同结构覆盖：`bg` / `surface` / `ink` / `muted` / `line` / `accents[]` /
`up` / `down` / `warn` / `dark{bg,ink,muted}`，全部 6 位十六进制、不带 `#`。

### 什么时候不用模板

模板覆盖不到的版式（自由排版的信息图、整页大图、时间轴、Sankey 等）才改走 [pptxgenjs 手写指南](pptxgenjs-guide.md) 的路径，并且**仍然**按 [Structured decks](../SKILL.md#structured-decks) 组织、**仍然**要跑 `qa_deck.py`。
