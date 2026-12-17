#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""assert_sheet_layout.py —— xlsx 版式门禁：断言工作簿的版式落在签名容差内。

为什么需要（D7 实测缺口）
------------------------
`assert_layout.py` 只覆盖 docx。xlsx 侧的版式取值（网格线 / 隔行底纹 / 冻结首行 /
表头底纹 / 字体 / 字号）**只有散文描述，没有任何代码门禁**。D7 跑次结果：
X1 中文字体、X2 字号、X4 表头底纹、X7 金额公式全过，但

    X3 关闭网格线  —— 缺
    X5 隔行底纹    —— 缺
    X6 冻结首行    —— 缺

三项全缺，交付前无人发现。根因不是「模型不知道有签名」，而是**签名里的取值只存在
于 JSON 里，模型读 SKILL.md 时没读到，也没有任何门禁会因为它没做而失败**。
本脚本把这三项（以及 X1/X2/X4）变成可执行断言，漏做即非零退出。

断言维度
--------
    X1  中文字体 = 签名 fonts.body（默认 微软雅黑）
    X2  正文字号 = 签名 body.fontSizePt（默认 11pt），且 ≥ body.fontSizeMinPt（9pt 底线）
    X3  网格线关闭：sheetView/@showGridLines == "0"
    X4  表头底纹 + 加粗：存在 headerFill 的 fill 且表头行字体带 <b/>
    X5  隔行底纹：存在 zebraFill 的 fill，且偶数数据行引用它
    X6  冻结首行：<pane ySplit="1" topLeftCell="A2" state="frozen"/>
    X7  金额/派生列是公式（不是写死的值）：--check-formulas 时检查

为什么不复用 openpyxl 高层 API
------------------------------
`ws.freeze_panes` / `ws.sheet_view.showGridLines` 能读，但「某个 fill 被哪些行引用」
需要逐格扫，且 openpyxl 会把「未显式设置的属性」读成继承值——判据要的是**文件里
到底写了什么**，不是 openpyxl 的解析结果。所以直接读 OOXML（与 qa_deck.py 同口径），
openpyxl 只在需要时作为交叉验证。

用法
----
    python assert_sheet_layout.py out.xlsx
    python assert_sheet_layout.py out.xlsx --signature general-sheet
    python assert_sheet_layout.py out.xlsx --json result.json
    python assert_sheet_layout.py out.xlsx --check-formulas --formula-column 金额

退出码：0 全过 / 1 有 FAIL / 2 用法或文件错误

--override 语义（与 assert_layout.py 一致）
------------------------------------------
用户明确指定版式时断言基准随之切换，否则用户的正当要求会被基线判 FAIL 再被「修回去」：
    python assert_sheet_layout.py out.xlsx --override '{"table":{"showGridLines":true}}'
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

_HERE = Path(__file__).resolve().parent
for _p in (str(_HERE), str(_HERE / "scripts")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from lxml import etree  # noqa: E402

NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_PKG = "http://schemas.openxmlformats.org/package/2006/relationships"

# 与 general-sheet.json 对齐的兜底默认值（--signature 读不到时用）
DEFAULT_GATE = {
    "bodyFont": "微软雅黑",
    "bodyFontSizePt": 11,
    "bodyFontSizeMinPt": 9,
    "headerFill": "F2F2F2",
    "headerBold": True,
    "showGridLines": False,
    "zebra": True,
    "zebraFill": "F7F9FC",
    "freezeHeaderRow": True,
}

# 中文无字形、不能承载中文的字体（与 qa_deck G8 同口径）
WESTERN_ONLY = {
    "arial", "calibri", "cambria", "timesnewroman", "times", "georgia",
    "verdana", "tahoma", "segoeui", "helvetica", "couriernew", "consolas",
}


def _q(tag: str) -> str:
    return f"{{{NS_MAIN}}}{tag}"


def load_signature(spec: str | None) -> dict:
    """读签名 JSON 的 qaGate 部分；找不到时回落默认值。"""
    gate = dict(DEFAULT_GATE)
    if not spec:
        return gate
    cand = Path(spec)
    if not cand.is_file():
        for base in (Path(__file__).resolve().parent.parent / "xlsx" / "signatures",
                     Path(__file__).resolve().parent / "signatures"):
            p = base / f"{spec}.json"
            if p.is_file():
                cand = p
                break
    if not cand.is_file():
        print(f"警告：签名 {spec} 未找到，使用默认基线", file=sys.stderr)
        return gate
    try:
        data = json.loads(cand.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        print(f"警告：签名 {spec} 解析失败（{e}），使用默认基线", file=sys.stderr)
        return gate

    fonts = data.get("fonts") or {}
    body = data.get("body") or {}
    table = data.get("table") or {}
    heading = (data.get("heading") or {}).get("headerRow") or {}
    gate["bodyFont"] = fonts.get("body") or gate["bodyFont"]
    gate["bodyLatin"] = fonts.get("bodyLatin")
    gate["bodyFontSizePt"] = body.get("fontSizePt", gate["bodyFontSizePt"])
    gate["bodyFontSizeMinPt"] = body.get("fontSizeMinPt", gate["bodyFontSizeMinPt"])
    gate["headerFill"] = heading.get("fill") or table.get("headerFill") or gate["headerFill"]
    gate["headerBold"] = heading.get("bold", gate["headerBold"])
    gate["showGridLines"] = table.get("showGridLines", gate["showGridLines"])
    gate["zebra"] = table.get("zebra", gate["zebra"])
    gate["zebraFill"] = table.get("zebraFill") or gate["zebraFill"]
    gate["freezeHeaderRow"] = table.get("freezeHeaderRow", gate["freezeHeaderRow"])
    return gate


def _merge_override(gate: dict, override: str | None) -> dict:
    if not override:
        return gate
    try:
        patch = json.loads(override)
    except json.JSONDecodeError as e:
        print(f"错误：--override 不是合法 JSON（{e}）", file=sys.stderr)
        sys.exit(2)
    table = patch.get("table") or {}
    body = patch.get("body") or {}
    fonts = patch.get("fonts") or {}
    heading = (patch.get("heading") or {}).get("headerRow") or {}
    for k, v in (("showGridLines", table.get("showGridLines")),
                 ("zebra", table.get("zebra")),
                 ("zebraFill", table.get("zebraFill")),
                 ("freezeHeaderRow", table.get("freezeHeaderRow")),
                 ("headerFill", table.get("headerFill") or heading.get("fill")),
                 ("headerBold", heading.get("bold")),
                 ("bodyFont", fonts.get("body")),
                 ("bodyLatin", fonts.get("bodyLatin")),
                 ("bodyFontSizePt", body.get("fontSizePt")),
                 ("bodyFontSizeMinPt", body.get("fontSizeMinPt"))):
        if v is not None:
            gate[k] = v
    return gate


# ---------------------------------------------------------------------------
# 解析
# ---------------------------------------------------------------------------
class Sheet:
    """一个 worksheet 的版式事实。"""

    def __init__(self, name: str, path: str, root):
        self.name = name
        self.path = path
        self.root = root
        sv = root.find(f".//{_q('sheetView')}")
        self.show_grid_lines = (sv.get("showGridLines") if sv is not None else None)
        self.tab_selected = (sv.get("tabSelected") if sv is not None else None)
        pane = root.find(f".//{_q('pane')}")
        self.pane = dict(pane.attrib) if pane is not None else {}
        self.col_widths = {}
        for col in root.iter(_q("col")):
            try:
                self.col_widths[int(col.get("min"))] = float(col.get("width"))
            except (TypeError, ValueError):
                continue

    def rows(self) -> dict:
        """row_number → [(col_number, cell_element)]"""
        out = {}
        sheet_data = self.root.find(_q("sheetData"))
        if sheet_data is None:
            return out
        for row in sheet_data.findall(_q("row")):
            try:
                r = int(row.get("r"))
            except (TypeError, ValueError):
                continue
            cells = []
            for c in row.findall(_q("c")):
                ref = c.get("r") or ""
                m = re.match(r"([A-Z]+)(\d+)", ref)
                if not m:
                    continue
                col = 0
                for ch in m.group(1):
                    col = col * 26 + (ord(ch) - 64)
                cells.append((col, c))
            out[r] = cells
        return out


class SheetTextError(ValueError):
    """单元格文本无法按 OOXML 规则解码（共享字符串表缺失/损坏或索引非法）。"""


def _rich_text(container) -> str:
    """按文档顺序拼接 si/is 的直接 <t> 与富文本 <r> 内 <t>。

    只取 <t> 和 <r><t>，跳过 <rPh> 注音与 <phoneticPr> 等非显示内容。
    lxml 的标签名始终展开为 {namespace}local，因此不依赖 XML 前缀写法。
    """
    if container is None:
        return ""
    parts = []
    for child in container:
        if child.tag == _q("t"):
            parts.append(child.text or "")
        elif child.tag == _q("r"):
            for sub in child:
                if sub.tag == _q("t"):
                    parts.append(sub.text or "")
    return "".join(parts)


def load_shared_strings(z: zipfile.ZipFile) -> list[str] | None:
    """一次读取 xl/sharedStrings.xml，按 <si> 顺序返回文本；部件缺失返回 None。

    富文本多个 <r><t> 按顺序拼接并忽略 <rPh> 注音；合法空字符串保留为空串。
    表存在但 XML 非法或根元素不对时抛 SheetTextError，不静默当作空表。
    t="s" 单元格的 <v> 是 0 基下标，xlsxwriter/openpyxl 同此规则。
    """
    if "xl/sharedStrings.xml" not in z.namelist():
        return None
    try:
        root = etree.fromstring(z.read("xl/sharedStrings.xml"))
    except etree.XMLSyntaxError as e:
        raise SheetTextError(f"xl/sharedStrings.xml 不是合法 XML：{e}") from e
    if root.tag != _q("sst"):
        raise SheetTextError(
            f"xl/sharedStrings.xml 根元素应为 sst，实际为 {root.tag!r}")
    return [_rich_text(si) for si in root if si.tag == _q("si")]


def _shared_string_text(c, shared_strings: list[str] | None) -> str:
    ref = c.get("r") or "<无r>"
    v = c.find(_q("v"))
    if v is None:
        raise SheetTextError(
            f"单元格 {ref} 声明 t=\"s\"，但缺少 <v> 共享字符串索引")
    raw = (v.text or "").strip()
    if not re.fullmatch(r"[+-]?[0-9]+", raw, re.ASCII):
        raise SheetTextError(
            f"单元格 {ref} 的共享字符串索引不是整数：{raw!r}（<v> 原文={v.text!r}）")
    idx = int(raw)
    if idx < 0:
        raise SheetTextError(f"单元格 {ref} 的共享字符串索引为负数：{idx}")
    if shared_strings is None:
        raise SheetTextError(
            f"单元格 {ref} 引用共享字符串索引 {idx}，但包内缺少 xl/sharedStrings.xml")
    if idx >= len(shared_strings):
        raise SheetTextError(
            f"单元格 {ref} 的共享字符串索引越界：{idx}"
            f"（xl/sharedStrings.xml 只有 {len(shared_strings)} 项）")
    return shared_strings[idx]


def _cell_text(c, shared_strings: list[str] | None = None) -> str:
    """取单元格显示文本：t=s 查共享池；inlineStr 拼接 run；其余取 <v> 缓存。

    shared_strings 由 load_shared_strings 一次加载后传入；仅在 t="s" 且
    共享表缺失/索引非法时显式抛 SheetTextError，其他类型保持原取值语义。
    """
    t = c.get("t") or ""
    if t == "inlineStr":
        is_el = c.find(_q("is"))
        return _rich_text(is_el if is_el is not None else c)
    if t == "s":
        return _shared_string_text(c, shared_strings)
    v = c.find(_q("v"))
    return (v.text or "") if v is not None else ""


def _cell_style(c) -> int | None:
    try:
        return int(c.get("s")) if c.get("s") is not None else None
    except (TypeError, ValueError):
        return None


def load_styles(z: zipfile.ZipFile) -> dict:
    """styles.xml → {font_index: {name, sz, bold}, fill_index: rgb}"""
    fonts, fills = {}, {}
    try:
        root = etree.fromstring(z.read("xl/styles.xml"))
    except (KeyError, etree.XMLSyntaxError):
        return {"fonts": fonts, "fills": fills}
    fonts_el = root.find(_q("fonts"))
    if fonts_el is not None:
        for i, f in enumerate(fonts_el.findall(_q("font"))):
            name = f.find(_q("name"))
            sz = f.find(_q("sz"))
            fonts[i] = {
                "name": name.get("val") if name is not None else None,
                "sz": float(sz.get("val")) if sz is not None and sz.get("val") else None,
                "bold": f.find(_q("b")) is not None,
            }
    fills_el = root.find(_q("fills"))
    if fills_el is not None:
        for i, f in enumerate(fills_el.findall(_q("fill"))):
            pattern = f.find(_q("patternFill"))
            if pattern is None:
                continue
            fg = pattern.find(_q("fgColor"))
            rgb = None
            if fg is not None:
                rgb = fg.get("rgb") or fg.get("theme") or fg.get("indexed")
            fills[i] = (rgb or "").upper()[-6:] if rgb else None
    return {"fonts": fonts, "fills": fills}


def resolve_xf_map(z: zipfile.ZipFile) -> dict:
    """cellXfs 索引 → (fontId, fillId)。cell 的 s 属性指的是 cellXfs 的下标。"""
    out = {}
    try:
        root = etree.fromstring(z.read("xl/styles.xml"))
    except (KeyError, etree.XMLSyntaxError):
        return out
    xfs = root.find(_q("cellXfs"))
    if xfs is None:
        return out
    for i, xf in enumerate(xfs.findall(_q("xf"))):
        try:
            out[i] = (int(xf.get("fontId") or 0), int(xf.get("fillId") or 0))
        except (TypeError, ValueError):
            out[i] = (0, 0)
    return out


def sheet_paths(z: zipfile.ZipFile) -> list:
    """按 workbook.xml 的顺序返回 [(sheet_name, part_path)]。"""
    try:
        wb = etree.fromstring(z.read("xl/workbook.xml"))
        rels = etree.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    except (KeyError, etree.XMLSyntaxError):
        # 退化：按文件名排序
        out = []
        for n in sorted(z.namelist()):
            m = re.match(r"xl/worksheets/(sheet\d+\.xml)$", n)
            if m:
                out.append((m.group(1), n))
        return out
    rel_map = {}
    for rel in rels.findall(f"{{{NS_PKG}}}Relationship"):
        rel_map[rel.get("Id")] = rel.get("Target") or ""
    out = []
    sheets_el = wb.find(_q("sheets"))
    if sheets_el is None:
        return out
    for s in sheets_el.findall(_q("sheet")):
        rid = s.get(f"{{{NS_REL}}}id")
        target = rel_map.get(rid, "")
        target = target.lstrip("/")
        if not target.startswith("xl/"):
            target = "xl/" + target
        if target in z.namelist():
            out.append((s.get("name") or target, target))
    return out


# ---------------------------------------------------------------------------
# 断言
# ---------------------------------------------------------------------------
class Result:
    def __init__(self):
        self.checks = []

    def add(self, cid: str, ok: bool, detail: str = "", level: str = "error"):
        self.checks.append({"id": cid, "status": "PASS" if ok else "FAIL",
                             "level": level, "detail": detail})
        return ok

    def skip(self, cid: str, why: str):
        self.checks.append({"id": cid, "status": "SKIP", "level": "info", "detail": why})

    @property
    def failed(self):
        return [c for c in self.checks if c["status"] == "FAIL"]


def detect_header_row(rows: dict, styles: dict, xf_map: dict,
                      shared_strings: list[str] | None = None) -> int | None:
    """识别表头行：**同一行有 ≥2 个非空单元格**的最上面一行。

    为什么不能直接取第 1 行：真实产物常见「大标题在第 1 行、表头在第 3 行」
    的仪表盘式布局（A4 复算底稿就是「决策总览」18pt 标题 + 空行 + 表头）。
    表头行的结构特征是「一行里铺开多个列名」，标题行只有一个单元格。
    """
    for r in sorted(rows):
        cells = [(c, _cell_text(c, shared_strings).strip()) for _c, c in rows[r]]
        non_empty = [t for _c, t in cells if t]
        if len(non_empty) >= 2:
            return r
    return None


def find_zebra_rows(rows: dict, data_start: int, xf_map: dict, fills: dict,
                    want: str) -> set:
    """数据行里带目标底纹的行号集合。"""
    out = set()
    for r in sorted(rows):
        if r <= data_start:
            continue
        for _col, c in rows[r]:
            s = _cell_style(c)
            if s is None or s not in xf_map:
                continue
            if (fills.get(xf_map[s][1]) or "").upper() == want:
                out.add(r)
                break
    return out


def check_sheet(path: Path, gate: dict, check_formulas: bool,
                formula_column: str | None) -> Result:
    res = Result()
    with zipfile.ZipFile(path) as z:
        styles = load_styles(z)
        xf_map = resolve_xf_map(z)
        fonts = styles["fonts"]
        fills = styles["fills"]
        sheets = sheet_paths(z)
        if not sheets:
            res.add("S0", False, "找不到任何 worksheet")
            return res

        name, part = sheets[0]
        try:
            root = etree.fromstring(z.read(part))
        except etree.XMLSyntaxError as e:
            res.add("S0", False, f"{part} 不是合法 XML：{e}")
            return res
        ws = Sheet(name, part, root)
        rows = ws.rows()
        if not rows:
            res.add("S0", False, f"{name} 没有任何行")
            return res

        shared_strings = load_shared_strings(z)
        header_row = detect_header_row(rows, styles, xf_map, shared_strings)
        if header_row is None:
            res.add("S0", False, f"{name} 找不到表头行（没有任何一行有 ≥2 个非空单元格）")
            return res
        data_rows = [r for r in sorted(rows) if r > header_row]

        # --- X1/X2 字体与字号（取表头与数据行的首个有字单元格） -------------
        def font_of(row_no):
            for _col, c in rows.get(row_no) or []:
                if not _cell_text(c, shared_strings).strip():
                    continue
                s = _cell_style(c)
                if s is None or s not in xf_map:
                    continue
                fid = xf_map[s][0]
                return fonts.get(fid) or {}
            return {}

        h_font = font_of(header_row)
        b_font = font_of(data_rows[0]) if data_rows else {}
        want_font = gate["bodyFont"]
        got_font = (b_font.get("name") or "").strip()
        res.add("X1", got_font == want_font,
                f"正文中文字体={got_font or '未设置'}（期望 {want_font}；"
                f"取第 {data_rows[0] if data_rows else '-'} 行首个有字单元格）")

        got_sz = b_font.get("sz")
        want_sz = gate["bodyFontSizePt"]
        res.add("X2", got_sz is not None and abs(got_sz - want_sz) < 1e-6,
                f"正文字号={got_sz}（期望 {want_sz}）")
        # 底线：字号不得低于签名下限（W6 底线维度，不受 override 影响）
        if got_sz is not None:
            res.add("X2b", got_sz >= gate["bodyFontSizeMinPt"] - 1e-9,
                    f"正文字号 {got_sz}pt ≥ 底线 {gate['bodyFontSizeMinPt']}pt")

        # --- X3 网格线 -----------------------------------------------------
        want_grid = gate["showGridLines"]
        actual_grid_off = (ws.show_grid_lines == "0")
        if want_grid is False:
            res.add("X3", actual_grid_off,
                    f"showGridLines={ws.show_grid_lines!r}（期望关闭 \"0\"；"
                    "漏设时 Excel 会显示全部灰色网格线）")
        else:
            res.add("X3", not actual_grid_off,
                    f"showGridLines={ws.show_grid_lines!r}（用户要求显示网格线）")

        # --- X4 表头底纹 + 加粗 --------------------------------------------
        want_fill = (gate["headerFill"] or "").upper()
        header_fills = set()
        for _col, c in rows.get(header_row) or []:
            s = _cell_style(c)
            if s is None or s not in xf_map:
                continue
            rgb = fills.get(xf_map[s][1])
            if rgb:
                header_fills.add(rgb.upper())
        res.add("X4", want_fill in header_fills,
                f"表头底纹={sorted(header_fills) or '无'}（期望含 {want_fill}）")
        if gate["headerBold"]:
            res.add("X4b", bool(h_font.get("bold")),
                    f"表头加粗={h_font.get('bold')}")

        # --- X5 隔行底纹 ---------------------------------------------------
        want_zebra = (gate["zebraFill"] or "").upper()
        zebra_rows = find_zebra_rows(rows, header_row, xf_map, fills, want_zebra)
        if gate["zebra"]:
            # 判据：偶数数据行（工作表行号偶数）应带底纹，且至少命中一行
            even_data = {r for r in data_rows if r % 2 == 0}
            hit = zebra_rows & even_data
            res.add("X5", bool(hit),
                    f"隔行底纹 {want_zebra} 命中偶数数据行 {sorted(hit)[:5] or '无'}"
                    f"（共 {len(zebra_rows)} 行带底纹；漏做则整表无底纹）")
        else:
            res.skip("X5", "签名要求不隔行")

        # --- X6 冻结首行 ---------------------------------------------------
        pane = ws.pane
        frozen = (pane.get("state") == "frozen"
                  and str(pane.get("ySplit", "")) not in ("", "0"))
        if gate["freezeHeaderRow"]:
            res.add("X6", frozen,
                    f"pane={pane or '无'}"
                    f"（期望 state=frozen 且 ySplit≥1；漏设则向下滚动丢失列名）")
        else:
            res.skip("X6", "签名要求不冻结")

        # --- X7 公式列 -----------------------------------------------------
        if check_formulas and formula_column:
            col_no = None
            for _col, c in rows.get(header_row) or []:
                if formula_column in _cell_text(c, shared_strings):
                    col_no = _col
                    break
            if col_no is None:
                res.add("X7", False, f"表头找不到「{formula_column}」列")
            else:
                total = 0
                with_f = 0
                for r in data_rows:
                    for col, c in rows.get(r) or []:
                        if col != col_no:
                            continue
                        if not _cell_text(c, shared_strings).strip():
                            continue
                        total += 1
                        if c.find(_q("f")) is not None:
                            with_f += 1
                res.add("X7", total > 0 and with_f == total,
                        f"「{formula_column}」列 {with_f}/{total} 个单元格是公式"
                        "（写死值会在源数据变动后不重算）")
        else:
            res.skip("X7", "未启用 --check-formulas")

    return res


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="xlsx 版式门禁（X1-X7）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=("示例：\n"
                "  python assert_sheet_layout.py out.xlsx\n"
                "  python assert_sheet_layout.py out.xlsx --signature general-sheet\n"
                "  python assert_sheet_layout.py out.xlsx --check-formulas --formula-column 金额\n"
                "退出码：0 全过 / 1 有 FAIL / 2 用法错误"))
    ap.add_argument("xlsx", help="要检查的 .xlsx 路径")
    ap.add_argument("--signature", default=None,
                    help="版式签名（名字或路径，默认 general-sheet）")
    ap.add_argument("--override", default=None,
                    help="JSON 字符串，切换断言基准（用户显式指定版式时用）")
    ap.add_argument("--check-formulas", action="store_true",
                    help="启用 X7：检查指定列是否为公式")
    ap.add_argument("--formula-column", default=None,
                    help="X7 要检查的列（表头包含该文本，如 金额 / 合计）")
    ap.add_argument("--json", metavar="FILE", help="把结果另存为 JSON")
    args = ap.parse_args(argv)

    p = Path(args.xlsx)
    if not p.is_file():
        print(f"Error: {p} 不存在", file=sys.stderr)
        return 2
    if p.suffix.lower() not in (".xlsx", ".xlsm"):
        print(f"Error: 需要 .xlsx / .xlsm，收到 {p.suffix}", file=sys.stderr)
        return 2
    try:
        zipfile.ZipFile(p).close()
    except zipfile.BadZipFile as e:
        print(f"Error: {p} 不是有效 zip（{e}）", file=sys.stderr)
        return 2

    gate = _merge_override(load_signature(args.signature), args.override)
    try:
        res = check_sheet(p, gate, args.check_formulas, args.formula_column)
    except Exception as e:      # noqa: BLE001 —— CLI 边界，任何异常都要给出可读信息
        print(f"Error: 检查过程异常：{type(e).__name__}: {e}", file=sys.stderr)
        return 1

    out = {
        "passed": not res.failed,
        "file": str(p),
        "gate": gate,
        "summary": {
            "total": len(res.checks),
            "pass": sum(1 for c in res.checks if c["status"] == "PASS"),
            "fail": len(res.failed),
            "skip": sum(1 for c in res.checks if c["status"] == "SKIP"),
        },
        "checks": res.checks,
    }
    print("=" * 72)
    print(f"XLSX 版式门禁  {p.name}")
    print("=" * 72)
    for c in res.checks:
        mark = {"PASS": "OK  ", "FAIL": "FAIL", "SKIP": "--  "}[c["status"]]
        print(f"[{mark}] {c['id']:<4} {c['detail']}")
    print()
    s = out["summary"]
    print(f"结果: {'PASS' if out['passed'] else 'FAIL'}   "
          f"pass={s['pass']} fail={s['fail']} skip={s['skip']}")

    if args.json:
        o = Path(args.json)
        o.parent.mkdir(parents=True, exist_ok=True)
        o.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n结构化结果已写入 {o}")
    return 0 if out["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
