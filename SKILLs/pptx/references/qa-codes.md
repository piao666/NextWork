# `qa_deck.py` 的检查代号明细

> **本文是 `pptx/SKILL.md` 的附录，不是独立规则。**
> **什么时候要读本文**：看到 `qa_deck.py` 报了某个代号（`G1`–`G12` / `S1` / `S2` / `C1`），
> 想知道它具体怎么判、阈值是多少。
>
> **日常只需要跑一条命令**：`python "$SKILLS_ROOT/pptx/scripts/qa_deck.py" output.pptx`
> 有 `error` 即退出码 1。**本文只是查阅表，不需要通读。**

---

## 三类检查

| 代号 | 检查 | 判据 |
|---|---|---|
| `S1` | 结构 / schema / rels / content-types | 调用 `$SKILLS_ROOT/office-base/validate.py`（含形状几何硬伤检查） |
| `S2` | 内容量 | 调用 `$SKILLS_ROOT/office-base/content_assert.py`，挡「空包假通过」 |
| `C1` | 图表缓存值 | `c:numCache` 与内嵌 workbook 源数据逐点核对；结构自检（`ptCount` / `idx` 连续 / 数值可解析）始终执行 |

## 几何与一致性（G1–G12）

| 代号 | 检查 | 判据与处理 |
|---|---|---|
| `G1` | shape 越界 / 页边距 | bbox 超出 `<p:sldSz>` 即 **error**；内容形状距页边 < 0.3" 报 warning |
| `G2` | shape 重叠 | 两两 bbox 相交，按占较小形状的比例分级（**≥10% 为 error**）；容器框（完整包住别的形状的底板）自动排除 |
| `G3` | 文本纵向溢出 | 估算行高 > 文本框可用高度 → 报「需要 X EMU / 只有 Y EMU / 溢出 Z EMU」 |
| `G4` | 文本横向溢出 | 无可断点的长串（无空格西文）超出可用宽度 |
| `G5` | 文字互相重叠 | 两段文字估算 bbox 相交（各内缩 0.75pt 吃掉估宽误差） |
| `G6` | 字号过小 | 正文 < **10pt** 报 **warning**（不阻断交付）。kicker / footer / page-num / source / meta 白名单放过 |
| `G7` | 正文字号上限 | 正文 > **24pt** 报 **error**；标题（36–44pt）与 big stat callout（60–72pt）不判上限 |
| `G8` | 字体名合规 | 承载中文的字体无中文字形（Arial / Cambria / Times New Roman…）报 warning |
| `G9` | 跨页同类元素一致性 | 同名元素（`objectName`）在不同页上位置 / 宽度 / 字号 / 对齐漂移报 warning；图表标签跨图不一致同样报 |
| `G10` | 退化文本框 | `cx=0` / `cy=0` 的文本框报 **error** —— 不是「隐藏框」，PowerPoint 会把它撑开、文字堆到左上角。典型来源是 `defineSlideMaster` 占位符写错位置。**修生成器，不要手改打包后的 XML** |
| `G11` | 备注↔图表数值一致性 | speaker notes（及正文）里的百分比与同页图表缓存值**接近但不相等、也不是其正确舍入**报 **error**。备注数字必须与图表数据同源；确属不同指标时在文案写明口径 |
| `G12` | 真值复算（需 `--truth`） | 按真值表的 `numerator / denominator` 用 **Decimal + ROUND_HALF_UP** 独立算出应展示值，再与正文/备注比对：正确值缺失且页面上存在「错误舍入版」→ **error**；真值表 `value` 与复算不符 → **error**（真值表自己是错值源） |

### 为什么 G11 之外还要 G12

**G11 只查三方自洽，查不出「错值先入真值源」。**

实例：某次 A4 r2 里 `14.2` 在冻结那步就错了 —— `171/1200*100` 的 float 值是
`14.249999999999998`。图表、备注、正文全部由它派生，**三方自洽所以 G11 全绿**。

**凡是涉及百分比 / 比率的交付，必须带 `--truth`。**

## 报错怎么读

每条问题都写明「差多少」，直接照着改生成代码，不要手改打包后的 XML：

```
[G3] P1 #3 "overflow-box" 「这一行文字故意写得很长很长很长…」
    #3 "overflow-box" 的文字估算需要 4114800 EMU 高（15 行 ≈ 4.50"），文本框可用只有
    1005840 EMU（1.10"），溢出 3108960 EMU。
    → 减少字数 / 调小字号 / 加高文本框 / 拆页。

[G2] P2 #3 "card-A" ↔ #4 "card-B"
    #3 "card-A" 与 #4 "card-B" 重叠 1828800×1371600 EMU（面积 2508382080000 EMU²，
    占较小形状 30.0%）。
    → 把其中一个移开（水平或垂直方向至少错开重叠部分 + 0.2"），或缩小尺寸。
```

**容器框不误报**：背景板 / 分区底板 / 卡片底这类「完整包住另一个形状」的矩形，
自动从重叠判定里排除 —— 卡片压背景板是正常排版，卡片压卡片才是错。

## 校验输出怎么用

`deck.palette` 是**信息性启发式统计，不是 error/warning 门禁**（`kind: "info"`）：
`max_share` / `distinct` / `top` 统计 slide 内 `a:solidFill` 的**颜色声明次数**——**字面量 `a:srgbClr` 直接取 val；`a:schemeClr`（accent1–6 / bg1 / bg2 / tx1 / tx2 …）按 `theme1.xml` 的 `clrScheme` 映射成实际 hex 再计数**（不数主题 12 个槽位本身）。所以纯主题色（`pres.SchemeColor`）deck 能得到真实的不同色数与占比，不会被误报成「不同色 1 种、单色 100%」。

**它的边界（勿当硬门禁用）**：统计的是出现次数而非视觉面积；不区分强调色与中性色（黑/白/灰/浅灰四种也能给出 `distinct≥3`、`max_share<50%` 却没有任何强调色）；别名按固定表 `tx1→dk1` 映射、只读 `theme1.xml`，不按 slide→layout→master 的 `clrMap` 解析，也不还原 tint/shade，多母版/导入模板可能失真。**`distinct` 不是「强调色数量」**。

**用法**：把它当「配色多样性提示」读，**不因它判 error 或推翻模板/手写重做**；「每页 ≥3 对比强调色、最大单色 <50%」这条硬约定要看生成器色板（`PALETTES`/`accents[]`，`--strict-palette` 校验）和实际观感，不是用 `distinct` 直接判。