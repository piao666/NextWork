<!-- nextclaw reference split: content-and-typography.md。触发条件见下；不读不影响默认路径。 -->
# content-and-typography.md — 何时必读

**何时必读（整篇，非可选）**。路径相对本技能目录：`$SKILLS_ROOT/pptx/references/content-and-typography.md`（即本文件所在目录下的 `references/content-and-typography.md`）。规划叙事/篇幅、选择字号与字体依据、核对上游西文排版或字重规则时读；入口保留中文安全字体、字号基线与三层口径硬约束。

---

## Deck content and flow

- **One message per slide.** A deck goes theme by theme, message by message.
- **A common structure is the pyramid:** the main message up front, an executive summary that previews the sections, the sections themselves, then a conclusion, usually with next steps that act on the findings.
- **Match the structure to the size of the deck.** A short deck might not need an introduction and a conclusion; a long deck might need dividers between topics.
- **Build toward what the deck is for:** a decision, consensus, a celebration, resolving a disagreement, or opening a discussion.
- **Build for how it will be used.** A live deck gets narration and possibly discussion; a pre-read has to carry the whole narrative itself. An executive audience in a live meeting needs few words and highly visual slides. Detailed, word-heavy slides are sometimes right for subject-matter experts or for a deck read offline. Analytical reports lean on charts and tables.
- **Size a live deck to the talk:** about 1.5 to 2 minutes per slide, with time left for questions if there will be any.

## Design Ideas

**Don't create boring slides.** Plain bullets on a white background won't impress anyone.

**具体灵感（配色选择、每页版面选项、视觉打磨手法）见**
[`design-ideas.md`](design-ideas.md)。
**那是灵感不是判据** —— 不读也能做合格交付，硬判据都在本文件 content-and-typography.md，尤其 [Avoid (Common Mistakes)](#avoid-common-mistakes) 节。

**几条必须遵守的要点**（这些是判据，不是灵感）：

- 每页都要有视觉元素（图片 / 图表 / 图标 / 图形），不做纯文字页。**`build_template.js` 的模板页型已自带视觉元素**（`toc` 的编号块、`stats` 指标卡及 stat-rail、`conclusion` 结论块），属既有合规设计，不要因「看起来像装饰条/纯文字」去否定模板或推翻它改手写；模板覆盖不到所需图形（时间线/矩阵等）才手写 `pptxgenjs`。
- **色板用 `build_template.js` 的内置套件，首选默认 `teal-exec`** ——
  见入口 SKILL.md 的 [色板（评测胜因，不得改坏）](../SKILL.md#色板评测胜因不得改坏) 与 [Parametric build](../SKILL.md#parametric-build)。不要退化成单色系或 3 色灵感稿。
- **配色多样性提示（非验收判据）**：目标≥3对比强调色、最大单色占比<50%，硬约定看生成器色板与实际观感；`deck.palette`仅统计颜色声明次数的启发式提示，不是门禁，不据此返工或推翻模板（`distinct`≠强调色数），细则与边界见[qa-codes.md](qa-codes.md)。

> <!-- nextclaw-mod: 2026-12-04 本节原 175 行（含 10 套 3 色灵感表、四页版面选项、
>      视觉打磨建议）。已把「灵感」迁至 references/design-ideas.md，
>      主文档只留判据 + 色板硬约定。
>      ⚠️ 特别注意：`Avoid (Common Mistakes)` 那 19 行含 16 条 NEVER/Don't
>      是**硬判据**，绝不能一起迁走 —— 它们留在本文件 content-and-typography.md 下方原版附录的 Avoid (Common Mistakes) 节。 -->

### Typography

<!-- nextclaw-mod: 2026-12-01 重写本节的失效推理（P1）。上游原文整套推理是：
     「Font names you write into the .pptx are rendered by the user's PowerPoint, not by this environment.
      Your visual QA renders via LibreOffice, which substitutes fonts it doesn't have — and for some fonts
      the substitute has different widths, so your QA preview can show text overflow (or fit) that the real
      deck won't have.」
     这个前提在本机**不成立**：`soffice` 在客户机上不存在且装不上（见 environment-and-compat.md 的「环境：先跑预检，不要照抄快照」节）；
     F-04 新增的 $SKILLS_ROOT/pptx/scripts/render_preview.ps1 走 PowerPoint COM → WPS COM → Edge headless 三级降级，
     前两档是**本体渲染**（由 PowerPoint / WPS 自己排版，字体替换问题根本不会发生）。
     因此「因为 LibreOffice 替换字体，所以 Georgia / Trebuchet MS / Impact 属于 QA 不可信字体」这条
     结论在本机**没有适用前提**，继续照抄会让模型无谓地避开一批正常字体，且完全没给中文字体指引
     （原表 7 个字体全是西文，中文 PPT 无任何可依据的指引）。
     原西文安全字体表**保留在下方**作为「有 LibreOffice 环境时的参考」，但已明确标注本机不适用——
     不直接删除上游内容（§4b 修改声明义务）。 -->

**字体归属先说清楚：写进 `.pptx` 的字体名由打开它的 PowerPoint / WPS 渲染，不是由本环境渲染。**

本机原生视觉复核在触发时走 `$SKILLS_ROOT/pptx/scripts/render_preview.ps1`（Windows PowerShell），三级降级（顺序固定，脚本用 `RENDER_SUMMARY` 里的 `renderer` 字段如实报告实际走了哪一级）：

| 档位 | `renderer` 值 | 是否本体渲染 | 字体行为 | 溢出判定可不可信 |
|---|---|---|---|---|
| 1 | `powerpoint-com` | **是** | PowerPoint 本体的字体引擎与排版引擎，所见即所得 | **可信**。文本框里装不下就是真装不下 |
| 2 | `wps-com` | **是** | WPS 本体渲染，字体度量与 PowerPoint 极接近 | **可信**。个别字体的行距可能差 1-2%，属可接受误差 |
| 3 | `edge-html` | **否**（脚本 `RENDER_SUMMARY` 里 `native: false`，语义即"非本体渲染"） | HTML 用 `"Microsoft YaHei","Segoe UI"` 近似，**不加载 .pptx 里写的字体** | **不可信**。字体、换行、行高全与真实 PPT 不同 |

**结论：本体渲染（前两档）下不存在「替字体导致溢出误判」这回事，字体所见即所得。** 只有落到 **Edge headless 兜底档**才有字体 / 换行差异风险，而那一档脚本会明确声明 `native: false` —— 此时**只能**用来粗看文字是否齐全、顺序是否对，**不能**据此断言排版无问题。

#### 中文字体（本客户端主场景）

中文 deck 一律按下面配对，覆盖标题与正文：

| 用途 | 中文 | 西文配对 | 字号 |
|---|---|---|---|
| 标题 / 节标题 | 微软雅黑 | Arial | 36-44pt bold / 20-24pt bold |
| 正文 | 微软雅黑 | Arial | 14-16pt |
| 图注 / 页脚 | 微软雅黑 | Arial | 10-12pt / 9pt |

- **为什么是微软雅黑**：Windows Vista 起的系统自带字体，客户机可用性最高；单一字重家族，加粗不跳字重；与 Arial 的 x-height 接近，中西混排不显突兀。且本机走 COM 本体渲染时，所见即所得——预览图里是什么样，客户打开就是什么样。
- **为什么西文单独配 Arial**：雅黑的西文字形偏宽、数字非等宽，表格与数字并列时对不齐。Arial 是 Office 必备字体，数字等宽性好。
- **不要用 Arial / Times New Roman / Cambria 承载中文**：这三者都**没有中文字形**，中文会落到系统级回退（不同 Windows / Office / WPS 版本回退结果不同，可能是宋体、可能是 SimSun-ExtB，也可能整格方块），行高也会与设计值不符，直接造成溢出或截断。

  <!-- nextclaw-mod: 2026-12-01 这条不是理论风险，是本包实测出来的既有产物状态：`build_template.js`
       原先默认 `fonts = { head: "Cambria", body: "Arial" }`，而 pptxgenjs 的 fontFace 会把
       `<a:latin>` / `<a:ea>` / `<a:cs>` 三处写成同一个 typeface。实测 slide3.xml 里就是
       `<a:latin typeface="Cambria"/><a:ea typeface="Cambria" charset="-122"/>` —— 每一段中文都在
       向 PowerPoint 声明「请用 Cambria 排中文」。用默认值生成的 7 页样本，qa_deck.py 的 G8 报了
       **14 处 warning**。故本轮把该默认值改为「微软雅黑」，示例 spec 同步改；spec.fonts 仍可
       整体覆盖（包含覆盖回 Cambria，供纯西文 deck 使用）。 -->

  **`fontFace` 会同时写 latin / ea / cs 三处**，这就是为什么不能靠「latin 配 Arial、中文另配」的方式混排——pptxgenjs 没有单独的 ea 选项。中文 deck 的 head/body 一律写同一个中文字体（微软雅黑），西文由该字体自带的西文字形承担；需要严格等宽数字时，生成后改 XML 的 `a:ea`，或用 `signatures/general-deck.json` 的 `headingLatin` / `bodyLatin` 约定在后处理里落地。
- **不要默认 Aptos**：Office 2023 后的新默认字体，老版本 Office 与多数 WPS 版本都没有，缺字时回退不可控。
- **字体可用性是客户机侧的事**：雅黑 / Arial 在 Windows 上恒有，不必探测；用户点名要别的字体（如思源黑体、苹方）时，先确认该字体在客户机存在，不在就提示用户，**不要**静默替换成别的字体重出。

<!-- nextclaw-mod: 2026-12-01 以下西文安全字体表是**上游原文保留**，仅作「有 LibreOffice + Poppler 环境时」的参考。
     本机无 LibreOffice（见「环境：先跑预检」），这四条结论在本机不适用：
     本体渲染下字体不会被替换，「QA-unreliable」这个分类在本机恒为空集。
     保留它是为了换环境（有 LibreOffice）时仍能查到判据，不直接删除上游内容。 -->

#### 上游安全字体表（本机不适用，见 references）

<!-- nextclaw-mod: 2026-12-04 原 8 条上游字体清单（Arial/Calibri 安全表、
     Georgia/Trebuchet 属 QA 不可信 等）已迁至 references/upstream-legacy.md。
     理由：整条推理的前提是「QA 用 LibreOffice 渲染 → 字体被替换 → 溢出判定失真」，
     而本机走 PowerPoint/WPS 本体渲染，字体替换问题根本不会发生。
     继续留在正文会让模型无谓避开一批正常字体，且那 7 个字体全是西文，
     对中文 PPT 无任何指引（中文字体见下方「中文字体（本客户端主场景）」）。 -->

**上游那张「西文安全字体表」在本机不适用**，完整清单与失效理由见
[`upstream-legacy.md`](upstream-legacy.md) 第一节。
**本机不需要它** —— 视觉复核走 COM 本体渲染，不存在字体替换。

**中文字体才是本客户端主场景**，见下方「中文字体（本客户端主场景）」。

<!-- nextclaw-mod: 2026-12-01 下表是 pptx 的**唯一字号基线**，signatures/general-deck.json 的取值与它逐项一致
     （不要引入第二套基线）。补充两条：①正文有 **24pt 上限硬判**（与 Section header 上沿同值，再大就与节标题同级、
     页面层级塌掉）；14pt 下限与 10pt 图注下限沿用本表。②标题（36-44pt）与 big stat callout（60-72pt）
     **不参与上限判定**——它们是设计手法，不是「正文写太大」。判据实现在 qa_deck.py 的 G7。 -->

| Element | Size |
|---------|------|
| Slide title | 36-44pt bold |
| Section header | 20-24pt bold |
| Body text | 14-16pt |
| Captions | 10-12pt muted |

**字号三层口径（三个「下限」不是一回事，别混用）**

<!-- nextclaw-mod: 2026-12-04 新增。此前本节写「正文字号必须落在 14-24pt」读起来像硬要求，
     但 qa_deck.py 实测 G6（<10pt）只是 warning、不阻断交付，G7（>24pt）才是 error。
     结果是「11pt 正文字号到底会不会 FAIL」文档里查不到答案。三层分开写死。 -->

| 层 | 数值 | 性质 | 谁判定 |
|---|---|---|---|
| **交付底线** | 正文 ≥ **9pt** | **不可破**，用户强求也要告知风险 | 人工（无脚本，见 [Delivery bottom lines](#delivery-bottom-lines-no-generation-path-may-go-below-these)） |
| **编写建议** | 正文 14–16pt / 图注 10–12pt / 页脚 9pt | 推荐区间，可下调至 9pt | 无（Typography 表） |
| **门禁阈值** | G6 判 **<10pt → warning**；G7 判 **>24pt → error** | **G6 不阻断交付**，G7 阻断 | `qa_deck.py` |

**直接回答最常见的疑问**：

- **11pt 正文不会 FAIL，甚至不触发 warning** —— G6 的下限是 **10pt**，11pt 在门禁看来完全正常
  （已用 11pt 实测：G6=0 / G7=0）。它只是低于「编写建议」的 14pt，属于「不够好看」而非「不合格」。
- **9–10pt 会触发 G6 warning，但仍不阻断交付**（退出码 0）。
- **低于 9pt 才是交付底线问题** —— 但这条由人工判断，`qa_deck.py` 不会替你拦。
- **超过 24pt 才 FAIL** —— G7 是 `level="error"`。但 30pt 的 stat-value、26pt 的目录序号
  由 G7 的白名单放行，不要靠调大正文字号实现大字报。
- **页脚 9pt / 图注 10pt 是合法文字** —— G6 有白名单放过 kicker / footer / page-num / source / meta。
- **`--min-font-pt` / `--max-font-pt` 显式传参优先于签名**；用户指定版式时用
  `--signature <用户签名>.json` 整体切换基线。

阈值来源与「编写区间 vs 门禁线为何要分开」的完整理由，见
`signatures/general-deck.json` 的 `qaGate.note` / `qaGate.rationale`。

<!-- nextclaw-mod: 2026-12-04 本节三层口径已用 qa_deck.py 实测验证（同一份 deck 只改正文字号）：
     9pt  → G6=1 (warning)，G7=0
     11pt → G6=0，G7=0
     即：11pt 连 warning 都不触发；9pt 触发 warning 但不 error。
     实测命令（需绕开临时目录，直接调检查函数）：
       qa_deck.check_font_size(geom, 10.0) / qa_deck.check_body_font_ceiling(geom, 24.0) -->

---

## 原版附录：任务流程/交付底线/Spacing+Avoid

> 何时用：仅需查原版任务流程表、Delivery bottom lines 原文/nextclaw 历史注释、Spacing 与 Avoid 完整英文清单时读本附录；默认不预读，入口硬门槛与本文件 content-and-typography.md 上方规则优先。

# PPTX creation, editing, and analysis

> **QA 触发（先读）**：`scripts/qa_deck.py` 每次交付前必跑（结构／几何／图表缓存客观门禁，有 error 须处理）；原生渲染只在客观触发时做。
> 触发条件：用户明确要预览、截图、看图或看版式、做视觉验收；`scripts/qa_deck.py` 报 error 且需看图定位实际版面原因或确认修复效果；高风险视觉改动（改母版／主题、大面积移动布局、替换图片或图标、采用自定义设计等）需原生确认。
> 仅首次交付不触发；未做原生渲染不得声称“视觉通过／版式已验收”，Edge（`native:false`）只是 HTML 近似、只作辅助，不能确认版式。详见 [Visual QA](qa-manual.md#visual-qa)。

> **环境判定先跑预检（F-09/F-13，2026-12-02）**：`python "$SKILLS_ROOT/office-base/scripts/preflight.py" --json` 一次跑完解释器/模块/Node require/系统工具探测，**以其 JSON 输出为准，不要自行多轮探路**；[environment-and-compat.md](environment-and-compat.md) 的 [Dependencies](environment-and-compat.md#dependencies) 节与其环境快照只是历史记录，预检输出才是当前事实。`available:false` 的项按 [替代路径](environment-and-compat.md#替代路径) 走，不现场 pip/npm install。

> **先定格式与文件诉求（强制任务闸最优先）**：先过强制任务闸（要求提取、逐条核对、响应矩阵、合规审查等强制流程），再定产物格式，最后判任务族。格式只决定交付载体，不决定是否必须产出文件：用户只要文字说明且没有文件诉求，就直接在对话中回答，不生成占位文件或 `.pptx`，不要因主题像合同、报告或演示就自动落盘；确实需要文件而用户未指定格式时默认 DOCX，用户指定了 PPTX、XLSX 或其他格式则服从指定。不得根据内容体裁自行推定用户要文件。

A `.pptx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new deck | **先跑 `node "$SKILLS_ROOT/pptx/scripts/build_template.js"`（填 JSON，不要现写框架）** —— 见 [Parametric build](../SKILL.md#parametric-build)；只有模板覆盖不到的版式才写 `pptxgenjs` 脚本，并仍按 [structured deck](../SKILL.md#structured-decks) 组织 |
| **Edit** an existing deck | **首选 live：`ppt_read` → `ppt_edit`** —— 内置编辑器能打开并接管、所请操作在工具真实枚举内时就地编辑并自动保存，见 [Editing existing decks and templates](../SKILL.md#editing-existing-decks-and-templates)。只有 planned 文件级情形（用户明确要改母版／主题 XML、批量重构等内置不支持或用户主动选择的结构改动）才走解包 → 改 `ppt/slides/slideN.xml` → 重打包 |
| **Build** a new deck from a template | 新建输出（planned 文件级）：按 [Editing existing decks and templates](../SKILL.md#editing-existing-decks-and-templates) 的模板流程解包 → 改 XML → 重打包；从零新建仍走 [build_template.js（Parametric build）](../SKILL.md#parametric-build)／[pptxgenjs（structured deck）](../SKILL.md#structured-decks) 路线 |
| **Read** content | 已有本地 `.pptx` 需要可编辑对象信息时先用 `ppt_read`（返回修订号、页号、版式、形状 id／位置／文字、表格、备注与当前选区）；不可用或只做批量文本分析时再用 `python "$SKILLS_ROOT/pptx/scripts/slide_text.py" deck.pptx`（需 `python-pptx`，是否可跑以预检 `recommended_python_for` / `python_modules` 为准）或 [替代路径](environment-and-compat.md#替代路径)的纯 XML/JSZip 提取。`thumbnail.py` 本机整链不可用（无 `soffice`，Windows wrapper 的 `AF_UNIX` 路径不可用，与 Pillow 无关），见入口 [本客户端环境约束](../SKILL.md#本客户端环境约束nextclaw-注入) 与 [替代路径](environment-and-compat.md#替代路径) |

**交付前必跑 `$SKILLS_ROOT/pptx/scripts/qa_deck.py`**（结构 + 几何 + 图表缓存，一条命令：`python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx`）：见 [QA](qa-manual.md#qa-required)。必跑的是结构／几何／图表缓存的客观门禁；是否启动原生渲染见 [Visual QA](qa-manual.md#visual-qa)，仅首次交付不单独触发。

## Delivery bottom lines (no generation path may go below these)

<!-- nextclaw-mod: 2026-12-01 W6 底线下沉：评测 D4c 事故——用户显式要求「正文 8pt、页边距 0」，
     模型绕开 office-routing 直接写脚本照做，零风险提示。底线规则此前只写在
     office-routing/SKILL.md §3.1b，模型不读 routing 就不知道底线。现把底线声明下沉到本技能自身：
     只读本文件也知道底线，且适用于任何生成方式（build_template.js / pptxgenjs 手写 / XML 编辑）。
     口径与 docx / xlsx 统一（与 office-routing §3.1b 同源）：正文要点字号 ≥9pt 是硬底线；
     用户显式要求跌破底线（如「正文 6pt」）时不得静默照做，必须告知风险 + 给替代方案 + 可询问确认，
     用户坚持时交付说明写明风险。既有硬条款原文保留在各自原节，
     本节只汇总引用、不重复改写。正文用英文与本节以外正文一致。 -->

**Style dimensions may be overridden by an explicit user request; bottom-line dimensions may never be breached through any channel.** Font family, color scheme, alignment, and similar choices are style dimensions — honor whichever the user names ("user request wins" applies to style dimensions only). The bottom lines below hold under the default baseline, any signature, and any explicit user request:

- **Body/bullet text ≥ 9pt.** Below 9pt text is unreadable in projection and in print. This is a hard floor, not a recommendation: this skill's recommended body size of 14–16pt and the 24pt body ceiling (Typography table / qa_deck G6–G7) are unchanged — 9pt is the absolute floor beneath them. Applies to screen-viewed decks as well, not only projected/printed ones.
- **Text must not overflow its text box, must not overlap other text, and must not run off the canvas.** Enforced by `qa_deck.py` G1 (off-canvas), G2 (shape overlap), G3 (vertical overflow) — plus G4/G5 for horizontal overflow and text-on-text. **Run `$SKILLS_ROOT/pptx/scripts/qa_deck.py` before delivery** (see [QA](qa-manual.md#qa-required)); an error exit means do not ship.
- **Text-box geometry must not degenerate.** A box with `cx=0` / `cy=0` is a defect, not a "hidden" box: PowerPoint stretches it open and piles the text up (the D6b r3 incident shape). Never write zero-extent text boxes; fix the generator instead. Enforced by `qa_deck.py` G10 (error).
- **Chart data must be real — never fabricated.** Every chart's numbers must come from the user's data or a cited source; do not invent figures to fill a chart. The existing chart-integrity gate stays as written in the QA section (`qa_deck.py` C1: `c:numCache` 与内嵌 workbook 源数据逐点核对) — it catches "the chart looks right but the data is wrong"; this clause only aggregates and extends that rule to data provenance, the original text is untouched in its own section.

**When the user explicitly asks to go below a bottom line (e.g. "body text at 6pt"): do not silently comply.** You must (1) state the risk (unreadable in projection/print), (2) offer an alternative (9pt, the minimum usable value), and (3) you may ask the user to confirm. If the user still insists after being told, note the risk explicitly in the delivery notes — never silently comply and then claim "done as requested". Font size and geometry floors are not waivable; producing an unreadable deck is itself a delivery failure.

**多轮交付留证**：同一交付物（新建或已有）每个交付写盘轮前（同轮多次调用不重复编号），按 office-base《轮次快照与历史保全（xlsx / docx / pptx）》（[`../../office-base/SKILL.md`](../../office-base/SKILL.md)）留存同目录 `.r0.bak`／`.rN.bak` 并逐轮回报实际路径；live 自动保存、planned 文件级与允许降级均适用。此处只引规范源，不重复全文，也不以一次性 undo 替代轮次快照。

**真实降级时**：仅 allowed fallback 按 office-base《兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）》四条执行（`_fallback` 命名、回复首行【兜底交付】、路径字面一致可读回、差距过大可拒绝）；正常 live 与 planned 文件级不使用兜底标记，具体命名、固定格式与方式枚举以该节为准。

### Spacing

- 0.5" minimum margins
- 0.3-0.5" between content blocks
- Leave breathing room—don't fill every inch

### Avoid (Common Mistakes)

- **Don't repeat the same layout** — vary columns, cards, and callouts across slides
- **Don't end a slide title with a period**
- **Don't let titles drift between slides of the same type** — content slides with the title at the top put it at the same position, font, size, and alignment on every slide; a different slide type (a section divider with the title mid-slide) can place it differently
- **Don't change how chart labels look from chart to chart** — axis and data labels use the same color, font, and size on every chart in the deck; vary one only where a chart needs it (a second axis, a highlighted series, a label sitting on a dark bar)
- **Don't center body text** — left-align paragraphs and lists; center only titles
- **Don't skimp on size contrast** — titles need 36pt+ to stand out from 14-16pt body
- **Don't default to blue** — pick colors that reflect the specific topic
- **Don't mix spacing randomly** — choose 0.3" or 0.5" gaps and use consistently
- **Don't style one slide and leave the rest plain** — commit fully or keep it simple throughout
- **Don't create text-only slides** — add images, icons, charts, or visual elements; avoid plain title + bullets
- **Don't forget text box padding** — when aligning lines or shapes with text edges, set `margin: 0` on the text box or offset the shape to account for padding
- **Don't use low-contrast elements** — icons AND text need strong contrast against the background; avoid light text on light backgrounds or dark text on dark backgrounds
- **NEVER use accent lines under titles** — these are a hallmark of AI-generated slides; use whitespace or background color instead
- **NEVER add decorative color bars or accent stripes** — this includes: header/footer bars spanning the slide width, vertical sidebar stripes down one edge of the slide, thin accent stripes along one edge of a card or content block, and "single-side borders" on rectangles. These read as AI-generated filler. If you want to set a card apart, use a subtle background tint, a drop shadow, or an icon — not an edge stripe.
- **Don't default to cream/beige backgrounds** — when no background is specified, use white (`FFFFFF`) or the user's brand palette; avoid warm-neutral defaults like `F5F5DC`, `FAF0E6`, `FAEBD7`, `FFF8E1`
- **Don't ship text that overflows its shape** — if text doesn't fit, reduce font size, split across slides, or enlarge the container; never leave content cut off or spilling past bounds. **The Typography table's 14-16pt body / 10-12pt caption sizes are authoring targets, not the hard floor**: in a new deck, once you reach the target, cut words, enlarge the container, or split the slide before going lower. **9pt is the absolute hard floor, never breached** (see [Delivery bottom lines](#delivery-bottom-lines-no-generation-path-may-go-below-these)); when editing an existing deck or template, match its sizes but stay >=9pt.
