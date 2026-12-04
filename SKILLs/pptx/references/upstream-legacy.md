# 上游遗留内容（本机不适用，仅供换环境参考）

> **本文是 `pptx/SKILL.md` 的附录。这里的三块内容在本客户端均不适用。**
>
> 保留它们是因为上游原文有溯源价值（换到有 LibreOffice + Poppler 的环境时仍可查判据），
> 但**通读主文档时不需要它们**。
>
> **本机不成立的前提**：上游假设有 `soffice` + `pdftoppm`，走
> `soffice → PDF → pdftoppm → 图片` 这条 QA 链。**客户机上两者都不存在、也装不上。**
> 本机视觉复核走 `scripts/render_preview.ps1`（PowerPoint COM → WPS COM → Edge 兜底），
> 前两档是**本体渲染**（由 PowerPoint / WPS 自己排版，不存在字体替换问题）。

---

## 一、上游西文安全字体表

> ⚠️ **本机不适用**：本机无 `soffice`，视觉复核走 COM 本体渲染，不存在字体替换。
> 下表只在你换到有 LibreOffice 的环境、且 QA 走 `soffice → pdftoppm` 那条链时才成立。

- **Safe fonts** (render true-to-width in QA *and* ship with Office): **Arial, Calibri, Cambria,
  Times New Roman, Courier New, Bookman Old Style, Century Schoolbook**.
  Use these for body text and anything where fit matters.
- **Headers with personality at zero QA risk**: pair a safe-list serif header (Cambria,
  Bookman Old Style, Century Schoolbook) with a safe-list sans body (Calibri or Arial).
  You get visual contrast without giving up reliable overflow checks.
- **If the user asks for a font outside the safe list** (e.g. Georgia or Trebuchet MS):
  use it where the user asked, but size those containers with extra slack (~10%) and
  don't trust QA text-fit on those elements — the preview of that font is approximate.
  If the user hasn't specified, prefer safe-list fonts for body text.
- **QA-unreliable fonts** (substitute has different widths — overflow checks can be wrong):
  Georgia, Trebuchet MS, Impact, Arial Black, Garamond, Consolas, Palatino Linotype.
  Calibri Light substitution varies by environment; treat as QA-unreliable.
  Fine for titles/accents with slack; don't trust QA text-fit on these.
- **Never default to Aptos** — Office's post-2023 default has no metric-compatible substitute
  here *and* is missing from older Office installs, so it's unreliable on both ends.

> **为什么这张表在本机没用**：它整条推理的前提是「QA 用 LibreOffice 渲染，LibreOffice 会替换
> 它没有的字体，替换字体的宽度不同，所以溢出判定可能失真」。
> 本机不走 LibreOffice，走 PowerPoint / WPS 本体渲染 —— **字体替换问题根本不会发生**。
> 继续照抄这张表会让模型无谓地避开一批正常字体，而且它 7 个字体全是西文，
> 对中文 PPT 没有任何指引（中文字体指引见主文档「Typography / 中文字体」节）。

## 二、上游用户可见缺陷清单

> 本机复核照此逐条看（中文汇总版在主文档 `Visual QA` 节末尾，这里是上游英文原版，内容一致）。

- **Text overflow or text cut off at a box or slide boundary — check this first.**
  It is the most common failure.
- Overlapping elements (text through shapes, lines through words, stacked elements)
- Source citations or footers colliding with content above
- Elements too close (< 0.3" gaps) or cards/sections nearly touching
- Uneven gaps (large empty area in one place, cramped in another)
- Insufficient margin from slide edges (< 0.5")
- Columns or similar elements not aligned consistently
- Low-contrast text (e.g., light gray text on cream-colored background)
- Template decoration mispositioned after text replacement — e.g., a title underline
  positioned for one line length but the replacement wraps to two
- Low-contrast icons (e.g., dark icons on dark backgrounds without a contrasting circle)
- Text boxes too narrow causing excessive wrapping
- Titles at different heights, or chart labels that look different from chart to chart,
  across slides
- A word or number broken across two lines — a word split mid-word, or a figure separated
  from its unit
- Leftover placeholder content

## 三、Converting to Images（上游路径）

> ⚠️ **本客户端不要用 `soffice` / `pdftoppm`**：本机两者都不存在。
> 要出图请走 `scripts/render_preview.ps1`（见主文档 `Visual QA` 节）。

上游原文（有 LibreOffice + Poppler 时）：

```bash
python scripts/office/soffice.py --headless --convert-to pdf output.pptx
pdftoppm -jpeg -r 150 output.pdf slide
```

逐张看图。**本机不走这条路**，理由同上：没有 `soffice`，也没有 `pdftoppm`。

---

## 换环境时怎么用本文

如果你确实在**有 LibreOffice + Poppler** 的环境里：

1. 上面的字体表重新生效（QA 走 `soffice` 渲染，字体替换问题回来了）。
2. `Converting to Images` 那段命令可用。
3. 缺陷清单两边都适用，不分环境。

**本机环境**：字体表不适用（改看主文档的中文字体节），转图走 `render_preview.ps1`，
缺陷清单照用。