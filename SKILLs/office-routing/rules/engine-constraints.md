# S2 排版引擎约束（html-to-docx 子集）

> S2 产出的 `layout.html` 会被 `SKILLs/office-base/s3/convert.mjs` 转成 docx。
> 引擎 `@turbodocx/html-to-docx` 走的是「HTML 子集 → WordprocessingML 直接映射」，
> **不是浏览器渲染**。下面每一条都是实测结论：写了就静默降级或丢样式，转换不报错，
> 但成品是坏的样子。S2 写 HTML 前先过一遍这份清单。

---

## 1. 布局：没有 flex / grid

| 写法 | 后果 | 正确做法 |
|---|---|---|
| `display:flex` | 忽略，子元素退化为上下堆叠的 `<p>` | 多栏用 `<table>` |
| `display:grid` | 同上 | 同上 |
| `float` | 忽略 | 用表格的列 |
| `position:absolute/relative` | 忽略 | 不能做绝对定位，靠表格单元格 |
| `vertical-align` 在 div 上 | 无效 | 表格单元格的 `vertical-align` 有效（`valign`） |

**结论**：需要并排、需要垂直居中、需要"左边标签右边值"的地方，**一律用 `<table>`**。
这是唯一稳定手段，不是偷懒。

## 2. 图片：必须包在 `<p>` 里 + 必须 base64 + 必须限高限宽

```html
<!-- 正确 -->
<p><img src="data:image/png;base64,iVBOR..." width="480" height="270" /></p>

<!-- 错误：裸 img 会被塞进一个空段落，位置错乱 -->
<img src="data:image/png;base64,..." />

<!-- 错误：远程图，离线环境静默跳过（stderr 有 Skipping image due to download failure） -->
<p><img src="https://example.com/a.png" /></p>
```

- 宽高用**像素字面量**写在属性或 style 里；引擎按 96 DPI 换算
- **宽度**：版心宽 146.6mm ≈ 554px（96 DPI）。图片宽度**不要超过 540px**，否则会溢出到页边距外
- **高度**：版心高 246.2mm ≈ 930px（96 DPI，A4 + convert.mjs 固定页边距）。**竖图必须限高，高 ≤ 版心高**。
  引擎只按版心宽钳制、钳完重算高，**不做页高校验**：600×1200 的竖图被钳到版心宽后高约 293mm，
  超版心高 246mm，必然跨页截断。
- 两条口径并列，**都要满足**：
  - 宽 ≤ 540px（避免溢出左右页边距）
  - 高 ≤ 930px（避免跨页截断）
  - 竖图（高 > 宽）尤其要自己先算：`高 = 宽 × (原始高/原始宽)`，超 930px 就减宽
- **S3 后处理会按高反算宽自动限高并告警**：`postprocess.mjs` 从 sectPr 实算版心高，遍历
  `wp:extent`，超限则保持宽高比缩到版心高内，并在 stderr 输出
  `[S3] 图片超版心高，已按高反算宽：…→…mm`。这是兜底，不是可以不管的理由——
  自动限高会把图缩得比你预期小，**主动限高才能控制版面**。
- 图片**缺显式 width/height** 时 S3 拿不到原始比例，无法反算限高，会直接 FAIL 并提示回 S2 补。
- 图片必须先下载/生成到本地再转 base64，**不要依赖网络**

## 3. CSS 白名单：只认这几个

| 属性 | 支持情况 | 注意 |
|---|---|---|
| `text-align` | ✅ | left / center / right / justify |
| `font-size` | ✅ | 用 **pt**（引擎按 pt 换算 half-point）。不要用 rem/em/px |
| `font-weight` | ✅ | 只有 normal / bold 有效，数字 400/700 也认 |
| `color` | ✅ | `#RRGGBB` |
| `background-color` | ✅ | `#RRGGBB` |
| `text-decoration` | ✅ | underline |
| `line-height` | ✅ | 无单位倍数（1.5，四签名均用此）或 pt；`%` 仅同元素内联有 `font-size` 时引擎才换算落地，否则落 `w:line="0"`，**不要用 %** |
| `margin` | ⚠️ 段落级 | 只在 `<p>` / 标题上生效，写 `margin-top` / `margin-bottom` |
| `width` / `height` | ✅ | 图片、表格 |
| `text-indent` | ❌ | **实测无效**（2026-12-01）：pt / px / em 四种写法全试过，`w:ind` 与 `w:firstLine` 命中均为 0。中文首行缩进必须由 `apply-signature.py` 后处理写入 |
| `margin-left` | ⚠️ | 落地为 `<w:ind w:left="...">`（**整段左缩进，不是首行缩进**），不要拿它当首行缩进用 |
| `margin-top` | ❌ | **实测不落地**（`w:before` 缺失）。段前距由 `apply-signature.py` 后处理写入；`margin-bottom` 正常落 `w:after` |
| `font-family` | ❌ | **对中文完全无效**：中文走 `w:eastAsiaTheme`，字体只能由 `--font` 传 |
| `padding` | ⚠️ 表格单元格 | 引擎有固定 cell padding，自定义不稳 |
| `border` | ⚠️ 仅表格 | 表格边框由引擎固定 0.5pt 黑色；`<p>` 的 border 在部分版本有效，不稳 |
| `var(--x)` | ❌ | **CSS 变量被丢弃**，必须展开成字面量 |
| `calc()` | ❌ | 先算好写死 |
| `rem` / `em` / `vw` | ❌ | 用 pt / px |
| 伪元素 `::before` / `::after` | ❌ | 不用 |
| `@media` | ❌ | 不用 |
| `@font-face` | ❌ | 不用 |
| `transform` / `transition` / `animation` | ❌ | 不用 |

## 4. 表格

- 用真 `<table>` + `<tr>` + `<td>` / `<th>`
- **`<thead>` 有 bug**：引擎会为同一张表生成两个 `tblGrid`（本层已自动去重，但仍建议避免嵌套）
- `rowspan` + `colspan` 混用时合并单元格边框可能不完美 → **复杂表先转一次看效果**
- 表格宽度：写 `style="width:100%"` 或写 pt 字面量；`100%` 指版心宽
- 行不跨页（`cantSplit`）由引擎强制，跨页大表会被整行推到下一页，**长表要拆成多张**
- 单元格内不能放 `flex` 布局，换行用 `<br/>` 或分多个 `<p>`

## 5. 列表

- `<ul>` / `<ol>` / `<li>` 支持，但样式由引擎决定（圆点 / 数字）
- **不要**手写 `•` / `1.` 前缀再套 `<ul>`，会双份编号
- 合同条款编号（第一条 / （一）/ 1.）**不要用 `<ol>`**：中文编号引擎不生成，直接写成 `<p>` 文本，自己控制缩进

## 6. 分页与页眉页脚

- **不支持分节**（多 `sectPr`）：全文档只能有一个页面设置
- **不支持**：脚注、目录域（TOC）、公式、SVG、表单控件
- 分页：没有 `page-break-before`（引擎不认 CSS）。要强制分页只能在 Word 里手动加，或接受自动分页
- 页眉页脚：走 `--header-html` / `--footer-html` 两个独立 HTML 文件，**不写在正文里**
- 页码：页脚里写 `{PAGE}` / `{TOTAL_PAGES}` 占位符，S3 会替换成真正的 Word 域

## 7. 中文字体怎么设

```bash
node SKILLs/office-base/s3/convert.mjs layout.html out.docx \
     --font 宋体 --font-latin "Times New Roman" --font-size 24
```

- `--font` 是**中文字体**，S3 会落到 `w:eastAsia`（中文汉字的字形位）
- `--font-latin` 是**西文字体**，S3 会落到 `w:ascii` / `w:hAnsi`（英文与数字的字形位），默认 `Times New Roman`
- 两者**是两套字形，这是对的**：中英混排的标准做法就是中文宋体 + 西文 Times New Roman。
  2026-12-01 之前 S3 曾把 `w:hAnsi` 也统一成中文字体，导致英文与数字渲染成宋体的拉丁回退字形
  （数字发虚、字重不一致），现已更正
- 引擎本身只写 `w:ascii`，且带 `w:eastAsiaTheme`/`w:hAnsiTheme` 主题引用（中文会回退到西文主题字体）；
  S3 后处理负责去主题引用 + 补齐三个属性
- 已有显式 `w:eastAsia` 的 rFonts 不被改写（尊重模板/signature 的原值）
- `--font-size` 是 **half-point**：24 = 12pt（小四），32 = 16pt（三号），28 = 14pt（四号）
- 标题字体由引擎固定为黑体（H1 16pt / H2 14pt / H3 13pt），**无法通过参数改**
  - 要标题也用仿宋（公文场景）→ 不用 `<h1>`，用 `<p>` + inline style 模拟标题，并在 signature 里登记字号与间距
  - 这是公文必须走 `<p>` 而不是 `<h1>` 的原因

## 8. 页面几何

`convert.mjs` 的 A4 与页边距是**写死的**：

```
A4 11906 × 16838 twips
页边距 top=bottom=1440, left=right=1797, header=850, footer=992
→ 版心 8312 × 13958 twips = 146.61 × 246.20 mm
```

96 DPI 换算（图片宽高用）：
```
1 inch = 1440 twip = 914400 EMU = 96 px
1 twip = 635 EMU   1 px = 9525 EMU   1 pt = 12700 EMU
版心 8312 × 13958 twips = 5278120 × 8863330 EMU = 146.6 × 246.2 mm = 554 × 930 px
```

signature 里页边距与这组值不同时（公文 37/35/28/26、标书 25.4/25.4/28/25），**S3 转换后必须再跑一次页面几何补丁**：

```bash
python SKILLs/office-routing/scripts/apply-signature.py out.docx out2.docx --signature gongwen
```

脚本只改 `pgMar`，然后自动重跑 `normalize → validate → content_assert`。**不要**试图用 HTML 影响页边距（没有这条通道）。

## 9. 常见「转换成功但成品坏掉」的形态

| 现象 | 原因 | 修法 |
|---|---|---|
| 两栏内容变成上下两段 | 用了 flex / float | 改 `<table>` |
| 图片跑到文末或消失 | 裸 `<img>` / 远程 URL | 包 `<p>` + base64 |
| 竖图被截断成两页 | 只限宽没限高（引擎不校验页高） | 高 ≤ 930px，或读 stderr 的自动限高告警 |
| 英文与数字发虚、像宋体 | 2026-12-01 前 `w:hAnsi` 被绑到中文字体 | 升级 S3；或显式传 `--font-latin` |
| 字体全变宋体 | 在 CSS 写了 `font-family` | 用 `--font` / `--font-latin` 传 |
| 字号忽大忽小 | 用了 em / rem / % | 改 pt 字面量 |
| 样式全丢 | 写了 `var(--x)` | 展开成字面量 |
| 表格重复表头 / 边框错乱 | `<thead>` + rowspan 混用 | 去掉 thead，简化合并 |
| 标题字体改不动 | 用了 `<h1>`–`<h3>` | 公文场景改用 `<p>` + inline |

---

## 10. S2 自检清单（写完 layout.html 立刻过一遍）

```
[ ] 全文件搜索 display:flex / display:grid / float → 0 命中
[ ] 全文件搜索 var(-- → 0 命中（signature 的值已展开）
[ ] 全文件搜索 em; / rem; / %（仅 line-height 且同元素内联 font-size 时可用；优先无单位倍数）→ 除该合法情况外 0 命中
[ ] 每张 <img> 都在 <p> 内，src 都是 data:image/...;base64
[ ] 每个 <img> 的 width ≤ 540px
[ ] 每个 <img> 的 height ≤ 930px（竖图按 宽×(原高/原宽) 自己先算）
[ ] 所有并排 / 居中版面都是 <table>，没有靠 margin 硬撑
[ ] 没有 <h1>–<h3>（若 signature 要求非黑体标题）
[ ] 页脚 HTML 里有 {PAGE} 与 {TOTAL_PAGES}
[ ] 表格没有嵌套 <thead>，长表已拆分
```