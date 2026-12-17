#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xlsx 单元格文本的唯一解析口径 —— 两个门禁共用，避免两份实现的漂移。

为什么单独抽这一层：
    xlsx 的单元格文本有三种落点，且共享字符串表有富文本 / 注音（rPh）/
    未引用条目等边界。此前 `assert_sheet_layout.py` 与 `content_assert.py`
    各写一份独立实现：前者已修成严格解析（忽略 rPh、越界报错），后者仍
    汇总整个 sharedStrings.xml 的 `<t>`（把未引用条目与注音算进可见文本）。
    同一份文件两个门禁给出不同字符数 → 模型按文档做反被门禁误判。

解析规则（XML 命名空间无关：先按本地名匹配，兼容 x: 前缀）：
    * `<si>`/`<is>` 直接 `<t>` 与富文本 `<r><t>` 按文档顺序拼接；
    * 跳过 `<rPh>` 注音、`<phoneticPr>` 等非显示内容；
    * 合法空字符串保留为空串；
    * t="s" 的 `<v>` 是 0 基共享字符串索引：缺 `<v>` / 非整数 / 负数 /
      越界 / 缺 xl/sharedStrings.xml 一律抛 SheetTextError（不静默当空）；
    * t="inlineStr" 取 `<is>`；其余（含 t="str" 与无 t 数值）取 `<v>` 缓存。

只依赖 zipfile + lxml（office-base 已有依赖），可被任意入口安全复用。
"""

from __future__ import annotations

import re
import zipfile

from lxml import etree

NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def _q(tag: str) -> str:
    return f"{{{NS_MAIN}}}{tag}"


class SheetTextError(ValueError):
    """单元格文本无法按 OOXML 规则解码（共享字符串表缺失/损坏或索引非法）。"""


def _rich_text(container) -> str:
    """按文档顺序拼接 si/is 的直接 <t> 与富文本 <r> 内 <t>。

    只取 <t> 和 <r><t>，跳过 <rPh> 注音与 <phoneticPr> 等非显示内容。
    兼容带前缀命名空间（按本地名比较），不依赖特定 XML 前缀写法。
    """
    if container is None:
        return ""
    parts = []
    for child in container:
        tag = child.tag
        if not isinstance(tag, str):
            continue
        local = tag.rsplit("}", 1)[-1]
        if local == "t":
            parts.append(child.text or "")
        elif local == "r":
            for sub in child:
                stag = sub.tag
                if isinstance(stag, str) and stag.rsplit("}", 1)[-1] == "t":
                    parts.append(sub.text or "")
    return "".join(parts)


def load_shared_strings(z: zipfile.ZipFile) -> list[str] | None:
    """一次读取 xl/sharedStrings.xml，按 <si> 顺序返回文本；部件缺失返回 None。

    富文本多个 <r><t> 按顺序拼接并忽略 <rPh> 注音；合法空字符串保留为空串。
    表存在但 XML 非法或根元素不对时抛 SheetTextError，不静默当作空表。
    """
    names = z.namelist()
    if "xl/sharedStrings.xml" not in names:
        return None
    try:
        root = etree.fromstring(z.read("xl/sharedStrings.xml"))
    except etree.XMLSyntaxError as e:
        raise SheetTextError(f"xl/sharedStrings.xml 不是合法 XML：{e}") from e
    if not isinstance(root.tag, str) or root.tag.rsplit("}", 1)[-1] != "sst":
        raise SheetTextError(
            f"xl/sharedStrings.xml 根元素应为 sst，实际为 {root.tag!r}")
    out = []
    for si in root:
        tag = si.tag
        if isinstance(tag, str) and tag.rsplit("}", 1)[-1] == "si":
            out.append(_rich_text(si))
    return out


def shared_string_text(c, shared_strings: list[str] | None) -> str:
    """取 t="s" 单元格的共享字符串；格式非法显式抛 SheetTextError。"""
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


def cell_text(c, shared_strings: list[str] | None = None) -> str:
    """取单元格显示文本：t=s 查共享池；inlineStr 拼接 run；其余取 <v> 缓存。

    shared_strings 由 load_shared_strings 一次加载后传入；仅在 t="s" 且
    共享表缺失/索引非法时显式抛 SheetTextError，其他类型保持原取值语义。
    """
    t = c.get("t") or ""
    if t == "inlineStr":
        is_el = c.find(_q("is"))
        return _rich_text(is_el if is_el is not None else c)
    if t == "s":
        return shared_string_text(c, shared_strings)
    v = c.find(_q("v"))
    return (v.text or "") if v is not None else ""
