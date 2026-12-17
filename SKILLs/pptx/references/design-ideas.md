# 设计灵感：配色与版面参考

> **本文是 `pptx/SKILL.md` 的附录，不是规则。**
> **其中没有一条是硬判据。** 硬判据在主文档 —— 尤其是 `Avoid (Common Mistakes)`
> 那 16 条 `NEVER`/`Don't`（禁标题下划线、禁装饰色条、禁米色底等），那些必须遵守。
>
> **什么时候要读本文**：需要选配色、或者觉得版面平淡想让每页更有视觉层次时。
> **不读也能做出合格交付** —— 判据都在主文档。
>
> **首选默认色板不用在这里查**：主文档「色板（评测胜因，不得改坏）」节已钉死
> `teal-exec` 为首选默认，并给了配色多样性设计目标（≥3 对比强调色、最大单色 <50%）；统计仅作提示、不作验收判据，见 [qa-codes.md](qa-codes.md)。

---

## 开始之前：四条设计取向

- **选一个有内容依据的大胆配色**：配色应该让人觉得是为**这个主题**设计的。
  如果把你的颜色换到一份完全不同的演示里也「还算成立」，说明你选得不够具体。
- **主导而非均等**：一个颜色应占主导（60–70% 视觉重量），1–2 个辅助色调，一个锐利强调色。
  **永远不要**给所有颜色同等权重。
- **明暗对比**：标题页和结论页用深色底，内容页用浅色（「三明治」结构）。
  或者全程深色，做出高级感。
- **坚持一个视觉母题**：选**一个**有辨识度的元素并重复它 —— 圆角图片框、彩色圆圈里的图标。
  在每一页都带上它。**不要用色条或装饰性竖线做母题**（见主文档 `Avoid` 列表）。

## 十条配色灵感（3 色版）

按主题选色，不要默认用通用蓝。下表作灵感参考：

| 主题 | 主色 | 辅色 | 强调色 |
|---|---|---|---|
| **Midnight Executive** | `1E2761` (navy) | `CADCFC` (ice blue) | `FFFFFF` (white) |
| **Forest & Moss** | `2C5F2D` (forest) | `97BC62` (moss) | `F5F5F5` (cream) |
| **Coral Energy** | `F96167` (coral) | `F9E795` (gold) | `2F3C7E` (navy) |
| **Warm Terracotta** | `B85042` (terracotta) | `E7E8D1` (sand) | `A7BEAE` (sage) |
| **Ocean Gradient** | `065A82` (deep blue) | `1C7293` (teal) | `21295C` (midnight) |
| **Charcoal Minimal** | `36454F` (charcoal) | `F2F2F2` (off-white) | `212121` (black) |
| **Teal Trust** | `028090` (teal) | `00A896` (seafoam) | `02C39A` (mint) |
| **Berry & Cream** | `6D2E46` (berry) | `A26769` (dusty rose) | `ECE2D0` (cream) |
| **Sage Calm** | `84B59F` (sage) | `69A297` (eucalyptus) | `50808E` (slate) |
| **Cherry Bold** | `990011` (cherry) | `FCF6F5` (off-white) | `2F3C7E` (navy) |

上表是 **3 色灵感稿**；`scripts/build_template.js` 已把同一批配色落成 10 套
**可直接用**的色板，每套扩到 5–7 个强调色 + `up`/`down`/`warn` 语义色
（依据：一页里 ≥3 个对比强调色分明是实战胜因）。

一一对应关系：

```
midnight-exec     ← Midnight Executive
forest-moss       ← Forest & Moss
coral-energy      ← Coral Energy
warm-terracotta   ← Warm Terracotta
ocean-gradient    ← Ocean Gradient
charcoal-minimal  ← Charcoal Minimal
teal-exec         ← Teal Trust 的加强版（实际用的是 0F766E / 0D9488 / 3B82A0 / D97706 / B94A55）
berry-cream       ← Berry & Cream
sage-calm         ← Sage Calm
cherry-bold       ← Cherry Bold
```

`node build_template.js --palettes` 列出全部色值。
**权威取值以 `build_template.js` 的 `PALETTES` 为准**，本表仅供手写 `pptxgenjs` 时选色参考。

## 每一页的版面选项

**每页都要有视觉元素** —— 图片、图表、图标或图形。纯文字的页面没人记得住。

**版面选项：**
- 两栏（文字在左，插图在右）
- 图标 + 文字行（彩色圆圈里的图标，粗体标题，下方描述）
- 2x2 或 2x3 网格（一侧图片，另一侧内容块网格）
- 半出血图片（占满左侧或右侧），内容叠加其上

**数据展示：**
- 大数字指标卡（60–72pt 大数字，下方小标签）
- 对比栏（前后对比、优劣对比、并排选项）
- 时间轴或流程图（编号步骤、箭头）

**视觉打磨：**
- 节标题旁放彩色小圆圈图标
- 关键指标或标语用斜体强调文字

---

> **再次强调**：以上全部是**建议**。违反它们只是「不够好看」，
> 不会让交付失败。**唯一会让交付失败的是主文档的 `Avoid` 列表与门禁项。**
