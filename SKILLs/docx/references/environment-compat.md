# 本客户端环境约束、COM 纪律、文件级替代与上游脚本兼容

> **何时必读（仅按需）**：仅当启动预检结果需要解读、需要复核 Office COM 安全操作与实测案例、确需文件级 `jszip` 读写/重打包/纯标准库 XML 良构校验，或核对上游脚本（如 `track_replace.py` / `comment.py` / `merge_runs.py` 可直连、`accept_changes.py` 不可用）时读。每次任务开始时不必先读，环境判定先跑入口规定的 `preflight.py --json`，不要按本文件历史实测清单反复探测或现场安装。
> **路径**：`$SKILLS_ROOT/docx/references/environment-compat.md`。文中命令与脚本路径按 `$SKILLS_ROOT/...` 使用。
> **规则边界**：本文件保留入口移出的环境实现细节、命令/JS 示例、历史实测与上游兼容说明，不替代入口的 live 首选、交付底线、五硬闸或文件级 planned 门禁。

## Comments

批注属 planned 文件级能力（`word_edit` 不提供批注操作），本文件不重复展开。完整唯一说明——六类交叉链接文件、目录/直连模式命令（均须显式 `--author`）、父子批注与锚点三标记限制——见 `$SKILLS_ROOT/docx/references/planned-file-level.md`「批注（Comments）」；勿为普通文字/格式编辑使用该流程。

## Dependencies

`docx` (npm, preinstalled — install only if `require('docx')` fails) · ~~`pandoc`~~ · ~~LibreOffice (`soffice`)~~ · ~~`pdftoppm` (Poppler)~~

> **上游依赖表原样保留，但后三项本客户端全都没有、也装不上**（见下方「本客户端环境约束」）。
> 实际怎么走替代路径以那节为准。

## 本客户端环境约束（nextclaw 注入）

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。** 上游正文假定有 `pandoc`、LibreOffice、Poppler 与一批 pip 包；本客户端都没有，且在客户机上装不上（常离线，`pip install` / `apt-get` / `npm install -g` 均不可用）。下面写清哪些路是死的、改走哪条。

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject Word.Application` / `PowerPoint.Application` / `Excel.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 Word 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文档和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

正确做法：

- 文件级改文件内容（planned 或经允许的降级）用 `docx` (npm) 或 `jszip`/本技能自带脚本，不需要 Office 运行；已有 Word 文档的普通编辑用内置 `word_edit` live，也不启动 Office COM。
- **Edge headless 仅作 HTML 等价预览的文字核对兜底，不是 DOCX 本体渲染，也不用于导出 DOCX 的 PDF。** 需要做 DOCX 产物本体渲染/交付前渲染门禁时，必须走 Word/WPS COM→PDF→逐页图片（触发与范围以入口为准；命令与边界见 `$SKILLS_ROOT/docx/references/verify-render.md`「产物本体渲染门禁（必做，与上面的结构校验并列）」）。仅当把段落/表格还原成 HTML 做非本体预览时，才可用 Edge headless（`msedge` 不在 PATH，必须给绝对路径）输出该还原 HTML 的预览：`"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --print-to-pdf="out.pdf" "file:///C:/abs/page.html"`。这里的 PDF 只是还原 HTML 的预览，只能作文字核对兜底，须按入口标注「非本体渲染，仅供文字核对，排版需 Word/WPS 确认」，不得冒充 DOCX 本体 PDF、逐页目检或观感验收。
- 真需要 COM 时：只对你打开的那个文档调 `Document.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application')` 探测，已存在实例时只操作自己的文档。
- **多子代理/多任务并发期间例外**：共享实例会被并行会话同时操作，一方崩溃殃及另一方（E2 真实事故）。并发时改用 `New-Object -ComObject` 新建私有实例，仍只 `Close()` 自己的文档、不写 `Quit()`。见 office-base「并发与 COM 实例纪律」。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 本机实测可用 / 不可用（2026-11-26）

可用（`node` 可直接 `require`）：

- **`docx`** (npm) — 建新文档。
- **`jszip`** — 文件级读写既有 `.docx` 的 `word/document.xml`（planned 文件级、经允许的降级或分析）；普通编辑首选 `word_read` → `word_edit`。

不可用，且**装不上** —— 不要浪费时间探测：

- **`pandoc`** — 没有文本/markdown 提取路径。
- **LibreOffice / `soffice`** — 没有 DOCX→PDF 转换。
- **Poppler / `pdftoppm`** — 没有 PDF→图片渲染。
- **`zip` 命令** — 上游的 `zip -XrDy` 打包步骤不可用。

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「Python 脚本全不可用（lxml/defusedxml 未装）」不成立。两份客户端 embeddable Python 均有 lxml；defusedxml 由 $SKILLS_ROOT/office-base/vendor/ 随包提供。 -->
<!-- nextclaw-mod: 2026-11-26 路径更正。执行引擎的 cwd 是用户工作目录，不是仓库根，本文里所有技能目录路径一律相对 `$SKILLS_ROOT`（客户端注入的技能根目录，Windows 下已是正斜杠），不要再写成裸相对路径 `SKILLs/...`。 -->
**Python 脚本可用，但它们是文件级 planned / 经允许降级的工具，不替代已有文档的 live 首选；使用时有两条运行时注意**（2026-11-26 逐项实测）：

- `$SKILLS_ROOT/office-base/validate.py` / `content_assert.py` / `normalize_ooxml.py` **可直连**（入口已自带 sys.path 引导，两份运行时均实测 PASSED）。校验一律走 office-base，不用上游 `scripts/office/validate.py`。
- **`track_replace.py` / `comment.py` / `merge_runs.py` 现已可直连**，不需要 runpy 引导。
  <!-- nextclaw-mod: 2026-11-27：三者已内置 _bootstrap_office_base()，自己定位 office-base
       并前置其目录与 vendor/。此前 comment/merge_runs 的 `from office.helpers import ...`
       是断链（ModuleNotFoundError: No module named 'office'），整条编辑留痕链失效。 -->
  ```bash
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/track_replace.py" in.docx out.docx --old A --new B --author 张三 --all
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/merge_runs.py" in.docx -o merged.docx
  "$PYTHON" "$SKILLS_ROOT/docx/scripts/comment.py" in.docx "批注内容" --author 张三 -o out.docx
  ```
  仍建议设 `SKILLS_ROOT`（脚本优先按它定位 office-base；未设时按相对路径回退）。
- **`accept_changes.py` 不可用**：依赖 `office.soffice`（LibreOffice），本机没有。
  要「接受全部修订」的干净版，请用户在 Word/WPS 里点「接受所有修订」，不要探测 soffice。
- 两份运行时能力不同，**且会随环境变化** —— 不要照抄任何清单。
  跑 `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`，
  读 `python_modules[<解释器>][<模块>].available` 与 `recommended_python_for`。
  <!-- nextclaw-mod: 2026-12-04 原句写「用户级有 lxml/python-docx/openpyxl/pandas」，
       实测 2026-12-04 该份用户级运行时：openpyxl 与 pandas **都没有**，但有 PIL。
       这类绝对化清单必然会过期，改指 preflight。 -->

### 文件级替代路径（planned 文件级或经允许的降级）

**读文本** —— 用 `jszip` 解析 `word/document.xml`：

```js
const fs = require('fs');
const JSZip = require('jszip');

(async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync('path-to-file.docx'));
  const xml = await zip.file('word/document.xml').async('string');
  console.log(xml.replace(/<[^>]+>/g, '').trim());
})();
```

**解包 / 重打包** —— 用 `jszip` 逐 entry 写出：`fs.writeFileSync(path.join(outDir, name), await entry.async('nodebuffer'))`；重打包反向合并成一个新 zip 落盘。

**编辑既有文档（仅文件级 planned 或经允许的降级）** —— 读 `word/document.xml` → 改目标结构 → 用 `jszip` 另存新文件；普通已有文档编辑首选 `$SKILLS_ROOT/docx/SKILL.md`「Editing existing documents」的 `word_read` → `word_edit` live，不解包。只改已存在的元素，绝不出现 `<0/>` 这类无命名空间裸标签。

**校验（必做，不依赖任何缺失工具）** —— 纯标准库：

```bash
python -c "import sys,zipfile,xml.dom.minidom as m;z=zipfile.ZipFile(sys.argv[1]);[m.parse(z.open(n)) for n in z.namelist() if n.endswith('.xml')];print('OK')" output.docx
```

打印 `OK` 才说明每个 XML part 都良构。失败就是交付物不合格，改生成器重出，不得报告成品。

**转图片** —— 不要走 `soffice` + `pdftoppm`（都没有），改走 Word / WPS COM 导出 PDF 再转图，
完整命令、步骤与安全降级边界见 `$SKILLS_ROOT/docx/references/verify-render.md`「产物本体渲染门禁（必做，与上面的结构校验并列）」；COM 安全硬规则见入口与本文件「硬规则：绝不退出 Office COM」。
这一步是**交付前必做**，不是可选项。

### 上游脚本的可用性说明

<!-- nextclaw-mod: 2026-11-26 核验方实测更正：原文「在本机跑不起来」不成立，见上文「Python 脚本可用」节。 -->
<!-- nextclaw-mod: 2026-11-27 更正：accept_changes.py 实际不可用（依赖 office.soffice）；
     comment/merge_runs 已内置 office-base 引导，不再需要 runpy。新增 track_replace.py。 -->
`scripts/track_replace.py`（新增，留痕替换）、`scripts/comment.py`、`scripts/merge_runs.py`
**本机可直连**（已内置 office-base 引导，无需 runpy）。
它们是文件级 planned 工具（或经允许的降级）；普通已有文档编辑走 `word_read` → `word_edit` live。
**`scripts/accept_changes.py` 不可用** —— 依赖 `office.soffice`（LibreOffice）。
校验走 `$SKILLS_ROOT/office-base/validate.py`（可直连，`--original` + `--author` 查留痕）。
上游 `scripts/office/validate.py` 保留但不再推荐——office-base 版已含 vendored defusedxml 与 embeddable 引导。
