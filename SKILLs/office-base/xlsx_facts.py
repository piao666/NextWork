#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xlsx 包结构计数 —— xlsx_probe.py 与 content_assert.py --baseline 的唯一口径。

为什么单独抽这一层：
    「保存前探查」和「保存后包完整性断言」必须用完全相同的计数口径，
    否则会出现 probe 说有 738 张图、assert 却认为没减少的假通过（或反向误杀）。
    两份脚本都只 import 本模块，不各写一份正则。

计数口径（全部只读 zip 目录项，不解压、不落盘）：
    media_count    xl/media/ 下的文件数（不含目录条目）
    drawings_count xl/drawings/drawing*.xml 的文件数
    charts_count   xl/charts/chart*.xml 的文件数
    cellimages     包内任意位置名为 cellimages.xml 的 part（WPS 写在
                   xl/cellimages.xml，比对不区分大小写，兼容 cellImages.xml）
    dispimg_cells  各 worksheet XML 中，<c> 直接子元素 <f> 的文本含 DISPIMG
                   （不区分大小写，兼容 _xlfn.DISPIMG）的单元格数。
                   共享公式（<f t="shared" si="N"/>）的从属单元格自身没有公式
                   文本，只按带文本的主单元格计 1 —— 与「一张图一个 DISPIMG
                   主单元格」的实际存放方式一致。

只依赖 zipfile + 一个 XML 解析器（优先 lxml，缺失时退回 stdlib xml.etree，
两者 iter/tag/get/attrib 语义一致），不 import 本目录其他模块，可被任意入口
安全复用。
"""

import re
import zipfile

try:
    from lxml import etree as _etree
except ImportError:  # embeddable 环境未带 lxml 时仍可用
    import xml.etree.ElementTree as _etree


def parse_xml(data: bytes):
    """解析一段 XML 字节，返回根元素（lxml 优先，stdlib 兜底）。"""
    return _etree.fromstring(data)

# WPS 私有单元格图片 part：xl/cellimages.xml（历史版本也出现过 xl/cellImages.xml）
_CELLIMAGES_RE = re.compile(r"(?:^|/)cellimages\.xml$", re.IGNORECASE)
_MEDIA_RE = re.compile(r"^xl/media/[^/]+$", re.IGNORECASE)
_DRAWING_RE = re.compile(r"^xl/drawings/drawing[^/]*\.xml$", re.IGNORECASE)
_CHART_RE = re.compile(r"^xl/charts/chart[^/]*\.xml$", re.IGNORECASE)
_SHEET_RE = re.compile(r"^xl/worksheets/sheet[^/]*\.xml$", re.IGNORECASE)


def lname(tag) -> str:
    """取本地名（去 {namespace}）。非字符串标签（注释/PI）返回空串。"""
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def xlsx_sheets(zf: zipfile.ZipFile) -> list:
    """按 workbook.xml 中 <sheet> 的声明顺序返回 [{"name":..,"part":..}]。

    r:id -> 实际 part 路径经 xl/_rels/workbook.xml.rels 解析（Target 可能带
    前导 "/" 或相对 xl/ 的 "worksheets/sheet1.xml"）。rels 缺失时退回文件名序，
    仍能给出 part，只是顺序可能与工作簿标签顺序不同。
    """
    names = set(zf.namelist())

    rid_to_target = {}
    if "xl/_rels/workbook.xml.rels" in names:
        rels = parse_xml(zf.read("xl/_rels/workbook.xml.rels"))
        for rel in rels.iter():
            if lname(rel.tag) != "Relationship":
                continue
            if (rel.get("TargetMode") or "") == "External":
                continue
            target = (rel.get("Target") or "").lstrip("/")
            if not target.startswith("xl/"):
                target = "xl/" + target
            rid_to_target[rel.get("Id") or ""] = target

    out = []
    if "xl/workbook.xml" in names:
        wb = parse_xml(zf.read("xl/workbook.xml"))
        for sh in wb.iter():
            if lname(sh.tag) != "sheet":
                continue
            rid = next((v for k, v in sh.attrib.items() if lname(k) == "id"), "")
            out.append({"name": sh.get("name") or "", "part": rid_to_target.get(rid, "")})

    if not out:
        def _key(n):
            m = re.search(r"sheet(\d+)\.xml$", n)
            return (int(m.group(1)) if m else 0, n)

        for n in sorted((n for n in zf.namelist() if _SHEET_RE.match(n)), key=_key):
            out.append({"name": "", "part": n})
    return out


def _dispimg_in_sheet(zf: zipfile.ZipFile, part: str) -> int:
    """数一个 worksheet 里 <f> 文本含 DISPIMG 的单元格（见模块 docstring 口径）。"""
    try:
        root = parse_xml(zf.read(part))
    except Exception:
        return 0
    n = 0
    for c in root.iter():
        if lname(c.tag) != "c":
            continue
        for child in c:
            if lname(child.tag) == "f" and "DISPIMG" in (child.text or "").upper():
                n += 1
                break
    return n


def xlsx_facts(zf: zipfile.ZipFile) -> dict:
    """一次遍历给出全部包结构事实（probe 输出与 baseline 断言的公共数据源）。

    返回键：
        parts, sheets, cellimages_part, cellimages_parts, dispimg_cells,
        media_count, drawings_count, charts_count
    """
    names = [n for n in zf.namelist() if not n.endswith("/")]

    cellimages = sorted(n for n in names if _CELLIMAGES_RE.search(n))
    # DISPIMG 可能出现在 workbook 未登记的工作表里，按实际 worksheet part 全量扫
    sheet_parts = sorted(n for n in names if _SHEET_RE.match(n))

    dispimg = 0
    for n in sheet_parts:
        dispimg += _dispimg_in_sheet(zf, n)

    return {
        "parts": len(names),
        "sheets": xlsx_sheets(zf),
        "cellimages_part": bool(cellimages),
        "cellimages_parts": cellimages,
        "dispimg_cells": dispimg,
        "media_count": sum(1 for n in names if _MEDIA_RE.match(n)),
        "drawings_count": sum(1 for n in names if _DRAWING_RE.match(n)),
        "charts_count": sum(1 for n in names if _CHART_RE.match(n)),
    }


# 包完整性断言比对的字段（--baseline 用）。四项只增不减。
BASELINE_KEYS = ("media_count", "drawings_count", "charts_count")