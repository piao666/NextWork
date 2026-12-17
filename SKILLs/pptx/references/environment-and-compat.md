<!-- nextclaw reference split: environment-and-compat.md。触发条件见下；不读不影响默认路径。 -->
# environment-and-compat.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/environment-and-compat.md`（即本文件所在目录下的 `references/environment-and-compat.md`）。当 preflight 返回 available:false、缺模块/缺命令、遇 XML/JSZip/Windows embeddable Python 导入错误、需要确认本客户端固有限制/上游兼容或变更史时必读全篇。入口保留 COM 红线、allowed fallback 与降级判据；本文件保留依赖快照、引导写法、历史事故与全部脚本替代实现。

---

<!-- Modified from anthropics/skills (Apache-2.0), 2026-11-26: §4b notice of changes — (1) rewrote the pptxgenjs "preinstalled" claim for the nextclaw client; (2) marked the soffice / pdftoppm / thumbnail.py / slide_text.py paths unavailable and replaced the Visual QA chain with a degraded content+structure QA flow; (3) corrected the Dependencies section against measured runtime state; (4) annotated that the bundled Windows embeddable Python needs a sys.path bootstrap for scripts with bare imports; (5) appended the "本客户端环境约束（nextclaw 注入）" section, which is nextclaw-authored and not part of upstream. -->
<!-- nextclaw-mod: 2026-12-01 §4b 追加更正（保留上方 2026-11-26 历史声明不删）：上述 (1) 中早期对 pptxgenjs 的改写曾写成「本机未装」，该结论已过期并于 2026-11-30 校正——pptxgenjs 4.0.1 已装在 SKILLs/pptx/node_modules，实测可用，写脚本直接 require，不要现场 npm install；上述 (2) 的「降级 QA」现口径为：渲染复核不可用时仍必须完成结构级 QA（qa_deck.py）并照常交付 PPT、在交付说明中如实注明未做原生视觉复核，不得因无法渲染而放弃生成任务。全文统一原则见「本客户端环境约束」节首的 2026-12-01 注释。 -->

## Dependencies

<!-- nextclaw-mod: 2026-11-30 校正。pptxgenjs 此前被写成「未装、require 会 MODULE_NOT_FOUND」，该结论已过期：实测 SKILLs/pptx/node_modules 下装了 4.0.1，可正常生成 deck。 -->
<!-- nextclaw-mod: 2026-12-02 F-13 机制升级：可用性结论不再由本文写死，改以
     office-base/scripts/preflight.py --json 的实测输出为准（本文只写「如何判定」+
     带日期的实测快照）。保留 2026-11-30 / 2026-12-01 对 pptxgenjs 的校正结论不回退：
     它已装可用，预检只是把「文档断言」换成「每次现测」，防止环境再变时文档误导。 -->

**如何判定（机制，优先于下方快照）**：跑 `python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json`，读 `node.modules`（pptxgenjs/jszip/sharp/react 的 `require` 实测）、`python_modules`（按解释器分列 lxml/openpyxl/PIL/pptx/defusedxml/xlsxwriter/docx）、`system`（soffice/msedge/headless_browser/pdftoppm/COM 注册表）。**每项以 `available` 字段为准**；`false` 时走替代路径，不现场安装。Node 模块解析以 `SKILLs/pptx/node_modules` 优先；跨目录执行时**用脚本内绝对路径 require**（`NODE_PATH` 可能被宿主剥离，也可能由 shim 注入，不可依赖；见下方 2026-12-17 校正）。

**最近实测快照（2026-12-02，preflight.py 输出，仅供速读，具体包与解释器以当次预检为准）**：`pptxgenjs` **可用**（`SKILLs/pptx/node_modules/pptxgenjs` 4.0.1，`require` 返回 function）· `sharp` 0.35.5 / `react` 18.3.1 / `jszip` 3.10.2 **可用** · `lxml` 预检可用的运行时**可用**（`scripts/qa_deck.py` 与 `office-base/geometry.py` 只用它）· `python-pptx` / `Pillow` 仅部分候选运行时有（随包 `resources/python-win` 有；用户级只是候选，包清单以 `python_modules` / `recommended_python_for` 为准；`slide_text.py` 是否可跑按预检选带 `python-pptx` 的解释器）· **缩略图 `thumbnail.py` 整链不可用**：本机无 `soffice`，且其 Windows wrapper 的 `socket.AF_UNIX` 路径不可用，与是否装了 `Pillow` 无关，不恢复该路径 · `defusedxml` 各运行时均未装（用 `office-base/vendor/` 副本代替，预检 `_vendor_defusedxml` 项恒可用）· LibreOffice（`soffice`）/ `pdftoppm`（Poppler）**不可用**。

**`scripts/qa_deck.py` 零额外依赖**：只用标准库 + `lxml`，不依赖 `python-pptx` / `Pillow`；在预检里 `lxml` 可用的运行时即可跑，实际用 `recommended_python_for` 指定的解释器。

`validate.py` / `clean.py` / `add_slide.py` 在本机可用，但须按 [引导写法](#引导写法windows-embeddable-python) 调用（本机 Python 是 Windows embeddable 版，脚本目录不在 `sys.path`）。

## 本客户端环境约束（nextclaw 注入）

<!-- nextclaw-mod: 2026-12-01 全文统一原则（评测实证后定稿，与本文件 2026-11-30 两处校正一致；2026-12-17 校正 NODE_PATH）：
     ① pptxgenjs **已安装可用**（SKILLs/pptx/node_modules/pptxgenjs 4.0.1），写脚本直接 require('pptxgenjs')；
     ② 在别的目录执行报 MODULE_NOT_FOUND 时，**用脚本内绝对路径 require**（如 require('/…/SKILLs/pptx/node_modules/pptxgenjs')）——
        NODE_PATH 可能被 host exec 剥离，也可能由客户端经 LOBSTERAI_SKILL_NODE_PATH + 随包 node shim 注入（shim 会保留并前置已有 NODE_PATH）；
        因此 `NODE_PATH=... node` 前缀不可靠，裸 require 是否成功还受 shim 与当前目录的 node_modules 解析影响，只作诊断、**不要依赖**——
        统一支持口径是脚本内绝对路径/`__dirname` require；这是路径问题不是缺包；
     ③ **不要现场 npm install**（客户端常离线）；
     ④ **任何「不可用」结论必须先实测（require / import 一次）再下**，不得把文档旧声明当实测事实——
        评测跑次 D6a 里模型引用旧文档「reportedly missing」直接放弃（exec=0、零产物），而同环境 D6b 正常走通，即为教训；
     ⑤ 「无法做某项复核」≠「无法完成任务」：渲染复核不可用时仍须完成结构级 QA（qa_deck.py）并照常交付，
        在交付说明中如实注明未做原生视觉复核即可，禁止零尝试放弃。 -->

> **本节由 nextclaw 团队撰写，不属于上游 anthropics/skills 原文。**
>
> 上游正文假定 `pptxgenjs` / `playwright` / `react-icons` / `python-pptx` /
> LibreOffice / Poppler 都已装好；本客户端与那个假设有出入。
> **具体哪些装、哪些没装，不要看本文件的环境快照 —— 跑 `preflight.py --json` 读 `available`**
> （见本文件 environment-and-compat.md 的「环境：先跑预检，不要照抄快照」节）。本文件其余部分只讲**哪些辅助路径走不通时该改走哪条替代路**。
>
> **客户机上装不上缺的东西**（常离线，`pip install` / `apt-get` / `npm install -g` 均不可用）。
>
> **生成 PPT 的主路径（`pptxgenjs` / `build_template.js`）不受影响，任何辅助路径缺失都不构成放弃任务的理由。**<!-- nextclaw-mod: 2026-12-01 校正引言：不再把 pptxgenjs 归入「与上游假设有出入（缺失）」项；「哪些路是死的」改为「哪些辅助路径走不通」，避免整节被读成劝退清单 -->

### 硬规则：绝不退出 Office COM

**绝不**创建 Office COM 对象（`New-Object -ComObject PowerPoint.Application` / `Word.Application` / `Excel.Application`、`GetTypeFromProgID`、`CreateObject`）之后再调 `Application.Quit()`。

原因：Windows 上这些是**单实例 COM 服务器**。用户已经开着 PowerPoint 时，COM 会附着到**用户正在用的实例**，`Quit()` 关掉的是用户自己的窗口 —— 正在编辑的文稿和未保存改动全部丢失。这是真实事故（2026-11-18）：一次任务关掉了客户正在演示的文稿。

正确做法：

- 编辑已有 `.pptx` 默认走内置 live（`ppt_read` → `ppt_edit`，见 [Editing existing decks and templates](editing-and-templates.md#editing-existing-decks-and-templates)），不需要本技能自己创建 Office COM；只有在 planned 文件级／允许的文件级路径需要改内容时，才走 OOXML（解包 → 改 `ppt/slides/slideN.xml` → 打包）。
- 需要渲染预览图/PDF 时**优先用 `scripts/render_preview.ps1`**（Windows PowerShell；PowerPoint COM → WPS → Edge 三级降级，
  见 [Visual QA](qa-manual.md#visual-qa)）。只有确实要自己拼 HTML 近似预览、或脚本不可用时才直接调 Edge headless：
  `msedge --headless --screenshot="out.png" --window-size=1240,1754 "file:///<abs>/page.html"`。
  **Edge 走的是非本体渲染（`native:false`），不得当成本体渲染声称** —— 它只还原文字内容与顺序，
  不还原版面/字体/图片位置。
- 真需要 COM 时：只对你打开的那个演示文稿调 `Presentation.Close()`，**绝不 `Application.Quit()`**。先用 `[Runtime.InteropServices.Marshal]::GetActiveObject('PowerPoint.Application')` 探测，已存在实例时只操作自己的文稿。
- **多子代理/多任务并发期间例外**：`GetActiveObject` 抓到的共享实例会被并行会话同时操作，一方崩溃/关簿殃及另一方（E2 真实事故：两个会话共用 KET 实例，0x800706BA 五连崩全走兜底）。并发时渲染用 `render_preview.ps1 ... -PrivateInstance`（跳过附着直接新建私有实例，已实测），手写 COM 时 `New-Object -ComObject`，用完只 `Close()` 自己的文稿；私有实例无用户文稿，进程残留由系统回收，仍然不写 `Quit()` 进同一条命令。见 office-base「并发与 COM 实例纪律」。

执行层已强制：把 Office COM 创建与 `Quit` 写进同一条命令会在运行前被拒绝。

### 环境：先跑预检，不要照抄快照

<!-- nextclaw-mod: 2026-12-04 重写本节，删除手工维护的 Node/Python 可用性表。
     原因：该表至少在 Pillow 一项上已与实测不符（表里写「用户级未装」，实测 NextWork /
     NextWorkTest 两份用户级运行时都有 PIL 13.0.0），且「用户级只有 lxml + python-docx」
     这类绝对化断言一遇环境变化就错。preflight.py 每次现算，available 字段才是权威。 -->

改任何代码前先跑一次，**以其 JSON 输出为准**，不要自行多轮探路：

```bash
"$PY" "$SKILLS_ROOT/office-base/scripts/preflight.py" --json
```

判读方式：

| 字段 | 用途 |
|---|---|
| `python_modules[<解释器>][<模块>].available` | 该解释器上这个包能不能 import（按解释器分列，两份运行时可能相反） |
| `recommended_python_for` | 哪个解释器带这个模块（**直接给出路径，用那个解释器调用**） |
| `node.modules` | `pptxgenjs` / `jszip` / `sharp` / `react` 的实测结果（按技能 node_modules 显式 paths 解析，等同脚本内绝对路径 require；`bare:true` 只表示裸 require 碰巧成功，受 shim 注入或当前目录 node_modules 等解析影响，仅作诊断，不决定 `available`） |
| `system` | `soffice` / `msedge` / `headless_browser` / `pdftoppm` / PowerPoint + WPS 的 COM 注册表 |

- **任一解释器可用即算可用**，用 `recommended_python_for` 给的那条路径调用；
  只有全部解释器都缺，才走替代路径。
- **不要现场 `pip install` / `npm install`** —— 客户机常离线。
- **Node 依赖装在仓库 `node_modules`**（pptxgenjs 在 `SKILLs/pptx/node_modules`），
  直接 `require`，不要重装。**Python 依赖装在客户端自带的 `resources/python-win`**。

**已知的固有限制**（不随环境变，可以写死）：

| 项 | 状态 | 影响 |
|---|---|---|
| LibreOffice / `soffice` | 客户机上不存在，装不上 | PPTX→PDF、legacy `.ppt` 转换全断。转图走 `scripts/render_preview.ps1` |
| Poppler / `pdftoppm` | 不存在 | PDF→图片走 `render_preview.ps1`（COM 优先 → WPS → Edge 兜底） |
| `zip` 命令 | 不存在（`unzip` 有） | 重打包用 `zipfile` / `jszip`，别用 `zip -XrDy` |
| `defusedxml` | 各运行时均未装 | 用 `$SKILLS_ROOT/office-base/vendor/` 的随包副本 |

**这份能力判定回答的是「什么能跑」，不是「哪个包有」。** 后者表会过期，预检不会。

**缺辅助包 ≠ 任务做不了**（这条最重要，别因为探测到 `false` 就放弃任务）：

| 缺什么 | 影响的是 | 不影响 |
|---|---|---|
| `playwright` 未装 | HTML→PPTX 这条**辅助**工作流 | **生成 PPT 本体**，走 `pptxgenjs` / `build_template.js` 主路径即可 |
| `react-icons` 未装 | 图标源 | 用 `sharp` 画几何图形，或请用户提供图标 |
| `python-pptx` 缺失 | `slide_text.py`（导文本核对） | 用纯标准库 `zipfile` + `ElementTree`，或 node 的 `jszip` 读（见「替代路径」） |
| `soffice` / `pdftoppm` 缺失 | PPTX→PDF→图片这条转换链 | 用 `render_preview.ps1` 的 COM 本体渲染 |

**探测到 `available:false` 只说明该走替代路径，不构成放弃任务的理由。**

**`msedge` 不在 PATH 里**，用 Edge 时必须给绝对路径（或从 preflight 的 `system.msedge.path` 取）：

```bash
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless --screenshot="out.png" --window-size=1240,1754 "file:///C:/abs/page.html"
```

### 替代路径

**读内容（替代路径）** —— 内置 `ppt_read` 不可用，或只做批量文本分析／结构核对时，解包后用纯 XML 解析读 `ppt/slides/slideN.xml`、`ppt/notesSlides/*.xml`。`slide_text.py` 需要 `python-pptx`，是否可跑以预检 `recommended_python_for` / `python_modules` 为准（并非每个候选解释器都有）；没有可用解释器或要做批量文本核对时，用纯 Python 标准库 `zipfile` + `xml.etree.ElementTree`，或直接用 node 的 `jszip`：

```js
const fs = require('fs');
const JSZip = require('jszip');

(async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync('deck.pptx'));
  const names = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n));
  for (const n of names.sort()) {
    const xml = await zip.file(n).async('string');
    // <a:t> 元素里才是可见文本
    const texts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(m => m[1]);
    console.log(n, '→', texts.join(' | '));
  }
})();
```

**解包 / 重打包** —— 用纯标准库，不依赖 `zip` 命令：

```bash
python3 -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall('unpacked')" deck.pptx
```

重打包（不要用 `zip -XrDy`，本机没有 `zip`）：

```python
import os, zipfile
with zipfile.ZipFile('out.pptx', 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk('unpacked'):
        for f in files:
            full = os.path.join(root, f)
            z.write(full, os.path.relpath(full, 'unpacked'))
```

**编辑既有文稿（仅 planned 文件级或允许降级时）** —— 可编辑的已有 `.pptx` 默认先 `ppt_read` → `ppt_edit` live，不跳过内置走这里；只有 [Editing existing decks and templates](editing-and-templates.md#editing-existing-decks-and-templates) 列出的 planned 情形（用户明确要改母版／主题 XML、批量重构等内置不支持或主动选择的结构改动等）或允许的文件级降级，才直接改 `ppt/slides/slideN.xml`。结构变更（增删/重排）先改 `ppt/presentation.xml` 的 `<p:sldIdLst>`，再动内容。**绝不手工复制 slide 文件**——`add_slide.py` 本机可用（见本文件 environment-and-compat.md 的 [引导写法（Windows embeddable Python）](#引导写法windows-embeddable-python)），它会把 `_rels`、`[Content_Types].xml`、`sldIdLst` 三处登记一起补上，漏一处 PowerPoint 就打不开。

**校验** —— 走 `$SKILLS_ROOT/office-base/validate.py`（本机实测 `All validations PASSED!`）+ `content_assert.py`，命令见 [File QA](qa-manual.md#file-qa-required)。路径一律相对 `$SKILLS_ROOT`（客户端注入的技能根目录），不是仓库根；`cd` 到别处执行时同样成立，但**不要**把它改回裸 `SKILLs/...` 相对路径。

**视觉自检** —— `qa_deck.py` 的几何／结构层每次必跑；本体渲染层按 [Visual QA](qa-manual.md#visual-qa) 的触发条件进行（两层都不是整条死的）：

1. **几何层（每次必跑，不依赖渲染）**：`python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" deck.pptx`。越界 / 重叠 / 文本溢出 / 字压字 / 字号 / 图表缓存，全部代码兜底。
2. **本体渲染层（条件触发）**：仅在 [Visual QA](qa-manual.md#visual-qa) 的触发条件满足时，才走 `$SKILLS_ROOT/pptx/scripts/render_preview.ps1`（Windows PowerShell；PowerPoint COM 优先 → WPS COM 次选 → Edge headless 降级）。只有 `powerpoint-com`／`wps-com` 是原生本体渲染；落到 Edge 时脚本会声明 `native:false`（HTML 近似，非本体渲染），只能粗看文字是否齐全、顺序是否对，**不能**据此断言排版无问题或用于确认版式；字体与换行可能和 PowerPoint 不同。

未触发原生渲染，或触发后渲染层拿不到时（既无 PowerPoint/WPS COM，Edge 也起不来），**仍必须完成并修复第 1 层几何/结构 QA 并照常生成、交付 PPT**：未触发时回复可报告客观门禁通过；触发但原生不可用时必须在交付说明中如实注明「未做原生视觉复核，请用 PowerPoint / WPS 打开确认版面」。不得虚称已看过图或版式已验收、不要用读 XML 或 Edge 近似结果冒充看图，也**不得因无法渲染而放弃生成任务**。<!-- nextclaw-mod: 2026-12-01 与 Visual QA 节同口径：渲染复核不可用 ≠ 无法完成任务，禁止零尝试放弃；2026-12-17 条件触发口径见 Visual QA -->

### 引导写法（Windows embeddable Python）

本机 Python 是 embeddable 发行版（`_pth` 模式）：**脚本所在目录不会进 `sys.path`，`PYTHONPATH` 也被忽略**。所以 `from helpers import ...`、`from office.helpers import ...`、`import defusedxml` 这类裸导入会失败，即使文件就在旁边。

已实测可跑的三种引导方式（按用途选）：

```bash
# A. office-base 校验（vendor 提供 defusedxml，office-base 提供 helpers/validators）
python -c "
import sys, os
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'office-base', 'vendor'), os.path.join(R, 'office-base')]
sys.argv = ['validate.py', 'deck.pptx']
p = os.path.join(R, 'office-base', 'validate.py')
exec(compile(open(p, encoding='utf-8').read(), p, 'exec'), {'__name__': '__main__', '__file__': p})
"

# B. pptx 自带脚本（clean.py / add_slide.py：需 scripts 目录 + vendor）
python -c "
import sys, os, runpy
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'pptx', 'scripts'), os.path.join(R, 'office-base', 'vendor')]
sys.argv = ['clean.py', r'unpacked']
runpy.run_path(os.path.join(R, 'pptx', 'scripts', 'clean.py'), run_name='__main__')
"

# C. 只用标准库的脚本可直接调用（content_assert.py 解析 XML 时仍会用 lxml，但它是按需 import，
#    缺 lxml 时会退化为报错 —— 用自带运行时即可）
python "$SKILLS_ROOT/office-base/content_assert.py" deck.pptx
```

`add_slide.py` 用法同上，把 `clean.py` 和参数换掉即可；实测输出形如：

```
Created ppt/slides/slide2.xml from slide1.xml
Inserted <p:sldId id="257" r:id="rId8"/> into <p:sldIdLst> at position 2 of 2
Wrote out.pptx — the new slide is ppt/slides/slide2.xml inside it (unpack to edit its content)
```

**不要**用 `python -m validate` / `python -m slide_text`：embeddable 解释器不把 CWD 加入 `sys.path`，会报 `No module named validate`。

**已知环境限制（实测）**：随包 `resources/python-win/python.exe` 在某些沙箱/权限配置下**写入非仓库盘符会被拒绝**（`PermissionError: [Errno 13] Permission denied`，连 `zipfile.ZipFile(..., 'w')` 都失败）。遇到写盘失败时换成用户级运行时或用户自己的 Python，不要以为脚本逻辑坏了。

### 上游文档与脚本的可用性说明

- 上游「Creating with pptxgenjs — gotchas」整节**可用**——`pptxgenjs` 已装，那些 footgun 全部适用，逐条照做。
- 上游「Structured decks」「Design Ideas」的**代码路径可用**（`pptxgenjs` + `apply_theme.js` 都是 Node，本机实测能跑通 CLI 与模块导出）；**首选 `$SKILLS_ROOT/pptx/scripts/build_template.js`** 填 JSON，不要从零写框架。需要渲染核对时（按 [Visual QA](qa-manual.md#visual-qa) 的触发条件）走 `$SKILLS_ROOT/pptx/scripts/render_preview.ps1`（Windows PowerShell；PowerPoint COM / WPS / Edge headless 三级降级）。
- 上游 `scripts/` 下的 `.py` 脚本本机状态：`clean.py` / `add_slide.py` **可用但须引导**；校验用 `$SKILLS_ROOT/office-base/validate.py`（上游 `office/validate.py` 缺 vendor，须走本文件引导写法 A 段）；`slide_text.py` 需 `python-pptx`，能否跑以预检 `recommended_python_for` / `python_modules` 按解释器现测为准；`thumbnail.py` **不可用**——本机无 `soffice` 且 Windows wrapper 的 `AF_UNIX` 路径使整链不可用，不是因为缺 `Pillow`。
- 若用户坚持要完整的视觉设计稿，需要说明：本机能生成和改文稿，能做结构 / 内容 / 几何校验；原生预览只在 Windows 上 PowerPoint 或 WPS COM 在位时可用（不承诺 macOS 等平台原生可用），只有 Edge 时是 HTML 近似渲染、`native:false` 不能确认版式。用户明确要看预览／截图而原生不可用时，要如实说明环境限制，不能拿结构检查或 Edge 近似结果冒充原生版面。未触发或原生不可用时仍照常完成结构级 QA 并交付 PPT，在交付说明中注明「未做原生视觉复核」即可，不得放弃生成。<!-- nextclaw-mod: 2026-12-01 与 Visual QA 节同口径：无法渲染复核 ≠ 无法完成任务；2026-12-17 改为条件触发 -->
