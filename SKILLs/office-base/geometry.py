#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""OOXML 几何与只读访问 —— 页面/版心尺寸、EMU/twip 换算、包内关系解析。

提升自 E:/N-log/out/bid-pipeline/checker/_common.py（自有资产）。
剥离的标书体检专属内容：
    Finding（verdict.json schema）、IdGen、Docx.heading_of / iter_body /
    section_label（章节标题栈，依赖标书标题层级约定）、all_paragraphs 的
    toc/textbox 分类、table_cell_matrix / table_header（表格体检用）、
    own_text（占位符双计统计用）、clip（evidence 截断用）、styles() 的
    outlineLvl 推断。

保留并泛化：
    NS / q / twip2cm / emu2cm / EMU_PER_CM
    PageBox + read_page_box（从 sectPr 真实计算，不硬编码 14.65cm）
    Docx（只读 docx 解析：rels / media_bytes / sha256 / iter_parts）
    para_text / cells_text

设计约束：
    - 只读，绝不写回文件
    - 不用 python-docx（它会静默丢元素）
    - 版心尺寸全部从 sectPr 实算，不 fallback 到魔法数字
"""

import hashlib
import os
import re
import zipfile
from dataclasses import dataclass

from lxml import etree

# ---------------------------------------------------------------------------
# 命名空间
# ---------------------------------------------------------------------------
NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "wps": "http://schemas.microsoft.com/office/word/2010/wordprocessingShape",
    "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    "v": "urn:schemas-microsoft-com:vml",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
}

W = NS["w"]
EMU_PER_CM = 360000.0      # 1 cm = 360000 EMU
TWIP_PER_CM = 1440 / 2.54  # 1 cm = 566.929 twip


def q(tag: str, prefix: str = "w") -> str:
    """构造带命名空间的标签名，如 q('tblPr') -> '{...main}tblPr'"""
    return "{%s}%s" % (NS[prefix], tag)


def twip2cm(v) -> float:
    return int(v) / TWIP_PER_CM


def emu2cm(v) -> float:
    return int(v) / EMU_PER_CM


def cm2twip(v: float) -> int:
    return int(round(float(v) * TWIP_PER_CM))


def cm2emu(v: float) -> int:
    return int(round(float(v) * EMU_PER_CM))


# ---------------------------------------------------------------------------
# 版心尺寸
# ---------------------------------------------------------------------------
@dataclass
class PageBox:
    """页面与版心几何（单位统一 cm，全部从 sectPr 实算）"""
    page_w: float
    page_h: float
    margin_top: float
    margin_bottom: float
    margin_left: float
    margin_right: float
    header_dist: float
    footer_dist: float
    text_w: float          # 版心宽 = page_w - margin_left - margin_right
    text_h: float          # 版心高 = page_h - margin_top - margin_bottom
    header_max_h: float    # 页眉区可用高 = margin_top - header_dist
    footer_max_h: float    # 页脚区可用高 = margin_bottom - footer_dist

    def as_dict(self):
        return {k: round(v, 4) for k, v in self.__dict__.items()}


def read_page_box(sect_pr) -> PageBox:
    """从 sectPr 读取几何，全部真算，不 fallback 到任何魔法数字。"""
    pg_sz = sect_pr.find(q("pgSz"))
    pg_mar = sect_pr.find(q("pgMar"))
    if pg_sz is None or pg_mar is None:
        raise ValueError("sectPr 缺少 pgSz / pgMar，无法计算版心")

    page_w = twip2cm(pg_sz.get(q("w")))
    page_h = twip2cm(pg_sz.get(q("h")))

    def m(name, default=0):
        v = pg_mar.get(q(name))
        return twip2cm(v) if v is not None else default

    top, bottom = m("top"), m("bottom")
    left, right = m("left"), m("right")
    hd, ft = m("header"), m("footer")

    return PageBox(
        page_w=page_w, page_h=page_h,
        margin_top=top, margin_bottom=bottom,
        margin_left=left, margin_right=right,
        header_dist=hd, footer_dist=ft,
        text_w=page_w - left - right,
        text_h=page_h - top - bottom,
        header_max_h=max(top - hd, 0.0),
        footer_max_h=max(bottom - ft, 0.0),
    )


# ---------------------------------------------------------------------------
# 段落 / 单元格文本
# ---------------------------------------------------------------------------
def para_text(p) -> str:
    """段落纯文本（合并所有 w:t）"""
    return "".join(t.text or "" for t in p.iter(q("t")))


def cells_text(tc) -> str:
    """单元格纯文本"""
    return "".join(t.text or "" for t in tc.iter(q("t"))).strip()


# ---------------------------------------------------------------------------
# docx 只读封装
# ---------------------------------------------------------------------------
class Docx:
    """只读 docx 解析器

    打开即解析 word/document.xml 并读取 sectPr 几何；缺 sectPr 时
    page 为 None（不抛异常，允许结构不完整的中间产物被检查）。
    """

    def __init__(self, path: str):
        self.path = os.path.abspath(path)
        self.z = zipfile.ZipFile(self.path)
        self.names = set(self.z.namelist())
        # 正文（剔除 mc:Fallback，防止双版本重复计数）
        self.document = self._xml("word/document.xml", drop_fallback=True)
        self.body = self.document.find(q("body"))
        self._sect = self.document.find(".//" + q("sectPr"))
        self.page = read_page_box(self._sect) if self._sect is not None else None

    # -- 基础 ------------------------------------------------------------
    def _xml(self, name: str, drop_fallback: bool = False):
        root = etree.fromstring(self.z.read(name))
        if drop_fallback:
            for fb in list(root.iter(q("Fallback", "mc"))):
                fb.getparent().remove(fb)
        return root

    def close(self):
        self.z.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def part_names(self) -> list:
        """包内全部非目录条目名"""
        return [n for n in self.z.namelist() if not n.endswith("/")]

    def sha256(self) -> str:
        h = hashlib.sha256()
        with open(self.path, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        return h.hexdigest()

    def rels(self, part: str) -> dict:
        """
        读取某个 part 的关系表，返回 {rId: (关系类型短名, 包内绝对路径)}

        part 形如 'document' / 'header1' / 'footer1'；
        关系文件固定放在 word/_rels/<part>.xml.rels。
        media Target 是相对 word/ 的（如 'media/image3.png'），
        必须拼成 'word/media/image3.png' 才能命中 zip 条目。
        External 关系与无 Target 的条目跳过，不进入返回值。
        """
        name = "word/_rels/%s.xml.rels" % part
        if name not in self.names:
            return {}
        out = {}
        for rel in etree.fromstring(self.z.read(name)):
            target = rel.get("Target")
            if target is None or rel.get("TargetMode") == "External":
                continue
            target = target.replace("\\", "/")
            if target.startswith("../"):
                full = os.path.normpath(os.path.join("word", target)).replace("\\", "/")
            elif target.startswith("/"):
                full = target.lstrip("/")
            else:
                full = "word/" + target
            out[rel.get("Id")] = (rel.get("Type") or "").rsplit("/", 1)[-1], full
        return out

    def media_bytes(self, part_path: str):
        """读取包内任意 part 的字节；不存在返回 None"""
        try:
            return self.z.read(part_path)
        except KeyError:
            return None

    # -- 遍历 ------------------------------------------------------------
    def iter_paragraphs(self):
        """全文档段落（含表格内、文本框内），已去 mc:Fallback 重复"""
        yield from self.document.iter(q("p"))

    def iter_tables(self):
        yield from self.document.iter(q("tbl"))

    def all_text(self) -> str:
        return "".join(para_text(p) for p in self.iter_paragraphs())


# ---------------------------------------------------------------------------
# 杂项
# ---------------------------------------------------------------------------
def zip_dir_entries(path: str) -> list:
    """包内目录条目（以 / 结尾）。云协作场景下这类条目会导致打开失败。"""
    with zipfile.ZipFile(path) as zf:
        return [i.filename for i in zf.infolist() if i.is_dir()]


def norm_ws(s: str) -> str:
    """折叠空白，便于文本比对"""
    return re.sub(r"\s+", " ", (s or "")).strip()