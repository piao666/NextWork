#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""apply-signature.py —— 把 signature 的版式写进 docx（页面几何 + 标题字体 + 分页 + 首行缩进 + 段距 + 标题字号）。

为什么需要这一步
----------------
引擎（office-base/s3/convert.mjs → html-to-docx）有六件事**在 S2 层没有任何通道**：

1. **页面几何**：纸张与页边距是写死的（A4 11906×16838 twips，页边距
   1440/1440/1797/1797，页眉 850，页脚 992 → 版心恒为 8312×13958 twips
   = 146.61×246.20mm）。公文（GB/T 9704）要求 37/35/28/26mm、版心 156×225mm；
   标书要左边距 ≥28mm。引擎不读 CSS 的 @page。
2. **标题字体**：convert.mjs 的 heading1/2/3 写死 `font:'黑体'`，没有参数可改。
   公文要「黑体一、/ 楷体（一）/ 仿宋加粗 1.」，合同三级都要宋体，全落不了地。
3. **首行缩进**：2026-12-01 实测确认引擎**根本不产出 `w:firstLine`**：
   写 `text-indent:21pt / 28px / 2em` 全部 0 命中；只有 `margin-left:21pt` 落地，
   而它产出的是 `<w:ind w:left="420"/>`（整段左缩进，不是首行缩进）。
   中文「首行缩进 2 字」在 S2 层无通道（rules/engine-constraints.md 里
   「text-indent ✅ 支持」那条是错的）。

4. **标题前分页**：引擎不认 CSS `page-break-before`，标书「一级章节另起页」
   只能后处理写 `w:pageBreakBefore`（`heading.hN.pageBreakBefore`）。
5. **段距**：`convert.mjs:264-266` 把 heading spacing 写死（h1 240/120、h2 200/100、
   h3 160/80），且正文被强加 120 twips（6pt）；`margin-top` 完全不落地。
6. **标题字号**：`convert.mjs:264-266` 把 heading fontSize 写死成 32 / 28 / 26
   （16 / 14 / 13pt），没有参数可改。公文三级标题**都是三号 16pt**（32/32/32，
   靠字体区分层级），合同条款一律 12pt；S2 不给每段写内联 `font-size` 时，
   成品直接是 16/14/13pt，`assert_layout.py` 报
   `[FAIL] size heading2 expected: 32, actual: [28]`。

执行顺序（重要）
----------------
本脚本**必须跑在 convert.mjs 之后**（convert 内含 normalize → validate →
content_assert 三道门禁）。postprocess.mjs 的 fixEastAsiaFont 对「已有显式
`w:eastAsia`」的 rFonts 尊重原值不动，所以这里写进 styles.xml 的标题字体不会被
它覆盖——前提是不把本脚本插到 convert 之前（那样字体会被引擎重写）。

本脚本改完会自己重跑 normalize → validate → content_assert，全绿才算成功。

边界
----
- 只处理「全文只有一个 sectPr」的情形（引擎输出就是这种）；多于一个直接报错，
  不猜用户想改哪一节
- 逐条目覆写 zip，**绝不调 remove**（JSZip 的 remove('word/') 会递归删光）
- 不无差别加缩进/段距/字号：表格单元格、空段、图注/表注、居中/右对齐段一律跳过
  （见 `classify_paragraph`）；标题字号只写 `heading` 类段落，绝不碰正文
- 幂等：字号/段距/缩进重复跑不会重复写（已一致则跳过），可安全对同一产物复跑
- 保留 `<w:outlineLvl>` 不动（h1 语义要留给导航窗格 / 目录）
- 不依赖 python-docx（它会静默丢元素）；只用 lxml

用法
----
    python apply-signature.py <in.docx> <out.docx> --signature gongwen
    python apply-signature.py <in.docx> <out.docx> --signature gongwen --no-gates
    python apply-signature.py <in.docx> <out.docx> --margins 37,35,28,26
    python apply-signature.py <in.docx> <out.docx> --signature gongwen --no-indent
    python apply-signature.py <in.docx> <out.docx> --signature gongwen --no-heading-size
    python apply-signature.py <in.docx> <out.docx> --signature bid --override '{"margins":{"topMm":30}}'
    python apply-signature.py <in.docx> <out.docx> --signature bid --override patch.json

--signature 走 `signature_loader.resolve()`：extends 继承链已深合并，所以 contract /
bid 能取到只声明在 general-doc 里的字段（figure、table 等）。--override 是补丁
（JSON 字符串或 .json 文件路径），深合并到合并后的签名上，为双通道预留。
--margins 是**只改页边距**的快捷方式（上,下,左,右 mm），与 --override 可叠加，
优先于 --override。
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path

from lxml import etree

HERE = Path(__file__).resolve().parent
SKILL_DIR = HERE.parent                     # SKILLs/office-routing
SKILLS_ROOT = SKILL_DIR.parent              # SKILLs
OFFICE_BASE = SKILLS_ROOT / "office-base"

# signature_loader.py 与本文件同目录（W1 新建，纯标准库，本脚本只 import 不改）
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from signature_loader import SignatureError, resolve  # noqa: E402

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{%s}" % W_NS
TWIP_PER_MM = 1440 / 25.4
TWIP_PER_PT = 20

SIGNATURE_DIR = SKILL_DIR / "signatures"

# pPr 子元素序（CT_PPr，与 normalize_ooxml.py 的 PPR 表一致）。插入必须遵守，
# 否则 validate.py 的 XSD 门禁会先炸——虽然 normalize 会重排，但 --no-gates 时没有它兜底。
PPR_ORDER = [
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr", "widowControl",
    "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs", "suppressAutoHyphens",
    "kinsoku", "wordWrap", "overflowPunct", "topLinePunct", "autoSpaceDE",
    "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid", "spacing", "ind",
    "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc", "textDirection",
    "textAlignment", "textboxTightWrap", "outlineLvl", "divId", "cnfStyle", "rPr",
    "sectPr", "pPrChange",
]

# rPr 子元素序里 rFonts 之前只有 rStyle（CT_RPr）；sz / szCs 在 b / bCs / i / iCs 之后
RPR_ORDER_HEAD = ["rStyle", "rFonts"]
RPR_ORDER_HEAD_SZ = ["rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps",
                     "strike", "dstrike", "outline", "shadow", "emboss", "imprint",
                     "noProof", "snapToGrid", "vanish", "webHidden", "color", "spacing",
                     "w", "kern", "position", "sz", "szCs"]

HEADING_STYLE_RE = re.compile(r"^Heading([1-9])$")


def mm2twip(mm: float) -> int:
    return int(round(float(mm) * TWIP_PER_MM))


def twip2mm(v: int) -> float:
    return round(int(v) / TWIP_PER_MM, 2)


def pt2twip(pt: float) -> int:
    return int(round(float(pt) * TWIP_PER_PT))


# ---------------------------------------------------------------------------
# 签名加载
# ---------------------------------------------------------------------------

def load_signature(sig_id: str, override: dict | None = None) -> dict:
    """加载 + 合并 extends 继承链（再叠 --override 补丁）。

    走 signature_loader.resolve()，不再自己 json.load：子签名（contract / bid）
    只声明差异字段，父签名（general-doc）的 fonts / figure / table 由 loader 下发。
    """
    try:
        return resolve(sig_id, override)
    except SignatureError as exc:
        raise SystemExit(str(exc)) from exc


def parse_override(raw: str | None) -> dict | None:
    """--override 接受 JSON 字符串或 .json 文件路径。"""
    if not raw:
        return None
    text = raw
    candidate = Path(raw)
    if candidate.is_file():
        text = candidate.read_text(encoding="utf-8")
    try:
        patch = json.loads(text)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"--override 不是合法 JSON：{exc}") from exc
    if not isinstance(patch, dict):
        raise SystemExit("--override 的顶层必须是 JSON 对象")
    return patch


def resolve_geometry(sig: dict, margins_override: str | None) -> dict:
    """返回 twips 口径的几何：page_w/h、top/bottom/left/right/header/footer。

    margins 里 `*Mm` 与 `*Twips` 成对出现时，**以 Mm 为准**（Mm 是规范来源，
    Twips 只是预计算缓存；两套签名里换算误差均 < 1 twip）。这条规则让
    `--override '{"margins":{"topMm":30}}'` 真正生效——否则 Twips 会盖掉它。
    """
    page = sig.get("page") or {}
    m = sig.get("margins") or {}

    def pick(key: str, fallback: int) -> int:
        mm = m.get(key + "Mm")
        if mm is not None:
            return mm2twip(mm)
        return int(m.get(key + "Twips") or fallback)

    geo = {
        "page_w": int(page.get("widthTwips") or 11906),
        "page_h": int(page.get("heightTwips") or 16838),
        "top": pick("top", 1440),
        "bottom": pick("bottom", 1440),
        "left": pick("left", 1797),
        "right": pick("right", 1797),
        "header": pick("header", 850),
        "footer": pick("footer", 992),
    }
    if margins_override:
        parts = [p.strip() for p in margins_override.split(",")]
        if len(parts) != 4:
            raise SystemExit("--margins 需要 4 个数：上,下,左,右（mm）")
        top, bottom, left, right = (mm2twip(float(p)) for p in parts)
        geo.update({"top": top, "bottom": bottom, "left": left, "right": right})
    return geo


# ---------------------------------------------------------------------------
# 1) 页面几何：sectPr 的 pgSz / pgMar
# ---------------------------------------------------------------------------

def patch_sectpr(document_xml: bytes, geo: dict) -> tuple[bytes, dict]:
    """改 pgSz / pgMar 数值；返回新 XML 与实际写入值。"""
    root = etree.fromstring(document_xml)
    sect_prs = root.findall(".//" + W + "sectPr")
    # 排除段落属性里的 sectPr（分节符），只认 body 直属的那一个
    body = root.find(W + "body")
    body_sectprs = [el for el in body.findall(W + "sectPr")] if body is not None else []
    if len(sect_prs) > 1 and not body_sectprs:
        raise SystemExit(
            f"文档含 {len(sect_prs)} 个 sectPr（分节符），本脚本只处理单一节；"
            "请人工确认要改哪一节。"
        )
    sect = body_sectprs[0] if body_sectprs else (sect_prs[0] if sect_prs else None)
    if sect is None:
        raise SystemExit("文档没有 sectPr，无法写页面几何。请确认输入是 convert.mjs 的产物。")

    pg_sz = sect.find(W + "pgSz")
    if pg_sz is None:
        pg_sz = etree.SubElement(sect, W + "pgSz")
        # pgSz 在 sectPr 里必须排在 pgMar 之前（XSD sequence）
        sect.remove(pg_sz)
        sect.insert(0, pg_sz)
    pg_sz.set(W + "w", str(geo["page_w"]))
    pg_sz.set(W + "h", str(geo["page_h"]))

    pg_mar = sect.find(W + "pgMar")
    if pg_mar is None:
        pg_mar = etree.SubElement(sect, W + "pgMar")
    for key in ("top", "bottom", "left", "right", "header", "footer"):
        pg_mar.set(W + key, str(geo[key]))

    out = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    return out, geo


# ---------------------------------------------------------------------------
# 2) 标题字体：styles.xml 的 Heading1/2/3
# ---------------------------------------------------------------------------

def heading_font_map(sig: dict) -> dict[int, dict]:
    """从签名取 h1/h2/h3 的东亚字形与西文字形。

    东亚字形：fonts.headingN（规范字段名），缺省回退 heading.hN.font，再回退 fonts.body。
    西文字形：fonts.headingLatin（缺省 Arial）。
    """
    fonts = sig.get("fonts") or {}
    heading = sig.get("heading") or {}
    latin = fonts.get("headingLatin") or "Arial"
    body_font = fonts.get("body")
    out = {}
    for level in (1, 2, 3):
        east = fonts.get(f"heading{level}") or (heading.get(f"h{level}") or {}).get("font") or body_font
        out[level] = {"eastAsia": east, "latin": latin}
    return out


def _ordered_insert(parent, child, order: list[str]) -> None:
    """按 XSD 顺序把 child 插进 parent（同序已有元素之后）。"""
    name = etree.QName(child).localname
    idx = order.index(name) if name in order else len(order)
    for i, existing in enumerate(parent):
        existing_name = etree.QName(existing).localname
        existing_idx = order.index(existing_name) if existing_name in order else len(order)
        if existing_idx > idx:
            parent.insert(i, child)
            return
    parent.append(child)


def patch_heading_styles(styles_xml: bytes, font_map: dict[int, dict] | None = None,
                         spacing_map: dict | None = None,
                         size_map: dict | None = None) -> tuple[bytes, list[dict]]:
    """写 styles.xml 里 headingN 样式的 w:rFonts / w:sz / w:spacing。

    三件事各自独立开关（传 None 即该项不动），**不动** pPr 里的 keepNext /
    outlineLvl / keepLines，也不动加粗（b 由 convert.mjs 的 heading 配置决定）。

    为什么样式级也要改：Word 里「直接格式」优先于「样式」，但只写段落级会让
    styles.xml 与 document.xml 长期打架（同一文档里两套来源），且未跑后处理
    的段落会落回写死值（段距 200/160、字号 28/26）。两处写成一致值，来源唯一。
    """
    root = etree.fromstring(styles_xml)
    applied: list[dict] = []
    for style in root.findall(W + "style"):
        style_id = style.get(W + "styleId") or ""
        m = HEADING_STYLE_RE.match(style_id)
        if not m:
            continue
        level = int(m.group(1))
        rpr = style.find(W + "rPr")
        if rpr is None:
            rpr = etree.SubElement(style, W + "rPr")

        record = {"style": style_id}

        target = (font_map or {}).get(level)
        if target:
            rfonts = rpr.find(W + "rFonts")
            if rfonts is None:
                rfonts = etree.Element(W + "rFonts")
                _ordered_insert(rpr, rfonts, RPR_ORDER_HEAD_SZ)
            # 主题字体引用优先级高于显式属性，会把设定整个盖掉 → 先删掉
            for attr in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
                rfonts.attrib.pop(W + attr, None)
            record["before"] = {
                "eastAsia": rfonts.get(W + "eastAsia"),
                "ascii": rfonts.get(W + "ascii"),
                "hAnsi": rfonts.get(W + "hAnsi"),
            }
            rfonts.set(W + "eastAsia", target["eastAsia"])
            rfonts.set(W + "ascii", target["latin"])
            rfonts.set(W + "hAnsi", target["latin"])
            record["after"] = {"eastAsia": target["eastAsia"], "ascii": target["latin"],
                               "hAnsi": target["latin"]}

        if size_map is not None:
            half = size_map.get(level)
            if half is not None:
                sz_el = rpr.find(W + "sz")
                record["sizeBefore"] = sz_el.get(W + "val") if sz_el is not None else None
                record["sizeAfter"] = half
                for tag in ("sz", "szCs"):
                    node = rpr.find(W + tag)
                    if node is None:
                        node = etree.Element(W + tag)
                        _ordered_insert(rpr, node, RPR_ORDER_HEAD_SZ)
                    node.set(W + "val", str(half))

        if spacing_map is not None:
            sp = spacing_map["heading"].get(level) or {}
            b, a = sp.get("before"), sp.get("after")
            if b is not None or a is not None:
                ppr = style.find(W + "pPr")
                if ppr is None:
                    ppr = etree.Element(W + "pPr")
                    style.insert(0, ppr)
                sp_el = ppr.find(W + "spacing")
                if sp_el is None:
                    sp_el = etree.Element(W + "spacing")
                    _ordered_insert(ppr, sp_el, PPR_ORDER)
                record["spacingBefore"] = {"before": sp_el.get(W + "before"),
                                           "after": sp_el.get(W + "after")}
                record["spacingAfter"] = {"before": b, "after": a}
                if b is not None:
                    sp_el.set(W + "before", str(b))
                if a is not None:
                    sp_el.set(W + "after", str(a))

        if len(record) > 1:
            applied.append(record)
    out = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    return out, applied


# ---------------------------------------------------------------------------
# 3) + 4) 段落级：首行缩进 / 标题前分页
# ---------------------------------------------------------------------------

def _resolve_indent_pt(sig: dict, level: int | None) -> float:
    """标题层级 → 首行缩进（pt）。

    取值顺序：heading.hN.textIndentPt → headingLevelMap 指向的 clause.hN.textIndentPt
    → 0（顶格，不写 w:ind）。

    合同没有独立 heading 节，条款层级即标题层级，靠 `headingLevelMap` 把
    heading1/2/3 指到 clause.h1/2/3（gongwen 的 heading.hN 自带 textIndentPt=32）。
    """
    heading = sig.get("heading") or {}
    node = heading.get(f"h{level}") or {}
    if "textIndentPt" in node:
        return float(node["textIndentPt"])
    mapped = (sig.get("headingLevelMap") or {}).get(f"heading{level}")
    if mapped:
        cursor = sig
        for part in str(mapped).split("."):
            cursor = (cursor or {}).get(part) if isinstance(cursor, dict) else None
        if isinstance(cursor, dict) and "textIndentPt" in cursor:
            return float(cursor["textIndentPt"])
    return 0.0


def _body_indent_pt(sig: dict) -> float:
    body = sig.get("body") or {}
    value = body.get("textIndentPt")
    return float(value) if value is not None else 0.0


# ---------------------------------------------------------------------------
# 段距（w:spacing/@w:before / @w:after）
#
# 引擎的两个毛病（W2 / 主代理串联实跑已核实）：
#   1. convert.mjs:264-266 把 heading spacing 写死：h1 240/120、h2 200/100、h3 160/80。
#      general-doc 签名要求 h2 **240/120**、h3 **120/120**（h1 恰好一致），于是
#      「12pt 段前」实测成 200（10pt）。合同的条款层级（clause.hN）也一律对不上。
#   2. 正文 spaceAfterPt=0，但引擎给每段写了 120 twips（6pt）。
#   3. margin-top 完全不落地（w:before 缺失），段前距在 S2 层无通道。
#
# 「未规定」≠「规定为 0」——这是 W2 代理踩过的坑：gongwen 的 heading.hN 根本没有
# spaceBeforePt / spaceAfterPt 字段，按 0 兜底会造出「应为 0 twips」的假期望。
# 所以这里一律用 `"x" in node` 判存在，缺失就 SKIP（不写、也不写 0）。
# general-doc 的 body **显式写 0**，那是真 0，要真的写进 XML。
# ---------------------------------------------------------------------------

def _spacing_of_node(node: dict | None, before_key: str, after_key: str) -> dict:
    """从签名节点取段距（pt）→ twips；字段不存在返回 None（= SKIP，不是 0）。"""
    node = node or {}
    out = {}
    for name, key in (("before", before_key), ("after", after_key)):
        out[name] = pt2twip(node[key]) if key in node and node[key] is not None else None
    return out


def _resolve_heading_node(sig: dict, level: int) -> dict:
    """标题层级 → 承载字号/段距/缩进的签名节点（唯一来源）。

    优先级（2026-12-01 修正）：
      1. **headingLevelMap 显式映射优先**。合同声明 heading1→clause.h1，意即
         「条款层级即标题层级，一切版式以 clause.hN 为准」。此前实现只在
         heading.hN 缺段距字段时才回退，导致字号仍取继承自 general-doc 的
         16/14/13pt —— 正是 contract.json 里警告的「第一条比正文大 4pt」。
         映射是整节点路由，不是逐字段兜底。
      2. 无映射时用 heading.hN（general-doc / bid / gongwen）。

    注意：本函数同时供字号、段距、缩进三处取值，改这里三处一起生效，
    这是「一个文件里只有一个来源」的保证。
    """
    heading = sig.get("heading") or {}
    node = heading.get(f"h{level}") or {}
    mapped = (sig.get("headingLevelMap") or {}).get(f"heading{level}")
    if mapped:
        cursor = sig
        for part in str(mapped).split("."):
            cursor = (cursor or {}).get(part) if isinstance(cursor, dict) else None
        if isinstance(cursor, dict) and cursor:
            return cursor
    return node


def resolve_spacing(sig: dict) -> dict:
    """签名 → 段距表（twips；None = 签名未规定，SKIP）。

    gongwen 的 heading 全为 None，正是「不该写」的情形。
    """
    body = sig.get("body") or {}
    table = {
        "body": _spacing_of_node(body, "spaceBeforePt", "spaceAfterPt"),
        "heading": {n: _spacing_of_node(_resolve_heading_node(sig, n),
                                        "spaceBeforePt", "spaceAfterPt")
                    for n in (1, 2, 3)},
    }
    return table


# ---------------------------------------------------------------------------
# 标题字号（w:sz / w:szCs，half-point）
#
# 引擎的毛病：convert.mjs:264-266 把 heading fontSize 写死成 32 / 28 / 26
# （16pt / 14pt / 13pt），且没有参数可改。这对 general-doc 恰好勉强够用，
# 但 gongwen 国标要求三级标题**都是 16pt**（靠字体区分层级，不靠字号），
# 合同的条款层级则一律 12pt。S2 若没给每段写内联 font-size，就会直接露馅：
#   [FAIL] size heading2  expected: 32  actual: [28]
# 而 emit-layout-css.py 推荐的正是「样式里给规则」，模型未必每段都内联，
# 所以必须由后处理兜底，不能靠模型自觉。
#
# 「未规定」≠「规定为 0」：签名缺 fontSizePt 就 SKIP（不写、也不猜）。
# ---------------------------------------------------------------------------

def resolve_heading_sizes(sig: dict) -> dict[int, int | None]:
    """签名 → 各级标题字号（half-point；None = 签名未规定，SKIP）。

    取值口径与段距/缩进一致（均经 _resolve_heading_node）：有 headingLevelMap
    显式映射时优先整节点取映射目标（合同为 clause.hN）；无映射才取 heading.hN。
    """
    out: dict[int, int | None] = {}
    for level in (1, 2, 3):
        node = _resolve_heading_node(sig, level)
        pt = node.get("fontSizePt") if isinstance(node, dict) else None
        out[level] = int(round(float(pt) * 2)) if pt is not None else None
    return out


def _page_break_levels(sig: dict) -> set[int]:
    heading = sig.get("heading") or {}
    levels = set()
    for level in (1, 2, 3):
        if (heading.get(f"h{level}") or {}).get("pageBreakBefore") is True:
            levels.add(level)
    return levels


def _has_text(p_el) -> bool:
    return bool("".join(t.text or "" for t in p_el.iter(W + "t")).strip())


def _min_run_half_pt(p_el) -> float | None:
    """段落里最小的显式字号（half-point）；没有显式 sz 时返回 None。"""
    sizes = []
    for sz in p_el.iter(W + "sz"):
        val = sz.get(W + "val")
        if val is not None:
            try:
                sizes.append(float(val))
            except ValueError:
                pass
    return min(sizes) if sizes else None


def _dominant_body_half_pt(body) -> float | None:
    """文档里「正文段」的主导字号（half-point），用于识别图注/注这类小字段。

    为什么不拿签名 body.fontSizeHalfPt 当阈值：那是循环论证——文档实际字号
    可以不是签名值（例如用 --font-size 21 生成一份 gongwen 样本，签名字号是
    32，于是每一段正文都会被判成「小字」而漏掉缩进与段距）。这里只统计文档
    自身：无 pStyle、有文本、不在表格里、非居中/右对齐的段落，取出现最多的
    显式 w:sz。没有显式 sz 时返回 None，此时不启用 smalltext 判定。
    """
    counts: dict[float, int] = {}
    for p_el in body.iter(W + "p"):
        style = p_el.find(f"{W}pPr/{W}pStyle")
        if style is not None:
            continue
        parent = p_el.getparent()
        in_tc = False
        while parent is not None:
            if etree.QName(parent).localname == "tc":
                in_tc = True
                break
            parent = parent.getparent()
        if in_tc or not _has_text(p_el):
            continue
        jc = p_el.find(f"{W}pPr/{W}jc")
        if jc is not None and (jc.get(W + "val") or "") in ("center", "right", "end"):
            continue
        sz = _min_run_half_pt(p_el)
        if sz is not None:
            counts[sz] = counts.get(sz, 0) + 1
    if not counts:
        return None
    return max(counts, key=lambda k: (counts[k], k))


def classify_paragraph(p_el, sig: dict, body_half_pt: float | None = None) -> tuple[str, int | None]:
    """判断段落类型 → (kind, headingLevel)。

    kind 取值：
      headingN   标题段（pStyle=HeadingN）
      table      表格单元格内的段落
      empty      空段
      figure     含 drawing 的图片段
      caption    图注 / 表注 / 居中·右对齐段（jc=center|right）
      smalltext  显式字号小于「文档正文主导字号」的段（图注、脚注占位等）
      body       正文
    只有 heading / body 会被写缩进与段距。

    body_half_pt 必须是 `_dominant_body_half_pt()` 从文档实测出来的值；传 None
    则不启用 smalltext 判定（宁可多加缩进，也不要把正文误判成图注）。
    """
    style = p_el.find(f"{W}pPr/{W}pStyle")
    style_id = (style.get(W + "val") if style is not None else None) or ""
    m = HEADING_STYLE_RE.match(style_id)
    if m:
        return "heading", int(m.group(1))

    # 祖先里有 w:tc → 表格单元格段落（表格排版自己管，不加首行缩进）
    parent = p_el.getparent()
    while parent is not None:
        if etree.QName(parent).localname == "tc":
            return "table", None
        parent = parent.getparent()

    if not _has_text(p_el):
        return "empty", None
    if p_el.find(".//" + W + "drawing") is not None:
        return "figure", None

    jc = p_el.find(f"{W}pPr/{W}jc")
    if jc is not None and (jc.get(W + "val") or "") in ("center", "right", "end"):
        return "caption", None

    if body_half_pt is not None:
        smallest = _min_run_half_pt(p_el)
        if smallest is not None and smallest < body_half_pt:
            return "smalltext", None

    return "body", None


def _get_or_make_ppr(p_el):
    ppr = p_el.find(W + "pPr")
    if ppr is None:
        ppr = etree.Element(W + "pPr")
        p_el.insert(0, ppr)
    return ppr


def _set_indent(p_el, twips: int) -> None:
    ppr = _get_or_make_ppr(p_el)
    ind = ppr.find(W + "ind")
    if ind is None:
        ind = etree.Element(W + "ind")
        _ordered_insert(ppr, ind, PPR_ORDER)
    ind.set(W + "firstLine", str(twips))


def _set_spacing(p_el, before: int | None, after: int | None) -> None:
    """写 w:spacing 的 before / after；None 的项不碰（保留引擎原值）。

    引擎已经在该段写了 `<w:spacing w:lineRule="auto"/>`，这里只加/改 before/after，
    不动 line / lineRule（行距由 convert.mjs 的 --font-size 与 line-height 决定，
    不是本脚本的职责）。
    """
    ppr = _get_or_make_ppr(p_el)
    sp = ppr.find(W + "spacing")
    if sp is None:
        sp = etree.Element(W + "spacing")
        _ordered_insert(ppr, sp, PPR_ORDER)
    if before is not None:
        sp.set(W + "before", str(before))
    if after is not None:
        sp.set(W + "after", str(after))


def _set_page_break(p_el) -> None:
    ppr = _get_or_make_ppr(p_el)
    if ppr.find(W + "pageBreakBefore") is not None:
        return
    node = etree.Element(W + "pageBreakBefore")
    _ordered_insert(ppr, node, PPR_ORDER)


def _set_heading_size(p_el, half_pt: int) -> tuple[int | None, bool]:
    """给标题段的每个 run 写 w:sz / w:szCs（half-point）。

    返回 (写入前的首个字号, 是否真的改动)。

    - 段落已有显式 w:sz 且与签名一致 → 不重复写（幂等，避免无谓的 XML 抖动）
    - 不一致 → 以签名归位（本任务的唯一目的）
    - 段落没有 run（空标题）→ 造一个 rPr 无从落，返回未改动
    """
    runs = [r for r in p_el.findall(W + "r")
            if r.find(W + "t") is not None or r.find(W + "drawing") is not None]
    if not runs:
        return None, False

    existing: set[int | None] = set()
    for run in runs:
        rpr = run.find(W + "rPr")
        sz = rpr.find(W + "sz") if rpr is not None else None
        existing.add(_int_or_none(sz.get(W + "val")) if sz is not None else None)

    if existing == {half_pt}:
        return half_pt, False   # 已一致，不重复写

    before = next((v for v in existing if v is not None), None)
    for run in runs:
        rpr = run.find(W + "rPr")
        if rpr is None:
            rpr = etree.Element(W + "rPr")
            run.insert(0, rpr)
        for tag in ("sz", "szCs"):
            node = rpr.find(W + tag)
            if node is None:
                node = etree.Element(W + tag)
                _ordered_insert(rpr, node, RPR_ORDER_HEAD_SZ)
            node.set(W + "val", str(half_pt))
    return before, True


def _int_or_none(value) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def patch_paragraphs(document_xml: bytes, sig: dict, *, indent: bool,
                     page_break: bool, spacing: bool = True,
                     heading_size: bool = True) -> tuple[bytes, dict]:
    """按签名给正文/标题段落补缩进、段距、标题字号与标题前分页。"""
    root = etree.fromstring(document_xml)
    body = root.find(W + "body")
    if body is None:
        raise SystemExit("document.xml 缺 w:body，无法处理段落")

    body_indent_tw = pt2twip(_body_indent_pt(sig)) if indent else 0
    # --no-indent 是全局开关：正文与标题一并关掉，否则「无缩进对照」里标题仍带缩进
    heading_indent = {n: (pt2twip(_resolve_indent_pt(sig, n)) if indent else 0) for n in (1, 2, 3)}
    break_levels = _page_break_levels(sig) if page_break else set()
    spacing_map = resolve_spacing(sig) if spacing else None
    size_map = resolve_heading_sizes(sig) if heading_size else None
    # 图注/注的判定阈值取「文档实测的正文主导字号」，不取签名字号（循环论证）
    body_half = _dominant_body_half_pt(body)

    stats = {
        "kindCounts": {},
        "firstLine": {"body": body_indent_tw or None,
                      "heading1": heading_indent[1] or None,
                      "heading2": heading_indent[2] or None,
                      "heading3": heading_indent[3] or None},
        "indentApplied": {"body": 0, "heading": 0, "twips": {}},
        "pageBreakApplied": {"h1": 0, "h2": 0, "h3": 0},
        "spacingApplied": {"body": None, "heading1": None, "heading2": None, "heading3": None,
                           "paragraphs": {"body": 0, "heading": 0}, "skipped": []},
        "headingSizesApplied": {"heading1": None, "heading2": None, "heading3": None,
                                "paragraphs": 0, "alreadyCorrect": 0, "skipped": []},
    }
    for p_el in body.iter(W + "p"):
        kind, level = classify_paragraph(p_el, sig, body_half)
        stats["kindCounts"][kind] = stats["kindCounts"].get(kind, 0) + 1

        if kind == "heading" and level in (1, 2, 3):
            tw = heading_indent[level]
            if tw > 0:
                _set_indent(p_el, tw)
                stats["indentApplied"]["heading"] += 1
                stats["indentApplied"]["twips"][f"heading{level}"] = tw
            if level in break_levels:
                # 按签名无条件写：签名说「h1 另起页」就是所有 h1 都另起页。
                # 不按「首个标题跳过」特判——标书首个 h1 前面通常还有封面/目录，
                # 跳过会让真正的首章在成品里不另起页。副作用是首章前面可能多一
                # 张空白页（本机无 Word/LibreOffice，无法实测渲染结果，故此处
                # 只保证 XML 与签名一致；交付时由 S2 封面/目录占位吸收）。
                _set_page_break(p_el)
                stats["pageBreakApplied"][f"h{level}"] += 1
            if spacing_map is not None:
                sp = spacing_map["heading"][level]
                _apply_spacing(p_el, sp, f"heading{level}", stats)
            if size_map is not None:
                _apply_heading_size(p_el, size_map.get(level), f"heading{level}", stats)
        elif kind == "body":
            if body_indent_tw > 0:
                _set_indent(p_el, body_indent_tw)
                stats["indentApplied"]["body"] += 1
                stats["indentApplied"]["twips"]["body"] = body_indent_tw
            if spacing_map is not None:
                _apply_spacing(p_el, spacing_map["body"], "body", stats)

    out = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    return out, stats


def _apply_heading_size(p_el, half_pt: int | None, key: str, stats: dict) -> None:
    """写一段标题的字号；签名未规定（None）时 SKIP 并记入 skipped。"""
    bucket = stats["headingSizesApplied"]
    if half_pt is None:
        if key not in bucket["skipped"]:
            bucket["skipped"].append(key)
        return
    _before, changed = _set_heading_size(p_el, half_pt)
    if changed:
        bucket[key] = half_pt
        bucket["paragraphs"] += 1
    else:
        bucket["alreadyCorrect"] += 1


def _apply_spacing(p_el, sp: dict, key: str, stats: dict) -> None:
    """写一段的段距；两项都为 None（签名未规定）时 SKIP 并记入 skipped。"""
    before, after = sp.get("before"), sp.get("after")
    if before is None and after is None:
        if key not in stats["spacingApplied"]["skipped"]:
            stats["spacingApplied"]["skipped"].append(key)
        return
    _set_spacing(p_el, before, after)
    stats["spacingApplied"][key] = {"beforeTwips": before, "afterTwips": after}
    bucket = "heading" if key.startswith("heading") else "body"
    stats["spacingApplied"]["paragraphs"][bucket] += 1


# ---------------------------------------------------------------------------
# zip / 门禁 / 主流程
# ---------------------------------------------------------------------------

def rezip(src: Path, dst: Path, replacements: dict[str, bytes]) -> None:
    """逐条目覆写；绝不调 remove（JSZip 的 remove('word/') 会递归删光）。"""
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            if info.filename.endswith("/"):
                continue
            data = replacements.get(info.filename) or zin.read(info.filename)
            zout.writestr(info, data)


def run_gate(name: str, script: Path, args: list[str]) -> tuple[int, str]:
    py = os.environ.get("PYTHON") or sys.executable
    proc = subprocess.run(
        [py, str(script), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    return proc.returncode, (proc.stdout or "") + (proc.stderr or "")


def main() -> int:
    # nextclaw-mod 2026-12-02: E1 实测 GBK 控制台 print 结果 JSON 时 UnicodeEncodeError，
    # 工具已写盘成功却被判失败并触发整链重跑。统一 UTF-8 输出。
    for _stream in (sys.stdout, sys.stderr):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    ap = argparse.ArgumentParser(
        description="把 signature 的页面几何 / 标题字体 / 分页 / 首行缩进写进 docx")
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--signature", required=True,
                    help="signature id：general-doc / contract / bid / gongwen")
    ap.add_argument("--margins", default=None,
                    help="临时覆盖页边距：上,下,左,右（mm）")
    ap.add_argument("--override", default=None,
                    help="签名补丁：JSON 字符串或 .json 文件路径（深合并到继承链结果上）")
    ap.add_argument("--no-indent", action="store_true",
                    help="不写首行缩进（对照测试用，证明缩进是本脚本写的）")
    ap.add_argument("--no-spacing", action="store_true",
                    help="不写段距（对照测试用，保留引擎原值）")
    ap.add_argument("--no-page-break", action="store_true",
                    help="不写标题前分页（对照测试用）")
    ap.add_argument("--no-heading-font", action="store_true",
                    help="不改标题字体（对照测试用）")
    ap.add_argument("--no-heading-size", action="store_true",
                    help="不改标题字号（对照测试用，保留引擎写死的 32/28/26）")
    ap.add_argument("--no-gates", action="store_true", help="跳过后续三道门禁（仅调试用）")
    ap.add_argument("--base-dir", default=str(OFFICE_BASE), help="office-base 目录")
    args = ap.parse_args()

    src = Path(args.input).resolve()
    dst = Path(args.output).resolve()
    if not src.is_file():
        print(f"输入不存在：{src}", file=sys.stderr)
        return 2

    override = parse_override(args.override)
    sig = load_signature(args.signature, override)
    geo = resolve_geometry(sig, args.margins)

    with zipfile.ZipFile(src) as z:
        names = set(z.namelist())
        if "word/document.xml" not in names:
            print("不是有效的 docx：缺 word/document.xml", file=sys.stderr)
            return 2
        doc = z.read("word/document.xml")
        styles = z.read("word/styles.xml") if "word/styles.xml" in names else None

    patched_doc, applied = patch_sectpr(doc, geo)
    spacing_map = resolve_spacing(sig) if not args.no_spacing else None
    size_map = resolve_heading_sizes(sig) if not args.no_heading_size else None
    patched_doc, para_stats = patch_paragraphs(
        patched_doc, sig,
        indent=not args.no_indent,
        page_break=not args.no_page_break,
        spacing=not args.no_spacing,
        heading_size=not args.no_heading_size,
    )

    replacements = {"word/document.xml": patched_doc}
    font_stats = []
    if styles is not None:
        # 三件事各自独立开关：--no-heading-font 只关字体，不该连带关掉字号/段距
        patched_styles, font_stats = patch_heading_styles(
            styles,
            heading_font_map(sig) if not args.no_heading_font else None,
            spacing_map,
            size_map,
        )
        if font_stats:
            replacements["word/styles.xml"] = patched_styles

    tmp = dst.with_name(dst.stem + ".pre-gate.docx")
    rezip(src, tmp, replacements)

    base = Path(args.base_dir)
    gates = [
        ("normalize", base / "normalize_ooxml.py", [str(tmp), str(dst)]),
        ("validate", base / "validate.py", [str(dst)]),
        ("content_assert", base / "content_assert.py", [str(dst)]),
    ]
    results = []
    if args.no_gates:
        os.replace(tmp, dst)
    else:
        norm_ok = False
        for name, script, argv in gates:
            if not script.is_file():
                print(f"门禁脚本缺失：{script}", file=sys.stderr)
                tmp.unlink(missing_ok=True)
                return 2
            code, out = run_gate(name, script, argv)
            results.append({"gate": name, "exit": code, "out": out.strip().splitlines()[-1:]})
            if name == "normalize":
                norm_ok = code == 0
                tmp.unlink(missing_ok=True)   # normalize 的产物就是 dst
                if code != 0:
                    break
                continue
            if code != 0:
                break
        if not norm_ok:
            print(json.dumps({"ok": False, "results": results}, ensure_ascii=False), file=sys.stderr)
            return 1

    text_w = applied["page_w"] - applied["left"] - applied["right"]
    text_h = applied["page_h"] - applied["top"] - applied["bottom"]
    print(json.dumps({
        "ok": all(r["exit"] == 0 for r in results) if results else True,
        "signature": args.signature,
        "output": str(dst),
        "pageMm": [twip2mm(applied["page_w"]), twip2mm(applied["page_h"])],
        "marginsMm": {
            "top": twip2mm(applied["top"]), "bottom": twip2mm(applied["bottom"]),
            "left": twip2mm(applied["left"]), "right": twip2mm(applied["right"]),
            "header": twip2mm(applied["header"]), "footer": twip2mm(applied["footer"]),
        },
        "textBoxMm": [twip2mm(text_w), twip2mm(text_h)],
        "textBoxTwips": [text_w, text_h],
        "headingFonts": font_stats,
        "firstLine": para_stats["firstLine"],
        "indentApplied": para_stats["indentApplied"],
        "pageBreakApplied": para_stats["pageBreakApplied"],
        "spacingApplied": para_stats["spacingApplied"],
        "headingSizesApplied": para_stats["headingSizesApplied"],
        "paragraphKinds": para_stats["kindCounts"],
        "gates": results,
    }, ensure_ascii=False))
    return 0 if (not results or all(r["exit"] == 0 for r in results)) else 1


if __name__ == "__main__":
    sys.exit(main())