<!-- nextclaw reference split: qa-manual.md。触发条件见下；不读不影响默认路径。 -->
# qa-manual.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/qa-manual.md`（即本文件所在目录下的 `references/qa-manual.md`）。逐页 Content QA、使用 qa_deck 高级参数/--truth/自定义签名、单独 validate/content_assert 引导、渲染命令与 PowerShell 细则、报告证据措辞时整段对应节必读；入口保留每次必跑 QA、error 门槛与验收口径。

---

## QA (Required)

**只有触发了原生渲染或实际已渲染时**，才根据实际渲染图与几何报告修复发现的问题，然后只重渲染受影响页／失败项；不要为了满足仪式而渲染，也不要仅因首次交付就强制渲染。修复始终针对生成器或源文件（并重跑 `qa_deck.py` 复验），不做“看→猜→改→看”的无界循环；纯几何问题可由坐标／数值复验闭环。

<!-- nextclaw-mod: 2026-11-30 重写。旧版本节只有「Content QA（导文本）+ File QA（schema）」，全是内容/结构级，
     查不到任何几何缺陷 —— 实测竞品在一道题里查出 97% 的 shape 重叠率并修复，而本客户端门禁完全没覆盖。
     当时升级为「结构 QA + 几何 QA + 本体渲染」三合一，主入口 scripts/qa_deck.py（历史注释；现行口径以正文为准：客观门禁必跑，原生渲染按条件触发）。原上游命令保留在
     各小节 blockquote 与 references/upstream-legacy.md 第三节里供换环境参考。 -->

**交付前跑这一条就够**（结构 + 几何 + 图表缓存，一次跑完）：

```bash
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx
```

它把结构（`S1`/`S2`）、几何（`G1`–`G12`）、图表缓存（`C1`）三类检查全部串起来，
输出结构化报错（第几页、哪个 shape、和哪个 shape、重叠/溢出多少 EMU），
**有 error 即退出码 1**，可以直接当 CI 门禁。

### warning 处置边界（防过度返工）

`qa_deck` 只要 **error=0 即达标**；`G2`/`G6`/`G8`/`G9` 等 **warning 不阻断交付**。已用 `build_template.js` 生成且 `error=0` 时，**不得为消除 warning 推翻模板、改写版式或改用手写 pptxgenjs**——最多在 spec 内小改（如换 visual 类型／减字）后重跑；**若用户任务已满足且产物可交付，直接交付并如实报告 warning 数即可**。只有 ① error；② 模板确实覆盖不到所需版式；③ 用户明确要求改版面，才值得改结构或手写。不要陷入「修 warning → 换版式 → 再发现新问题 → 再重做」的循环。

**各代号的判据与阈值明细见 [`qa-codes.md`](qa-codes.md)** ——
只在看到某个代号想懂它怎么判时才查，日常不用读。三条最常用的：

| 代号 | 一句话 |
|---|---|
| `G6` | 正文 < **10pt** → warning（**不阻断交付**）；装饰元素白名单放过 |
| `G7` | 正文 > **24pt** → **error**；标题与大字报不判上限 |
| `G12` | 真值复算（需 `--truth`）。**涉及百分比/比率的交付必须带** —— G11 只查三方自洽，查不出「错值先入真值源」 |

<!-- nextclaw-mod: 2026-12-04 原 15 行 G/S/C 编号表 + 「几何报错怎么读」示例 +
     G11/G12 的实证说明，已迁至 references/qa-codes.md。
     理由：那是查阅表，不是操作指引 —— 日常只需一条命令，编号明细只在报错时才需要。
     主文档保留「跑什么」「哪些是 error 哪些是 warning」这类判据。

     历次门禁新增的溯源（保留，供查代号来历）：
     2026-12-01 G10/G11 新增：G10 error = 文本框 cx/cy 为 0（退化框，
       defineSlideMaster 顶层占位符静默失败的产物形态）；G11 error = 备注百分比与
       同页图表缓存值疑似舍入不一致。两者都是 error 级，命中即非零退出。
     2026-12-02 G12 新增（根因：G11 的「产物内部一致」口径有结构性盲区 ——
       一致性检查无法发现「一致性本身建立在错值上」。某次错值在 shared_metrics 冻结
       那一步产生（float 先除再 round），之后三处展示全由它派生，G11 只能判「三处相等」
       → 全绿。G12 用产物之外的独立计算路径（Decimal 分子分母复算）做第二判据。
       真值表格式：{"metrics": {"x": {"unit":"%","numerator":171,"denominator":1200}}}）
     2026-12-01 G7-G9 新增：「正文 > 24pt 是错」≠「> 24pt 都是错」——30pt 的 stat-value、
       26pt 的目录序号、60-72pt 的大字报都是合法设计手法，G7 靠 objectName 加
       「短文本 + 含数字 + 加粗」特征排除。想强调正文时正确做法是改成显式指标卡，
       而不是把 body 字号顶上去。 -->

常用参数：

```bash
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --json qa.json       # 另存结构化结果
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --skip-structure      # 只跑几何
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --overlap-ratio 0.05  # 放宽重叠阈值
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --min-font-pt 12      # 提高字号下限
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx --max-font-pt 30      # 放宽正文上限
python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx \
  --signature "$SKILLS_ROOT/pptx/signatures/general-deck.json"                   # 切版式基线
```

**`--signature` 是给「用户指定版式」用的**：用户要 28pt 正文时，通用基线（24pt 上限）会判 FAIL，随后这段正文会被"修回" 16pt —— 用户口径反被门禁覆盖。传一份把 `qaGate.maxBodyFontPt` 改到 30 的签名（`extends: "general-deck"` 后只写差异项即可），断言基准随之切换，用户的版式才不会被判错。命令行 `--min-font-pt` / `--max-font-pt` 优先于签名。不传 `--signature` 时行为与引入 G7-G9 之前完全一致（G7/G8/G9 走内置默认阈值）。

**它不需要 `python-pptx` / `Pillow`**：shape 几何由 `$SKILLS_ROOT/office-base/geometry.py` 的 `Pptx` 类直接读 XML（零额外依赖，只用 `zipfile` + `lxml`）。

> **解释器务必按预检选择。** 本机 PATH 上的 `python` 可能是没装 `lxml` 的解释器（实测 workbuddy 的 3.13 报 `ModuleNotFoundError: No module named 'lxml'`）。先跑 `environment-and-compat.md` 的「环境：先跑预检，不要照抄快照」节里的 `preflight.py --json`，按 `recommended_python_for` 给出的路径调用，并以 `python_modules[<解释器>][<模块>].available` 核对；不要硬编码随包或用户级运行时来由、包含哪些包（随包 `resources/python-win`、用户级 `%APPDATA%/*/runtimes/python-win` 只是候选，包清单随安装变化）。
>
> `qa_deck.py` 只需 `lxml` + 标准库，不依赖 `python-pptx` / `Pillow`；下文命令里的 `python` 都换成预检推荐且实际可用的解释器。不现场 `pip install`。

### 几何报错怎么读

**每条问题都写明「差多少」（第几页、哪个 shape、和哪个 shape、差多少 EMU），
直接照着改生成代码，不要手改打包后的 XML。**

**报了某个代号、想知道它怎么判时**，查 [`qa-codes.md`](qa-codes.md)（含完整报错样例与阈值）。
日常不需要读 —— 跑一条命令看 error 就够了。

一条容易误判的：**容器框不误报** —— 背景板 / 分区底板 / 卡片底这类「完整包住另一个形状」
的矩形自动从重叠判定里排除。**卡片压背景板是正常排版，卡片压卡片才是错。**

<!-- nextclaw-mod: 2026-12-04 「几何报错怎么读」的 G3/G2 报错样例已并入
     references/qa-codes.md（那里有完整样例 + 判据）。主文档只留一条最容易误判的
     「容器框不误报」——这条不是查阅项，是判据边界。 -->

### Content QA (required)

<!-- nextclaw-mod: 上游 `python scripts/slide_text.py output.pptx` 只在装 python-pptx 的运行时下可用（随包 resources/python-win 可以，默认用户级不行）。改用纯标准库最稳，不依赖任何三方包。 -->

`qa_deck.py` 的 S2 已覆盖「有没有内容」，但**文字有没有写错、顺序对不对、有没有占位符残留**要另外看。
用纯标准库把每页可见文本导出来核对（本机实测可跑）：

```bash
python -c "
import sys, re, zipfile
z = zipfile.ZipFile(sys.argv[1])
names = sorted(n for n in z.namelist() if re.match(r'ppt/slides/slide\d+\.xml$', n))
for n in names:
    xml = z.read(n).decode('utf-8', 'replace')
    text = ' | '.join(t for t in re.findall(r'<a:t>(.*?)</a:t>', xml, re.S) if t.strip())
    print(f'<!-- {n} -->'); print(text)
" output.pptx
```

**When using templates, check for leftover placeholder text:**

```bash
python -c "
import sys, re, zipfile
z = zipfile.ZipFile(sys.argv[1])
bad = re.compile(r'\bx{3,}\b|lorem|ipsum|\bTODO|\[insert|this.*(page|slide).*layout', re.I)
for n in sorted(x for x in z.namelist() if re.match(r'ppt/slides/slide\d+\.xml$', x)):
    for t in re.findall(r'<a:t>(.*?)</a:t>', z.read(n).decode('utf-8','replace'), re.S):
        if bad.search(t): print(n, '->', t)
" output.pptx
```

If it prints anything, fix it before declaring success.

> 上游原文（换到装有 `python-pptx` 的环境时可用）：`python scripts/slide_text.py output.pptx`，配合 `grep -iE "\bx{3,}\b|lorem|ipsum|\bTODO|\[insert|this.*(page|slide).*layout"`。

### File QA (required)

<!-- nextclaw-mod: 上游 `python scripts/office/validate.py` 在本机失败于缺 defusedxml；且本机是 Windows embeddable Python，脚本目录不在 sys.path，`from helpers import ...` 会失败。统一改走 $SKILLS_ROOT/office-base/validate.py + 引导包装（已实测 All validations PASSED!）。路径一律相对 `$SKILLS_ROOT`，不是仓库根。qa_deck.py 的 S1 内部已经这么调，单独跑时用下面的包装。 -->

`qa_deck.py` 的 S1 已经替你跑了 `validate.py`。需要单独看逐项明细时：

```bash
# 1) 结构与 XSD 校验（实测通过）
python -c "
import sys, os
R = os.environ['SKILLS_ROOT']
sys.path[:0] = [os.path.join(R, 'office-base', 'vendor'), os.path.join(R, 'office-base')]
sys.argv = ['validate.py', 'output.pptx']
p = os.path.join(R, 'office-base', 'validate.py')
exec(compile(open(p, encoding='utf-8').read(), p, 'exec'), {'__name__': '__main__', '__file__': p})
"

# 2) 内容量断言（防「空包假通过」，实测 passed:true）
python "$SKILLS_ROOT/office-base/content_assert.py" output.pptx
```

`$SKILLS_ROOT/office-base/` 是四类 OOXML 技能共用的校验底座，位置**相对 `$SKILLS_ROOT`（客户端注入的技能根目录）**，不是仓库根。它自带 `vendor/defusedxml`，所以上面第一条把 `vendor` 与 `office-base` 都前置进 `sys.path`；`lxml` 则由解释器自身提供——**用没有 `lxml` 的解释器跑，第一条会报 `No module named 'lxml'`，换解释器，不要 pip install**。

**如果 deck 来自模板，`validate.py` 还要加 `--original src.pptx`**（接在 `'output.pptx'` 后面的 argv 里）。A template may itself contain parts the XSD rejects, so a bare run can report failures you never caused — and a genuine regression can hide among them. `--original` baselines the schema and slide checks against the template, suppressing errors it already had. The structural checks — relationships, content types, charts — ignore `--original` and report template-inherited problems either way, so read those on their own merits.

pptxgenjs emits chart XML PowerPoint refuses to open, and every other tool accepts: the XSD passes them. Every failure names its fix. Fix it in the generator and rebuild.

**A pass is not proof of a valid file:** `validate.py` does not catch everything PowerPoint repairs (a chart element repeated past its limit passes), and it happily passes a deck with zero slides — that is what `content_assert.py` is for, so **run both**. When you delete an animated shape from a template slide, delete the slide's `<p:timing>` element too (its animations go with it), or PowerPoint offers to repair the deck.

> 上游原文（换到装好 `lxml` / `defusedxml`、且非 embeddable Python 的环境时可用）：`python scripts/office/validate.py output.pptx [--original src.pptx]`。

### Visual QA

<!-- nextclaw-mod: 2026-11-30 重写。旧版本节写「整条是死的」，只因为当时没有渲染能力。现在：
     (1) 几何由 qa_deck.py 代码兜底（重叠 / 溢出 / 越界 / 字压字 / 字号 / 图表缓存）；
     (2) 本体渲染由 render_preview.ps1 提供（PowerPoint COM 优先 / WPS 次选 / Edge headless 兜底）。
     Edge 兜底走的是 HTML 近似，**必须**声明「非本体渲染」，不能冒充 PowerPoint 真渲染。 -->

视觉复核分三层，**从下往上依赖越来越弱**，但三层**不是都无条件必做**：L1 每次必跑；L2 只在客观触发条件满足或实际进行渲染时执行；L3 只在真实原生渲染后按需进行。

原生渲染的触发口径（与顶部提醒一致）：用户明确要预览、截图、看图或做视觉验收；`qa_deck.py` 报 error 且需看图定位实际版面原因或确认修复效果；高风险视觉改动（改母版／主题、大面积移动布局、替换图片或图标、采用自定义设计等）需原生确认；要声称“视觉通过／版式已验收”，必须实际做过原生渲染并逐页看过。仅首次交付不触发；纯几何问题可由坐标与数值复验闭环，不强制出图。

1. **几何（代码兜底，每次必跑，不依赖渲染）** —— `qa_deck.py` 的 G1–G12。这一层不需要渲染，查出的是**客观错误**：越界、重叠、溢出、字压字、字号、字体合规、跨页一致性、退化框（G10）、备注↔图表数值一致性（G11）、真值复算（G12，需 `--truth`）。它覆盖了用户一眼能看出的绝大多数缺陷。<!-- nextclaw-mod: 2026-12-01 引用校正：qa_deck.py 现为 G1–G11（G7-G9 与 G10/G11 均于 2026-12-01 新增），原文只写 G1–G6 已过期 --><!-- nextclaw-mod: 2026-12-02 补 G12（真值复算，P-7）。G11 只判产物内部自洽，抓不到「错值先入真值源」；凡带百分比/比率交付须加 --truth -->
2. **本体渲染（PowerPoint / WPS，条件触发）** —— **仅在上述触发条件满足时执行**。`scripts/render_preview.ps1` 是 Windows PowerShell 脚本（原生路径为 PowerPoint COM，失败再试 WPS COM，二者都不可用才降级到 Edge HTML；不承诺其他平台原生可用），把 deck 逐页渲染成 PNG。参数是**位置式**（`Path`、`OutDir`），不是 `-Deck`：

   ```powershell
   # 省略输出目录时，默认写到产物同级的 _preview/ 子目录
   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:SKILLS_ROOT/pptx/scripts/render_preview.ps1" "E:/out/deck.pptx"
   # 指定输出目录 + 只渲染部分页
   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:SKILLS_ROOT/pptx/scripts/render_preview.ps1" "E:/out/deck.pptx" "E:/out/_preview" -Pages "1-3,7"
   ```

   > **`-ExecutionPolicy Bypass` 不能省** —— 客户机默认执行策略会拦未签名脚本，
   > 报 `UnauthorizedAccess`。同理，任何带中文注释的 `.ps1` 必须存成 **UTF-8 with BOM**
   > （Windows PowerShell 5.1 读无 BOM 的 UTF-8 会按 ANSI 解析，中文注释会打断语法，
   > 报 `MissingEndCurlyBrace`）。这两条在 `office-base/scripts/render_pdf.ps1` 上实测踩过。

   脚本最后一行输出 `RENDER_SUMMARY {...}`，其中 `renderer` 字段是实际用的渲染器（`powerpoint-com` / `wps-com` / `edge-html`）——**先读它再下结论**。
   - `powerpoint-com` / `wps-com` 是**原生本体渲染**，所见即所得，可以直接看图核对版面并据此下视觉结论。
   - `edge-html` 是**降级近似**（`RENDER_SUMMARY` 里 `native: false`）：只还原文字内容与顺序，**不还原版面 / 字体 / 图片 / 位置**。**不能**据此断言「排版没问题」或“修复后的观感已确认”，也不能用于版式验收；只能粗看文字是否齐全、顺序是否对。<!-- nextclaw-mod: 2026-12-01 引用校正：render_preview.ps1 实际输出的字段名是 `native`（无 nativeRender 字段），照抄旧字段名会让模型读不到降级标记 -->
   - **硬规则不变**：渲染脚本**只 `Close()` 自己的文稿，绝不退出 Office 进程**（见 [硬规则](../SKILL.md#硬规则绝不退出-office-com)）。没有 PowerPoint/WPS 时它走 Edge，不会去启动并关闭用户的 Office 实例。
3. **人工清单（仅在真实原生渲染后按需进行）** —— 真实原生渲染出 PNG 后，按 [Avoid](../SKILL.md#avoid-common-mistakes) 复查颜色对比度、同类页标题是否齐平、数字与单位有没有被拆行、模板装饰有没有错位。这些几何判据覆盖不到，需要看图 + 读生成代码。**看图用 `read` 直接读渲染出的 PNG**；`view_image` 拒收工作区路径时换 read，**严禁把 base64 手抄进工具参数**（撞单轮输出上限，E1 真实事故，见 office-base「渲染目检工具纪律」）。

<!-- nextclaw-mod: 2026-12-01 校正降级口径。评测实证（跑次 D6a）：模型把「无法渲染复核」误读成「无法完成任务」，exec=0、零产物直接放弃。故本段明确：渲染复核不可用 ≠ 任务失败——仍必须完成结构级 QA 并照常生成、交付 PPT，只是不得虚称做过视觉检查。「无法做某项复核」永远不构成放弃整个任务的理由。 -->
**未触发原生渲染，或触发后原生渲染不可用（PowerPoint／WPS COM 均不可用，只剩 `edge-html` 或连 Edge 也起不来）**：都**照常生成并交付 PPT，不得因此放弃任务**。未触发时，跑完 `scripts/qa_deck.py` 的全部结构级 + 几何检查并修复其 error 即可，回复可报告“结构、几何与图表缓存检查通过”，不能声称“视觉通过／版式已验收”；若提及视觉，可如实写“未做原生视觉复核”。触发但原生不可用时，同样必须跑完并修复 `scripts/qa_deck.py` 的 error，并在交付说明中如实注明「未做原生视觉复核，请用 PowerPoint / WPS 打开确认版面」；用户明确要看预览／截图时，还要说明当前环境原生渲染不可用。诚实性要求不变：**不得虚称已做过视觉检查或看过图**，不要用读 XML 或 Edge 近似结果冒充看图；这些限制只影响交付说明的措辞，不影响交付本身。

用户可见的缺陷清单（仅在真实原生渲染后按需逐条看；未触发或未做原生渲染不得声称已照此检查）：文字溢出或截断（最先查）；元素重叠；页脚与正文相撞；间距 <0.3" 或疏密不均；距页边 <0.5"；多列未对齐；低对比度文字/图标；模板装饰错位；文本框过窄导致碎行；同类页标题高度不一致；数字与单位被拆到两行；占位符残留。

> 以上 12 项就是完整清单。**上游英文原版（逐条展开、附更细说明）见
> [`upstream-legacy.md`](upstream-legacy.md) 第二节** ——
> 内容与上面一致，只是更啰嗦，需要逐条抠细节时去查。
>
> 上游「用 `soffice → pdftoppm` 转图」那条链**本机不可用**（两者都不存在），
> 同样记在那份参考文件的第三节。本机转图走 `$SKILLS_ROOT/pptx/scripts/render_preview.ps1`（Windows PowerShell；本机无 soffice/pdftoppm）。

> <!-- nextclaw-mod: 2026-12-04 删除本节内 14 行上游英文缺陷清单（与上面中文汇总内容重复，
>      间隔仅 6 行）与 19 行 `Converting to Images`（soffice+pdftoppm 本机全无）。
>      两份都迁至 references/upstream-legacy.md。
>      ⚠️ 中文汇总那 1 行**保留** —— 它是逐条复查时的实际检查表。 -->

**After fixes**：重跑 `qa_deck.py` 复验并修复 error；若本次触发了原生渲染或实际已渲染，只重渲染受影响页／失败项，不再全量重复渲染。修复针对生成器或源文件，不做“看→猜→改→看”的无界循环。上游 `soffice → pdftoppm` 的转图命令链在本机不可用（见本文件 Visual QA 节及 `environment-and-compat.md` 的「上游文档与脚本的可用性说明」节），不要照抄。
