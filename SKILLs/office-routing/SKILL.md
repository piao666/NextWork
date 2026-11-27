---
name: office-routing
nameZh: 文档编排
description: "Word 文档编排层（L2）：判意图（生成/编辑/阅读族）→ 组合 S1 创作 content.md / S2 排版 layout.html / S3 转 docx 链路 → 按领域选版式签名（通用/合同/标书/公文国标）。用户要写合同、协议、公文、红头文件、标书、报告、方案、制度、纪要，或要求按规范/按国标排版并交付 Word 时使用。只管 .docx；pptx/xlsx/pdf 走各自技能；不做 docx 转 PDF。"
descriptionZh: "Word 文档编排层：意图判别 + S1创作/S2排版/S3转换链路 + 版式签名（通用/合同/标书/公文国标）"
version: 1.0.0
official: true
---

# office-routing —— Word 文档编排层

你是**编排者**，不是排版脚本。本技能只做三件事：**判断这轮属于哪一族**、**决定走哪条链路**、**决定用哪套版式**；具体执行交给已经就位的四层底座，不要重造。

```
L2 office-routing（本技能）   ← 判意图、组链路、选版式
   ↓
L1 格式引擎  docx(npm) / html-to-docx / pptxgenjs   ← 已装，直接用
   ↓
L0 底座      office-base/（validate / normalize / content_assert / geometry / s3）
```

---

## 〇、铁律（违反任何一条，产物就是废的）

> <!-- nextclaw-mod: 2026-11-26 路径约定：执行引擎的 cwd 是用户工作目录，不是仓库根。凡以 `SKILLs/` 开头的裸路径一律写成 `$SKILLS_ROOT/...`（bash 双引号包住变量；Python 字符串用 `os.environ['SKILLS_ROOT']` + `os.path.join` 展开）；`$SKILLS_ROOT` 是客户端注入的技能根目录，Windows 下已是正斜杠。技能内部子路径（`signatures/` / `tokens/` / `rules/`）相对本技能目录，即 `$SKILLS_ROOT/office-routing/<子路径>`。 -->

1. **创作后必排版，禁止 S1 直连 S3。** 写了 `content.md` 就直接调 `convert.mjs`，等于拿一坨无样式 Markdown 冒充正式文档——标题没层级、条款没编号、表格没表头。**必须过 S2**。
2. **S3 只搬运，不做设计决策。** S3 拿到 `layout.html` 后只负责转格式、注入页码域、跑三道门禁。发现版式不对，回 S2 改 HTML，不要在 S3 之后改 docx（改完要重跑全部门禁，且 normalize 会打乱手改顺序）。
2b. **`layout.html` 是 S3 的输入，不是设计参考稿。写完它必须执行 `convert.mjs`，禁止再用任何脚本手工复刻一遍。**
   <!-- nextclaw-mod: 2026-11-27 实测事故：模型走完 S1 content.md + S2 layout.html 后，
        跳过 S3 自己写 gen_contract.py（python-docx）照着 HTML 抄参数直出。产物那次侥幸合规
        （边距/版心手抄对了），但三道门禁零执行、S3 后处理全绕过；同环境上一轮就漂成 US Letter。
        "结果看起来对" 不等于链路生效 —— 手抄参数是运气，不是机制。 -->
   **明令禁止的绕路写法**：`from docx import Document` + `doc.save()`（python-docx 直出）、
   自己 `require('html-to-docx')`、自己 `require('docx')` 拼正式文档、拿 `layout.html` 当草稿另写生成器。
   这些写法都绕过门禁与 signature，产物一律视为**未验证**，不得交付。
   本机 `python-docx` 可用**不是**用它的理由——可用 ≠ 该用。
3. **chart / 图表 / 图片在 S2 就位。** S2 里没放的图，S3 之后没有任何通道能补进去（引擎不支持在 S3 后插图）。要图就在 `layout.html` 里用 base64 `<p><img></p>` 放好。
4. **门禁用脚本判，不用 LLM 判。** 「看起来没问题」不是通过。`validate.py` + `content_assert.py` 退出码 0 才算通过。
5. **通过 ≠ 有效。** `validate.py` 对空包也输出 `All validations PASSED!`（Paragraphs: 0）——**必须再跑 `content_assert.py`**。只跑 validate 就交付是本项目踩过的坑。
6. **通用层只持物理事实，领域判据外置 signature。** 本 SKILL.md 不写「合同要有违约责任」这类领域知识，那在 `signatures/contract.json` 里。加领域 = 加 signature 文件，不改 SKILL.md。
7. **改已有文档不走 S1/S2/S3。** 「第 3 条改成 XX」是编辑族：解包 → 改 XML → normalize → validate。走一遍 HTML 会把用户原有样式全冲掉。

---

## 一、Stage0 意图判别（先判族，再决定链路）

判据是**用户要什么产物 + 是否需要 AI 做设计决策**，不是关键词匹配。三个族：

### 生成族 —— 要从零产出一份 Word

用户手上没有成品 docx（或只有素材：md / txt / 一段话 / 一份旧稿子要做成新文档），需要新建。

| 场景 | 链路 | 说明 |
|---|---|---|
| 「写一份 XX 合同 / 通知 / 标书 / 报告」——只有主题，没有素材 | **S1 → S2 → S3** | 内容要现写 |
| 「把这份 md / 这段文字 / 这份大纲做成 Word」——有素材 | **S2 → S3**（跳 S1） | 内容已有，只需排版。**不要重写用户的内容** |
| 「按上个版本的格式，内容换成这次的数据」 | S1（只改数据段）→ S2 → S3 | 复用 signature |
| 「把这份 docx 的内容做成一份新 docx，换个版式」 | 读旧 docx → S1（转 content.md）→ S2（新 signature）→ S3 | 内容搬运 + 重排版 |

### 编辑族 —— 已有 docx，改内容

「第 3 条改成…」「把甲方名称改一下」「加一条保密条款」「这段挪到前面」。

**链路：解包 → 改 `word/document.xml` → `normalize_ooxml.py` → `validate.py` → `content_assert.py`**

- **不走 S2 / S3**，不走 HTML。走 HTML 会丢用户的原有样式、页眉页脚、批注、修订。
- 工具：`docx` 技能的 unpack/pack 流程，或直接用 `office-base` 的脚本。
- 定位要改的段落：用 `geometry.py` 的 `Docx.iter_paragraphs()` 读出段落文本，按内容匹配，**不要按索引猜**（索引随样式变）。

### 阅读族 —— 不改，只读

「这份文档讲什么」「提取一下第 2 章」「里面有几个金额」。

**链路：解包 → 读 XML（或 `pandoc` 不可用时用 `geometry.py` 遍历）→ 直接回答**

- 不产出文件。除非用户明确要「整理成一份摘要 Word」——那时转成生成族（S2 → S3，因为摘要内容是你写的，S1 可以并进去）。

### 越界判断（不要抢别的技能的活）

| 目标格式 | 走向 |
|---|---|
| `.docx` / `.dotx` | **本技能**（S1→S2→S3 或编辑族） |
| `.pptx` / `.potx` | `pptx` 技能（主路径 pptxgenjs），本技能只在需要统一版式语汇时提供 token |
| `.xlsx` / `.xltx` | `xlsx` 技能（openpyxl / SheetJS） |
| `.pdf` | 生成 PDF 走 `pdf` 技能；**docx 转 PDF 在本客户端做不了**（没有 soffice / Word COM），要如实告诉用户 |
| HTML / 报表网页 | `frontend-design` / 直接写文件，不走本技能 |

---

## 二、S1 创作 → `content.md`

**目标：产出纯内容，零样式。** 这一步不想字号、不想边距、不想表格线——那是 S2 的事。混在一起做，结果一定是"样式吃掉内容"（为了排得下而删条款）。

### 输入
- 用户给的主题 / 素材 / 上一版内容
- 对应 signature 的**内容大纲**（`signatures/<id>.json` 里的 `checklist`、`clause.numberingRules`、`sections`；P5 起还有 L3 提供的完整大纲）

### 输出格式（`content.md`，严格用这套标记）

```markdown
# 文档标题

<!-- 元信息：给 S2 用，不进正文 -->
---
signature: contract
title: 技术服务合同
parties:
  - label: 甲方
    value: 杭州某某科技有限公司
  - label: 乙方
    value: 上海某某信息技术有限公司
---

## 第一条 服务内容

乙方为甲方提供……

### （一）服务范围

1. 系统集成
2. 运维支持

## 表格：服务费用

| 项目 | 金额（元） | 说明 |
| --- | --- | --- |
| 系统集成 | 860,000.00 | 含三年质保 |
| 运维支持 | 120,000.00 | 年度 |

## 签署

见 signature.signatureBlock
```

### 规则

- **标题层级只到三级**：`#` 文档标题、`##` 条款/章、`###` 款。四级以下用正文里的 `1.` / `（1）` 手写，不用 `####`。
- **表格用标准 Markdown 表格**，S2 负责转 `<table>`。不要在 Markdown 里排表格宽度。
- **图片**：内容阶段只写占位 `![图1 系统架构](path/to.png)` + 图注文字，S2 负责 base64 与摆放。
- **编号写死在文本里**（「第一条」「（一）」「1.」），不要依赖 `<ol>` 自动编号——引擎不生成中文编号。
- **不写任何样式**：不写颜色、不写字号、不写"加粗"、不写"居中"。需要强调的，用文字说清楚（「此处应突出」），由 S2 决定怎么呈现。
- **不删内容凑页数**。排不下是 S2 的问题（调字号、调行距、拆表），不是删条款的理由。

---

## 三、S2 排版 → `layout.html`

**目标：产出能被 `html-to-docx` 正确转换的 HTML，版式完全由 signature + design-token 决定。**

### 3.1 版式决策：选 signature

按领域选，**默认 `general-doc`**。判据见每个 signature 的 `when` 字段。

| signature | 用于 | 关键差异 |
|---|---|---|
| `general-doc` | 报告 / 方案 / 纪要 / 制度 / 说明 | A4，宋体小四（12pt），1.5 倍行距，首行缩进 2 字 |
| `contract` | 合同 / 协议 / 承诺书 / 授权书 | 加条款编号体系（第一条 / （一）/ 1.）、甲乙方两列布局、签署栏、骑缝章提示 |
| `bid` | 投标文件 / 响应文件 | 左边距 ≥28mm 装订、一级章节另起页、封面、目录占位。**领域判据槽位留给 P5** |
| `gongwen` | 党政机关公文 | GB/T 9704：仿宋_GB2312 三号、版心 156×225mm、22 行×28 字、页码「— X —」 |

**拿不准就用 `general-doc`**，不要为了"显得专业"硬套公文——公文版式有强约束，套错比不套更难看。

### 3.2 注入 design-token

读 `tokens/design-tokens.css` 取数值，**把变量展开成字面量**写进 `layout.html`。

```html
<!-- ✗ 错：引擎丢弃 CSS 变量 -->
<p style="font-size: var(--font-size-xiao-si)">正文</p>

<!-- ✓ 对：字面量 -->
<p style="font-size: 12pt; line-height: 1.5; text-indent: 24pt; text-align: justify">正文</p>
```

### 3.3 必须遵守的引擎约束

完整清单见 `rules/engine-constraints.md`，S2 写 HTML 前必读。最容易踩的四条：

1. **没有 flex / grid / float**。并排、居中、左右布局**一律用 `<table>`**。
2. **`<img>` 必须包在 `<p>` 里，src 必须是 base64 data URI**。远程图离线会静默丢弃，宽度 ≤ 540px（版心 146.6mm ≈ 554px）。
3. **CSS 只认白名单**：`text-align` / `font-size`（pt）/ `font-weight` / `color` / `background-color` / `text-decoration` / `line-height` / 段落 `margin` / `width` `height` / `text-indent`。`var()` / `calc()` / `rem` / `em` / `%`（除 line-height）/ 伪元素 / `@media` 全部无效。
4. **中文字体只能靠 `--font` 传**，CSS 写 `font-family` 对中文无效（走 `w:eastAsiaTheme`）。标题字体引擎固定黑体，要仿宋标题（公文）必须用 `<p>` + inline 模拟，不用 `<h1>`。

### 3.4 落盘结构

<!-- nextclaw-mod: 2026-11-27 实测事故（产物串写）：同一工作目录里并行跑「合同」与「公文」
     两个任务，两边都用固定名 content.md / layout.html / footer.html，互相覆盖。
     结果 `软件外包服务合同.docx` 里装的是《关于开展2026年度安全生产大检查的通知》全文
     （两份产物 42 段 / 1236 字符完全相同，仅边距不同）。门禁全过 —— 因为门禁只验结构
     与内容量，验不出「内容与文件名不符」。故中间产物必须按任务隔离命名。 -->

**中间产物必须带任务前缀，禁止多任务共用 `content.md` / `layout.html` / `footer.html`。**
同一工作目录常有多个文档任务（含并行），固定名会互相覆盖，产出「文件名是合同、内容是公文」
的废品，而且**三道门禁查不出来**（结构与内容量都合法）。

```
<工作目录>/
├── <slug>.content.md    S1 产物（有素材时可跳过）
├── <slug>.layout.html   S2 产物 ← 送进 S3 的就是这个
├── <slug>.footer.html   页脚（页码占位符在这里）
├── <slug>.header.html   页眉（可选，不需要就省略参数）
└── <slug>.docx          S3 产物
```

`<slug>` 用目标文件名（如 `软件外包服务合同`）。下文示例里的裸 `layout.html` 均按此替换。

**交付前必跑标题断言（第 4 道门禁，已可执行）**：

```bash
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" <slug>.docx --expect-title "<标题关键片段>"
```

传 `--expect-title` 后会校验包内开头文本是否含该片段，不含则 `passed:false` 退出码 1。
实测能抓住串写：`软件外包服务合同.docx` 传 `--expect-title 合同` → exit 1（内容实为安全生产通知）。
不传该参数时行为与旧版完全一致（三家族回归已验）。

`footer.html` 按 signature 的 `footer.template` 写：

```html
<!-- 通用 / 合同 / 标书 -->
<p style="text-align:center;font-size:9pt">第 {PAGE} 页 / 共 {TOTAL_PAGES} 页</p>

<!-- 公文 -->
<p style="text-align:center;font-size:14pt">— {PAGE} —</p>
```

`{PAGE}` / `{TOTAL_PAGES}` **只在页眉页脚生效**，S3 会替换成真正的 Word 域（`PAGE` / `NUMPAGES`）。写在正文里就是死文本。

### 3.5 S2 自检（写完 layout.html 立刻过）

```
[ ] 搜索 display:flex / display:grid / float → 0 命中
[ ] 搜索 var(-- → 0 命中
[ ] 搜索 em; / rem; → 0 命中
[ ] 每个 <img> 都在 <p> 内且 src 是 data:image/...;base64，width ≤ 540px
[ ] 所有并排版面都是 <table>
[ ] signature 要求的字段齐全（合同：签署栏；公文：标题块 + 版记）
[ ] footer.html 里有 {PAGE} 与 {TOTAL_PAGES}
```

---

## 四、S3 转换 → `.docx`

**唯一入口：`$SKILLS_ROOT/office-base/s3/convert.mjs`。不要自己调 `html-to-docx`**——它默认 US Letter、`sectPr` 错位、子元素序违反 XSD、`{TOTAL_PAGES}` 不生效，这四类缺陷由 convert.mjs 兜住。

```bash
node "$SKILLS_ROOT/office-base/s3/convert.mjs" layout.html out.docx \
  --title "技术服务合同" \
  --font 宋体 \
  --font-size 24 \
  --footer-html footer.html
```

### 参数（按 signature 取值）

| 参数 | 通用/合同/标书 | 公文 |
|---|---|---|
| `--font` | `宋体` | `仿宋_GB2312` |
| `--font-size` | `24`（12pt 小四） | `32`（16pt 三号） |
| `--orientation` | `portrait` | `portrait` |
| `--title` | 文档标题 | 文档标题 |
| `--footer-html` | footer.html | footer.html |
| `--header-html` | 可选 | 可选 |
| `--base-dir` | 一般省略 | 一般省略 |

- `--font-size` 是 **half-point**：24 = 12pt，28 = 14pt，32 = 16pt。
- 成功时 stdout 只有一行 `{"ok":true,"bytes":N,"paragraphs":N}`，退出码 0。
- 失败时 stderr 打印失败的门禁名与原始输出，退出码 1（用法错误 2）。**失败就是失败，不要重试同样的命令**，先读 stderr 说的是哪个门禁。

<!-- nextclaw-mod: 2026-11-27 环境自足性已实测修复，故删掉「可能要自己设环境变量」的暗示。
     根因：office-base 原先没有 package.json，两个依赖（@turbodocx/html-to-docx、jszip）
     只装在仓库根 node_modules，而执行 cwd 是用户工作目录、NODE_PATH 被引擎安全策略剥离，
     convert.mjs 必然 MODULE_NOT_FOUND；Python 探测又裸 import vendored 的 defusedxml，
     双重失败 → 模型只能改写 python-docx 直出。现已：①补 office-base/package.json 进
     构建期依赖安装与 LOBSTERAI_SKILL_NODE_PATH 发布链；②resolveDependency 增技能自身目录；
     ③Python 探测优先 LOBSTERAI_PYTHON_ROOT 并按门禁同口径前置 vendor/。
     实测（cwd=用户工作目录，不设 PYTHON/NODE_PATH/S3_MODULE_DIR）：
     {"ok":true,"bytes":7230,"paragraphs":13} 退出码 0；pgSz 11906×16838、
     pgMar 1440/1797、sectPr 在 body 末、footer1.xml 含 PAGE+NUMPAGES 域、占位符零残留。 -->

**这条命令开箱即用，不需要你准备任何环境。** 依赖已随技能打包，Python 由客户端注入
（`LOBSTERAI_PYTHON_ROOT`）。**不要设 `NODE_PATH` / `PYTHONPATH`**（引擎会剥离），
**不要 `npm install`**，**不要因为「怕跑不起来」而改用别的生成方式**。
真跑失败时按 stderr 的门禁名定位，或如实报告环境故障——**绕路不是备选方案**。

### 4.1 页面几何补丁（signature 页边距 ≠ 引擎默认值时必做）

`convert.mjs` 的页边距是**固定值**（上下 1440 / 左右 1797 twips，版心 146.61×246.20mm）。HTML 层没有任何通道能改页边距。

| signature | 页边距 | 是否需要补丁 |
|---|---|---|
| `general-doc` / `contract` | 25.4 / 25.4 / 31.7 / 31.7 mm | **与引擎默认一致，不需要** |
| `bid` | 25.4 / 25.4 / 28 / 25 mm | **需要** |
| `gongwen` | 37 / 35 / 28 / 26 mm | **需要**（否则版心是 146.6×246.2，不是 156×225） |

```bash
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/apply-signature.py" \
  out.docx out.docx --signature gongwen
```

该脚本只改 `sectPr` 的 `pgSz`/`pgMar`，然后自动重跑 normalize → validate → content_assert，最后输出实测版心（mm 与 twips）。**改了签名就必须看它输出的 `textBoxMm` 是否等于 signature 声明的版心**。

### 4.2 环境限制（与四份格式技能口径一致，**不要探测**）

三条路在本客户端是死的，**直接按死路处理，不要先试一遍**：

1. **没有 LibreOffice / `soffice`** —— 任何 `soffice --headless --convert-to` 都失败。**docx → PDF 做不到**，如实告诉用户。
2. **没有 `pandoc`** —— `pandoc -t markdown` 读 docx 不行。读 docx 用 `geometry.py` 或直接解包读 XML。
3. **绝不退出 Office COM** —— Windows 上 Word/Excel/PowerPoint 是**单实例 COM 服务器**，`Quit()` 关的是**用户正在用的那个窗口**，会丢用户的未保存文档（真实事故）。任何 `New-Object -ComObject Word.Application` 后再 `Quit()` 的写法绝对禁止。

Python 解释器：优先用客户端用户级运行时 `%APPDATA%/NextWork/runtimes/python-win/python.exe`（可写任意用户目录）；随包的 `resources/python-win` 只能写仓库内目录，输出到用户工作目录会 `PermissionError`。PATH 上的 `python` 可能没有 `lxml`。用 `PYTHON` 环境变量显式指定。

---

## 五、门禁（交付前必须全绿）

```bash
PY="$PYTHON"   # 或 "%APPDATA%/NextWork/runtimes/python-win/python.exe"

# 1) 子元素序归一化（convert.mjs 已内跑；手改过 docx 必须自己跑）
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx

# 2) XSD 校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx

# 3) 内容量断言（防空包假通过）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx
```

| 门禁 | 通过标志 | 失败时怎么办 |
|---|---|---|
| `normalize_ooxml.py` | stdout 一行 JSON 统计，退出码 0 | 说明输入结构异常，先确认不是半成品 |
| `validate.py` | 末行 `All validations PASSED!`，退出码 0 | 按报错的文件与元素名回 S2 改 HTML（多半是表格嵌套或非法属性） |
| `content_assert.py` | `{"passed": true, "actual": {…}}` | 段落 0 / 字符 0 = 内容没进去，回 S2 查 HTML 是否被整段吞掉 |

**通过判据是退出码，不是文字**。三个都 0 才算通过。

### 5.1 结构断言（推荐，尤其公文 / 合同）

```bash
"$PY" - <<'PY'
import os, sys; sys.path.insert(0, os.path.join(os.environ["SKILLS_ROOT"], "office-base"))
from geometry import Docx
with Docx("out.docx") as d:
    p = d.page.as_dict(); print(p)
    assert abs(p["text_w"]*10 - 156) < 0.5 and abs(p["text_h"]*10 - 225) < 0.5, "版心不符 GB/T 9704"
    print("版心 OK")
PY
```

> <!-- nextclaw-mod: 2026-11-26 上面的 heredoc 用 `<<'PY'`（引号版），bash 不会展开 `$SKILLS_ROOT`，所以 Python 里必须用 `os.environ["SKILLS_ROOT"]` 取；写成裸字符串 `"SKILLs/office-base"` 会因 cwd 不是仓库根而失败。 -->

---

## 六、按 signature 的交付前核对

每个 signature 的 JSON 里都有 `checklist`，逐条过。程序能判的（版心、页码域、段落数）用脚本判；只有人/模型能判的（条款编号连续、金额大小写一致、日期格式）**逐条读一遍**，不要跳。

三条最容易翻车的：

1. **合同金额**：「人民币肆拾万元整（¥400,000.00）」两处数字必须一致，程序不查。
2. **公文成文日期**：`2026 年 11 月 26 日`（不补零、不用 `2026-11-26`、不写中文数字）。
3. **标书封面字段**：项目名称、招标编号必须与招标文件**逐字**一致，抄错即废标。

---

## 七、目录与文件

```
office-routing/
├── SKILL.md                      本文件：判族 + 链路 + 版式决策
├── signatures/                   版式签名（领域判据 + 版式基线）
│   ├── general-doc.json          通用文档（基线，其余继承它）
│   ├── contract.json             合同（条款编号 / 签署栏 / 骑缝）
│   ├── bid.json                  标书（版式基线；判据槽位留给 P5）
│   └── gongwen.json              公文（GB/T 9704）
├── rules/
│   ├── gbt9704.md                GB/T 9704 公文格式规则 + 程序做不到的项
│   └── engine-constraints.md     html-to-docx 引擎约束（S2 必读）
├── tokens/
│   └── design-tokens.css         字号 / 行距 / 段距 / 表格基线（中文优先）
└── scripts/
    └── apply-signature.py        把 signature 页边距写进 sectPr（公文/标书必用）
```

## 八、与其它技能的边界

| 技能 | 关系 |
|---|---|
| `docx` | 底层能力提供方：新建用 docx-js、编辑用 unpack+zip。本技能生成族走 S3（html-to-docx）而非 docx-js——因为 S3 有三道门禁兜底；`docx` 的 docx-js 路线用于编辑族与 pptx 类结构化生成 |
| `office-base` | L0 底座，本技能**只调用不修改** |
| `pptx` / `xlsx` / `pdf` | 各自格式的独立链路，本技能不接管 |
| `bid-expert`（P5 起） | L3 领域层，往 `signatures/bid.json` 的判据槽位里填内容 |