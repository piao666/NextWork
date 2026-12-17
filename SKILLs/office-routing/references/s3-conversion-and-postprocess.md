## 四、S3 转换 → `.docx`

**唯一入口：`$SKILLS_ROOT/office-base/s3/convert.mjs`。不要自己调 `html-to-docx`**——它默认 US Letter、`sectPr` 错位、子元素序违反 XSD、`{TOTAL_PAGES}` 不生效，这四类缺陷由 convert.mjs 兜住。

```bash
# 合同 / 标书（12pt 小四基线）
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "技术服务合同" \
  --font 宋体 --font-size 24 \
  --footer-html footer.html

# 通用文档（10.5pt 五号基线，2026-11 起）
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "项目周报" \
  --font 宋体 --font-size 21 \
  --footer-html footer.html

# 公文
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "关于……的通知" \
  --font 仿宋_GB2312 --font-size 32 \
  --font-latin "Times New Roman" \
  --footer-html footer.html
```

### 参数（按 signature 取值）

| 参数 | `general-doc` | `contract` / `bid` | `gongwen` |
|---|---|---|---|
| `--font` | `宋体` | `宋体` | `仿宋_GB2312` |
| `--font-size` | `21`（10.5pt 五号） | `24`（12pt 小四） | `32`（16pt 三号） |
| `--font-latin` | `Times New Roman` | `Times New Roman` | `Times New Roman` |
| `--orientation` | `portrait` | `portrait` | `portrait` |
| `--title` | 文档标题 | 文档标题 | 文档标题 |
| `--footer-html` | footer.html | footer.html | footer.html |
| `--header-html` | 可选 | 可选 | 可选 |
| `--base-dir` | 一般省略 | 一般省略 | 一般省略 |

- `--font-size` 是 **half-point**：21 = 10.5pt，24 = 12pt，28 = 14pt，32 = 16pt。
  **三档不是「通用/合同/标书」一个值**：general-doc 基线已下调到五号 10.5pt（21），
  contract / bid 仍是小四 12pt（24），gongwen 是三号 16pt（32）。传错档位正文会整体偏一号。
- `--font-latin` 是**西文字形位**（`w:ascii` / `w:hAnsi`，默认 `Times New Roman`）；
  `--font` 落的是中文字形位（`w:eastAsia`）。两者互不覆盖，别用 `--font` 传西文字体。
- **标题字体不受 `--font` / `--font-size` 控制**：convert.mjs 的 heading1/2/3 写死黑体，
  要按签名落地（公文楷体二级、合同宋体三级）必须跑 §4.1 的 `apply-signature.py`。
- 成功时 stdout 只有一行 `{"ok":true,"bytes":N,"paragraphs":N}`，退出码 0。
- 失败时 stderr 打印失败的门禁名与原始输出，退出码 1（用法错误 2）。**失败就是失败，不要重试同样的命令**，先读 stderr 说的是哪个门禁。

<!-- nextclaw-mod: 2026-11-27 环境自足性已实测修复，故删掉「可能要自己设环境变量」的暗示。
     根因：office-base 原先没有 package.json，两个依赖（@turbodocx/html-to-docx、jszip）
     只装在仓库根 node_modules，而执行 cwd 是用户工作目录、继承的 NODE_PATH 可能被宿主剥离，
     convert.mjs 必然 MODULE_NOT_FOUND；Python 探测又裸 import vendored 的 defusedxml，
     双重失败 → 模型只能改写 python-docx 直出。现已：①补 office-base/package.json 进
     构建期依赖安装与 LOBSTERAI_SKILL_NODE_PATH 发布链；②resolveDependency 增技能自身目录；
     ③Python 探测优先 LOBSTERAI_PYTHON_ROOT 并按门禁同口径前置 vendor/。
     实测（cwd=用户工作目录，不设 PYTHON/NODE_PATH/S3_MODULE_DIR）：
     {"ok":true,"bytes":7230,"paragraphs":13} 退出码 0；pgSz 11906×16838、
     pgMar 1440/1797、sectPr 在 body 末、footer1.xml 含 PAGE+NUMPAGES 域、占位符零残留。 -->

**这条命令开箱即用，不需要你准备任何环境。** 依赖已随技能打包，Python 由客户端注入
（`LOBSTERAI_PYTHON_ROOT`）。**不要设 `NODE_PATH` / `PYTHONPATH`**（可能被剥离，shim 注入也不可靠），
**不要 `npm install`**，**不要因为「怕跑不起来」而改用别的生成方式**。
真跑失败时按 stderr 的门禁名定位，或如实报告环境故障——**绕路不是备选方案**。

### 4.1 版式补丁（signature 落不到引擎默认值的六件事）

`convert.mjs` 有六类东西**在 S2 层没有任何通道**，只能由 `apply-signature.py` 在转换后补齐：

| # | 补什么 | 为什么引擎做不到 | 写在哪 |
|---|---|---|---|
| 1 | **页面几何** | 页边距是固定值（上下 1440 / 左右 1797 twips，版心 146.61×246.20mm），HTML 层改不了 | `sectPr` 的 `pgSz` / `pgMar` |
| 2 | **标题字体** | `convert.mjs` 的 heading1/2/3 写死 `font:'黑体'`，无参数可改 | `styles.xml` 的 `Heading1/2/3` 的 `w:rFonts` |
| 3 | **标题前分页** | 引擎不认 CSS `page-break-before` | 标题段的 `w:pPr/w:pageBreakBefore` |
| 4 | **首行缩进** | 引擎**根本不产出 `w:firstLine`**（2026-12-01 实测：`text-indent` 四种写法全 0 命中） | 正文段的 `w:pPr/w:ind/@w:firstLine` |
| 5 | **段距** | ① `convert.mjs:264-266` 把 heading spacing 写死（h1 240/120、h2 **200**/100、h3 **160**/80），h2/h3 与签名不符；② 正文被强加 120 twips（6pt）；③ `margin-top` 完全不落地 | 段落 + 样式的 `w:pPr/w:spacing/@w:before`、`@w:after` |
| 6 | **标题字号** | `convert.mjs:264-266` 把 heading fontSize 写死为 **32 / 28 / 26**（16/14/13pt），无参数可改。gongwen 三级标题**都是 16pt**（32/32/32），合同条款一律 12pt（24）——S2 不给每段写内联 `font-size` 时直接露馅（实测 `[FAIL] size heading2 expected: 32, actual: [28]`） | 标题段的 `w:rPr/w:sz` + `w:szCs`（half-point），并同步 `styles.xml` 的 `Heading1/2/3` |

| signature | 页边距 | 是否需要几何补丁 |
|---|---|---|
| `general-doc` / `contract` | 25.4 / 25.4 / 31.7 / 31.7 mm | **与引擎默认一致，不需要**（但标题字体/缩进/段距/字号仍要跑） |
| `bid` | 25.4 / 25.4 / 28 / 25 mm | **需要**（另加 h1 另起页） |
| `gongwen` | 37 / 35 / 28 / 26 mm | **需要**（否则版心是 146.6×246.2，不是 156×225） |

```bash
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/apply-signature.py" \
  out.docx out.docx --signature gongwen

# 常用开关
#   --no-indent        不写首行缩进（对照测试）
#   --no-spacing       不写段距（对照测试，保留引擎原值）
#   --no-page-break    不写标题前分页
#   --no-heading-font  不改标题字体
#   --no-heading-size  不改标题字号（对照测试，保留 32/28/26）
#   --margins 37,35,28,26   临时覆盖页边距（上下左右 mm）
#   --override '{"margins":{"topMm":30}}'   签名补丁（JSON 字符串或 .json 文件路径）
#   --no-gates         跳过三道门禁（仅调试）
```

**六类补丁的落地口径**

1. **页面几何**：只改 `sectPr` 的 `pgSz`/`pgMar` 数值，不动内容、不动样式、不动分节。
   只处理「全文只有一个 `sectPr`」的情形，多于一个直接报错——不猜用户想改哪一节。
2. **标题字体**：按 `fonts.heading1/2/3` 写 `w:eastAsia`（中文字形），按
   `fonts.headingLatin` 写 `w:ascii`/`w:hAnsi`（西文字形）。同时删掉
   `eastAsiaTheme` / `asciiTheme` 等主题引用（主题优先级高于显式属性，会把设定盖掉）。
   **`<w:outlineLvl>` 等大纲级别属性保留不动**——h1 语义要留给导航窗格与目录。
   - 公文：黑体一、/ 楷体_GB2312（一）/ 仿宋_GB2312 1.
   - 合同：三级都是宋体（靠加粗与缩进分档）
   - 标书：黑体 / 黑体 / 宋体
3. **标题前分页**：按 `heading.hN.pageBreakBefore` 给该级标题段补 `w:pageBreakBefore`。
   目前只有 `bid` 的 h1 为 `true`（一级章节另起页）。**所有 h1 一律写**，不做
   「首个标题跳过」特判——标书首个 h1 前面通常还有封面/目录，跳过会让真正的首章失效。
4. **首行缩进**：按 `body.textIndentPt` 给**正文段**补 `w:ind/@w:firstLine`
   （twips = pt × 20）；标题段按 `heading.hN.textIndentPt`（合同走
   `headingLevelMap` → `clause.hN`，h1 顶格为 0）。
5. **段距**：按 `body.spaceBeforePt` / `spaceAfterPt` 写正文段，按
   `heading.hN.spaceBeforePt` / `spaceAfterPt` 写各级标题段（合同走 `headingLevelMap`
   → `clause.hN`），**段落级与 `styles.xml` 的 `HeadingN` 样式级同时写**，避免两套段距
   来源打架。

   **「未规定」≠「规定为 0」**（W2 代理踩过的坑）：字段**不存在**就 SKIP，
   不写、也不写 0；字段**显式写 0**（general-doc 的 `body.spaceAfterPt`）就真的要写
   `w:after="0"`。gongwen 的 `heading.hN` 没有这两个字段 → 标题段距 SKIP（保留引擎值），
   正文仍写 0。

6. **标题字号**：按解析后的标题节点（有 `headingLevelMap.headingN` 显式映射时优先取映射目标，合同为 `clause.hN`；无映射才取 `heading.hN`）的 `fontSizePt`，给该级标题段的**每个 run** 写
   `w:sz` 与 `w:szCs`（half-point = pt × 2；`szCs` 管复杂文种，Word 里两者取小值，
   只写一个会在混排时回退），并同步 `styles.xml` 的 `Heading1/2/3`。
   这与段距/缩进共用 `_resolve_heading_node()`（**映射整节点路由优先**，不是先看
   `heading.hN.fontSizePt` 缺了才回退）；字号由 `resolve_heading_sizes()` 调它取值，映射优先于继承字段。

   **幂等**：段落里所有 run 的 `w:sz` 已经等于目标值时**不重复写**，记入
   `headingSizesApplied.alreadyCorrect`；缺 `fontSizePt` 记入 `skipped`（SKIP，不清空原值）。
   这样对同一份产物重复跑后处理是安全的。

   > **段距/字号字段的唯一来源**（口径已与代码核实，2026-12-02 复验）：
   > 四签名里标题类段落有两套字段——`heading.hN`（普通文档）与 `clause.hN`（合同条款）。
   > 唯一来源规则是：
   > 1. **有 `headingLevelMap.headingN`** → 以映射目标（`clause.hN`）为唯一来源，
   >    字号 / 段距 / 缩进**全部**取它；
   > 2. **无映射** → 以 `heading.hN` 为唯一来源。
   >
   > `_resolve_heading_node()`（段距/缩进）与 `resolve_heading_sizes()`（字号）
   > 都按这条规则实现，`assert_layout.py` 的 `build_expectation()` 同口径——
   > **实测 contract 三级标题字号均为 12pt（half-pt 24）**，不是继承来的 16/14/13pt。
   > 早期文档曾写「段距走 clause、字号仍取 heading.hN（32/28/26）」，那是实现修正前的
   > 过期描述，已作废：按它理解会在 S2 阶段把「第一条」写成 16pt，比正文大 4pt。
   >
   > 并存是正常的：`contract extends general-doc`，`heading.hN` 从父签名继承下来，
   > 渲染时被映射覆盖不读。`signature_schema_check.py` 会把这几个层级记为
   > 「已忽略继承值」而**不判冲突**；只有在「两处都定义了段距字段却没有
   > `headingLevelMap`」时才报歧义错误。

   段落分类规则（**不给所有段落无差别加缩进/段距**，正文与标题共用同一套分类）：

   | 类型 | 判据 | 加缩进 | 加段距 |
   |---|---|---|---|
   | `heading` | `pStyle=HeadingN` | 按 `heading.hN.textIndentPt`（0 则不写） | 按 `heading.hN.spaceBefore/AfterPt` |
   | `body` | 其余有文本的普通段 | 按 `body.textIndentPt` | 按 `body.spaceBefore/AfterPt` |
   | `table` | 祖先含 `w:tc`（表格单元格） | ❌ 不加 | ❌ 不加 |
   | `empty` | 无文本 | ❌ 不加 | ❌ 不加 |
   | `figure` | 含 `w:drawing` | ❌ 不加 | ❌ 不加 |
   | `caption` | `jc=center/right`（图注、表注、署名） | ❌ 不加 | ❌ 不加 |
   | `smalltext` | 显式 `w:sz` 小于**文档正文主导字号** | ❌ 不加 | ❌ 不加 |

   > `smalltext` 的阈值取**文档实测的主导字号**（`_dominant_body_half_pt`），
   > 不取 `body.fontSizePt`。取签名值会循环论证：文档字号可以不是签名值
   > （例如用 `--font-size 21` 生成一份 gongwen 样本，签名字号是 32），
   > 那样每一段正文都会被误判成图注而漏掉全部缩进与段距。

**改了签名就必须看输出 JSON**：`textBoxMm` 应等于 signature 声明的版心；
`headingFonts` / `headingSizesApplied` / `firstLine` / `indentApplied` /
`pageBreakApplied` / `spacingApplied` / `paragraphKinds` 是实际写入统计。`null` / `0`
表示该层级按签名为顶格或未启用；`spacingApplied.skipped` 与
`headingSizesApplied.skipped` 列出因签名未规定而跳过的层级。

### 4.2 环境限制（与四份格式技能口径一致，**不要探测**）

三条路在本客户端是死的，**直接按死路处理，不要先试一遍**：

1. **没有 LibreOffice / `soffice`** —— 任何 `soffice --headless --convert-to` 都失败。**docx → PDF 做不到**，如实告诉用户。
2. **没有 `pandoc`** —— `pandoc -t markdown` 读 docx 不行。普通内容阅读用 `word_read` 的 accepted view；仅需批量原始文本或原始包结构时，才用 `geometry.py` 或解包读 XML，并说明原始视图与 accepted view（隐藏结构删除、不替用户接受修订）的区别。
3. **绝不退出 Office COM** —— Windows 上 Word/Excel/PowerPoint 是**单实例 COM 服务器**，`Quit()` 关的是**用户正在用的那个窗口**，会丢用户的未保存文档（真实事故）。任何 `New-Object -ComObject Word.Application` 后再 `Quit()` 的写法绝对禁止。

Python 解释器：优先用客户端用户级运行时 `%APPDATA%/*/runtimes/python-win/python.exe`（可写任意用户目录）；随包的 `resources/python-win` 只能写仓库内目录，输出到用户工作目录会 `PermissionError`。PATH 上的 `python` 可能没有 `lxml`。用 `PYTHON` 环境变量显式指定。

---
