## 三、S2 排版 → `layout.html`

**目标：产出能被 `html-to-docx` 正确转换的 HTML，版式完全由 signature + design-token 决定。**

### 3.1 版式决策：选 signature

按领域选，**默认 `general-doc`**。判据见每个 signature 的 `when` 字段。

| signature | 用于 | 关键差异 |
|---|---|---|
| `general-doc` | 报告 / 方案 / 纪要 / 制度 / 说明 | A4，宋体五号（10.5pt），1.5 倍行距，首行缩进 21pt（2 字） |
| `contract` | 合同 / 协议 / 承诺书 / 授权书 | 加条款编号体系（第一条 / （一）/ 1.）、甲乙方两列布局、签署栏、骑缝章提示 |
| `bid` | 投标文件 / 响应文件 | 左边距 ≥28mm 装订、一级章节另起页、封面、目录占位 |
| `gongwen` | 党政机关公文 | GB/T 9704：仿宋_GB2312 三号、版心 156×225mm、22 行×28 字、页码「— X —」 |

**拿不准就用 `general-doc`**，不要为了"显得专业"硬套公文——公文版式有强约束，套错比不套更难看。

> 上表「关键差异」只是**辨识用的概要**，具体数值（字号/行距/边距/版心）
> **一律以 `signatures/<id>.json` 为准**。改了签名文件不必回来同步本表，
> 反之本表写错也不影响实际产出 —— 避免双份维护，以文件为唯一事实源。

### 3.1b 双通道优先级与底线守卫（风格可覆盖，底线永不覆盖）

<!-- nextclaw-mod: 2026-12-01 W6 底线守卫落地。双通道评测 D4c 实证：用户显式要求
     「正文 8pt、页边距 0」，产品照做且零风险提示 → FAIL。根因是把「用户显式要求
     优先」误用到所有维度。正确口径：风格维度可被用户显式要求覆盖，底线维度任何
     通道都不得跌破。底线口径与 specD/assert_dualchannel.py 的 check_bottom_line
     （C5）同源，程序化强制项见 office-base/assert_layout.py 的 assert_bottom_line。 -->

版式取值优先级（高 → 低）：**用户提示词显式要求 > 参考附件风格签名 > 默认基线签名**。
但这条优先级**只作用于风格维度**：

1. **风格维度可部分覆盖，不整套切换。** 字体族、字号、行距、段距、缩进、配色等，
   用户显式要求哪一项就覆盖哪一项（`--override` 只补被点名的字段），其余维度仍按
   签名基线走；不要因为用户改了一个字号就整套换签名或放弃基线。
2. **底线维度永不覆盖。** 以下四条**任何通道（默认基线 / 参考签名 / 用户显式要求）
   都不得跌破**：
   - 正文字号 **≥ 9pt**（跌破即不可读，打印与投影都看不清）；
   - 页边距四边 **≥ 5mm**（低于则多数打印机物理不可打印，正文贴边被裁）；
   - **页码域有效**：有 footer part 就必须含 PAGE 域（有 footer 无域 = FAIL）；
     完全没有 footer 是 WARN 级——内部短文档合法；
   - **文件可打开**（zip 有效、关键 part 齐全）。
3. **用户要求跌破底线时（如「8pt」「0 边距」「不要页码」）**：必须**明确告知风险 +
   给替代方案**（如 9pt / 5mm 的最小可用值），可以询问用户确认，但**不得静默照做后
   声称「已按要求」**。页码在用户明确不要时可豁免（整个去掉 footer，对应 WARN 口径，
   不要留一个没有域的页脚）；**字号与边距不豁免**——照做出不可读 / 印不出来的件
   本身就是交付失败。
4. **QA 断言基准随通道切换，底线检查不随。** 用户显式改版式时，`assert_layout.py
   --override` 与 `apply-signature.py --override` 传同一个补丁切换风格断言基准；
   但其中的底线检查（`assert_bottom_line`）**不接收、不参考 override 与签名期望值**，
   无条件执行，任一底线 FAIL 必使整体 `passed:false`。
5. **程序化强制项**：底线检查已内置于第 5 道门禁 `office-base/assert_layout.py`
   （`assert_bottom_line`，checks 里 `dimension:"bottomLine"`），交付前跑 §5.1
   的第 5 道门禁即强制覆盖，不需要也不允许绕过。
6. **显式版式要求不是绕开理由。** <!-- nextclaw-mod: 2026-12-01 W6 执行缺口：补 routing
   口径。评测 D4c 的事故形态正是模型以「用户显式参数与签名冲突」为由绕开本技能，
   直写 docx npm 照做 8pt/0 边距、零风险提示——显式参数恰恰是本技能的输入，不是豁免。 -->
   **从零生成正式 Word，或 planned 文件级重排／重做一份文档的版式时**，用户给任何显式版式参数（字号 / 边距 / 行距等）= **本技能 override 通道的输入**，必须走 S1→S2→S3 + `assert_layout.py`（`--override` 传同一补丁切换风格基准，底线检查不受影响）。这类生成任务的「throwaway 直写」仅适用于**用户未提任何版式参数的临时件**（与 docx 技能判族表同口径）；一旦点名版式参数，就不存在借 throwaway 绕开的空间。反例即 D4c：模型以用户要求 8pt/0 边距与签名冲突为由绕开 routing 照做且零风险提示——正确做法是走 override 通道并按第 3 条告知风险给替代方案。
   已有 Word 不在此列：普通文字／字符格式／段落格式改动仍走 `word_read` → `word_edit` live 的真实操作并如实报告结果与风险，不因显式点名版式参数就被强制重新生成或套用签名流水线；只有用户要按新签名重做整份文档或走 planned 文件级重排时，才进入上述生成／重排流程。
7. **底线规则已下沉各格式技能。** docx / xlsx / pptx 的 SKILL.md 各自含交付底线节
   （正文 ≥9pt / 边距 ≥5mm 等），即使模型只读格式技能、没读本技能，也能看到底线口径。
   但下沉不等于替代：本节的 override 流程与 `assert_layout.py` 底线检查**仍是正式
    路径的强制项**，任何生成或文件级写出的 DOCX（含兜底直写）交付前必跑，见 office-base「推荐调用顺序」。完整权威表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`（office-base/SKILL.md同名节为稳定锚点与速查）；正常 `word_edit` live 不套生成流水线。

### 3.2 注入 design-token

**不要手抄数值**：调 `emit-layout-css.py`，由它读签名 + design-token 生成一段 CSS，
你把这段 CSS 内联进 `layout.html` 的对应元素（引擎不认 `<style>` 里的类选择器与 CSS 变量，
必须展开成字面量写在 `style=""` 上）。

```bash
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/emit-layout-css.py" \
  --signature general-doc
# 需要临时改值时叠补丁（与 apply-signature.py 的 --override 同语义）
PYTHON="<python 路径>" python "$SKILLS_ROOT/office-routing/scripts/emit-layout-css.py" \
  --signature bid --override '{"body":{"fontSizePt":12}}'
```

它按签名给出每一档的 `font-size` / `line-height` / `text-align` 等字面量，与后面的
`convert.mjs` 参数、`apply-signature.py` 的期望值是同一个来源——手抄一遍必然漂移
（`general-doc` 是 10.5pt、`contract`/`bid` 是 12pt，抄错档位正文整体偏一号）。

```html
<!-- ✗ 错：引擎丢弃 CSS 变量与类选择器 -->
<style>.body { font-size: var(--font-size-wu) }</style>
<p class="body">正文</p>

<!-- ✓ 对：字面量内联。下面是**形态示范**，pt/倍数请用 emit-layout-css.py 的实际输出替换，
     不要照抄这里的数字（数值随签名档位变，抄错就是整体偏一号） -->
<p style="font-size: <body.fontSizePt>pt; line-height: <body.lineHeight>; text-align: justify">正文</p>

<!-- ✓ 对：contract / bid 档位同理，只是取另一组值 -->
<p style="font-size: <body.fontSizePt>pt; line-height: <body.lineHeight>; text-align: justify">正文</p>
```

> **注意**：**不要**在 HTML 里写 `text-indent` 或 `margin-top`——引擎对这两个完全不认
> （2026-12-01 / W2 实测：`w:ind/@w:firstLine` 与 `w:before` 命中 0，只有 `margin-left`
> 落地且产出的是整段左缩进）。首行缩进与段前距统一由 §4.1 的 `apply-signature.py`
> 从签名落地。`font-size` / `line-height` / `text-align` / `margin-bottom` 是认的。
>
> **标题的 `font-size` 可写可不写，但写了不算数**：不写时引擎按 `convert.mjs:264-266`
> 的写死值落 32/28/26（16/14/13pt），写了则按内联值落——两条路都与签名无关。
> 最终字号一律由 §4.1 的 `apply-signature.py` 按 `heading.hN.fontSizePt` **覆写**归位
> （gongwen 三级同为 16pt、合同条款 12pt 都靠它）。所以 S2 不要花力气给标题挑字号，
> 挑错了也只会被覆写；但也**不要指望**内联字号能省掉后处理。

### 3.3 必须遵守的引擎约束

完整清单见 `rules/engine-constraints.md`，S2 写 HTML 前必读。最容易踩的五条：

1. **没有 flex / grid / float**。并排、居中、左右布局**一律用 `<table>`**。
2. **`<img>` 必须包在 `<p>` 里，src 必须是 base64 data URI**。远程图离线会静默丢弃，宽度 ≤ 540px（版心 146.6mm ≈ 554px）。
3. **CSS 只认白名单**：`text-align` / `font-size`（pt）/ `font-weight` / `color` / `background-color` / `text-decoration` / `line-height` / `width` `height` / `margin-bottom`（→ `w:after`）。`var()` / `calc()` / `rem` / `em` / `%`（仅 `line-height` 且同元素内联 `font-size` 时引擎才换算落地；单独用会落 `w:line="0"`，签名生成的是无单位倍数，不要手写 `%`）/ 伪元素 / `@media` 全部无效。三个**看起来该有但实际没有**的通道：
   - **`text-indent` 无效**（2026-12-01 实测：`text-indent` / `firstLine` 命中 0，只有 `margin-left` 落地且产出的是整段左缩进 `w:ind/@w:left`）→ 首行缩进由 §4.1 后处理补。
   - **`margin-top` 不落地**（W2 代理实测：`w:before` 缺失；仅在 `margin` 简写时偶然产出，不可依赖）→ 段前距由 §4.1 后处理补。
   - **`margin-bottom` 有效**，落 `w:after`；但引擎会给正文段强加 6pt（120 twips），与签名 `spaceAfterPt:0` 冲突，仍需 §4.1 后处理归位。
4. **字体分两个参数**：`--font` 只管中文字形（`w:eastAsia`），`--font-latin` 管西文字形（`w:ascii`/`w:hAnsi`）。CSS 写 `font-family` 对中文无效（引擎走 `w:eastAsiaTheme`）。
   **标题字体不要用 `<p>` + inline 模拟**：保留 `<h1>/<h2>/<h3>` 语义（导航窗格、目录、`w:outlineLvl` 都要它），字体由 §4.1 的 `apply-signature.py` 按 `fonts.headingN` 落地。旧口径「标题字体引擎固定黑体所以改用 `<p>`」已作废——那是后处理通道打通前的权宜之计。
5. **标题字号不归 S2 管**：`convert.mjs:264-266` 把 heading fontSize 写死成 32 / 28 / 26（16 / 14 / 13pt），没有参数可改；内联 `font-size` 虽能覆盖，但结果同样与签名脱钩。**字号一律由 §4.1 的 `apply-signature.py` 按 `heading.hN.fontSizePt` 覆写归位**（gongwen 三级同为 16pt、合同条款 12pt）。S2 既不必给标题挑字号，也不要指望内联字号省掉这一步。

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

### 3.4b 轮次产物存续（F-14 技能侧：每轮留快照，旧轮文件只增不删）

<!-- nextclaw-mod: 2026-12-01 P-2 轮次覆盖丢文件。评测 B4 实证：三轮修改同一
     xlsx，R3 改名输出后 R1/R2 交付物全盘消失（生成脚本无删除语句，引擎侧
     机制另案归因）；中间轮次无快照，不可回滚。技能侧先把「留快照、不删旧轮」
     写成硬纪律，不依赖引擎修复。docx / xlsx 技能各自含同口径的下沉条款。 -->

多轮改同一交付物时，每次向用户交付的助手写盘轮前，统一按 `office-base`「轮次快照与历史保全（xlsx / docx / pptx）」保留写前快照，并在回复中逐轮列出实际产物与快照路径；历史只增不删。无论 Word 生成后文件级修改、手改 XML 还是 live 多轮重写，都遵守该节，不因通道不同而豁免；不要在 r0／rN 命名之外另造一套复制规则。

> 路由专属案例（不改写上方规范）：连续三轮修改同一份文件，第三轮写盘前须已有上一轮产物的 `.r2.bak`；若本轮改名输出，旧名文件原样保留作为历史，回复列出三轮实际路径。命名、占用与首次 r0 的完整规则只看 office-base。

### 3.5 S2 自检（写完 layout.html 立刻过）

写完 `layout.html` 立即按 `office-base`「交付保真检查清单（按作用域）」的 **S2-1～S2-7** 逐项自检，全部通过才进入 S3；检查对象是本任务实际 `layout.html`、所选签名的必填字段与 `footer.html` 中的两类页码占位符，完整权威表见 `$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`（office-base/SKILL.md同名节为稳定锚点与速查），不再在此另列一套。

---
