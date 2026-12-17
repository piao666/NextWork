<!-- nextclaw reference split: editing-and-templates.md。触发条件见下；不读不影响默认路径。 -->
# editing-and-templates.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/editing-and-templates.md`（即本文件所在目录下的 `references/editing-and-templates.md`）。执行 live ppt_edit、planned 文件级改 XML、基于模板填充/清理/复制页之前必读全篇。入口仅保留 live/planned 边界与门槛；本文件保留 13 操作细节、保存撤销/异常、XML 安全改法、add_slide/clean/thumbnail 替代、python-pptx 限制与历史注释。

---

## Editing existing decks and templates

### 首选：live 原位编辑（`ppt_read` → `ppt_edit`）

已有 `.pptx` 且本客户端内置工具可用时，**先用 `ppt_read` 读，再用 `ppt_edit` 就地编辑**，不要跳过内置直接解包 XML。`ppt_read` 打开本地 `.pptx` 并返回演示稿修订号（revision）、页尺寸（pt）、每页的页号、版式、备注与形状信息（id、name、kind、占位符角色、位置尺寸、文字、表格单元格）以及用户当前选区。`ppt_edit` 的 `expectedRevision` 取自 `ppt_read` 返回的修订号；若用户在读取后改过演示稿，该调用会被拒绝，必须重新 `ppt_read` 后再改。

`ppt_edit` 实际只支持以下**十三种**编辑操作（操作名逐字取自工具枚举；不承诺枚举之外的结构操作）：

- **文本**：`set_text`（替换形状文字并保留格式，换行起新段、前导 Tab 定项目符号层级）、`replace_text`（替换精确短语并保留周围格式；省略 `slide`／`shape` 时搜索全部页）、`format_text`（按短语、段落或整个形状设置粗体／斜体／下划线／删除线／颜色／字号／字体）、`format_paragraph`（段落对齐与项目符号层级）。
- **表格与形状**：`set_table_cell`（行列从 1 起）、`set_bounds`（改位置／宽高，单位 pt）、`delete_shape`、`add_text_box`。
- **页与备注**：`add_slide`、`duplicate_slide`、`delete_slide`、`move_slide`、`set_notes`（替换演讲者备注）。

使用口径：页号从 1 起按**当前顺序**编号，形状用 `ppt_read` 返回的 id，长度单位是 pt；`edits` 数组按顺序执行，后续编辑引用的页号是前面编辑生效后的状态。图片、图表数据、批注、母版／主题 XML 等枚举外的改动不属于 `ppt_edit` 能力。

**保存、撤销与保留口径（按工具声明）**：改动在编辑器中即时可见并**自动保存**；一个 `ppt_edit` 调用（含其整个 `edits` 数组）按顺序应用并算作**每批调用一次 undo／一步可撤销**；若批次中任一编辑无效，则**整批不应用**。工具声明会保留主题、版式、动画及未触碰内容；包括母版关系在内，均只按工具实际结果声明，不能升级为对任意文件、所有特性或“无条件完整保留”的保证。正常 live 原位自动保存是首选通道，不是兜底。

**超时、保存异常与拒绝先核对**：工具关于“无效批次整批不应用”的声明不等同于超时或保存异常时的回滚保证。遇到超时、保存报错、结果不明或打开／编辑被拒绝，先重新 `ppt_read` 或核对实际文件与工具结果，确认哪些改动已生效、是否已保存，再决定下一步；不要假设整批回滚或原件原封不动，也不要拿“一步 undo”当多轮备份。只读、权限、安全保护等拒绝按实际报告阻断原因，不绕过、不自动清除保护，也不伪装成降级。确有非保护性限制（工具不可用、超过能力闸、允许重试后仍打开失败等）且仍能用文件级完成同一目标时，才按允许的降级路径处理，并如实报告原因、实际输出路径与验证结果；不把正常的 planned 文件级产出标成兜底。

### Planned 文件级：仅限明确的结构需求或新建模板产物

以下“解包 → 改 XML → 重打包”流程是 **planned 文件级**路径，不是已有演示稿的默认编辑方式。只有以下情形才使用：

- 用户明确要求改**母版／主题 XML**，或需要**批量重构**（批量增删／重排页、批量改版式等）这类内置 `ppt_edit` 不支持、或用户主动选择的结构改动；
- 生成全新文件，或基于模板构建新演示稿（见下文模板流程）；
- 内置工具确实未提供／不可用、超过能力闸等非保护性限制，且按规则允许降级（属真实降级路径，先按上文「保存、撤销与保留口径（按工具声明）」及「超时、保存异常与拒绝先核对」核对现场；保护性拒绝不绕行）。

不要因为 `thumbnail.py` 不可用、内置编辑器当前没打开或没有先尝试，就跳过 `ppt_read` → `ppt_edit` 直接读 XML。高风险视觉改动（改母版／主题、大面积移动布局、替换图片或图标、采用自定义设计等）按 [Visual QA](qa-manual.md#visual-qa) 的触发条件进行原生复核。本节的模板填充与 XML 结构改动均属 planned 文件级输出；多轮改同一交付物时，每个交付写盘轮前仍按 office-base《轮次快照与历史保全（xlsx / docx / pptx）》留存并逐轮回报实际路径（见 [Delivery bottom lines](../SKILL.md#delivery-bottom-lines-no-generation-path-may-go-below-these) 的引用）。

Upstream template-analysis workflow (this client cannot run `thumbnail.py` — see warning below): `python scripts/thumbnail.py template.pptx template-thumbs` writes a labeled grid of every slide and prints the file(s) it created — `template-thumbs.jpg`, split into `template-thumbs-N.jpg` past 12 slides. **Always pass that second argument, named after the deck.** It defaults to `thumbnails`, so two decks thumbnailed in one directory silently overwrite each other's grids — the first deck's are simply gone (template analysis only — when native visual QA is triggered, use the full-resolution renders from `$SKILLS_ROOT/pptx/scripts/render_preview.ps1`; it only accepts `.pptx`, so copy a `.potx` to a `.pptx` name first). Use the upstream workflow with `slide_text.py` (only when the preflight-selected interpreter provides `python-pptx`, see warning below) to map each content section onto a template slide, and vary the layouts — don't put every section on the same title-and-bullets slide.

> ⚠️ **本客户端不可用（nextclaw，2026-12-04 实测更正归因）**：`thumbnail.py` 的失败点**不是 Pillow**
> —— `PIL` 与 `fitz` 在随包运行时都可用（实测 `PIL OK` / `fitz OK`）。真正卡住的是它走
> `office.soffice.run_soffice`，而 `soffice.py` 在 Windows 上直接崩：
> `module 'socket' has no attribute 'AF_UNIX'`（该 wrapper 是为 Linux 写的，用了 Unix socket）。
> 即便先用[引导写法 B 段](environment-and-compat.md#引导写法windows-embeddable-python)把 `sys.path` 补齐，`--help` 能过，一实跑就落到这条崩点。
> **本机无 `soffice`（也装不上），所以 `thumbnail.py` / `soffice.py` / `thumbnail` 那条链整条不可用**；
> `slide_text.py` 另需 `python-pptx`，是否可跑以预检 `recommended_python_for` / `python_modules` 为准（随包/用户级运行时只是候选，不硬编码包清单）；不可用或没选到带该包的解释器时，直接走
> [替代路径](environment-and-compat.md#替代路径)的纯 XML/JSZip 文本提取（无需 `python-pptx`）。挑模板布局请改用：解包后读
> `ppt/slideLayouts/slideLayoutN.xml` 里的 `<p:cSld name="...">` 与占位符 `<p:ph type="..."/>`，
> 再用上述纯 XML 文本提取核对内容。
>
> <!-- nextclaw-mod: 2026-12-04 上一版此段写「依赖 Pillow + soffice + pdftoppm，三者全缺（实测
>      ModuleNotFoundError: PIL）」—— 该实测结论已过期且归因错误：PIL 实际可用，裸跑之所以报
>      No module named 'PIL' 是更早的环境快照；现在裸跑报的是 defusedxml、引导后报 AF_UNIX。
>      教训同「环境快照会过期」：把「某次实测的报错首行」当成「根因」写进文档，会同时错两处。 -->

以下命令已按本机口径改写：先看 [environment-and-compat.md 的「环境：先跑预检，不要照抄快照」节](environment-and-compat.md#环境先跑预检不要照抄快照)跑 `preflight.py --json`，把 `PY` 设为 `recommended_python_for` 给出的实际解释器路径；`SKILLS_ROOT` 由客户端注入。所有 Python 脚本都在 `$SKILLS_ROOT` 下解析，Windows embeddable 的 `sys.path`/参数按 [引导写法（Windows embeddable Python）](environment-and-compat.md#引导写法windows-embeddable-python)调用，不依赖 cwd。

```bash
# 1) 解包（仅用标准库；也可把 python3 换成 "$PY"，标准库不受 _pth 三方包影响）
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
# 2) 复制页（planned）。引导写法 B 段（pptx/scripts + office-base/vendor 入 sys.path），不要裸跑：
"$PY" -c "
import sys, os, runpy
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'pptx', 'scripts'), os.path.join(R, 'office-base', 'vendor')]
sys.argv = ['add_slide.py', 'unpacked/', 'slide2.xml', '--after', 'slide2.xml']
runpy.run_path(os.path.join(R, 'pptx', 'scripts', 'add_slide.py'), run_name='__main__')
"
# reorder / delete slides = edit <p:sldIdLst> in ppt/presentation.xml
# 3) 清理孤立部件（引导写法同上；参数按上游，必须在 <p:sldIdLst> 定稿后）：
"$PY" -c "
import sys, os, runpy
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'pptx', 'scripts'), os.path.join(R, 'office-base', 'vendor')]
sys.argv = ['clean.py', 'unpacked/']
runpy.run_path(os.path.join(R, 'pptx', 'scripts', 'clean.py'), run_name='__main__')
"
# 4) 仅 planned 才编辑 ppt/slides/slideN.xml 的内容；先完成结构改动再改内容
# 5) 重打包：纯 Python 标准库 zipfile，从 unpacked 内部收录相对路径；不用 zip -XrDy，覆盖旧 out.pptx
"$PY" -c "
import os, zipfile
with zipfile.ZipFile('out.pptx', 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk('unpacked'):
        for f in files:
            full = os.path.join(root, f)
            z.write(full, os.path.relpath(full, 'unpacked'))
"
# 6) 校验：引导写法 A 段（office-base/vendor + office-base 入 sys.path；不要照搬上游 scripts/office/validate.py）
"$PY" -c "
import sys, os
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'office-base', 'vendor'), os.path.join(R, 'office-base')]
sys.argv = ['validate.py', 'out.pptx', '--original', 'deck.pptx']
p = os.path.join(R, 'office-base', 'validate.py')
exec(compile(open(p, encoding='utf-8').read(), p, 'exec'), {'__name__': '__main__', '__file__': p})
"
```

> **上面的序列已按本机口径改写。** 上游旧写法在本客户端有 3 处不能照抄，对应关系如下（2026-12-04 实测；2026-12-17 与环境预检/引导口径对齐）：
>
> | 上游旧写法 | 本机状态 | 上文改用 |
> |---|---|---|
> | `(cd unpacked && ... zip -XrDy ...)` | **无 `zip` 命令** | Python `zipfile` 标准库重打包（或 `jszip`）；不要照搬 `zip -XrDy` |
> | `python scripts/office/validate.py ...` | **上游副本裸跑会因导入失败**（缺 `defusedxml`/vendor，且 embeddable 不看 cwd） | 预检选定解释器 + `$SKILLS_ROOT/office-base/validate.py`，按 [引导写法 A 段](environment-and-compat.md#引导写法windows-embeddable-python) 调用（上文第 6 步已展开） |
> | `scripts/office/soffice.py`（下条） | **无 soffice**（Windows wrapper 整链也不可用） | 让用户在 PowerPoint/WPS 里另存 `.pptx`，见下条说明 |
>
> `add_slide.py` / `clean.py` 本身可用，但解释器须按预检选定（需要 `lxml`），并按 [引导写法 B 段](environment-and-compat.md#引导写法windows-embeddable-python) 调用
> （`$SKILLS_ROOT/pptx/scripts` + `$SKILLS_ROOT/office-base/vendor` 都要进 `sys.path`；上文第 2、3 步已展开），裸跑会因 `sys.path`/`defusedxml` 导入失败。`apply_theme.js` 是 Node 脚本，不需要 Python 引导。

- **Do all structural work — add, delete, reorder — before editing any slide's content.** `add_slide.py` copies a slide file verbatim, so duplicating after you edit clones the edited content; and `clean.py` deletes any slide missing from `<p:sldIdLst>`, including one you just wrote.
- **Never copy a slide file by hand** — `add_slide.py` does every registration a new slide needs and reports what it made (`Created ppt/slides/slide17.xml from slide2.xml`). It also works directly on a file: `add_slide.py deck.pptx slide2.xml -o out.pptx` — **pass `-o`, or it rewrites the input deck in place.** A duplicated slide still *references* its source's chart/SmartArt/embedded-object parts rather than cloning them, so editing one slide's chart changes the other's.
- **If you use `python-pptx`**, three things it won't do: duplicate a slide (its only entry point is `add_slide(layout)`), preserve formatting through `text_frame.text = "..."` (that collapses the paragraph to a single unstyled run — assign `run.text` instead), or read the SVG/EMF most template art uses (`add_picture` raises `UnidentifiedImageError`). <!-- nextclaw-mod: 本机 python-pptx 是否可用以预检 recommended_python_for/python_modules 为准（PATH/用户级/随包只是候选）；此段仅在所选环境使用 python-pptx 时适用 -->
- Legacy `.ppt` must be converted first. **本机不可自动转换**：上游命令 `python scripts/office/soffice.py --headless --convert-to pptx file.ppt` 依赖 `soffice`，本客户端无 soffice（Windows wrapper 整链也不可用）；让用户用系统里的 PowerPoint/WPS 把 `.ppt` 另存为 `.pptx` 后再继续，不要为此创建 Office COM 对象（见 [硬规则：绝不退出 Office COM](environment-and-compat.md#硬规则绝不退出-office-com)）。`.potx` templates unpack and pack identically — keep the `.potx` extension on the output. <!-- nextclaw-mod: 本客户端无 soffice（Windows wrapper 亦不可用），不能自动转换。让用户用系统里的 PowerPoint/WPS 把 .ppt 另存为 .pptx 后再继续；不要为此创建 Office COM 对象（见 environment-and-compat.md 的「硬规则：绝不退出 Office COM」节）。 -->
- To reuse a template icon or image, duplicate a slide or layout that already contains it.

When filling in a template:

- If you script an XML transform, parse with `defusedxml.minidom` — round-tripping OOXML through `xml.etree.ElementTree` rewrites namespace prefixes and corrupts the deck. <!-- nextclaw-mod: 本机解释器缺 defusedxml 时用 $SKILLS_ROOT/office-base/vendor 的随包副本；自定义脚本裸导入前须把该 vendor 目录加入 sys.path，见 environment-and-compat.md「引导写法（Windows embeddable Python）」节 -->
- **Template slots ≠ source items.** If the template shows 4 team members and you have 3, delete the 4th member's entire group (image + text boxes), not just its text — then check for orphaned visuals in QA.
- One `<a:p>` per list item — never concatenate items into a single paragraph. Copy the sibling `<a:pPr>` to preserve spacing, and put `b="1"` on the `<a:rPr>` of titles, section headers, and inline labels (`Status:`, `Owner:`).
- Let bullets inherit from the layout; only add `<a:buChar>`, `<a:buAutoNum>` (numbered), or `<a:buNone>` to override — never a literal `•` in the text.
- Text with leading or trailing spaces needs `xml:space="preserve"` on its `<a:t>`.
