#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""emit-layout-css.py —— 把版式签名展开成「可直接内联的 CSS 字面量」。

为什么需要这一步
----------------
签名里约有 60 个版式字段（fonts / body / heading / table / figure / footer），
在本脚本出现之前**没有任何代码消费它们**：只有 page / margins 一组被
apply-signature.py 读走，其余全靠模型手抄进 S2 的 HTML。抄漏一项成品就漂，
而 normalize / validate / content_assert 三道门禁只验结构与内容量、零版式断言
——全绿也查不出。本脚本是「签名 → CSS」的唯一消费入口。

边界（全部为实测结论，勿照抄旧文档）
------------------------------------
1. 引擎**不认** `text-indent`：写成 21pt / 28px / 2em / 带空格，产物里
   `w:ind` 与 `w:firstLine` 命中都是 0；只有 `margin-left` 会落成
   `<w:ind w:left="420"/>`（整段左缩进，不是首行缩进）。
   → 首行缩进由 apply-signature.py 后处理写入，本脚本**不产出该声明**，
     只在输出注释里提示，避免 S2 以为写了有效。
2. 引擎**不认** `font-family` 的中文部分：中文走 `w:eastAsia`，值恒取
   `convert.mjs --font`；`font-family` 只落到 `w:ascii` / `w:hAnsi`。
   → 字体只能由 --font / --font-latin 参数决定，本脚本**不产出字体族声明**，
     只在输出里给出建议命令行。
3. 引擎**丢弃** `var()` / `calc()` / `em` / `rem` / `%`：本脚本只产出
   pt、无单位倍数、十六进制色，全部是已展开的字面量。
4. `w:line` 的 auto 口径实测是 `字号pt × 20 × 倍数`（10.5pt × 1.0 → 210），
   **不是** OOXML 默认的 240 基准。assert_layout.py 用同一口径核对。

用法
----
    python emit-layout-css.py --signature general-doc
    python emit-layout-css.py --signature contract --format json
    python emit-layout-css.py --signature general-doc --override '{"body":{"fontSizePt":12}}'

--format
    css            （默认）带注释的 CSS 规则，S2 直接内联/拷进 <style>
    json           结构化：每项含值、单位、可达性、期望 twips，供上层程序读
    html-snippet   一段可直接粘进 HTML 的示例（内联 style）

退出码：0 成功 / 2 用法或签名错误
纯标准库；继承合并直接复用 signature_loader.resolve，不重造。
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# --- Windows embeddable Python（_pth）不把脚本目录放进 sys.path ---------------
# 与同目录 signature_loader.py / apply-signature.py 同一口径：显式前置自身目录。
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
# ---------------------------------------------------------------------------

from signature_loader import resolve as resolve_signature  # noqa: E402

PT_TO_TWIP = 20          # 1pt = 20 twips
PT_TO_HALFPT = 2         # 1pt = 2 half-points
MM_TO_TWIP = 1440 / 25.4  # 1mm = 56.6929 twips

# 引擎不可达的声明 → 谁负责补。写进 JSON 的 blockedBy，供上层做交付说明。
ENGINE_LIMITS = {
    "text-indent": "apply-signature.py（W4 后处理写 w:ind/@w:firstLine）",
    "font-family": "convert.mjs --font / --font-latin（中文走 w:eastAsia）",
    "margin-top": "apply-signature.py（引擎丢弃 w:before，段前距需后处理补）",
}


# ---- 格式化 ---------------------------------------------------------------

def _num(v) -> str:
    """10.5 -> '10.5'；12.0 -> '12'；1.8125 -> '1.8125'。"""
    if v is None:
        return ""
    f = float(v)
    if f.is_integer():
        return str(int(f))
    return f"{f:g}"


def _pt(v) -> str:
    return f"{_num(v)}pt"


def _halfpt_from_pt(pt) -> int:
    return int(round(float(pt) * PT_TO_HALFPT))


# Word 的对齐枚举里有 CSS 没有的值，直接输出就是无效声明（引擎丢弃）。
# 签名自己写了折中口径，这里按同一口径落成 CSS 能认的值，并在注释里点名，
# 免得 S2 以为「outside 生效了」。
CSS_ALIGN_ALIASES = {
    "outside": ("center", 'Word 的 outside（奇偶页外侧对齐）引擎不支持，签名 engineNote 已定「页码统一居中」'),
    "inside": ("center", 'Word 的 inside 引擎不支持，同 outside 折中为居中'),
    "both": ("justify", "Word 的 both 即 CSS 的 justify"),
    "start": ("left", "start 按左对齐落地"),
    "end": ("right", "end 按右对齐落地"),
}
VALID_CSS_ALIGN = {"left", "right", "center", "justify"}


def _align_css(value, notes: list):
    """把签名里的对齐值落成 CSS 合法值；不合法/平台特有值降级并记一条注释。"""
    if not value:
        return None
    v = str(value).strip()
    if v in VALID_CSS_ALIGN:
        return v
    if v in CSS_ALIGN_ALIASES:
        mapped, why = CSS_ALIGN_ALIASES[v]
        notes.append(f"{v} → {mapped}：{why}")
        return mapped
    notes.append(f"未知对齐值 {v!r} 已忽略")
    return None


# ---- 规则构建 -------------------------------------------------------------

def _body_decls(body: dict, notes: list) -> list:
    out = []
    if body.get("fontSizePt") is not None:
        out.append(("font-size", _pt(body["fontSizePt"])))
    if body.get("lineHeight") is not None:
        out.append(("line-height", _num(body["lineHeight"])))
    out.append(("margin-top", _pt(body.get("spaceBeforePt") or 0)))
    out.append(("margin-bottom", _pt(body.get("spaceAfterPt") or 0)))
    align = _align_css(body.get("align"), notes)
    if align:
        out.append(("text-align", align))
    return out


def _heading_decls(h: dict, notes: list) -> list:
    out = []
    if h.get("fontSizePt") is not None:
        out.append(("font-size", _pt(h["fontSizePt"])))
    if h.get("bold"):
        out.append(("font-weight", "bold"))
    # 未规定与规定为 0 要区分：gongwen 的 heading.hN 没有 spaceBeforePt，
    # 擅自按 0 输出等于凭空发明一条版式要求（assert 端会造成假 FAIL）。
    if "spaceBeforePt" in h:
        out.append(("margin-top", _pt(h["spaceBeforePt"])))
    if "spaceAfterPt" in h:
        out.append(("margin-bottom", _pt(h["spaceAfterPt"])))
    align = _align_css(h.get("align"), notes)
    if align:
        out.append(("text-align", align))
    return out


def _table_decls(table: dict, tag: str, notes: list) -> list:
    out = []
    if table.get("fontSizePt") is not None:
        out.append(("font-size", _pt(table["fontSizePt"])))
    if tag == "th" and table.get("headerBold"):
        out.append(("font-weight", "bold"))
    if tag == "th" and table.get("headerBackground"):
        out.append(("background-color", str(table["headerBackground"])))
    align = _align_css(table.get("cellAlign"), notes)
    if align:
        out.append(("text-align", align))
    return out


def _figure_decls(figure: dict, notes: list) -> list:
    out = []
    if figure.get("captionFontSizePt") is not None:
        out.append(("font-size", _pt(figure["captionFontSizePt"])))
    align = _align_css(figure.get("align"), notes)
    if align:
        out.append(("text-align", align))
    return out


def _footer_decls(footer: dict, notes: list) -> list:
    out = []
    if footer.get("fontSizePt") is not None:
        out.append(("font-size", _pt(footer["fontSizePt"])))
    align = _align_css(footer.get("align"), notes)
    if align:
        out.append(("text-align", align))
    return out


def build_model(sig: dict, override: dict | None, sig_id: str) -> dict:
    """把合并后的签名摊平成「规则列表 + 期望 twips + 可达性」。"""
    fonts = sig.get("fonts") or {}
    body = sig.get("body") or {}
    heading = sig.get("heading") or {}
    table = sig.get("table") or {}
    figure = sig.get("figure") or {}
    footer = sig.get("footer") or {}
    page = sig.get("page") or {}
    margins = sig.get("margins") or {}
    s3 = sig.get("s3") or {}
    align_notes: list = []

    rules = [
        {
            "key": "body",
            "selector": "p",
            "label": "正文",
            "fontEastAsia": fonts.get("body"),
            "fontLatin": fonts.get("bodyLatin"),
            "fontSizePt": body.get("fontSizePt"),
            "lineHeight": body.get("lineHeight"),
            "spaceBeforePt": body.get("spaceBeforePt") or 0,
            "spaceAfterPt": body.get("spaceAfterPt") or 0,
            "textIndentPt": body.get("textIndentPt"),
            "align": body.get("align"),
            "decls": _body_decls(body, align_notes),
        }
    ]

    for lvl in (1, 2, 3):
        h = heading.get(f"h{lvl}") or {}
        rules.append({
            "key": f"heading{lvl}",
            "selector": f"h{lvl}",
            "label": f"{lvl} 级标题",
            "fontEastAsia": fonts.get(f"heading{lvl}"),
            "fontLatin": fonts.get("headingLatin"),
            "fontSizePt": h.get("fontSizePt"),
            "spaceBeforePt": h.get("spaceBeforePt"),
            "spaceAfterPt": h.get("spaceAfterPt"),
            "bold": bool(h.get("bold")),
            "align": h.get("align"),
            "decls": _heading_decls(h, align_notes),
        })

    rules.append({
        "key": "tableCell",
        "selector": "td",
        "label": "表格单元格",
        "fontEastAsia": fonts.get("table"),
        "fontLatin": fonts.get("bodyLatin"),
        "fontSizePt": table.get("fontSizePt"),
        "align": table.get("cellAlign"),
        "decls": _table_decls(table, "td", align_notes),
    })
    rules.append({
        "key": "tableHeader",
        "selector": "th",
        "label": "表格表头",
        "fontEastAsia": fonts.get("table"),
        "fontLatin": fonts.get("bodyLatin"),
        "fontSizePt": table.get("fontSizePt"),
        "bold": bool(table.get("headerBold")),
        "backgroundColor": table.get("headerBackground"),
        "align": table.get("cellAlign"),
        "decls": _table_decls(table, "th", align_notes),
    })
    rules.append({
        "key": "figureCaption",
        "selector": "p.figure-caption",
        "label": "图注",
        "fontEastAsia": fonts.get("body"),
        "fontLatin": fonts.get("bodyLatin"),
        "fontSizePt": figure.get("captionFontSizePt"),
        "align": figure.get("align"),
        "decls": _figure_decls(figure, align_notes),
    })
    rules.append({
        "key": "footer",
        "selector": "p.footer",
        "label": "页脚",
        "fontEastAsia": fonts.get("footer"),
        "fontLatin": fonts.get("bodyLatin"),
        "fontSizePt": footer.get("fontSizePt"),
        "align": footer.get("align"),
        "template": footer.get("template"),
        "decls": _footer_decls(footer, align_notes),
    })

    # 每个规则补「可达性」与「期望 twips」，让上层不必自己换算。
    for r in rules:
        r["decls"] = [{"prop": p, "value": v,
                       "reachable": p not in ENGINE_LIMITS,
                       **({"blockedBy": ENGINE_LIMITS[p]} if p in ENGINE_LIMITS else {})}
                      for p, v in r["decls"]]
        if r.get("fontSizePt") is not None:
            r["expected"] = r.get("expected") or {}
            r["expected"]["szHalfPt"] = _halfpt_from_pt(r["fontSizePt"])
        if r.get("spaceBeforePt") is not None:
            r["expected"] = r.get("expected") or {}
            r["expected"]["beforeTwips"] = int(round(r["spaceBeforePt"] * PT_TO_TWIP))
        if r.get("spaceAfterPt") is not None:
            r["expected"] = r.get("expected") or {}
            r["expected"]["afterTwips"] = int(round(r["spaceAfterPt"] * PT_TO_TWIP))
        if r.get("lineHeight") is not None and r.get("fontSizePt") is not None:
            r["expected"] = r.get("expected") or {}
            r["expected"]["lineAuto"] = int(
                round(float(r["fontSizePt"]) * PT_TO_TWIP * float(r["lineHeight"]))
            )
            r["expected"]["lineRule"] = "auto"
        if r.get("textIndentPt") is not None:
            r["expected"] = r.get("expected") or {}
            r["expected"]["firstLineTwips"] = int(round(r["textIndentPt"] * PT_TO_TWIP))

    # convert.mjs 的 --font-size 是 half-points，签名以 s3.fontSizeHalfPt 为准，
    # 缺失时回退 body.fontSizeHalfPt，再回退 body.fontSizePt × 2。
    font_size_halfpt = (
        s3.get("fontSizeHalfPt")
        or body.get("fontSizeHalfPt")
        or (_halfpt_from_pt(body["fontSizePt"]) if body.get("fontSizePt") is not None else None)
    )

    page_geo = {
        "widthTwips": int(page.get("widthTwips") or 11906),
        "heightTwips": int(page.get("heightTwips") or 16838),
        "size": page.get("size"),
        "marginsTwips": {
            "top": int(margins.get("topTwips") or 0) or int(round(float(margins.get("topMm") or 0) * MM_TO_TWIP)),
            "bottom": int(margins.get("bottomTwips") or 0) or int(round(float(margins.get("bottomMm") or 0) * MM_TO_TWIP)),
            "left": int(margins.get("leftTwips") or 0) or int(round(float(margins.get("leftMm") or 0) * MM_TO_TWIP)),
            "right": int(margins.get("rightTwips") or 0) or int(round(float(margins.get("rightMm") or 0) * MM_TO_TWIP)),
            "header": int(margins.get("headerTwips") or 0) or int(round(float(margins.get("headerMm") or 0) * MM_TO_TWIP)),
            "footer": int(margins.get("footerTwips") or 0) or int(round(float(margins.get("footerMm") or 0) * MM_TO_TWIP)),
        },
        "toleranceMm": margins.get("toleranceMm"),
    }

    return {
        "signature": sig_id,
        "label": sig.get("label"),
        "domain": sig.get("domain"),
        "override": override,
        "rules": rules,
        "page": page_geo,
        "convertArgs": {
            "font": s3.get("font") or fonts.get("body"),
            "fontLatin": fonts.get("bodyLatin"),
            "fontSizeHalfPt": font_size_halfpt,
            "orientation": s3.get("orientation") or "portrait",
        },
        "unsupported": [{k: v} for k, v in ENGINE_LIMITS.items()],
        "alignNotes": align_notes,
    }


# ---- 渲染 -----------------------------------------------------------------

def _convert_command(model: dict, sig_id: str) -> str:
    a = model["convertArgs"]
    font = a.get("font") or "宋体"
    latin = a.get("fontLatin") or "Times New Roman"
    size = a.get("fontSizeHalfPt")
    return (
        "node SKILLs/office-base/s3/convert.mjs layout.html out.docx \\\n"
        f'  --font "{font}" --font-size {size} --font-latin "{latin}"'
    )


def _postprocess_command(sig_id: str) -> str:
    return (
        "python SKILLs/office-routing/scripts/apply-signature.py "
        f"out.docx final.docx --signature {sig_id}"
    )


def render_css(model: dict) -> str:
    sig_id = model["signature"]
    a = model["convertArgs"]
    lines = []
    lines.append(f"/* ===== {sig_id}（{model.get('label') or ''}）版式 —— 由 emit-layout-css.py 生成，勿手改 ===== */")
    lines.append("/* 只含引擎能落地的字面量：pt / 无单位倍数 / 十六进制色。")
    lines.append("   CSS 变量、calc()、em、rem、% 一律不产出（引擎静默丢弃）。 */")

    for r in model["rules"]:
        decls = "; ".join(f'{d["prop"]}: {d["value"]}' for d in r["decls"])
        lines.append(f'{r["selector"]} {{ {decls}; }}')

    lines.append("")
    lines.append("/* ---- 三处必须知道的机制缺口（写了也是误导，故本文件不产出） ---- */")
    lines.append("/* 1) 首行缩进：引擎不认该声明（实测 w:ind / w:firstLine 命中 0），")
    lines.append(f'      由 apply-signature.py 后处理写入 {_num(model["rules"][0]["textIndentPt"])}pt'
                 f'（{model["rules"][0]["expected"]["firstLineTwips"]} twips）。S2 不要自己写该声明。 */')
    lines.append("/* 2) 字体：字体族声明对中文无效（中文走 w:eastAsia，恒取 --font），")
    lines.append("      所以本文件不产出字体族；字体只由下面的命令行参数决定。 */")
    lines.append("/* 3) 段前距：引擎丢弃 w:before，margin-top 仅在 align 简写时偶然落地，")
    lines.append("      签名里的 spaceBefore 以 apply-signature.py 后处理为准。 */")
    lines.append("")
    lines.append("/* ---- 建议的转换命令（--font-size 是 half-points） ---- */")
    lines.append("/*")
    lines.append(_convert_command(model, sig_id))
    lines.append("   # 再补页面几何 + 首行缩进：")
    lines.append("   " + _postprocess_command(sig_id))
    lines.append(f'   # --font-size {a.get("fontSizeHalfPt")} = {_num((a.get("fontSizeHalfPt") or 0) / 2)}pt')
    lines.append("*/")
    return "\n".join(lines) + "\n"


def render_html_snippet(model: dict) -> str:
    sig_id = model["signature"]
    a = model["convertArgs"]
    by_key = {r["key"]: r for r in model["rules"]}

    def style_of(key: str) -> str:
        r = by_key.get(key)
        if not r:
            return ""
        return "; ".join(f'{d["prop"]}:{d["value"]}' for d in r["decls"])

    body_style = style_of("body")
    return "\n".join([
        f"<!-- {sig_id} 版式示例：由 emit-layout-css.py 生成，style 已是字面量，可直接改文案 -->",
        f'<h1 style="{style_of("heading1")}">一、一级标题</h1>',
        f'<p style="{body_style}">正文段落。首行缩进不在这里写，由 apply-signature.py 后处理补。</p>',
        f'<h2 style="{style_of("heading2")}">（一）二级标题</h2>',
        f'<p style="{body_style}">正文段落。</p>',
        f'<h3 style="{style_of("heading3")}">1. 三级标题</h3>',
        f'<p style="{body_style}">正文段落。</p>',
        '<table><tr>'
        f'<th style="{style_of("tableHeader")}">表头</th>'
        f'<th style="{style_of("tableHeader")}">表头</th>'
        '</tr><tr>'
        f'<td style="{style_of("tableCell")}">单元格</td>'
        f'<td style="{style_of("tableCell")}">单元格</td>'
        '</tr></table>',
        f'<p class="figure-caption" style="{style_of("figureCaption")}">图 1 图注</p>',
        "",
        f"<!-- 转换：{_convert_command(model, sig_id).replace(chr(10), ' ')} -->",
        f"<!-- 补几何：{_postprocess_command(sig_id)} -->",
        f'<!-- --font-size {a.get("fontSizeHalfPt")} = half-points -->',
    ]) + "\n"


# ---- CLI ------------------------------------------------------------------

def main() -> int:
    # nextclaw-mod 2026-12-02: GBK 控制台打印中文结果会 UnicodeEncodeError 假失败，统一 UTF-8。
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    ap = argparse.ArgumentParser(
        description="把版式签名展开成已展开字面量的 CSS（S2 直接内联，消除手抄）"
    )
    ap.add_argument("--signature", required=True,
                    help="signature id：general-doc / contract / bid / gongwen")
    ap.add_argument("--override", default=None,
                    help='JSON 补丁，如 \'{"body":{"fontSizePt":12}}\'（与 assert_layout 同一口径）')
    ap.add_argument("--format", default="css", choices=("css", "json", "html-snippet"),
                    help="css（默认）/ json / html-snippet")
    args = ap.parse_args()

    override = None
    if args.override:
        try:
            override = json.loads(args.override)
        except json.JSONDecodeError as e:
            print(f"--override 不是合法 JSON：{e}", file=sys.stderr)
            return 2
        if not isinstance(override, dict):
            print("--override 顶层必须是 JSON 对象", file=sys.stderr)
            return 2

    try:
        sig = resolve_signature(args.signature, override)
    except Exception as e:  # SignatureError 及子类
        print(f"加载签名失败：{type(e).__name__}: {e}", file=sys.stderr)
        return 2

    # override 里可能只改 body.fontSizePt 而没同步 fontSizeHalfPt / s3.fontSizeHalfPt，
    # 那会让 convert 命令与 CSS 打架。这里做一次一致性校正：只要 override 动了
    # body.fontSizePt，就按新值重算 half-pt 通道。
    if isinstance(override, dict) and isinstance(override.get("body"), dict) \
            and "fontSizePt" in override["body"]:
        new_pt = override["body"]["fontSizePt"]
        sig.setdefault("body", {})["fontSizeHalfPt"] = _halfpt_from_pt(new_pt)
        s3 = sig.setdefault("s3", {})
        # 只有当 override 没显式指定 s3.fontSizeHalfPt 时才跟着走
        if not isinstance(override.get("s3"), dict) or "fontSizeHalfPt" not in override["s3"]:
            s3["fontSizeHalfPt"] = _halfpt_from_pt(new_pt)

    model = build_model(sig, override, args.signature)

    if args.format == "json":
        print(json.dumps(model, ensure_ascii=False, indent=2))
    elif args.format == "html-snippet":
        sys.stdout.write(render_html_snippet(model))
    else:
        sys.stdout.write(render_css(model))
    return 0


if __name__ == "__main__":
    sys.exit(main())
