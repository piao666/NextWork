#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xlsx 插图 anchor 抗拉伸后处理（F-07，nextclaw 注入，2026-12-02）。

根因（C3 评测实证）：xlsxwriter 默认写 twoCellAnchor 且无 xdr:ext，图片尺寸由
from/to 两个单元格锚点推导——用户改列宽/行高，图片跟着拉伸变形。
`object_position:1` 只防 UI 手动拖拽，防不住行列尺寸变化。

修复：把**无 ext 的 twoCellAnchor**（图片锚点）转为 **oneCellAnchor + 显式 ext**：
- ext 由当前行列尺寸从 from/to 锚点反算（EMU），即「按写入时的版式冻结尺寸」；
- oneCellAnchor 只钉左上角位置（随行/列插入平移），尺寸恒等于 ext，
  改列宽 ±30% 也不变形——这是 OOXML 里「move but don't size with cells」的
  正确表达（twoCellAnchor 无 ext 在 schema 里根本不允许带 ext，
  CT_TwoCellAnchor 只有 from/to/内容/clientData；带 ext 的是 CT_OneCellAnchor）。

幂等：已是 oneCellAnchor / absoluteAnchor、或本就带显式 ext 的锚点一律不动；
只改 drawings part，其余 part 字节原样复制（保 part 语义，不碰 media/公式/样式）。

用法：
    python fix_image_anchors.py --input book.xlsx [--output book_anchored.xlsx]

默认另存 `<原名>_anchored.xlsx`，不覆盖源文件。输出单行 JSON：
    {"input":..., "output":..., "drawings_scanned":N, "converted":N,
     "already_ok":N, "skipped_non_image":N, "changed_parts":[...]}
退出码：0 成功（converted=0 也算成功，幂等重跑）/ 1 输入不可读或结构异常。

注意：本脚本只处理「图片」锚点（xdr:pic）。twoCellAnchor 里的形状/图表
（xdr:sp / xdr:graphicFrame）保持原样——图表随单元格缩放通常是期望行为。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

from lxml import etree

XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS = {"xdr": XDR, "a": A, "r": R}

EMU_PER_INCH = 914400
EMU_PER_PT = 12700
EMU_PER_PX = 9525  # 96 DPI
DEFAULT_COL_WIDTH_CHARS = 8.43
DEFAULT_ROW_HEIGHT_PT = 15.0
# Excel 默认字体（Calibri 11）最大数字宽度 7px（xlsxwriter 同口径）
MAX_DIGIT_WIDTH_PX = 7


def _col_px(width_chars: float) -> int:
    """列宽（字符数）→ 像素，与 xlsxwriter/Excel 的换算一致。"""
    if width_chars <= 0:
        return 0
    if width_chars < 1:
        return int(width_chars * (MAX_DIGIT_WIDTH_PX + 5) + 0.5)
    return int(width_chars * MAX_DIGIT_WIDTH_PX + 5)


def _sheet_metrics(zf: zipfile.ZipFile, drawing_part: str) -> dict | None:
    """由 drawing part 反查所属 worksheet，读默认/显式行列尺寸。

    链路：xl/drawings/_rels/drawingN.xml.rels 被哪个 sheet 引用 →
    该 sheet 的 <sheetFormatPr defaultColWidth/defaultRowHeight> 与 <cols>。
    找不到时返回 None（调用方按 Excel 默认值兜底）。
    """
    drawing_name = drawing_part.rsplit("/", 1)[-1]
    # sheet → drawing 的引用在 xl/worksheets/_rels/sheetN.xml.rels
    sheet_part = None
    for name in zf.namelist():
        if not re.fullmatch(r"xl/worksheets/_rels/sheet\d+\.xml\.rels", name):
            continue
        try:
            root = etree.fromstring(zf.read(name))
        except etree.XMLSyntaxError:
            continue
        for rel in root:
            target = rel.get("Target", "")
            if target.rsplit("/", 1)[-1] == drawing_name and "drawing" in rel.get("Type", ""):
                sheet_part = "xl/worksheets/" + name.rsplit("/", 1)[-1].removesuffix(".rels")
                break
        if sheet_part:
            break

    metrics = {
        "default_col_px": _col_px(DEFAULT_COL_WIDTH_CHARS),
        "default_row_emu": int(DEFAULT_ROW_HEIGHT_PT * EMU_PER_PT),
        "cols": {},   # 1-based col index → px
        "rows": {},   # 1-based row index → EMU
    }
    if not sheet_part or sheet_part not in zf.namelist():
        return metrics
    try:
        root = etree.fromstring(zf.read(sheet_part))
    except etree.XMLSyntaxError:
        return metrics
    sml = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    fmt = root.find(f"{{{sml}}}sheetFormatPr")
    if fmt is not None:
        if fmt.get("defaultColWidth"):
            metrics["default_col_px"] = _col_px(float(fmt.get("defaultColWidth")))
        if fmt.get("defaultRowHeight"):
            metrics["default_row_emu"] = int(float(fmt.get("defaultRowHeight")) * EMU_PER_PT)
    for col in root.iter(f"{{{sml}}}col"):
        try:
            lo, hi = int(col.get("min")), int(col.get("max"))
            px = _col_px(float(col.get("width", DEFAULT_COL_WIDTH_CHARS)))
            hidden = col.get("hidden") == "1"
            for i in range(lo, min(hi, 16384) + 1):
                metrics["cols"][i] = 0 if hidden else px
        except (TypeError, ValueError):
            continue
    for row in root.iter(f"{{{sml}}}row"):
        try:
            idx = int(row.get("r"))
            if row.get("ht"):
                metrics["rows"][idx] = 0 if row.get("hidden") == "1" else int(float(row.get("ht")) * EMU_PER_PT)
        except (TypeError, ValueError):
            continue
    return metrics


def _anchor_offset_emu(anchor_el, metrics: dict, axis: str) -> int:
    """from/to 锚点内的 colOff/rowOff（EMU）；缺失按 0。"""
    off = anchor_el.find(f"xdr:{'colOff' if axis == 'x' else 'rowOff'}", NS)
    try:
        return int(off.text) if off is not None and off.text else 0
    except ValueError:
        return 0


def _cell_pos_emu(anchor_el, metrics: dict, axis: str) -> int:
    """锚点单元格的累计位置（EMU）：前面所有列宽/行高之和 + 单元格内偏移。"""
    idx_el = anchor_el.find(f"xdr:{'col' if axis == 'x' else 'row'}", NS)
    idx = int(idx_el.text)  # 0-based
    table = metrics["cols"] if axis == "x" else metrics["rows"]
    default = metrics["default_col_px"] * EMU_PER_PX if axis == "x" else metrics["default_row_emu"]
    total = 0
    for i in range(1, idx + 1):  # 1-based 遍历到锚点列/行之前
        size = table.get(i, default)
        total += size * EMU_PER_PX if axis == "x" else size
    return total + _anchor_offset_emu(anchor_el, metrics, axis)


def _image_native_emu(zf: zipfile.ZipFile, drawing_part: str, pic_el) -> tuple[int, int] | None:
    """读图片原始像素尺寸（Pillow 可选；缺省时返回 None，走锚点反算）。"""
    try:
        from PIL import Image
    except ImportError:
        return None
    blip = pic_el.find(".//a:blip", NS)
    if blip is None:
        return None
    rid = blip.get(f"{{{R}}}embed")
    if not rid:
        return None
    drawing_name = drawing_part.rsplit("/", 1)[-1]
    rels_name = f"xl/drawings/_rels/{drawing_name}.rels"
    if rels_name not in zf.namelist():
        return None
    try:
        rels = etree.fromstring(zf.read(rels_name))
    except etree.XMLSyntaxError:
        return None
    target = None
    for rel in rels:
        if rel.get("Id") == rid:
            target = rel.get("Target", "")
            break
    if not target:
        return None
    # 规范相对路径（../media/image1.png → xl/media/image1.png）
    import posixpath
    media = posixpath.normpath(posixpath.join("xl/drawings", target))
    if media not in zf.namelist():
        return None
    try:
        import io
        with Image.open(io.BytesIO(zf.read(media))) as im:
            w, h = im.size
        return w * EMU_PER_PX, h * EMU_PER_PX
    except Exception:
        return None


def fix_drawing(zf: zipfile.ZipFile, part: str, stats: dict) -> bytes | None:
    """处理一个 drawing part；无改动返回 None。"""
    try:
        root = etree.fromstring(zf.read(part))
    except etree.XMLSyntaxError as e:
        raise ValueError(f"{part}: XML 解析失败 {e}") from e
    metrics = _sheet_metrics(zf, part)
    changed = False
    for pos, anchor in enumerate(list(root)):
        tag = etree.QName(anchor).localname
        if tag == "oneCellAnchor":
            # 幂等判据：oneCellAnchor 必须带显式 ext；缺 ext 同样会随行列拉伸
            if anchor.find("xdr:ext", NS) is not None:
                stats["already_ok"] += 1
                continue
        elif tag != "twoCellAnchor":
            stats["already_ok"] += 1
            continue
        # twoCellAnchor 带 ext（非标准写法）视为已有显式尺寸，不动
        if tag == "twoCellAnchor" and anchor.find("xdr:ext", NS) is not None:
            stats["already_ok"] += 1
            continue
        pic = anchor.find("xdr:pic", NS)
        frm = anchor.find("xdr:from", NS)
        if pic is None or frm is None:
            stats["skipped_non_image"] += 1
            continue
        # 尺寸取值优先级：
        # ① pic/spPr/a:xfrm/a:ext —— 生成器写入的权威设计尺寸（xlsxwriter 恒写，
        #    openpyxl 也写）；锚点 from/to 只是它的单元格表达，反算有取整误差。
        # ② 无 xfrm ext 时按当前行列尺寸从 from/to 反算。
        # ③ 反算退化（隐藏行列/零尺寸）时退回图片原始像素尺寸。
        cx = cy = 0
        xfrm_ext = pic.find("xdr:spPr/a:xfrm/a:ext", NS)
        if xfrm_ext is not None:
            try:
                cx, cy = int(xfrm_ext.get("cx", 0)), int(xfrm_ext.get("cy", 0))
            except ValueError:
                cx = cy = 0
        if (cx <= 0 or cy <= 0) and tag == "twoCellAnchor":
            to = anchor.find("xdr:to", NS)
            if to is not None:
                cx = _cell_pos_emu(to, metrics, "x") - _cell_pos_emu(frm, metrics, "x")
                cy = _cell_pos_emu(to, metrics, "y") - _cell_pos_emu(frm, metrics, "y")
        if cx <= 0 or cy <= 0:
            # 锚点反算退化（隐藏行列/零尺寸）或缺 to：退回图片原始像素尺寸
            native = _image_native_emu(zf, part, pic)
            if native is None:
                stats["skipped_non_image"] += 1
                continue
            cx, cy = native
        # 原位替换，保持锚点顺序（z-order）不变。
        # oneCellAnchor 的 schema 子元素序：from, ext, 内容(pic/sp/...), clientData；
        # twoCellAnchor 的 to 在 oneCellAnchor 里非法，必须丢弃。
        new = etree.Element(f"{{{XDR}}}oneCellAnchor")
        new.append(frm)          # from 原样搬（含 col/colOff/row/rowOff）
        ext = etree.SubElement(new, f"{{{XDR}}}ext")
        ext.set("cx", str(cx))
        ext.set("cy", str(cy))
        for child in list(anchor):
            if child is frm or etree.QName(child).localname == "to":
                continue
            new.append(child)    # pic / clientData 等照搬
        # 同步 pic 内 a:xfrm 的 ext（个别阅读器读它而非锚点 ext），off 不动
        xfrm_ext = pic.find("xdr:spPr/a:xfrm/a:ext", NS)
        if xfrm_ext is not None:
            xfrm_ext.set("cx", str(cx))
            xfrm_ext.set("cy", str(cy))
        root[pos] = new
        changed = True
        stats["converted"] += 1
    if not changed:
        return None
    return etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)


def fix_workbook(src: Path, dst: Path) -> dict:
    stats = {"drawings_scanned": 0, "converted": 0, "already_ok": 0,
             "skipped_non_image": 0, "changed_parts": []}
    with zipfile.ZipFile(src) as zin:
        drawing_parts = sorted(n for n in zin.namelist()
                               if re.fullmatch(r"xl/drawings/drawing\d+\.xml", n))
        replacements = {}
        for part in drawing_parts:
            stats["drawings_scanned"] += 1
            data = fix_drawing(zin, part, stats)
            if data is not None:
                replacements[part] = data
                stats["changed_parts"].append(part)
        with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                data = replacements.get(item.filename)
                if data is None:
                    data = zin.read(item.filename)
                zout.writestr(item, data)
    return {"input": str(src), "output": str(dst), **stats}


def main() -> int:
    ap = argparse.ArgumentParser(description="xlsx 插图 anchor 抗拉伸：无 ext 的 twoCellAnchor → oneCellAnchor+显式 ext")
    ap.add_argument("--input", required=True, help="源 xlsx（不覆盖）")
    ap.add_argument("--output", help="输出路径；默认 <原名>_anchored.xlsx")
    args = ap.parse_args()
    src = Path(args.input)
    if not src.is_file():
        print(json.dumps({"error": f"输入不存在: {src}"}, ensure_ascii=False))
        return 1
    dst = Path(args.output) if args.output else src.with_name(src.stem + "_anchored" + src.suffix)
    if dst.resolve() == src.resolve():
        print(json.dumps({"error": "输出路径不得与源文件相同（本脚本不覆盖源）"}, ensure_ascii=False))
        return 1
    try:
        result = fix_workbook(src, dst)
    except (zipfile.BadZipFile, OSError, ValueError) as e:
        print(json.dumps({"error": f"{type(e).__name__}: {e}", "input": str(src)}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())