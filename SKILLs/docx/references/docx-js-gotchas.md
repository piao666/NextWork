# DOCX 直写（docx-js）gotchas 与生成硬约束

> **何时必读（仅按需）**：仅当入口判定为 throwaway（用户未提任何版式参数、非正式文档）并准备编写或修改 `docx`（npm）脚本前必读；或需要复核生成硬约束与 API 陷阱时读。正式生成族先走 `office-routing` 的 S1→S2→S3；普通已有文档编辑和阅读族默认不需要读。
> **路径**：`$SKILLS_ROOT/docx/references/docx-js-gotchas.md`。
> **规则边界**：入口 `$SKILLS_ROOT/docx/SKILL.md` 的「交付底线（任何通道、任何生成方式都不得跌破）」「先判族：生成族先走 `office-routing`（L2）」「Verify the output — 交付前门禁（必做）」与 `office-routing` 仍是硬规则；显式版式参数不适用 throwaway，正式文档禁止 `python-docx` 直出，`layout.html` 必须交给 `convert.mjs`。本文件只展开引擎 gotchas 与正式生成硬约束，不替代入口判族或路由；判族依据另见 `$SKILLS_ROOT/docx/references/routing-and-family.md`。

## Creating with docx-js — gotchas

<!-- nextclaw-mod: 2026-11-27 S3 收口硬约束。事故说明见 `$SKILLS_ROOT/docx/SKILL.md`「先判族：生成族先走 `office-routing`（L2）」；完整依据见 `$SKILLS_ROOT/docx/references/routing-and-family.md`。 -->

> **硬约束（生成正式文档时）**
>
> 1. **禁止用 `python-docx`（`from docx import Document` + `doc.save()`）直出正式交付文档。**
>    本机 `python-docx` 确实可用，但它不经 S3、不跑门禁、不套 signature，属于绕路。
>    正式文档的唯一出口是 `node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx`。
>    **该命令开箱即用**（依赖随技能打包、Python 由客户端注入，2026-11-27 实测退出码 0）。
>    不要设 `NODE_PATH`、不要 `npm install`、不要因「怕跑不起来」预先改道。
> 2. **已经写出 `layout.html` 就必须把它喂给 `convert.mjs`**，不得把它当"参考稿"再用脚本手工复刻一遍。
>    S2 的产物是 S3 的**输入**，不是设计草案。
> 3. **从零生成或文件级写出的 `.docx`，交付前都必须跑完 office-base 生成／文件级三道门禁**（见 `$SKILLS_ROOT/docx/SKILL.md`「Verify the output — 交付前门禁（必做）」），
>    退出码全 0 才算合格。`validate.py` 对空包也报 PASSED，**必须再跑 `content_assert.py`**。正常 `word_edit` live 原地编辑不套这套生成流水线，按 `office-base` 保真矩阵的作用域和工具实际结果交付／声明。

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
