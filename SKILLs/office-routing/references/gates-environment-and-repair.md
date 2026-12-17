### 4.2 环境限制（与四份格式技能口径一致，**不要探测**）

三条路在本客户端是死的，**直接按死路处理，不要先试一遍**：

1. **没有 LibreOffice / `soffice`** —— 任何 `soffice --headless --convert-to` 都失败。**docx → PDF 做不到**，如实告诉用户。
2. **没有 `pandoc`** —— `pandoc -t markdown` 读 docx 不行。普通内容阅读用 `word_read` 的 accepted view；仅需批量原始文本或原始包结构时，才用 `geometry.py` 或解包读 XML，并说明原始视图与 accepted view（隐藏结构删除、不替用户接受修订）的区别。
3. **绝不退出 Office COM** —— Windows 上 Word/Excel/PowerPoint 是**单实例 COM 服务器**，`Quit()` 关的是**用户正在用的那个窗口**，会丢用户的未保存文档（真实事故）。任何 `New-Object -ComObject Word.Application` 后再 `Quit()` 的写法绝对禁止。

Python 解释器：优先用客户端用户级运行时 `%APPDATA%/*/runtimes/python-win/python.exe`（可写任意用户目录）；随包的 `resources/python-win` 只能写仓库内目录，输出到用户工作目录会 `PermissionError`。PATH 上的 `python` 可能没有 `lxml`。用 `PYTHON` 环境变量显式指定。

---


---

## 五、门禁（交付前必须全绿）

### 5.0 固定流水线顺序（不要调换）

```
convert.mjs  →  apply-signature.py  →  assert_layout.py
   ↓                  ↓                     ↓
HTML→docx       六类版式补丁         版式断言（含六类补丁的验收）
（内跑 1-3 门禁）  （改完自动重跑 1-3）    全 PASS 才算交付
```

**顺序不可换**：
- `apply-signature.py` 必须在 `convert.mjs` **之后**——它写的 `w:rFonts`/`w:ind`/`w:spacing`
  会被引擎重写；而且 postprocess.mjs 的 `fixEastAsiaFont` 对「已有显式 `w:eastAsia`」
  尊重原值，正好不覆盖这里写入的标题字体。
- `assert_layout.py` 必须在最后——它验的是**补丁后的成品**。放在前面只会报一堆
  「首行缩进没落地 / 段距不符」，那不是 bug，是顺序错了。

### 5.1 五道门禁

```bash
PY="$PYTHON"   # 或 "%APPDATA%/*/runtimes/python-win/python.exe"

# 1) 子元素序归一化（convert.mjs 与 apply-signature.py 都已内跑；手改过 docx 必须自己跑）
"$PY" "$SKILLS_ROOT/office-base/normalize_ooxml.py" in.docx out.docx

# 2) XSD 校验
"$PY" "$SKILLS_ROOT/office-base/validate.py" out.docx

# 3) 内容量断言（防空包假通过）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx

# 4) 标题断言（防「文件名是合同、内容是公文」的串写）
"$PY" "$SKILLS_ROOT/office-base/content_assert.py" out.docx --expect-title "<标题关键片段>"

# 5) 版式断言（按签名逐维度核对成品；内含底线守卫 assert_bottom_line，
#    不受 --override 影响，正文≥9pt / 边距≥5mm / 页码域 / 可打开，见 §3.1b）
"$PY" "$SKILLS_ROOT/office-base/assert_layout.py" out.docx --signature <id>
```

`assert_layout.py` 的 CLI：

```
assert_layout.py <file.docx> --signature <id> [--override '<json>'] [--json] [--tolerance N]
```

- `<id>`：`general-doc` / `contract` / `bid` / `gongwen`
- `--override`：签名补丁（JSON 字符串），与 `apply-signature.py` 同语义。**两边必须传同一个
  补丁**，否则断言按 A 版式验、产出按 B 版式做，必然 FAIL。
  <!-- nextclaw-mod: 2026-12-01 override 只切换风格断言基准；底线检查（dimension:bottomLine）不受它影响，用户要求也不能跌破 9pt / 5mm，见 §3.1b。 -->
  **override 只切换风格基准，不豁免底线**：`bottomLine` 维度的检查（正文 ≥9pt、
  边距 ≥5mm、页码域、文件可打开）不接收 override，任一 FAIL 整体 `passed:false`。
- `--json`：机器可读输出（CI / 脚本用）
- `--tolerance N`：几何容差（mm），默认取签名 `margins.toleranceMm`
- **退出码**：`0` 全过 / `1` 有 FAIL / `2` 用法错误或包结构损坏

它逐维度核对：字体（docDefaults + 各级标题）、字号、行距、**段距**、首行缩进、页面几何，
外加**底线守卫**（`bottomLine`：正文 ≥9pt / 四边边距 ≥5mm / 页码域有效 / 文件可打开，
不受 override 影响，见 §3.1b）。
输出末尾一行是 `总计 N：PASS x / FAIL y / WARN z / SKIP w`。
**SKIP 不是失败**——它表示该维度在此文档里无从判定（例如样本没用 h3 标题、签名未规定
gongwen 的 heading 段距），`FAIL 0` 即可交付。

| 门禁 | 通过标志 | 失败时怎么办 |
|---|---|---|
| `normalize_ooxml.py` | stdout 一行 JSON 统计，退出码 0 | 说明输入结构异常，先确认不是半成品 |
| `validate.py` | 末行 `All validations PASSED!`，退出码 0 | 按报错的文件与元素名回 S2 改 HTML（多半是表格嵌套或非法属性） |
| `content_assert.py` | `{"passed": true, "actual": {…}}` | 段落 0 / 字符 0 = 内容没进去，回 S2 查 HTML 是否被整段吞掉 |
| `content_assert.py --expect-title` | `{"passed": true, …}` | 内容与目标文件不符（串写），回 S1/S2 查中间产物命名冲突 |
| `assert_layout.py` | `FAIL 0`，退出码 0 | 按维度定位：`font`/`size`/`lineSpacing` 回 S2 或 convert 参数；`spacing`/`indent`/`page` 看 `apply-signature.py` 是否跑过、签名是否配对；`bottomLine` 是底线跌破（9pt/5mm/页码域），按 §3.1b 告知风险并给替代方案，不得用 override 豁免 |

**通过判据是退出码，不是文字**。五个都 0 才算通过。

> 门禁迭代期间可以用 `--no-indent` / `--no-spacing` / `--no-page-break` 做对照，
> 但**交付件必须是全开跑出来的**。

### 5.1b 文件级数值/文本修复必须全件扫描 + 修后全件复验（禁止只修可见页面）

<!-- nextclaw-mod: 2026-12-01 P-1 教训。评测 A4 实证：数值修复脚本只扫
     slide/chart，漏了 notesSlides——图表里 14.3 修对了，演讲者备注里
     14.2 原样残留，修复不彻底且复验没抓到。修复的扫描面必须是整包。 -->

**文件级修复或脚本后处理**中的数值/文本错误（改错数、统一口径、替换名称等），必须：

1. **扫描包内全部 XML part，不只扫可见页面**：
   - docx：`word/document.xml` 之外，还含 `footnotes.xml` / `endnotes.xml` /
     `comments.xml` / 页眉页脚 / 文本框（`w:txbxContent`）；
   - pptx：全部 `slides/slide*.xml` 之外，还含 `notesSlides/notesSlide*.xml` /
     图表缓存（`charts/chart*.xml` 的 `c:numCache`/`c:strCache`）/ 母版与版式；
   - xlsx：`xl/sharedStrings.xml` + **所有** `xl/worksheets/sheet*.xml` +
     图表缓存 + 批注（`comments*.xml`），不能只改当前活动 sheet。
2. **修复后对全件重跑对应断言**：`validate.py` + `content_assert.py`
   （xlsx 编辑场景加 `--baseline`）+ `assert_layout.py`（docx）对**修复后的整包**
   重跑，并对被修数值在**全部 part** 里复查旧值零残留（grep 旧值命中数 = 0，
   或逐处确认均为合法保留）。
3. **禁止只修可见页面就声称「已修复」**：可见页面正确 ≠ 整包正确；
   备注、脚注、批注、图表缓存里的旧值同样会被用户看到或参与重算。

正常内置 live 修改按各格式技能的真实能力、逐条工具结果和读回核对汇报，不自动套用本节整包脚本门禁，也不得仅改了可见对象就声称整包旧值已清除。只有用户要求全包一致、其他 part 也需要同步修复，或按格式规则选择文件级路线时，才执行上述全件扫描、修复与复验并如实说明覆盖范围。

> **反例（A4 评测，2026-12-01，禁止重演）**：修复脚本只扫 slide/chart，
> 图表修成 14.3、备注里 14.2 漏改，交付声称已修复。正确做法：全 part 扫描 →
> 逐处修复 → 全件重跑断言 + 旧值零残留复查。

### 5.2 手工复核版心（`assert_layout.py` 已覆盖，此处保留作交叉验证）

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
