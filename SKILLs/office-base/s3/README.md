# S3 · HTML → DOCX 转换底座

把一段（可含表格 / 图片 / 列表的）HTML 转成**可直接交付**的 .docx，无需 Office、无需联网。

引擎：[@turbodocx/html-to-docx](https://github.com/TurboDocx/html-to-docx) v1.23.3（MIT，纯 Node）。
本层只做「引擎缺陷兜底 + 门禁」，不自研 XML 生成器。

## 快速开始

```bash
node SKILLs/office-base/s3/convert.mjs  input.html  output.docx \
     --header-html header.html \
     --footer-html footer.html \
     --title "图文表格混排验证报告"
```

成功时 stdout 只有一行：

```json
{"ok":true,"bytes":8553,"paragraphs":21}
```

失败时 stdout 为空、stderr 打印失败门禁与原始输出，**退出码 1**（用法错误为 2）。

## CLI

| 参数 | 说明 | 默认 |
| --- | --- | --- |
| `<input.html>` | 正文 HTML 文件（UTF-8） | 必填 |
| `<output.docx>` | 输出路径 | 必填 |
| `--header-html <f>` | 页眉 HTML 文件 | 空段落 |
| `--footer-html <f>` | 页脚 HTML 文件，支持 `{PAGE}` / `{TOTAL_PAGES}` | 空段落 |
| `--title <t>` | docProps 标题 | 输入文件名 |
| `--orientation portrait\|landscape` | 纸张方向 | `portrait` |
| `--font <name>` | 正文字体 | `宋体` |
| `--font-size <n>` | 正文字号，**half-point**（24 = 12pt 小四） | `24` |
| `--base-dir <dir>` | 门禁脚本目录（含 normalize_ooxml.py 等） | `s3/` 的父目录 |
| `--module-dir <dir>` | 额外 node_modules 搜索目录（可多次） | — |
| `--no-header` / `--no-footer` | 关闭页眉 / 页脚 | — |

环境变量：`OFFICE_BASE_DIR`（同 `--base-dir`）、`PYTHON`（解释器）、`NODE_PATH` / `S3_MODULE_DIR`（依赖目录）、`S3_DEBUG=1`（打印堆栈与注入详情）。

**解释器选择（2026-11-26 核验方实测，重要）**：本客户端有两份 embeddable Python，写权限不同——

- **用户级 `%APPDATA%/NextWork/runtimes/python-win`（客户端默认，推荐）**：可写任意用户目录，S3 全链路实测通过（13 项断言全 PASS）。
- **随包 `resources/python-win`**：沙箱限制**只能写仓库目录内**，输出到用户工作目录会 `PermissionError`。仅在输出路径位于仓库内时可用。
- PATH 上的 `python` 可能没有 lxml，会失败；用 `PYTHON` 环境变量显式指定上述两份之一。

## 固定版式默认值

- 纸张 **A4**：`11906 × 16838` twips（21cm × 29.7cm）。横版由引擎交换为 `16838 × 11906`。
- 页边距：上下 2.54cm（1440）、左右 3.17cm（1797）、页眉 1.5cm（850）、页脚 1.75cm（992）。
- 正文 宋体 12pt；标题 黑体（H1 16pt / H2 14pt / H3 13pt）。
- 表格：行不跨页（`cantSplit`），0.5pt 黑色实线边框。

## 页脚页码

页脚里写占位符即可，**会被替换成真正的 Word 域**（Word 打开时自动计算，不是静态数字）：

```html
<p style="text-align:center;font-size:9pt">第 {PAGE} 页 / 共 {TOTAL_PAGES} 页</p>
```

生成结果：

```xml
<w:fldSimple w:instr="PAGE"><w:r><w:rPr>…</w:rPr><w:t>1</w:t></w:r></w:fldSimple>
<w:fldSimple w:instr="NUMPAGES"><w:r><w:rPr>…</w:rPr><w:t>1</w:t></w:r></w:fldSimple>
```

> 占位符只在**页眉 / 页脚**里生效；正文里的 `{PAGE}` 当普通文本保留。
> 域内先放一个 `1` 作为缓存值：不识别域的阅读器显示 1，Word/WPS 打开后重算为真实页数。

## 引擎约束（重要，写 HTML 前必读）

`html-to-docx` 走的是「HTML 子集 → WordprocessingML 直接映射」，**不是浏览器渲染**。以下写法会静默降级或丢样式：

1. **不支持 flex / grid 布局。** `display:flex` / `display:grid` 会被忽略，子元素退化成上下堆叠的段落。多栏排版请用 `<table>`。
2. **`<img>` 必须包在 `<p>` 里。** 裸 `<img>` 会被塞进一个空段落，位置易错乱；推荐 `<p><img … /></p>`。
3. **图片必须用 base64 data URI。** `src="data:image/png;base64,…"` 会落盘到 `word/media/`。
   `http(s)://` 远程图**会发起网络请求**，离线环境会失败并**静默跳过该图**（stderr 有 `Skipping image due to download failure`）——交付链路禁止依赖远程图。
4. **CSS 只支持一小撮属性**：`text-align`、`font-size`、`font-weight`、`color`、`background-color`、`text-decoration`、`line-height`、`margin`（段落级）、`width/height`（图片、表格）。
   `position`、`float`、`transform`、伪元素、媒体查询、CSS 变量一律无效。
5. **表格用真 `<table>`。** 带 `<thead>` 的表格会触发引擎 bug（同一张表生成两个 `tblGrid`），本层已自动去重；但 `rowspan` + `colspan` 混用时合并单元格的边框可能不完美，复杂表建议先测。
6. **字体**：`--font` 会写入 `w:ascii` 与 theme 的 `a:latin` / `a:ea`。中文字形走 `w:eastAsiaTheme="minorHAnsi"`（指向 theme），所以想要的中文字体**必须通过 `--font` 传**，在 CSS 里写 `font-family` 不生效。
7. 不支持：分节（多 `sectPr`）、脚注、目录域（TOC）、公式、SVG（会被栅格化或跳过）、表单控件。

## 三道门禁（任一失败即非零退出）

转换 → 注入页号域 → 依次 spawn Python：

| 门禁 | 作用 |
| --- | --- |
| `normalize_ooxml.py` | 按 XSD sequence 重排 `pPr/tblPr/tcBorders/rPr/…` 子元素；把 `sectPr` 归位到 `body` 末尾；去掉 zip 目录条目 |
| `validate.py` | 上游 OOXML XSD 校验（`All validations PASSED!`） |
| `content_assert.py` | 内容量断言，拦「schema 合法但 0 段落的空包假通过」（`passed:true`） |

脚本路径由 `--base-dir` / `OFFICE_BASE_DIR` 指定，默认取 `s3/` 的父目录（`SKILLs/office-base`）。三者需 `lxml` + `defusedxml`。

## 本层兜住的引擎缺陷（全部实测）

| # | 缺陷 | 兜法 |
| --- | --- | --- |
| 1 | 默认纸张是 US Letter | 显式传 `pageSize` A4 |
| 2 | `{TOTAL_PAGES}` 不存在；`{PAGE}` 只当文本 | `postprocess.mjs` 注入 `PAGE` / `NUMPAGES` 域 |
| 3 | `sectPr` 被放在 `body` **最前** | `normalize_ooxml.py` 挪到末尾 |
| 4 | `tblPr/pPr/tcBorders` 子元素序违反 XSD | `normalize_ooxml.py` 重排 |
| 5 | 表格带 `<thead>` 时同表出现两个 `tblGrid` | `postprocess.mjs` 按 tbl 层级去重（保留第一个） |
| 6 | `pageNumber:true` 追加的 `PAGE` 域是空 run（Word 显示空白） | 关闭 `pageNumber`，改由本层注入带结果 run 的域 |

## 文件

| 文件 | 职责 |
| --- | --- |
| `convert.mjs` | CLI + 版式默认值 + 引擎调用 + 三道门禁串联 |
| `postprocess.mjs` | JSZip 改包：页号域注入、重复 `tblGrid` 去重；也可独立 CLI 使用 |

> JSZip 陷阱：`zip.remove("word/")` 会**递归删光**整个目录的内容。本层改包一律逐条 `zip.file(name, …)` 覆写、绝不调 `remove`。