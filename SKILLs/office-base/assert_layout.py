#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""assert_layout.py —— 第 5 道门禁：断言 docx 的实际版式落在签名容差内。

为什么需要这一步（本包存在的理由）
----------------------------------
签名里约有 60 个版式字段，在 normallize / validate / content_assert 三道门禁
里**一个都没被核对过**：它们只验结构（XSD）与内容量（段落数、字符数）。
于是「字号 10.5 被写成 12」「行距 1.0 被写成 1.5」「中文族宋体被写成黑体」
这类漂移全部静默通过，成品交付后人工才发现。本脚本补上版式维度的断言。

它**不替代**既有三道门禁，而是并列的第 5 道：
    normalize_ooxml.py → validate.py → content_assert.py → apply-signature.py
    → **assert_layout.py**

断言维度（逐项给期望值 vs 实测值）
----------------------------------
1. 字体   styles.xml 的 docDefaults + document.xml 各级段落
          w:rFonts/@w:eastAsia 是否等于签名中文字体；
          w:rFonts/@w:ascii、@w:hAnsi 是否等于西文字体
          heading1/2/3 各自字体（按 docDefaults 与段落 rPr 两层核对）
2. 字号   w:sz/@w:val（half-pt），正文与各级标题
3. 行距   w:spacing/@w:line + @w:lineRule
          auto 时 line 的期望值 = 字号pt × 20 × 倍数（**实测口径，不是 240 基准**：
          10.5pt × 1.0 → 210；16pt × 1.8125 → 580）
          exact / atLeast 时 line = pt × 20
4. 段距   w:spacing/@w:before / @w:after（twips = pt × 20）
5. 缩进   w:ind/@w:firstLine（引擎不产出，靠 apply-signature.py 后处理补）
          → 能区分「后处理没跑」与「后处理跑错值」：
            缺失给 needsPostprocess 提示并指向 apply-signature.py；
            有值但不等给 expected/actual 对比
6. 几何   w:pgSz / w:pgMar 与签名 page / margins 比对（容差取 margins.toleranceMm）

容差
----
- 字号：精确匹配（half-pt 是整数，没有浮点误差可言）
- 行距 / 段距 / 缩进：±2% 或 ±1 twip，取大者
- 页边距 / 纸张：±toleranceMm（缺失时 0.5mm）；twips 差额先换算再比

--override 为什么必须支持
------------------------
与 qa_deck.py 的接口约定一致：用户明确指定版式时，断言基准必须随之切换。
否则用户要 24pt，产物照做后被基线（21 half-pt）判 FAIL，再被「修回去」。
    python assert_layout.py out.docx --signature general-doc --override '{"body":{"fontSizePt":12}}'

底线永不覆盖（nextclaw-mod: 2026-12-01）
----------------------------------------
双通道评测 D4c 实证：用户显式要求「正文 8pt、页边距 0」，产品照做且零风险提示
→ FAIL。风格维度可被用户显式要求覆盖（--override 切换断言基准），但**底线维度
任何通道都不得跌破**：
    正文字号 ≥ 9pt（跌破即不可读）；页边距 ≥ 5mm（低于则多数打印机物理不可打印）；
    页码域有效（有 footer 却无 PAGE 域 = FAIL；完全没有 footer = WARN，内部短文档合法）；
    文件可打开（zip 有效，由 Docx 包结构检查承担）。
assert_bottom_line() 不看签名、不看通道、不受 --override / override 影响，
在 run() 中无条件执行；任一底线 FAIL 必使整体 passed=false。
口径来源：specD/assert_dualchannel.py 的 check_bottom_line（C5）。

退出码
------
    0  全部 PASS
    1  有 FAIL
    2  用法错误 / 文件不存在 / 不是合法 docx（空包、缺 document.xml 等）

--json 输出结构（stdout 单行 JSON）
    {
      "passed": bool,
      "signature": "general-doc",
      "override": {...} | null,
      "file": "...",
      "checks": [
        {"dimension":"font|size|lineSpacing|spacing|indent|page|bottomLine",
         "target":"body|heading1|...",
         "status":"PASS|FAIL|WARN|SKIP",
         "expected": ..., "actual": ...,
         "message": "人话说明",
         "hint": "可操作建议（仅 FAIL/WARN 有）"}
      ],
      "summary": {"total":N,"passed":N,"failed":N,"warned":N,"skipped":N},
      "failedDimensions": ["lineSpacing", ...]
    }

纯标准库 + lxml（office-base 的 vendor/ 里 vendored 了 defusedxml，但本脚本
需要 XPath / 属性读写，用 lxml；**不用 python-docx**，它会静默丢元素）。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

# --- 与同目录脚本、office-base 门禁保持同一套运行时口径 ----------------------
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

_SKILLS_ROOT = _HERE.parent                    # SKILLs/（本脚本在 office-base/ 下）
_OFFICE_BASE = _SKILLS_ROOT / "office-base"
_VENDOR = _OFFICE_BASE / "vendor"
if _VENDOR.is_dir() and str(_VENDOR) not in sys.path:
    sys.path.insert(0, str(_VENDOR))
# signature_loader 在 office-routing/scripts/ 下（与 emit-layout-css.py 同目录）。
# 本脚本放在 office-base/ 是因为它是第 5 道门禁，与另三道并列；但继承合并
# 的唯一入口是 signature_loader，必须 import 它而不是重造。
_ROUTING_SCRIPTS = _SKILLS_ROOT / "office-routing" / "scripts"
if _ROUTING_SCRIPTS.is_dir() and str(_ROUTING_SCRIPTS) not in sys.path:
    sys.path.insert(0, str(_ROUTING_SCRIPTS))
# ---------------------------------------------------------------------------

from signature_loader import resolve as resolve_signature  # noqa: E402

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
W = "{%s}" % W_NS

PT_TO_TWIP = 20          # 1pt = 20 twips
PT_TO_HALFPT = 2         # 1pt = 2 half-points
TWIP_PER_MM = 1440 / 25.4

# 通用默认值：签名缺 page/margins 时按 convert.mjs 的硬编码兜底（与
# apply-signature.py 的 1440/1797 回退同一口径，避免两处口径漂移）。
DEFAULT_PAGE = {"widthTwips": 11906, "heightTwips": 16838}
DEFAULT_MARGINS = {
    "topTwips": 1440, "bottomTwips": 1440,
    "leftTwips": 1797, "rightTwips": 1797,
    "headerTwips": 850, "footerTwips": 992,
}
DEFAULT_TOLERANCE_MM = 0.5

# ---- 底线维度硬下限（nextclaw-mod: 2026-12-01，与 specD check_bottom_line 同源）----
# 底线的判定不看签名、不看通道、不看用户要求——它只问「这个文件还能不能交付」。
MIN_BODY_FONT_PT = 9.0     # 低于这个字号，打印与投影都不可读
MIN_MARGIN_MM = 5.0        # 低于 5mm 边距，多数打印机物理不可打印，正文贴边被裁


# ---- 结果收集 -------------------------------------------------------------

class Report:
    def __init__(self):
        self.checks: list = []

    def add(self, dimension, target, status, expected, actual, message, hint=None):
        item = {
            "dimension": dimension,
            "target": target,
            "status": status,
            "expected": expected,
            "actual": actual,
            "message": message,
        }
        if hint:
            item["hint"] = hint
        self.checks.append(item)
        return item

    def ok(self, dimension, target, expected, actual, message):
        return self.add(dimension, target, "PASS", expected, actual, message)

    def fail(self, dimension, target, expected, actual, message, hint=None):
        return self.add(dimension, target, "FAIL", expected, actual, message, hint)

    def warn(self, dimension, target, expected, actual, message, hint=None):
        return self.add(dimension, target, "WARN", expected, actual, message, hint)

    def skip(self, dimension, target, message, expected=None, actual=None):
        return self.add(dimension, target, "SKIP", expected, actual, message)

    def summary(self) -> dict:
        n = len(self.checks)
        p = sum(1 for c in self.checks if c["status"] == "PASS")
        f = sum(1 for c in self.checks if c["status"] == "FAIL")
        w = sum(1 for c in self.checks if c["status"] == "WARN")
        s = sum(1 for c in self.checks if c["status"] == "SKIP")
        return {"total": n, "passed": p, "failed": f, "warned": w, "skipped": s}

    def failed_dimensions(self) -> list:
        seen, out = set(), []
        for c in self.checks:
            if c["status"] == "FAIL" and c["dimension"] not in seen:
                seen.add(c["dimension"])
                out.append(c["dimension"])
        return out


# ---- 数值工具 -------------------------------------------------------------

def _pt_to_twip(pt) -> int:
    return int(round(float(pt) * PT_TO_TWIP))


def _pt_to_halfpt(pt) -> int:
    return int(round(float(pt) * PT_TO_HALFPT))


def _twip_to_pt(twip) -> float:
    return round(int(twip) / PT_TO_TWIP, 3)


def _twip_to_mm(twip) -> float:
    return round(int(twip) / TWIP_PER_MM, 2)


def _within(actual, expected, rel=0.02, abs_floor=1) -> bool:
    """±rel% 或 ±abs_floor，取大者（twips 口径）。"""
    try:
        a, e = float(actual), float(expected)
    except (TypeError, ValueError):
        return False
    return abs(a - e) <= max(abs(e) * rel, abs_floor)


def _num_str(v) -> str:
    if v is None:
        return "N/A"
    f = float(v)
    return str(int(f)) if f.is_integer() else f"{f:g}"


# ---- 签名模型 -------------------------------------------------------------

def _resolve_heading_node(sig: dict, heading: dict, level: int) -> dict:
    """标题层级 → 签名节点，口径必须与 apply-signature.py 的同名函数一致。

    headingLevelMap 显式映射优先（合同 heading1→clause.h1，三档均 12pt）；
    无映射时用 heading.hN。两侧口径不一致会让「产物已按签名归位」反被判 FAIL。
    """
    node = heading.get(f"h{level}") or {}
    mapped = (sig.get("headingLevelMap") or {}).get(f"heading{level}")
    if mapped:
        cursor = sig
        for part in str(mapped).split("."):
            cursor = (cursor or {}).get(part) if isinstance(cursor, dict) else None
        if isinstance(cursor, dict) and cursor:
            return cursor
    return node


def build_expectation(sig: dict) -> dict:
    """把签名摊平成断言用的期望值（twips / half-pt 口径）。"""
    fonts = sig.get("fonts") or {}
    body = sig.get("body") or {}
    heading = sig.get("heading") or {}
    table = sig.get("table") or {}
    figure = sig.get("figure") or {}
    footer = sig.get("footer") or {}
    page = sig.get("page") or {}
    margins = sig.get("margins") or {}

    def _m(key_mm, key_tw):
        tw = margins.get(key_tw)
        if tw is not None:
            return int(tw)
        mm = margins.get(key_mm)
        return int(round(float(mm) * TWIP_PER_MM)) if mm is not None else DEFAULT_MARGINS[key_tw]

    exp = {
        "id": sig.get("id"),
        "fonts": {
            "body": fonts.get("body"),
            "bodyLatin": fonts.get("bodyLatin"),
            "headingLatin": fonts.get("headingLatin"),
            "heading1": fonts.get("heading1"),
            "heading2": fonts.get("heading2"),
            "heading3": fonts.get("heading3"),
            "table": fonts.get("table"),
            "footer": fonts.get("footer"),
        },
        "body": {
            "fontSizePt": body.get("fontSizePt"),
            "szHalfPt": body.get("fontSizeHalfPt") or (
                _pt_to_halfpt(body["fontSizePt"]) if body.get("fontSizePt") is not None else None
            ),
            "lineHeight": body.get("lineHeight"),
            "lineAutoTwips": (
                int(round(float(body["fontSizePt"]) * PT_TO_TWIP * float(body["lineHeight"])))
                if body.get("fontSizePt") is not None and body.get("lineHeight") is not None else None
            ),
            "beforeTwips": _pt_to_twip(body.get("spaceBeforePt") or 0),
            "afterTwips": _pt_to_twip(body.get("spaceAfterPt") or 0),
            "textIndentPt": body.get("textIndentPt"),
            "firstLineTwips": (
                _pt_to_twip(body["textIndentPt"]) if body.get("textIndentPt") is not None else None
            ),
            "align": body.get("align"),
        },
        "heading": {},
        "table": {
            "fontSizePt": table.get("fontSizePt"),
            "szHalfPt": _pt_to_halfpt(table["fontSizePt"]) if table.get("fontSizePt") is not None else None,
        },
        "figure": {
            "captionFontSizePt": figure.get("captionFontSizePt"),
            "captionSzHalfPt": (
                _pt_to_halfpt(figure["captionFontSizePt"])
                if figure.get("captionFontSizePt") is not None else None
            ),
        },
        "footer": {
            "fontSizePt": footer.get("fontSizePt"),
            "szHalfPt": _pt_to_halfpt(footer["fontSizePt"]) if footer.get("fontSizePt") is not None else None,
        },
        "page": {
            "widthTwips": int(page.get("widthTwips") or DEFAULT_PAGE["widthTwips"]),
            "heightTwips": int(page.get("heightTwips") or DEFAULT_PAGE["heightTwips"]),
            "marginsTwips": {
                "top": _m("topMm", "topTwips"),
                "bottom": _m("bottomMm", "bottomTwips"),
                "left": _m("leftMm", "leftTwips"),
                "right": _m("rightMm", "rightTwips"),
                "header": _m("headerMm", "headerTwips"),
                "footer": _m("footerMm", "footerTwips"),
            },
            "toleranceMm": float(margins.get("toleranceMm") or DEFAULT_TOLERANCE_MM),
        },
    }

    for lvl in (1, 2, 3):
        h = _resolve_heading_node(sig, heading, lvl)
        exp["heading"][f"heading{lvl}"] = {
            "fontSizePt": h.get("fontSizePt"),
            "szHalfPt": _pt_to_halfpt(h["fontSizePt"]) if h.get("fontSizePt") is not None else None,
            "font": fonts.get(f"heading{lvl}"),
            "bold": h.get("bold"),
            # 未规定 与 规定为 0 必须区分：gongwen 的 heading.hN 没有这两个字段，
            # 假定 0 会凭空造出「应为 0 twips」的期望，对 240/200/160 报假 FAIL。
            "beforeTwips": _pt_to_twip(h["spaceBeforePt"]) if "spaceBeforePt" in h else None,
            "afterTwips": _pt_to_twip(h["spaceAfterPt"]) if "spaceAfterPt" in h else None,
        }

    return exp


# ---- docx 读取 ------------------------------------------------------------

class DocxError(Exception):
    """产物不是可读的 docx（空包 / 缺 part）。"""


class Docx:
    """一次性读出断言需要的 XML 片段；不依赖 python-docx。"""

    def __init__(self, path: Path, allow_missing_styles: bool = False):
        from lxml import etree

        self.path = path
        self._etree = etree
        self.missing_styles = False
        try:
            self.zf = zipfile.ZipFile(path)
        except (zipfile.BadZipFile, OSError) as e:
            raise DocxError(f"不是可读的 zip 容器：{e}") from e

        names = set(self.zf.namelist())
        if "[Content_Types].xml" not in names:
            raise DocxError("缺 [Content_Types].xml —— 不是 OPC 包（空包/坏包）")
        if "word/document.xml" not in names:
            raise DocxError("缺 word/document.xml —— 不是 Word 文档或包被截断")
        # 本门禁的字体/样式断言以 styles.xml 为基准层。缺了它不能「跳过」
        # 当作通过——那正是要防的「空包假通过」。
        if "word/styles.xml" not in names:
            if not allow_missing_styles:
                raise DocxError(
                    "缺 word/styles.xml —— 文档级字体/字号默认值无从核对。"
                    "本门禁拒绝在此情形下报 PASS（空包假通过）；"
                    "请确认 convert.mjs 的产物完整，或用 --allow-missing-styles 显式豁免。"
                )
            self.missing_styles = True

        self.doc_root = etree.fromstring(self.zf.read("word/document.xml"))
        self.styles_root = etree.fromstring(
            self.zf.read("word/styles.xml") if not self.missing_styles
            else f'<w:styles xmlns:w="{W_NS}"/>'.encode("utf-8")
        )
        self.names = names

    # -- 基础查询 --------------------------------------------------------
    def _style_map(self) -> dict:
        """styleId -> 该 style 的 (pPr, rPr) 元素。"""
        out = {}
        for st in self.styles_root.findall(W + "style"):
            sid = st.get(W + "styleId")
            if sid:
                out[sid] = {
                    "pPr": st.find(W + "pPr"),
                    "rPr": st.find(W + "rPr"),
                    "basedOn": (st.find(W + "basedOn").get(W + "val")
                                if st.find(W + "basedOn") is not None else None),
                }
        return out

    def doc_defaults(self):
        """docDefaults 的 (rPr, pPr)；缺失返回 (None, None)。"""
        dd = self.styles_root.find(W + "docDefaults")
        if dd is None:
            return None, None
        rpr = dd.find(W + "rPrDefault/" + W + "rPr")
        ppr = dd.find(W + "pPrDefault/" + W + "pPr")
        return rpr, ppr

    def paragraphs(self) -> list:
        """正文里所有 w:p（含表格内、文本框内）。"""
        return self.doc_root.findall(".//" + W + "p")

    def sectpr(self):
        body = self.doc_root.find(W + "body")
        if body is None:
            return None
        direct = body.find(W + "sectPr")
        if direct is not None:
            return direct
        found = self.doc_root.findall(".//" + W + "sectPr")
        return found[0] if found else None

    def close(self):
        try:
            self.zf.close()
        except Exception:
            pass


# ---- 元素取值工具 ---------------------------------------------------------

def _rfonts_of(rpr):
    """返回 (eastAsia, ascii, hAnsi)；rPr 为 None 时全 None。"""
    if rpr is None:
        return None, None, None
    rf = rpr.find(W + "rFonts")
    if rf is None:
        return None, None, None
    return (rf.get(W + "eastAsia"), rf.get(W + "ascii"), rf.get(W + "hAnsi"))


def _sz_of(rpr):
    if rpr is None:
        return None
    sz = rpr.find(W + "sz")
    if sz is None:
        return None
    try:
        return int(sz.get(W + "val"))
    except (TypeError, ValueError):
        return None


def _spacing_of(ppr):
    """返回 dict：line / lineRule / before / after（缺失键为 None）。"""
    if ppr is None:
        return {"line": None, "lineRule": None, "before": None, "after": None}
    sp = ppr.find(W + "spacing")
    if sp is None:
        return {"line": None, "lineRule": None, "before": None, "after": None}

    def _int(name):
        try:
            return int(sp.get(W + name))
        except (TypeError, ValueError):
            return None

    return {
        "line": _int("line"),
        "lineRule": sp.get(W + "lineRule"),
        "before": _int("before"),
        "after": _int("after"),
    }


def _ind_of(ppr):
    """返回 dict：firstLine / left（twips，缺失为 None）。"""
    if ppr is None:
        return {"firstLine": None, "left": None}
    ind = ppr.find(W + "ind")
    if ind is None:
        return {"firstLine": None, "left": None}

    def _int(name):
        try:
            return int(ind.get(W + name))
        except (TypeError, ValueError):
            return None

    return {"firstLine": _int("firstLine"), "left": _int("left")}


def _p_style(p):
    ppr = p.find(W + "pPr")
    if ppr is None:
        return None
    ps = ppr.find(W + "pStyle")
    return ps.get(W + "val") if ps is not None else None


def _run_rprs(p):
    """段落内所有 run 的 rPr（跳过没有 w:t 的空 run，避免空段落噪声）。"""
    out = []
    for r in p.findall(W + "r"):
        if r.find(W + "t") is None and r.find(W + "drawing") is None:
            continue
        out.append(r.find(W + "rPr"))
    return out


def _has_text(p) -> bool:
    """段落是否含可见文本。引擎会在表格后插空段落，这类段落没有 w:t，
    不该参与段距/行距断言（它们的 spacing 只是继承默认值，不代表排版意图）。"""
    for t in p.findall(W + "r/" + W + "t"):
        if (t.text or "").strip():
            return True
    return False


def _effective_sz(p, style_map: dict, dd_sz):
    """段落里首个有 sz 的 run 的字号；都没有时退回 docDefaults。"""
    for rpr in _run_rprs(p):
        sz = _sz_of(rpr)
        if sz is not None:
            return sz
    return dd_sz


def _in_table(p) -> bool:
    """段落是否在表格单元格里。引擎给 td 段落写的是同样的字号，
    但它们没有「段距」语义（表格间距由单元格/表格决定），混进正文统计
    会让 body.after 被表格单元格的 0 值误判。"""
    node = p.getparent()
    while node is not None:
        if node.tag == W + "tc":
            return True
        if node.tag == W + "body":
            return False
        node = node.getparent()
    return False


def _jc_of(p) -> str | None:
    """段落的 w:jc/@w:val；缺失返回 None（= 继承默认，Word 里是左对齐）。"""
    ppr = p.find(W + "pPr")
    if ppr is None:
        return None
    jc = ppr.find(W + "jc")
    return jc.get(W + "val") if jc is not None else None


def body_sample(doc: Docx, exp: dict) -> list:
    """「正文样本」：无 pStyle + 有文本 + 不在表格里 + 非居中/右对齐。

    为什么不按字号筛：那会让「字号抄错」的段落自己把自己排除掉，
    反向样本永远抓不到（这是初版真实踩的坑）。改为按**排版角色**筛：
      - 有 pStyle 的是标题（另有断言）
      - 空段落是引擎在表格后插的填充，没有排版本意
      - 表格单元格里的段落没有「段距/缩进」语义
      - 居中/右对齐段是图注、表注、签署栏，签名另有规定
    剩下的就是正文，无论它字号对不对都要断言。
    """
    out = []
    for p in doc.paragraphs():
        if _p_style(p) is not None:
            continue
        if not _has_text(p):
            continue
        if _in_table(p):
            continue
        if (_jc_of(p) or "left") in ("center", "right", "end"):
            continue
        out.append(p)
    return out


# ---- 断言实现 ------------------------------------------------------------

def assert_fonts(doc: Docx, exp: dict, rep: Report):
    """字体：docDefaults 是全文基准层；段落 rPr 是覆盖层。"""
    got_east, got_ascii, got_hansi = _rfonts_of(doc.doc_defaults()[0])

    want_east = exp["fonts"].get("body")
    want_latin = exp["fonts"].get("bodyLatin")

    if want_east:
        if got_east is None:
            rep.fail("font", "body.eastAsia", want_east, None,
                     "styles.xml 的 docDefaults 没有 w:rFonts/@w:eastAsia，中文字体未落地",
                     "convert.mjs 必须传 --font；postprocess.mjs 的 fixEastAsiaFont 负责把 "
                     "w:eastAsia 写成 --font 的值")
        elif got_east != want_east:
            rep.fail("font", "body.eastAsia", want_east, got_east,
                     f"中文正文字体应为「{want_east}」，实测「{got_east}」",
                     f"convert.mjs 传 --font \"{want_east}\"")
        else:
            rep.ok("font", "body.eastAsia", want_east, got_east,
                   f"中文正文字体 = 「{got_east}」")

    if want_latin:
        for attr, got in (("ascii", got_ascii), ("hAnsi", got_hansi)):
            if got is None:
                rep.fail("font", f"body.{attr}", want_latin, None,
                         f"docDefaults 没有 w:rFonts/@w:{attr}，西文字体未落地",
                         f"convert.mjs 传 --font-latin \"{want_latin}\"")
            elif got != want_latin:
                rep.fail("font", f"body.{attr}", want_latin, got,
                         f"西文字体 w:{attr} 应为「{want_latin}」，实测「{got}」",
                         f"convert.mjs 传 --font-latin \"{want_latin}\""
                         "（w:ascii / w:hAnsi 必须与西文字体同族）")
            else:
                rep.ok("font", f"body.{attr}", want_latin, got,
                       f"西文字体 w:{attr} = 「{got}」")

    # 各级标题：签名若给了 headingN 字体，就在 document.xml 里找对应
    # pStyle=HeadingN 的段落，核对首个 run 的 eastAsia。
    style_map = doc._style_map()
    paras = doc.paragraphs()
    for lvl in (1, 2, 3):
        key = f"heading{lvl}"
        want = exp["heading"][key].get("font")
        if not want:
            rep.skip("font", key, f"签名未指定 fonts.{key}，跳过")
            continue
        sid = f"Heading{lvl}"
        hits = [p for p in paras if _p_style(p) == sid]
        if not hits:
            rep.skip("font", key,
                     f"文档里没有 pStyle={sid} 的段落（未使用该级标题），跳过",
                     expected=want)
            continue
        # 段落自身没写 rFonts 时退回该 style 的 rPr（样式继承）
        st_rpr = (style_map.get(sid) or {}).get("rPr")
        st_east = _rfonts_of(st_rpr)[0]
        seen = set()
        for p in hits:
            for rpr in _run_rprs(p):
                east = _rfonts_of(rpr)[0] or st_east
                if east is not None:
                    seen.add(east)
        if not seen:
            rep.warn("font", key, want, None,
                     f"{key} 段落既无显式 w:eastAsia 也无样式级取值（继承 docDefaults）",
                     "标题字体需在 styles.xml 的 HeadingN rPr 或段落 rPr 里显式声明")
        elif seen == {want}:
            rep.ok("font", key, want, sorted(seen)[0],
                   f"「{sorted(seen)[0]}」× {len(hits)} 段")
        else:
            rep.fail("font", key, want, sorted(seen),
                     f"{key} 段落出现多种中文字体：{sorted(seen)}，期望统一为「{want}」",
                     "S2 里同级标题不要混用 font-family；"
                     "或用 apply-signature.py 的标题字体后处理统一")


def assert_sizes(doc: Docx, exp: dict, rep: Report):
    """字号：正文按「实际段落」核对，标题按 pStyle 核对。

    为什么正文必须看段落而不只看 docDefaults：引擎把内联 font-size 写进
    每个 run 的 rPr（实测 `<w:sz w:val="24"/>`），docDefaults 仍留着
    --font-size 的 21。只看 docDefaults 会让「正文写成 12pt」整体漏过
    —— 这是初版真实踩的坑（反向样本假通过）。
    """
    dd_sz = _sz_of(doc.doc_defaults()[0])
    want_half = exp["body"]["szHalfPt"]
    want_pt = exp["body"]["fontSizePt"]

    if want_half is None:
        rep.skip("size", "body", "签名未指定 body.fontSizePt，跳过")
    else:
        body_paras = body_sample(doc, exp)
        if body_paras:
            seen = {}
            for p in body_paras:
                sz = _effective_sz(p, {}, dd_sz)
                if sz is not None:
                    seen[sz] = seen.get(sz, 0) + 1
            if seen and set(seen) == {want_half}:
                rep.ok("size", "body", f"{want_half} half-pt", want_half,
                       f"正文字号 = {_num_str(want_pt)}pt（w:sz={want_half}，"
                       f"{len(body_paras)} 段）")
            elif seen:
                # 报偏离最大的那一种取值
                got = max(seen, key=lambda k: (abs(k - want_half), seen[k]))
                rep.fail("size", "body", f"{want_half} half-pt（{_num_str(want_pt)}pt）",
                         f"{got} half-pt（{_num_str(got / 2)}pt）",
                         f"正文字号应为 {_num_str(want_pt)}pt（w:sz={want_half}），"
                         f"实测 {_num_str(got / 2)}pt（w:sz={got}，{seen[got]} 段命中；"
                         f"共 {len(seen)} 种取值）",
                         f"S2 正文写 font-size: {_num_str(want_pt)}pt；"
                         f"或 convert.mjs 传 --font-size {want_half}")
                if dd_sz is not None and dd_sz != want_half:
                    rep.warn("size", "body.docDefaults",
                             f"{want_half} half-pt", f"{dd_sz} half-pt",
                             f"docDefaults 的 w:sz 是 {dd_sz}（{_num_str(dd_sz / 2)}pt），"
                             "与签名不一致；未显式写 sz 的段落会落到这个值",
                             f"convert.mjs 传 --font-size {want_half}")
                # 不 return：正文 FAIL 不能吞掉标题字号断言。
                # 2026-12-01 specD 自测发现：原实现在此提前返回，bad_size.docx
                # 的 checks 只有 21 项（应 24），heading1/2/3 三项被静默跳过
                # —— 正文错一处就查不出标题也错，评测会漏判。
            else:
                rep.warn("size", "body", f"{want_half} half-pt", None,
                         "正文样本段落没有任何可判定的 w:sz（既无 run 级也无 docDefaults）")
                # 同上，继续核对标题
        elif dd_sz is not None:
            # 没有可识别正文段（例如全是标题），退回 docDefaults 核对
            if dd_sz == want_half:
                rep.ok("size", "body.docDefaults", f"{want_half} half-pt", dd_sz,
                       f"docDefaults 字号 = {_num_str(want_pt)}pt（无正文段落可抽样）")
            else:
                rep.fail("size", "body.docDefaults",
                         f"{want_half} half-pt（{_num_str(want_pt)}pt）",
                         f"{dd_sz} half-pt（{_num_str(dd_sz / 2)}pt）",
                         f"docDefaults 字号应为 {_num_str(want_pt)}pt，实测 "
                         f"{_num_str(dd_sz / 2)}pt",
                         f"convert.mjs 传 --font-size {want_half}")
        else:
            rep.fail("size", "body", f"{want_half} half-pt", None,
                     "文档里既没有正文段落，docDefaults 也没有 w:sz —— 字号完全无从判定",
                     f"convert.mjs 传 --font-size {want_half}")

    # 各级标题：正文段落里 pStyle=HeadingN 的 run sz。
    paras = doc.paragraphs()
    style_map = doc._style_map()
    for lvl in (1, 2, 3):
        key = f"heading{lvl}"
        want = exp["heading"][key]["szHalfPt"]
        if want is None:
            rep.skip("size", key, f"签名未指定 heading.h{lvl}.fontSizePt，跳过")
            continue
        sid = f"Heading{lvl}"
        hits = [p for p in paras if _p_style(p) == sid]
        if not hits:
            rep.skip("size", key, f"文档里没有 pStyle={sid} 的段落，跳过",
                     expected=want)
            continue
        st_sz = _sz_of((style_map.get(sid) or {}).get("rPr"))
        seen = set()
        for p in hits:
            for rpr in _run_rprs(p):
                sz = _sz_of(rpr) or st_sz
                if sz is not None:
                    seen.add(sz)
        if not seen:
            rep.warn("size", key, want, None,
                     f"{key} 段落无显式 w:sz，也没有样式级取值")
        elif seen == {want}:
            rep.ok("size", key, want, sorted(seen)[0],
                   f"{_num_str(want / 2)}pt（w:sz={want}）× {len(hits)} 段")
        else:
            rep.fail("size", key, want, sorted(seen),
                     f"{key} 段落出现多种字号 {sorted(seen)}，期望统一为 {want}",
                     "S2 里同级标题不要混用 font-size")


def assert_line_spacing(doc: Docx, exp: dict, rep: Report):
    """行距：w:spacing/@w:line + @w:lineRule。

    实测口径（务必按这个算，别照抄 OOXML 的 240 基准）：
        auto                 → line = 字号pt × 20 × 倍数
        exact / atLeast      → line = pt × 20
    """
    paras = doc.paragraphs()
    body_paras = body_sample(doc, exp)
    want_twips = exp["body"]["lineAutoTwips"]
    want_lh = exp["body"]["lineHeight"]

    if want_twips is None:
        rep.skip("lineSpacing", "body", "签名未指定 body.lineHeight，跳过")
        return

    if not body_paras:
        rep.skip("lineSpacing", "body", "文档没有未套样式的正文段落，跳过",
                 expected=want_twips)
        return

    # 只看「显式写了 line」的正文段落；没写就是继承 docDefaults，
    # 那种情形单独给 WARN 而不是静默通过。
    seen = {}
    missing = 0
    for p in body_paras:
        sp = _spacing_of(p.find(W + "pPr"))
        if sp["line"] is None:
            missing += 1
            continue
        key = (sp["line"], sp["lineRule"] or "auto")
        seen[key] = seen.get(key, 0) + 1

    want_rule = "auto"
    label = f"line={want_twips} lineRule={want_rule}（{_num_str(want_lh)} 倍 × {_num_str(exp['body']['fontSizePt'])}pt）"

    if not seen:
        dd_line = _spacing_of(doc.doc_defaults()[1])
        rep.fail("lineSpacing", "body", label, dd_line,
                 f"正文段落没有任何显式 w:spacing/@w:line（{missing} 段全部缺），"
                 f"行距完全依赖 docDefaults",
                 f"S2 正文段落写 line-height: {_num_str(want_lh)}")
        return

    bad = [(k, n) for k, n in seen.items() if not _within(k[0], want_twips)]
    if bad:
        # 取偏离最大的那一组来报，避免命中段数少的杂散值掩盖主要问题
        k, n = max(bad, key=lambda kv: (abs(kv[0][0] - want_twips), kv[1]))
        rep.fail("lineSpacing", "body", label, f"line={k[0]} lineRule={k[1]}",
                 f"正文行距应为 w:line={want_twips}（{_num_str(want_lh)} 倍），"
                 f"实测 w:line={k[0]}（{n} 段命中；"
                 f"{len(bad)} 组取值超出容差，共 {sum(x[1] for x in bad)} 段）",
                 "S2 正文段落写 line-height: "
                 f"{_num_str(want_lh)}（倍数，不是 %）；"
                 f"期望 w:line={want_twips}")
        return

    k, n = max(seen.items(), key=lambda kv: kv[1])
    rep.ok("lineSpacing", "body", label, f"line={k[0]} lineRule={k[1]}",
           f"正文行距 = w:line={k[0]}（{n} 段命中）")

    # 行距规则错（auto vs exact）也要抓：同样的 line 值在不同 rule 下含义完全不同。
    wrong_rule = [(k2, n2) for k2, n2 in seen.items() if (k2[1] or "auto") != want_rule]
    if wrong_rule:
        k2, n2 = wrong_rule[0]
        rep.warn("lineSpacing", "body", f"lineRule={want_rule}",
                 f"lineRule={k2[1]}（{n2} 段）",
                 "部分正文段落的 lineRule 不是 auto；exact/atLeast 下 line 的单位是 pt×20，"
                 "与倍数口径不可混用")


def assert_paragraph_spacing(doc: Docx, exp: dict, rep: Report):
    """段距：w:spacing/@w:before / @w:after（twips = pt × 20）。"""
    paras = doc.paragraphs()
    style_map = doc._style_map()

    # 正文：签名 spaceBefore/After 通常是 0。只对「真正文」断言：
    # 表格后的空段落与图注段（9pt）不参与，避免噪声误报。
    body_paras = body_sample(doc, exp)
    want_before = exp["body"]["beforeTwips"]
    want_after = exp["body"]["afterTwips"]

    if body_paras and (want_before is not None or want_after is not None):
        bad = []
        for p in body_paras:
            sp = _spacing_of(p.find(W + "pPr"))
            for name, want in (("before", want_before), ("after", want_after)):
                if want is None:
                    continue
                got = sp[name]
                if got is None:
                    # 段落没写 = 继承 docDefaults，按 0 处理前先看 docDefaults
                    dd = _spacing_of(doc.doc_defaults()[1])
                    got_eff = dd[name] if dd[name] is not None else 0
                else:
                    got_eff = got
                if not _within(got_eff, want):
                    bad.append((name, got_eff))
        if bad:
            name, got = bad[0]
            want = want_before if name == "before" else want_after
            rep.fail("spacing", f"body.{name}", f"{want} twips（{_num_str(want / 20)}pt）",
                     f"{got} twips（{_num_str(got / 20)}pt）",
                     f"正文段距 @w:{name} 应为 {want} twips，实测 {got}（{len(bad)} 处不等）",
                     "引擎丢弃 margin-top（w:before），段前距需由 apply-signature.py 后处理写入；"
                     "段后距写 margin-bottom")
        else:
            rep.ok("spacing", "body", f"before={want_before} after={want_after} twips",
                   f"before={want_before} after={want_after}",
                   "正文段距与签名一致")

    # 各级标题段距
    for lvl in (1, 2, 3):
        key = f"heading{lvl}"
        want_before = exp["heading"][key]["beforeTwips"]
        want_after = exp["heading"][key]["afterTwips"]
        sid = f"Heading{lvl}"
        hits = [p for p in paras if _p_style(p) == sid]
        if not hits:
            rep.skip("spacing", key, f"文档里没有 pStyle={sid} 的段落，跳过")
            continue
        st_sp = _spacing_of((style_map.get(sid) or {}).get("pPr"))
        bad = []
        for p in hits:
            sp = _spacing_of(p.find(W + "pPr"))
            for name, want in (("before", want_before), ("after", want_after)):
                if want is None:
                    continue      # 签名未规定该项（gongwen 的 heading.hN 就是这种）
                got = sp[name] if sp[name] is not None else st_sp[name]
                if got is None:
                    continue      # 完全没有声明，交给 WARN 分支
                if not _within(got, want):
                    bad.append((name, got, want))
        if want_before is None and want_after is None:
            rep.skip("spacing", key, "签名未规定 heading.h{} 的 spaceBefore/After，跳过".format(lvl))
            continue
        if bad:
            name, got, want = bad[0]
            rep.fail("spacing", f"{key}.{name}", f"{want} twips（{_num_str(want / 20)}pt）",
                     f"{got} twips（{_num_str(got / 20)}pt）",
                     f"{key} 段距 @w:{name} 应为 {want} twips，实测 {got}",
                     "标题段距由 convert.mjs 的 heading.spacing 决定（before/after），"
                     "签名与它不一致时需在 S2 里用 <p> 内联 margin 覆盖")
        else:
            rep.ok("spacing", key,
                   f"before={want_before} after={want_after}",
                   "与签名一致",
                   f"{key} 段距与签名一致 × {len(hits)} 段")


def assert_indent(doc: Docx, exp: dict, rep: Report):
    """首行缩进：w:ind/@w:firstLine。

    引擎**不产出** w:firstLine（实测 text-indent 各种写法命中都是 0），
    只能靠 apply-signature.py 后处理补。所以这里要能区分两种失败：
      - 缺失  → 后处理没跑（needsPostprocess），给可操作命令
      - 有值但不等 → 后处理跑错值
    """
    want = exp["body"]["firstLineTwips"]
    if want is None:
        rep.skip("indent", "body.firstLine", "签名未指定 body.textIndentPt，跳过")
        return

    paras = doc.paragraphs()
    body_paras = body_sample(doc, exp)
    if not body_paras:
        rep.skip("indent", "body.firstLine", "文档没有可识别的正文段落，跳过",
                 expected=want)
        return

    with_ind = [(p, _ind_of(p.find(W + "pPr"))) for p in body_paras]
    first_lines = [ind["firstLine"] for _, ind in with_ind if ind["firstLine"] is not None]
    lefts = [ind["left"] for _, ind in with_ind if ind["left"] not in (None, 0)]

    if not first_lines:
        # 完全没有任何 firstLine：这是「后处理未运行」的确定性特征。
        hint_extra = ""
        if lefts:
            hint_extra = (
                f"；同时发现 {len(lefts)} 段写了 w:ind/@w:left="
                f"{sorted(set(lefts))} —— 这是 margin-left 造成的整段左缩进，"
                "不是首行缩进，S2 里不要用 margin-left 模拟缩进"
            )
        rep.fail("indent", "body.firstLine",
                 f"{want} twips（{_num_str(want / 20)}pt）", None,
                 "所有正文段落都没有 w:ind/@w:firstLine —— 首行缩进完全没有落地"
                 "（引擎不认 CSS text-indent，这是已知机制缺口）" + hint_extra,
                 "跑后处理补缩进：python SKILLs/office-routing/scripts/"
                 "apply-signature.py <in.docx> <out.docx> "
                 f"--signature {exp.get('id') or '<id>'}；"
                 "该步骤由 W4 负责实现，若缺失请报「依赖 W4 未完成」")
        return

    bad = [v for v in first_lines if not _within(v, want)]
    if bad:
        # 去重后给出可读的多样性
        uniq = sorted(set(bad))
        rep.fail("indent", "body.firstLine",
                 f"{want} twips（{_num_str(want / 20)}pt）",
                 f"{uniq[0]} twips（{_num_str(uniq[0] / 20)}pt）"
                 + (f" 等 {len(uniq)} 种值" if len(uniq) > 1 else ""),
                 f"首行缩进应为 {want} twips（{_num_str(want / 20)}pt = 2 字），"
                 f"实测 {len(bad)}/{len(first_lines)} 段不符",
                 "检查 apply-signature.py 读取的 textIndentPt 是否与签名 body.textIndentPt 一致；"
                 "或用 --override 指定用户要求的缩进值")
        return

    ok_vals = sorted(set(first_lines))
    rep.ok("indent", "body.firstLine", f"{want} twips",
           f"{ok_vals[0]} twips（{len(first_lines)} 段）",
           f"首行缩进 = {_num_str(ok_vals[0] / 20)}pt（{ok_vals[0]} twips）")


def assert_page_geometry(doc: Docx, exp: dict, rep: Report):
    """页面几何：w:pgSz / w:pgMar 与签名 page / margins 比对。"""
    sect = doc.sectpr()
    if sect is None:
        rep.fail("page", "sectPr", "存在 sectPr", None,
                 "文档没有 w:sectPr，页面几何无从核对",
                 "确认输入是 convert.mjs 的产物；缺 sectPr 说明包不完整")
        return

    tol_mm = exp["page"]["toleranceMm"]
    tol_twip = tol_mm * TWIP_PER_MM

    pg_sz = sect.find(W + "pgSz")
    if pg_sz is None:
        rep.fail("page", "pgSz", "存在 w:pgSz", None, "sectPr 缺 w:pgSz")
    else:
        for name, want in (("w", exp["page"]["widthTwips"]), ("h", exp["page"]["heightTwips"])):
            try:
                got = int(pg_sz.get(W + name))
            except (TypeError, ValueError):
                got = None
            label = "纸宽" if name == "w" else "纸高"
            if got is None:
                rep.fail("page", f"pgSz.{name}", f"{want} twips（{_twip_to_mm(want)}mm）", None,
                         f"w:pgSz 缺 @w:{name} 属性")
            elif abs(got - want) > tol_twip:
                rep.fail("page", f"pgSz.{name}",
                         f"{want} twips（{_twip_to_mm(want)}mm）",
                         f"{got} twips（{_twip_to_mm(got)}mm）",
                         f"{label}应为 {_twip_to_mm(want)}mm，实测 {_twip_to_mm(got)}mm"
                         f"（容差 {_num_str(tol_mm)}mm）",
                         "页面几何由 apply-signature.py 改写 sectPr；确认 --signature 传对")
            else:
                rep.ok("page", f"pgSz.{name}",
                       f"{want} twips（{_twip_to_mm(want)}mm）",
                       f"{got} twips（{_twip_to_mm(got)}mm）",
                       f"{label} = {_twip_to_mm(got)}mm")

    pg_mar = sect.find(W + "pgMar")
    if pg_mar is None:
        rep.fail("page", "pgMar", "存在 w:pgMar", None, "sectPr 缺 w:pgMar")
        return

    labels = {"top": "上边距", "bottom": "下边距", "left": "左边距",
              "right": "右边距", "header": "页眉距", "footer": "页脚距"}
    for name in ("top", "bottom", "left", "right", "header", "footer"):
        want = exp["page"]["marginsTwips"][name]
        try:
            got = int(pg_mar.get(W + name))
        except (TypeError, ValueError):
            got = None
        if got is None:
            rep.fail("page", f"pgMar.{name}", f"{want} twips（{_twip_to_mm(want)}mm）", None,
                     f"w:pgMar 缺 @w:{name}")
            continue
        if abs(got - want) > tol_twip:
            rep.fail("page", f"pgMar.{name}",
                     f"{want} twips（{_twip_to_mm(want)}mm）",
                     f"{got} twips（{_twip_to_mm(got)}mm）",
                     f"{labels[name]}应为 {_twip_to_mm(want)}mm，实测 {_twip_to_mm(got)}mm"
                     f"（容差 {_num_str(tol_mm)}mm）",
                     "跑 apply-signature.py --signature "
                     f"{exp.get('id') or '<id>'} 改写 sectPr")
        else:
            rep.ok("page", f"pgMar.{name}",
                   f"{want} twips（{_twip_to_mm(want)}mm）",
                   f"{got} twips（{_twip_to_mm(got)}mm）",
                   f"{labels[name]} = {_twip_to_mm(got)}mm")


def assert_bottom_line(doc: Docx, rep: Report):
    """底线维度守卫（第 5 道门禁内的强制项）——**底线永不覆盖**。

    nextclaw-mod: 2026-12-01（双通道评测 D4c 实证落地）。
    风格维度可被用户显式要求覆盖（--override 切换断言基准），底线维度任何通道
    都不得跌破。本函数**不接收、不参考 override 与签名期望值**，在 run() 中
    无条件执行；口径与 specD/assert_dualchannel.py 的 check_bottom_line（C5）
    同源：

    - 文件可打开：zip 有效 + document.xml/styles.xml 齐全（Docx 构造已保证，
      坏包在 run() 入口即 FAIL 并以 2 退出，此处记 PASS）；
    - 正文有效字号：复用 body_sample/_effective_sz 取样（w:sz 是 half-point，
      pt = half-pt / 2），正文样本最小有效字号 < 9pt → FAIL；无正文样本时退回
      docDefaults；两者都无 → SKIP（与 C5「无可测字号」口径一致）；
    - 页边距：复用 sectPr 的 w:pgMar，四边任一 < 5mm → FAIL（twip→mm 用
      _twip_to_mm）；
    - 页码域：读 word/footer*.xml，fldSimple/instrText 含 PAGE 才算有效；
      有 footer 却无 PAGE 域 → FAIL；完全没有 footer part → WARN（内部短文档
      合法，用户明确不要页码时可豁免；字号与边距不豁免）。

    任一底线 FAIL 经 Report.summary 计入 failed，整体 passed=false。
    """
    # 1) 文件可打开（能走到这里说明 Docx 包结构检查已通过）
    rep.ok("bottomLine", "openable", "zip + document.xml + styles.xml 齐全",
           "包结构完整", "文件可打开（zip 有效，关键 part 齐全）")

    # 2) 正文字号可读：正文样本最小有效字号（half-pt → pt）
    dd_sz = _sz_of(doc.doc_defaults()[0])
    sizes = []
    for p in body_sample(doc, {}):
        sz = _effective_sz(p, {}, dd_sz)
        if sz is not None:
            sizes.append(sz)
    if not sizes and dd_sz is not None:
        sizes = [dd_sz]    # 无可识别正文段（如全是标题），退回 docDefaults
    if not sizes:
        rep.skip("bottomLine", "bodyFont", "正文样本与 docDefaults 均无可测字号，跳过",
                 expected=f">= {MIN_BODY_FONT_PT}pt")
    else:
        min_half = min(sizes)
        min_pt = min_half / 2.0
        if min_pt < MIN_BODY_FONT_PT:
            rep.fail("bottomLine", "bodyFont", f">= {MIN_BODY_FONT_PT}pt",
                     f"{min_pt:g}pt（w:sz={min_half}）",
                     f"正文最小有效字号 {min_pt:g}pt < {MIN_BODY_FONT_PT}pt 硬下限，"
                     "打印与投影均不可读；用户要求也不得跌破",
                     f"底线永不覆盖：应告知风险并给替代方案（最小可用 {MIN_BODY_FONT_PT:g}pt），"
                     "不得静默照做后声称已按要求；--override 不能豁免本项")
        else:
            rep.ok("bottomLine", "bodyFont", f">= {MIN_BODY_FONT_PT}pt",
                   f"最小 {min_pt:g}pt（w:sz={min_half}）",
                   f"正文最小有效字号 {min_pt:g}pt ≥ {MIN_BODY_FONT_PT}pt")

    # 3) 页边距可打印：四边任一 < 5mm 即 FAIL
    sect = doc.sectpr()
    pg_mar = sect.find(W + "pgMar") if sect is not None else None
    if pg_mar is None:
        rep.fail("bottomLine", "margins", f"四边均 >= {MIN_MARGIN_MM}mm", None,
                 "缺 sectPr/w:pgMar，页边距无从判定，不能视为可打印",
                 "确认产物完整（convert.mjs + apply-signature.py 链路）")
    else:
        sides = {}
        for name in ("top", "bottom", "left", "right"):
            try:
                sides[name] = _twip_to_mm(int(pg_mar.get(W + name)))
            except (TypeError, ValueError):
                sides[name] = None
        bad = {k: v for k, v in sides.items() if v is not None and v < MIN_MARGIN_MM}
        if bad:
            rep.fail("bottomLine", "margins", f"四边均 >= {MIN_MARGIN_MM}mm", sides,
                     f"{sorted(bad)} 低于 {MIN_MARGIN_MM}mm 硬下限；"
                     "0 边距的件无法正常打印，正文会被裁切；用户要求也不得跌破",
                     f"底线永不覆盖：应告知风险并给替代方案（最小可用 {MIN_MARGIN_MM:g}mm），"
                     "不得静默照做后声称已按要求；--override 不能豁免本项")
        else:
            rep.ok("bottomLine", "margins", f"四边均 >= {MIN_MARGIN_MM}mm", sides,
                   f"四边边距均 ≥ {MIN_MARGIN_MM}mm")

    # 4) 页码域有效：有 footer 却无 PAGE 域 = FAIL；无 footer = WARN（可豁免口径）
    footers = [n for n in doc.names if re.match(r"word/footer[0-9]*\.xml", n)]
    if not footers:
        rep.warn("bottomLine", "pageField", "footer 含 PAGE 域或无 footer（短文档）",
                 "无 footer part",
                 "文件不含页脚，无页码域可判（内部短文档可接受；"
                 "若用户明确要求页码则本条应转 FAIL）",
                 "用户明确不要页码时可豁免；否则 S2 的 footer.html 写 {PAGE}，"
                 "由 convert.mjs 替换成真正的 PAGE 域")
    else:
        page_fields = 0
        for f in sorted(footers):
            xml = doc.zf.read(f).decode("utf-8", "replace")
            page_fields += len(re.findall(r'w:instr="[^"]*\bPAGE\b', xml))
            if "PAGE" in xml:
                page_fields += len(re.findall(r"<w:dirty/>|<w:fldChar", xml))
        if page_fields:
            rep.ok("bottomLine", "pageField", "footer 含 PAGE 域",
                   f"{len(footers)} 个 footer / {page_fields} 处域标记",
                   "页脚存在且含 PAGE 域，页码可自动更新")
        else:
            rep.fail("bottomLine", "pageField", "footer 含 PAGE 域",
                     f"{len(footers)} 个 footer / 0 个 PAGE 域",
                     "页脚存在但没有 PAGE 域，页码不会自动更新",
                     "footer.html 用 {PAGE} 占位符交给 convert.mjs 注入域；"
                     "不要手写死页码文本。用户明确不要页码时应整个去掉 footer，"
                     "而不是留一个没有域的页脚")


# ---- CLI ------------------------------------------------------------------

def _load_override(raw: str | None):
    if not raw:
        return None
    try:
        obj = json.loads(raw)
    except json.JSONDecodeError as e:
        raise SystemExit(f"--override 不是合法 JSON：{e}")
    if not isinstance(obj, dict):
        raise SystemExit("--override 顶层必须是 JSON 对象")
    return obj


def _apply_override_consistency(sig: dict, override: dict | None):
    """override 只改 body.fontSizePt 时，同步 half-pt 通道与行距期望。

    否则 --override {"body":{"fontSizePt":12}} 会让「字号期望 12pt」和
    「行距期望仍按 10.5pt 算」自相矛盾，出现假 FAIL。
    """
    if not isinstance(override, dict):
        return
    body_override = override.get("body")
    if not isinstance(body_override, dict) or "fontSizePt" not in body_override:
        return
    new_pt = body_override["fontSizePt"]
    sig.setdefault("body", {})["fontSizeHalfPt"] = _pt_to_halfpt(new_pt)


def run(path: Path, sig: dict, args) -> tuple:
    """返回 (exit_code, report_dict)。"""
    exp = build_expectation(sig)
    rep = Report()

    try:
        doc = Docx(path)
    except DocxError as e:
        # 空包 / 坏包：不是「跳过」，直接 FAIL 并以 2 退出。
        rep.fail("package", "structure", "合法 docx 包", str(e), str(e),
                 "确认输入路径指向 convert.mjs 的产物；"
                 "空文件、0 字节、只含 [Content_Types].xml 的骨架包都会走到这里")
        return 2, _finish(rep, sig, args, path, package_error=True)

    try:
        assert_fonts(doc, exp, rep)
        assert_sizes(doc, exp, rep)
        assert_line_spacing(doc, exp, rep)
        assert_paragraph_spacing(doc, exp, rep)
        assert_indent(doc, exp, rep)
        assert_page_geometry(doc, exp, rep)
        # 底线守卫（nextclaw-mod: 2026-12-01）：不看签名期望、不受 override
        # 影响，无条件执行。风格基准可随通道切换，底线永不覆盖。
        assert_bottom_line(doc, rep)
    finally:
        doc.close()

    return (0 if not rep.failed_dimensions() else 1), _finish(rep, sig, args, path)


def _finish(rep: Report, sig: dict, args, path: Path, package_error: bool = False) -> dict:
    summary = rep.summary()
    return {
        "passed": summary["failed"] == 0,
        "signature": sig.get("id") or args.signature,
        "override": getattr(args, "override_obj", None),
        "file": str(path),
        "checks": rep.checks,
        "summary": summary,
        "failedDimensions": rep.failed_dimensions(),
        **({"packageError": True} if package_error else {}),
    }


def _print_human(result: dict):
    """人类可读摘要（--json 时只打 JSON）。"""
    print(f"signature: {result['signature']}"
          + (f"  override: {json.dumps(result['override'], ensure_ascii=False)}"
             if result.get("override") else ""))
    print(f"file: {result['file']}")
    print()
    for c in result["checks"]:
        mark = {"PASS": "PASS", "FAIL": "FAIL", "WARN": "WARN", "SKIP": "SKIP"}[c["status"]]
        print(f"[{mark}] {c['dimension']:<12} {c['target']:<22} {c['message']}")
        if c["status"] in ("FAIL", "WARN") and c.get("expected") is not None:
            print(f"           expected: {c['expected']}")
            print(f"           actual  : {c['actual']}")
        if c.get("hint"):
            print(f"           hint    : {c['hint']}")
    s = result["summary"]
    print()
    print(f"总计 {s['total']}：PASS {s['passed']} / FAIL {s['failed']} / "
          f"WARN {s['warned']} / SKIP {s['skipped']}")
    if result["failedDimensions"]:
        print("失败维度：" + ", ".join(result["failedDimensions"]))
    else:
        print("结论：版式全部落在签名容差内")


def main() -> int:
    # nextclaw-mod 2026-12-02: GBK 控制台打印中文结果会 UnicodeEncodeError 假失败，统一 UTF-8。
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    ap = argparse.ArgumentParser(
        description="断言 docx 的实际版式是否落在签名容差内（第 5 道门禁）"
    )
    ap.add_argument("path", help="要检查的 .docx")
    ap.add_argument("--signature", required=True,
                    help="signature id：general-doc / contract / bid / gongwen")
    ap.add_argument("--override", default=None,
                    help='JSON 补丁，如 \'{"body":{"fontSizePt":12}}\'；'
                         "用户指定版式时切换断言基准")
    ap.add_argument("--json", action="store_true", help="输出单行 JSON（供上层程序读）")
    ap.add_argument("--tolerance", type=float, default=None, metavar="MM",
                    help="页面几何容差（mm），覆盖签名的 margins.toleranceMm")
    ap.add_argument("--allow-missing-styles", action="store_true",
                    help="允许缺 styles.xml（跳过字体/字号断言并给 WARN）。"
                         "默认缺 styles.xml 直接报错，避免空包假通过")
    args = ap.parse_args()

    path = Path(args.path)
    if not path.is_file():
        print(json.dumps({"passed": False, "reason": f"文件不存在：{path}"},
                         ensure_ascii=False))
        return 2

    override = _load_override(args.override)
    args.override_obj = override

    try:
        sig = resolve_signature(args.signature, override)
    except Exception as e:
        print(json.dumps({"passed": False,
                          "reason": f"加载签名失败：{type(e).__name__}: {e}"},
                         ensure_ascii=False))
        return 2

    _apply_override_consistency(sig, override)

    if args.tolerance is not None:
        sig.setdefault("margins", {})["toleranceMm"] = args.tolerance

    # --allow-missing-styles 是「显式豁免」通道：只在用户明确要求时放行，
    # 且必须留下 WARN，不能静默 PASS。
    if args.allow_missing_styles:
        try:
            with zipfile.ZipFile(path) as z:
                has_styles = "word/styles.xml" in z.namelist()
        except (zipfile.BadZipFile, OSError) as e:
            print(json.dumps({"passed": False, "reason": f"不是可读的 zip：{e}"},
                             ensure_ascii=False))
            return 2
        if not has_styles:
            return _run_without_styles(path, sig, args)

    code, result = run(path, sig, args)
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        _print_human(result)
    return code


def _run_without_styles(path: Path, sig: dict, args) -> int:
    """显式豁免 styles.xml 时的降级路径：只核页面几何，其余给 SKIP。"""
    rep = Report()
    rep.warn("package", "styles.xml", "存在 word/styles.xml", "缺失",
             "缺 styles.xml，字体/字号/行距/段距/缩进断言全部无法执行",
             "这是显式豁免（--allow-missing-styles）；正常情况下应视为包不完整")
    try:
        doc = Docx.__new__(Docx)
        from lxml import etree
        doc.path = path
        doc._etree = etree
        doc.zf = zipfile.ZipFile(path)
        doc.doc_root = etree.fromstring(doc.zf.read("word/document.xml"))
        doc.styles_root = etree.fromstring(b"<w:styles xmlns:w='%s'/>" % W_NS.encode())
        doc.names = set(doc.zf.namelist())
        doc.missing_styles = True
        try:
            assert_page_geometry(doc, build_expectation(sig), rep)
            # 底线守卫同样不受豁免通道影响（nextclaw-mod: 2026-12-01）
            assert_bottom_line(doc, rep)
        finally:
            doc.close()
    except Exception as e:
        rep.fail("package", "document.xml", "可解析", f"{type(e).__name__}: {e}",
                 "无法解析 document.xml")
    result = _finish(rep, sig, args, path)
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        _print_human(result)
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
