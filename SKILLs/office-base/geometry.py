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

pptx 侧（2026-11-30 新增，服务 pptx 技能的几何 QA）：
    SlideBox + read_slide_size（从 p:sldSz 实算）
    ShapeBox / TextRun / TextPara（slide 内每个可定位形状的 bbox 与文本）
    Pptx（只读 pptx 解析：sldIdLst 顺序 / slide_paths / slides）
    estimate_text_width_pt / measure_text_block（文字尺寸估算，判据移植自
    src/main/libs/agentEngine/canvasGeometryValidator.ts 的 estimateTextWidth）

设计约束：
    - 只读，绝不写回文件
    - 不用 python-docx / python-pptx（它们会静默丢元素，且本机用户级运行时没装）
    - 版心尺寸全部从 sectPr 实算，不 fallback 到魔法数字
    - pptx 侧零额外依赖：只用 zipfile + lxml
"""

from __future__ import annotations

import hashlib
import os
import posixpath
import re
import zipfile
from dataclasses import dataclass, field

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


# ===========================================================================
# pptx 几何（2026-11-30 新增）
#
# 判据移植自 src/main/libs/agentEngine/canvasGeometryValidator.ts（只读参考，
# 不改那个文件）。原校验器面向对话内 Widget 的 SVG，作用域不覆盖 PPTX 产物
# 本体；这里把它的「文字 bbox 估算 / 两两 bbox 相交 / 越界」三条判据搬到
# PPTX 的 EMU 坐标系，供 SKILLs/pptx/scripts/qa_deck.py 调用。
#
# 单位约定（全部对外暴露 EMU 与 pt 两种）：
#    - 形状 bbox 用 EMU（a:off / a:ext 的原生单位）
#    - 字号用 pt（a:rPr/@sz 是 1/100 pt）
#    - 文字估算尺寸用 pt；再按 EMU_PER_PT 折回 EMU 比较
# ===========================================================================
EMU_PER_PT = 12700.0       # 1 pt = 12700 EMU
EMU_PER_INCH = 914400.0     # 1 inch = 914400 EMU

# 中文/全角按字号 × 1.0，其余（西文、数字、半角标点）按 × 0.6。
# 与 canvasGeometryValidator.ts 的 estimateTextWidth 同一算法。
_CJK_CHAR_RE = re.compile(r"[\u2e80-\ufeff\uff00-\uffef\u3000-\u303f]")

# 字体行高系数：单行文字的高度 ≈ 字号 × 1.2（PowerPoint 用 1.2 行距）。
# 用于把「行数」折成文本块高度。
LINE_HEIGHT_RATIO = 1.2

# 文本框默认内边距（a:bodyPr 未写 lIns/tIns/rIns/bIns 时的 OOXML 缺省值，EMU）。
DEFAULT_INSET_LR_EMU = 91440    # 0.1 inch
DEFAULT_INSET_TB_EMU = 45720    # 0.05 inch


def pt2emu(v) -> int:
    return int(round(float(v) * EMU_PER_PT))


def emu2pt(v) -> float:
    return float(v) / EMU_PER_PT


def estimate_text_width_pt(text: str, font_size_pt: float) -> float:
    """估算一段文字的排版宽度（pt）。中文/全角按字号 × 1，西文数字按字号 × 0.6。

    与 canvasGeometryValidator.ts:estimateTextWidth 同一判据。宽度估算必然有误差，
    调用方应留容差（qa_deck.py 默认 2% + 0.5pt）。
    """
    width = 0.0
    for char in text or "":
        if char == "\t":
            width += font_size_pt * 2.4
        elif _CJK_CHAR_RE.match(char):
            width += font_size_pt
        else:
            width += font_size_pt * 0.6
    return width


def _num(v, default=0.0) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def wrap_line_count(text: str, font_size_pt: float, avail_width_pt: float) -> int:
    """估算一段文字在给定可用宽度内折成几行。

    逐字符累加估算宽度，超过 avail_width_pt 即换行（模拟 wrap="square"）。
    中文可以任意位置断行，西文按词断行——这里按字符断更保守（行数偏多），
    宁可把「临界不溢出」判成溢出，也不漏判真实的截断。
    """
    if not text:
        return 1
    if avail_width_pt <= 0:
        return max(1, len(text))
    lines = 1
    cur = 0.0
    for char in text:
        cw = font_size_pt * (1.0 if _CJK_CHAR_RE.match(char) else 0.6)
        if char == "\t":
            cw = font_size_pt * 2.4
        if cur + cw > avail_width_pt and cur > 0:
            lines += 1
            cur = cw
        else:
            cur += cw
    return lines


def measure_text_block(paragraphs, avail_width_emu: int) -> tuple:
    """估算一个文本块在给定可用宽度下需要的高度。

    参数 paragraphs: list[TextPara]
    返回 (需要高度 EMU, 总行数, 最宽一行 EMU)

    行高按 字号 × 1.2（PowerPoint 默认单倍行距）；段间距不另算（pptxgenjs
    写的 paraSpaceAfter 无法从 a:pPr 之外可靠读出，跳过以免虚报）。
    """
    total_h_emu = 0
    total_lines = 0
    max_line_emu = 0
    avail_pt = emu2pt(avail_width_emu)
    for para in paragraphs:
        if not para.text:
            # 空段落仍占一行高
            total_h_emu += pt2emu(para.font_size_pt * LINE_HEIGHT_RATIO)
            total_lines += 1
            continue
        lines = wrap_line_count(para.text, para.font_size_pt, avail_pt)
        total_lines += lines
        total_h_emu += int(round(lines * para.font_size_pt * LINE_HEIGHT_RATIO * EMU_PER_PT))
        max_line_emu = max(max_line_emu, pt2emu(para.estimate_width_pt()))
    return total_h_emu, total_lines, max_line_emu


# ---------------------------------------------------------------------------
# 几何数据模型
# ---------------------------------------------------------------------------
@dataclass
class SlideBox:
    """幻灯片尺寸（EMU，全部从 p:sldSz 实算）"""
    width: int
    height: int

    @property
    def width_inch(self) -> float:
        return self.width / EMU_PER_INCH

    @property
    def height_inch(self) -> float:
        return self.height / EMU_PER_INCH

    def as_dict(self):
        return {
            "width_emu": self.width,
            "height_emu": self.height,
            "width_inch": round(self.width_inch, 4),
            "height_inch": round(self.height_inch, 4),
        }


def read_slide_size(pres_root) -> SlideBox:
    """从 ppt/presentation.xml 的 <p:sldSz> 读取画布尺寸，缺省 16:9（严格报错）。"""
    sz = pres_root.find(q("sldSz", "p"))
    if sz is None or sz.get("cx") is None or sz.get("cy") is None:
        raise ValueError("presentation.xml 缺少 <p:sldSz cx= cy=>，无法计算画布尺寸")
    return SlideBox(width=int(sz.get("cx")), height=int(sz.get("cy")))


@dataclass
class TextPara:
    """一段文本（对应一个 <a:p>）"""
    text: str
    font_size_pt: float
    bold: bool = False
    align: str = "l"       # l / ctr / r / just
    level: int = 0

    def estimate_width_pt(self) -> float:
        return estimate_text_width_pt(self.text, self.font_size_pt)

    def estimate_height_pt(self) -> float:
        return self.font_size_pt * LINE_HEIGHT_RATIO


@dataclass
class ShapeBox:
    """一个可定位形状。

    kind:
        sp       —— 普通形状（矩形、圆角矩形、椭圆…），可能有文字
        line     —— 连接线 / 直线（h 可能为 0）
        pic      —— 图片
        graphic  —— graphicFrame（图表 / 表格 / SmartArt 的宿主）
        group    —— 组合（本模型只记录外框，不展开子形状）
    """
    slide_index: int          # 1-based 页码
    shape_id: str
    name: str
    kind: str
    x: int                    # EMU
    y: int
    w: int
    h: int
    prst: str | None = None   # a:prstGeom/@prst（rect / roundRect / ellipse / line…）
    text: str = ""            # txBody 全部可见文字（段落以 \n 连接）
    paragraphs: list = field(default_factory=list)   # list[TextPara]
    has_text_body: bool = False
    # a:bodyPr 的内边距（EMU）；未写时用 OOXML 缺省值
    inset_l: int = DEFAULT_INSET_LR_EMU
    inset_t: int = DEFAULT_INSET_TB_EMU
    inset_r: int = DEFAULT_INSET_LR_EMU
    inset_b: int = DEFAULT_INSET_TB_EMU
    is_decoration: bool = False   # 无文字的填充形状 / 纯装饰线

    @property
    def x2(self) -> int:
        return self.x + self.w

    @property
    def y2(self) -> int:
        return self.y + self.h

    @property
    def area(self) -> int:
        return max(self.w, 0) * max(self.h, 0)

    def as_dict(self):
        return {
            "slide": self.slide_index,
            "shape_id": self.shape_id,
            "name": self.name,
            "kind": self.kind,
            "prst": self.prst,
            "x_emu": self.x, "y_emu": self.y,
            "w_emu": self.w, "h_emu": self.h,
            "x_inch": round(self.x / EMU_PER_INCH, 4),
            "y_inch": round(self.y / EMU_PER_INCH, 4),
            "w_inch": round(self.w / EMU_PER_INCH, 4),
            "h_inch": round(self.h / EMU_PER_INCH, 4),
            "text": self.text,
            "is_decoration": self.is_decoration,
        }

    def label(self) -> str:
        """人类可读的 shape 标识，用于 QA 报错文案。"""
        bits = [f'#{self.shape_id} "{self.name}"' if self.name else f"#{self.shape_id}"]
        if self.text:
            flat = norm_ws(self.text)
            # 截断必须带省略号：否则报错里的片段看起来像完整文本，模型会误以为内容就这些。
            snippet = flat[:24] + ("…" if len(flat) > 24 else "")
            bits.append(f"「{snippet}」")
        return " ".join(bits)


@dataclass
class SlideGeometry:
    """一页的几何快照"""
    index: int                # 1-based
    part: str                 # 包内路径，如 ppt/slides/slide1.xml
    shapes: list = field(default_factory=list)

    def texts(self):
        return [s for s in self.shapes if s.has_text_body and s.text.strip()]

    def rects(self):
        """参与「框」重叠判定的形状：有面积、非纯文本、非线条。"""
        return [
            s for s in self.shapes
            if s.kind in ("sp", "pic", "graphic", "group")
            and not s.has_text_body
            and s.w > 0 and s.h > 0
        ]

    def as_dict(self):
        return {
            "slide": self.index,
            "part": self.part,
            "shapes": [s.as_dict() for s in self.shapes],
        }


# ---------------------------------------------------------------------------
# 解析：单页 shape 树
# ---------------------------------------------------------------------------
def _read_body_pr(block) -> dict:
    """读取 a:bodyPr 的内边距（EMU）。缺省值按 OOXML 规范。"""
    body = block.find(".//" + q("bodyPr", "a"))
    if body is None:
        return {
            "l": DEFAULT_INSET_LR_EMU,
            "t": DEFAULT_INSET_TB_EMU,
            "r": DEFAULT_INSET_LR_EMU,
            "b": DEFAULT_INSET_TB_EMU,
        }
    return {
        "l": int(_num(body.get("lIns"), DEFAULT_INSET_LR_EMU)),
        "t": int(_num(body.get("tIns"), DEFAULT_INSET_TB_EMU)),
        "r": int(_num(body.get("rIns"), DEFAULT_INSET_LR_EMU)),
        "b": int(_num(body.get("bIns"), DEFAULT_INSET_TB_EMU)),
    }


_ALGN_MAP = {"l": "l", "ctr": "ctr", "r": "r", "just": "just", "dist": "just"}


def _read_paragraphs(tx_body, default_size_pt: float = 18.0) -> list:
    """把 <p:txBody> 读成 list[TextPara]。

    字号取 <a:rPr sz>；段落未声明时用 default_size_pt（调用方传形状层的
    <a:endParaRPr sz> 或主题默认 1800）。
    """
    out = []
    if tx_body is None:
        return out
    for para in tx_body.findall(q("p", "a")):
        p_pr = para.find(q("pPr", "a"))
        align = "l"
        level = 0
        if p_pr is not None:
            align = _ALGN_MAP.get(p_pr.get("algn", "l"), "l")
            level = int(_num(p_pr.get("lvl"), 0))
        # 段落内可能有多段 run；同段落合并文本，字号取第一个有 sz 的 run
        texts = []
        size_pt = None
        bold = False
        for run in para.findall(q("r", "a")):
            t = run.find(q("t", "a"))
            if t is not None and t.text:
                texts.append(t.text)
            r_pr = run.find(q("rPr", "a"))
            if r_pr is not None:
                if size_pt is None and r_pr.get("sz"):
                    size_pt = _num(r_pr.get("sz")) / 100.0
                if r_pr.get("b") in ("1", "true"):
                    bold = True
        # 空段落也要保留（占位行高）
        if size_pt is None:
            end_pr = para.find(q("endParaRPr", "a"))
            if end_pr is not None and end_pr.get("sz"):
                size_pt = _num(end_pr.get("sz")) / 100.0
        if size_pt is None:
            size_pt = default_size_pt
        joined = "".join(texts)
        out.append(TextPara(text=joined, font_size_pt=size_pt, bold=bold, align=align, level=level))
    return out


def _default_size_of(tx_body, fallback: float = 18.0) -> float:
    """形状缺省字号：取任意 run 的 sz，都没有时用 fallback。"""
    if tx_body is None:
        return fallback
    for r_pr in tx_body.iter(q("rPr", "a")):
        if r_pr.get("sz"):
            return _num(r_pr.get("sz")) / 100.0
    return fallback


def _xfrm_of(block):
    """读取形状的 a:xfrm，返回 (x, y, w, h) 或 None。"""
    xfrm = block.find(".//" + q("xfrm", "a"))
    if xfrm is None:
        # graphicFrame 的 xfrm 在 p:xfrm 下，子元素同样是 a:off / a:ext
        xfrm = block.find(".//" + q("xfrm", "p"))
    if xfrm is None:
        return None
    off = xfrm.find(q("off", "a"))
    ext = xfrm.find(q("ext", "a"))
    if off is None or ext is None:
        # 连接线可能只有 off/ext 之一（极少数情况），按 0 处理
        return (
            int(_num(off.get("x"))) if off is not None else 0,
            int(_num(off.get("y"))) if off is not None else 0,
            int(_num(ext.get("cx"))) if ext is not None else 0,
            int(_num(ext.get("cy"))) if ext is not None else 0,
        )
    return (
        int(_num(off.get("x"))), int(_num(off.get("y"))),
        int(_num(ext.get("cx"))), int(_num(ext.get("cy"))),
    )


def _prst_of(block) -> str | None:
    geom = block.find(".//" + q("prstGeom", "a"))
    if geom is not None:
        return geom.get("prst")
    cust = block.find(".//" + q("custGeom", "a"))
    if cust is not None:
        return "custom"
    return None


def _name_of(block) -> str:
    for tag in ("cNvPr", "cNvGraphicFramePr"):
        el = block.find(".//" + q(tag, "p"))
        if el is not None and el.get("name"):
            return el.get("name")
    return ""


def _id_of(block) -> str:
    el = block.find(".//" + q("cNvPr", "p"))
    if el is not None and el.get("id"):
        return el.get("id")
    return ""


def _parse_sp(block, slide_index: int) -> ShapeBox | None:
    """解析 <p:sp>（普通形状）。"""
    xfrm = _xfrm_of(block)
    if xfrm is None:
        return None
    x, y, w, h = xfrm
    prst = _prst_of(block)
    tx_body = block.find(q("txBody", "p"))
    paragraphs = _read_paragraphs(tx_body) if tx_body is not None else []
    text = "\n".join(p.text for p in paragraphs if p.text)
    insets = _read_body_pr(block)
    kind = "line" if prst == "line" else "sp"
    has_text = bool(text.strip())
    return ShapeBox(
        slide_index=slide_index,
        shape_id=_id_of(block),
        name=_name_of(block),
        kind=kind,
        x=x, y=y, w=w, h=h,
        prst=prst,
        text=text,
        paragraphs=paragraphs,
        has_text_body=has_text,
        inset_l=insets["l"], inset_t=insets["t"],
        inset_r=insets["r"], inset_b=insets["b"],
        is_decoration=not has_text and kind != "line",
    )


def _parse_pic(block, slide_index: int) -> ShapeBox | None:
    xfrm = _xfrm_of(block)
    if xfrm is None:
        return None
    x, y, w, h = xfrm
    return ShapeBox(
        slide_index=slide_index, shape_id=_id_of(block), name=_name_of(block),
        kind="pic", x=x, y=y, w=w, h=h, prst=None, is_decoration=True,
        has_text_body=False,
    )


def _parse_graphic_frame(block, slide_index: int) -> ShapeBox | None:
    xfrm = _xfrm_of(block)
    if xfrm is None:
        return None
    x, y, w, h = xfrm
    # 表格内的文字不进入 shape 级文本检查（表格有自己的单元格几何），
    # 但署名 / 标题仍要能看到，所以这里保留 name 即可。
    return ShapeBox(
        slide_index=slide_index, shape_id=_id_of(block), name=_name_of(block),
        kind="graphic", x=x, y=y, w=w, h=h, prst=None, is_decoration=False,
        has_text_body=False,
    )


def _parse_group(block, slide_index: int) -> ShapeBox | None:
    xfrm = _xfrm_of(block)
    if xfrm is None:
        return None
    x, y, w, h = xfrm
    return ShapeBox(
        slide_index=slide_index, shape_id=_id_of(block), name=_name_of(block),
        kind="group", x=x, y=y, w=w, h=h, prst=None, is_decoration=False,
        has_text_body=False,
    )


def _parse_sp_tree(sp_tree, slide_index: int) -> list:
    """遍历 <p:spTree> 的直接子形状（不展开 p:grpSp 子形状）。"""
    out = []
    for block in sp_tree:
        tag = etree.QName(block).localname if block.tag else ""
        shape = None
        if tag == "sp":
            shape = _parse_sp(block, slide_index)
        elif tag == "pic":
            shape = _parse_pic(block, slide_index)
        elif tag == "graphicFrame":
            shape = _parse_graphic_frame(block, slide_index)
        elif tag == "grpSp":
            shape = _parse_group(block, slide_index)
        if shape is not None:
            out.append(shape)
    return out


# ---------------------------------------------------------------------------
# pptx 只读封装
# ---------------------------------------------------------------------------
class Pptx:
    """只读 pptx 解析器。

    打开即解析 ppt/presentation.xml 取 <p:sldIdLst> 顺序与 <p:sldSz>；
    逐页按 sldIdLst 顺序解析 ppt/slides/slideN.xml 的 shape 树。
    读不到 sldSz 时抛 ValueError（不 fallback 到 16:9 魔法数字，避免越界检查静默通过）。
    """

    def __init__(self, path: str):
        self.path = os.path.abspath(path)
        self.z = zipfile.ZipFile(self.path)
        self.names = set(self.z.namelist())
        self.presentation = self._xml("ppt/presentation.xml")
        self.slide_size = read_slide_size(self.presentation)
        self.slide_parts = self._ordered_slide_parts()

    # -- 基础 ------------------------------------------------------------
    def _xml(self, name: str):
        return etree.fromstring(self.z.read(name))

    def close(self):
        self.z.close()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    def part_names(self) -> list:
        return [n for n in self.z.namelist() if not n.endswith("/")]

    def rels(self, part: str) -> dict:
        """读取某个 part 的关系表，返回 {rId: (短名, 包内绝对路径)}。

        part 形如 'ppt/slides/slide1.xml'。Target 相对 part 所在目录解析
        （OOXML 规定 rels 的 Target 相对于 source part 的目录）。
        """
        base, fname = posixpath.split(part)
        name = posixpath.join(base, "_rels", fname + ".rels")
        if name not in self.names:
            return {}
        out = {}
        for rel in etree.fromstring(self.z.read(name)):
            target = rel.get("Target")
            if target is None or (rel.get("TargetMode") or "").lower() == "external":
                continue
            target = target.replace("\\", "/")
            if target.startswith("/"):
                full = target.lstrip("/")
            else:
                full = posixpath.normpath(posixpath.join(base, target))
            out[rel.get("Id")] = ((rel.get("Type") or "").rsplit("/", 1)[-1], full)
        return out

    # -- 页序 ------------------------------------------------------------
    def _ordered_slide_parts(self) -> list:
        """按 <p:sldIdLst> 顺序返回 slide part 路径列表。"""
        sld_lst = self.presentation.find(q("sldIdLst", "p"))
        if sld_lst is None:
            # 没声明的 slide 一律视为孤儿页（clean.py 也是这个判据），不参与检查
            return []
        rels = self.rels("ppt/presentation.xml")
        rid_attr = "{%s}id" % NS["r"]
        parts = []
        for sld_id in sld_lst.findall(q("sldId", "p")):
            rid = sld_id.get(rid_attr)
            if not rid:
                continue
            entry = rels.get(rid)
            if not entry:
                continue
            _short, full = entry
            if full in self.names:
                parts.append(full)
        return parts

    # -- 逐页 ------------------------------------------------------------
    def slide_geometries(self) -> list:
        """逐页返回 SlideGeometry 列表（按 sldIdLst 顺序，1-based 页码）。"""
        out = []
        for idx, part in enumerate(self.slide_parts, start=1):
            root = self._xml(part)
            sp_tree = root.find(".//" + q("spTree", "p"))
            shapes = _parse_sp_tree(sp_tree, idx) if sp_tree is not None else []
            out.append(SlideGeometry(index=idx, part=part, shapes=shapes))
        return out

    def chart_parts(self) -> list:
        """全部图表 part 路径（ppt/charts/chartN.xml 且被 slide 关系引用）。"""
        return sorted(
            n for n in self.names
            if re.fullmatch(r"ppt/charts/chart\d+\.xml", n)
        )

    def chart_workbook_map(self) -> dict:
        """图表 part → 内嵌 workbook part 路径（charts/_rels 里 package 关系）。

        返回 {chart_part: xlsx_part 或 None}。内嵌 workbook 是缓存值核对的
        「源数据」——本章节只做「缓存与内嵌表一致性」这一层，不解析 xlsx 单元格
        （那需要 openpyxl，本机用户级运行时没装）。
        """
        out = {}
        for part in self.chart_parts():
            wb = None
            for _rid, (short, full) in self.rels(part).items():
                # 关系短名可能是 package / oleObject，取 .xlsx / .xlsm
                if short in ("package", "oleObject") and full.lower().endswith((".xlsx", ".xlsm", ".xls")):
                    wb = full
                    break
            out[part] = wb
        return out
