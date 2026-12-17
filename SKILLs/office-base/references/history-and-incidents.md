# office-base 历史修改注记与真实事故（仅背景，不是规则或步骤）

> **何时必读**：仅当你需要知道某条规则为什么存在、真实事故的背景/数值，或判断当前现象是否属于同类事故时按需查阅。**本文件是历史记录，不是交付门禁，不要求常规交付前阅读，不默认先读。** 当前有效规则、禁止项与流程以 `$SKILLS_ROOT/office-base/SKILL.md` 及完整权威断言表（`$SKILLS_ROOT/office-base/references/delivery-fidelity-checklist.md`）为准；真实标书失败 few-shot 另见 `$SKILLS_ROOT/office-base/references/e12-bid-failures.md`。

以下逐字保留原 `SKILL.md` 的 `nextclaw-mod` 历史注记（仅去掉 HTML 注释标记，便于阅读）。

## 原第 129 行起｜所属节：assert_layout.py — 版式断言 + 底线守卫（第 5 道门禁）

```text
 nextclaw-mod: 2026-12-01 W6 执行缺口：补 assert_layout.py 脚本清单条目。此前底座
     「推荐调用顺序」未把版式断言列为交付前必跑项，绕开 office-routing 直写 docx 时
     底线规则不可达。参数口径已对照脚本 main() argparse 与头部注释核实。
```

## 原第 156 行起｜所属节：assert_sheet_layout.py — xlsx 版式门禁（X1–X7）

```text
 nextclaw-mod: 2026-12-02 新增（D7/P2 签名消费补全）。assert_layout.py 只覆盖 docx；
     xlsx 的版式取值一直只有散文描述、没有代码门禁，D7 实测 X3 网格线 / X5 隔行底纹 /
     X6 冻结首行三项全缺而无人发现。本脚本把 general-sheet.json 的取值变成可执行断言。
```

## 原第 246 行起｜所属节：smoke.py / gate_probe.py — 文档-实现一致性自检（改文档后必跑）

```text
 nextclaw-mod: 2026-12-04 新增。背景：这轮实测发现 4 处「文档写的命令跑不通」的缺陷，
     全部靠 grep / 读代码都发现不了，必须真敲一遍命令。既然必须真敲，就不该每次人工敲 ——
     固化成两个脚本：一个验「脚本能不能加载」，一个验「文档的调用形态能不能跑出结论」。
```

## 原第 293 行起｜所属节：Python 解释器：唯一权威是 `preflight.py` 的输出

```text
 nextclaw-mod: 2026-12-02 统一路径发现口径（P3 零碎项）。此前四份 SKILL.md 各写各的：
     docx 写 %APPDATA%/<产品>/、office-routing 与 pptx 写 %APPDATA%/NextWork/、
     xlsx 写 %APPDATA%/NextWorkTest/。产品名是构建变体（NextWork / NextWorkTest /
     开发态各不同），**写死任何一个都只在那一变体上成立**，换变体即失效，
     而失效表现是「静默降级到缺模块的解释器」（E3 丢筛选的根因形态）。
```

## 原第 321 行起｜所属节：推荐调用顺序

```text
 nextclaw-mod: 2026-12-01 W6 执行缺口：把 assert_layout.py（第 5 道门禁，含 bottomLine
     底线守卫）纳入交付前必跑项。评测 D4c 中模型绕开 office-routing 直写 docx npm，
     照做用户「8pt/0 边距」零风险提示——根因之一是底座调用顺序未列版式断言，
     不走 routing 时底线规则不可达。现明确：任何 docx 交付（含兜底直写）前必跑底线检查。
```

## 原第 346 行起｜所属节：推荐调用顺序

```text
**整包复验与多轮门禁（文档级要求）**： nextclaw-mod: 2026-12-01 P-1/P-2 教训。
     A4 实证：数值修复只扫可见页面漏 notesSlides；B4 实证：多轮修改无快照、
     旧轮交付物消失。脚本实现由另案落地，此处先立文档级口径。
```

## 原第 379 行起｜所属节：兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）

```text
 nextclaw-mod: 2026-11-30 新增。真实评测事故（B3 题）：应用内编辑器路径报
     「No Excel editor is handling this file」后，模型 Copy-Item 上一题产物充当本题交付物，
     文件名、声称路径、实际内容三者不一致，文件名层面无任何兜底标识。
     兜底可接受，冒充不可接受。本条为各格式技能共用底座条款，docx / pptx 技能引用本节。
```

## 原第 409 行起｜所属节：兜底交付约定（跨格式：xlsx / docx / pptx 共用；仅 allowed fallback）

```text
 nextclaw-mod: 2026-12-01 W6 执行缺口：兜底 docx 同样必须过底线检查。直写脚本兜底
     绕开了 routing 的签名流水线，但底线（正文≥9pt/边距≥5mm）不因此豁免。
```

## 原第 456 行起｜所属节：渲染目检工具纪律（跨格式共用）

```text
 nextclaw-mod: 2026-12-02 E1 真实事故：view_image 拒收工作区外路径后，模型先后试
     file:// / 本机 HTTP / data URI 全部失败，最后决定把 46KB base64 手抄进工具参数——
     单轮生成 131072 token 撞输出上限（28 分钟），子任务被引擎强制收尾成「未完成」，
     主会话因此多等 26 分钟。本节把正确路径写死，杜绝绕路。
```

## 原第 478 行起｜所属节：并发与 COM 实例纪律（跨格式共用）

```text
 nextclaw-mod: 2026-12-02 E2 真实事故：E1 的 XLSX 子任务与 E2 主任务同时用
     GetActiveObject('KET.Application') 抓同一个活 WPS 实例，一方崩溃/关簿殃及另一方
     （0x800706BA RPC 服务器不可用 = 进程级死亡），E2 五次崩溃全走兜底，47 分钟。
```

## 原第 404–407 行｜兜底交付正例/反例（非规则示例）

```text
**正例**：产物落在 `Q3销售分析_fallback.xlsx`，回复首行即上述声明，路径与实际一致，
且已过 `content_assert.py` 门禁。
**反例**（B3 真实做法）：复制上一题（B1）产物改名为本题交付物，回复首行是任务说明、
N/A 声明埋在中段，声称路径与实际来源不符 —— 四条全违。
```
