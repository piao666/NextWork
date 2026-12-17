#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""PPTX 交付前一体化 QA —— 结构 + 几何 + 图表缓存，一次跑完。

背景（实测教训，2026-11-30）：
    一场 PPT 能力评测里，被测产品生成 5 页 PPT 耗时 8m47s，竞品 3m40s。
    拆解耗时：**现写两个长脚本 189s + 现写 QA 循环 110s，占总耗时 57%**。
    也就是说一半以上时间花在「每次从零造框架和校验脚本」上，而不是内容本身。

    同时，既有 QA 只查 schema/rels 结构，**不查 shape 重叠与文本溢出**——
    竞品在另一题里查出了 97% 的 shape 重叠率，本客户端的门禁完全没覆盖这类问题。

    本脚本把「结构校验 + 几何判据 + 图表缓存核对」固化成一条命令，
    模型不再需要每次现写 QA 循环。

几何判据来源（只读移植，不改那个文件）：
    src/main/libs/agentEngine/canvasGeometryValidator.ts
      - 文字 bbox 估算：中文/全角 × 字号，西文 × 0.6 × 字号
      - 两两 bbox 相交即判重叠
      - bbox 超出画布即判越界
    它面向对话内 Widget 的 SVG，作用域不覆盖 PPTX 产物本体；这里把判据搬到
    PPTX 的 EMU 坐标系（由 SKILLs/office-base/geometry.py 提供 shape 几何读取）。

检查项
    S1  结构：schema / rels / content-types（调用 office-base/validate.py）
    S2  内容量：防「空包假通过」（调用 office-base/content_assert.py）
    G1  shape 越界：bbox 超出 <p:sldSz>，或距页边 < --min-margin
    G2  shape 重叠：两个非容器 shape 的 bbox 相交面积 > 阈值
    G3  文本溢出：文本块估算高度 > 文本框可用高度（含内边距）
    G4  文本超出：估算行宽 > 文本框可用宽度（长单词/无空格中文串）
    G5  文本互相重叠：两段文字估算 bbox 相交（文字压字）
    G6  字号过小：正文字号 < --min-font-pt（kicker/footer/page-num/source/meta
        等明确装饰命名的元素豁免——它们有各自的位置/存在性检查）
    G7  正文字号上限：正文 > 上限（默认 24pt）报 error；标题 / 大字报不判
    G8  字体名合规：纯西文字体承载中文（无中文字形 → 回退不可控）报 warning
    G9  跨页同类元素一致性：同语义名的元素在同类页上位置/字号/对齐/字体不一致报 warning
    G10 退化框：sp:ext cx=0 或 cy=0 且形状含文本 / 占位符派生 / 图片图表宿主
        → error（pptxgenjs 占位符写法错误的典型产物：幽灵文本框、全页文字堆叠）。
        纯连接线（cxnSp / prst=line）一维为 0 合法，豁免；空 group 容器豁免。
    G11 数值一致性：备注 / 正文里的「X.X%」与同页图表缓存的百分比值接近但不相等
        （差 0.01~0.5，疑似舍入错误而非不同指标）→ error。完全相等、正确舍入、
        或差 >0.5（不同指标）不报；无法建立同页对应关系不报（宁漏勿误报）。
    G12 真值复算：给了 --truth 真值表时，按分子/分母用 Decimal 独立算出应展示值，
        再与产物正文/备注比对。**G11 只查「三方是否自洽」，查不出「错值先入
        真值源」**（A4 r2：14.2 在冻结那步就错了，图表/备注/正文全由它派生，
        三方自洽 → G11 全绿）。正确值缺失且页面上存在错误舍入版 → error；
        真值表自身 value 与复算不符 → error；指标未出现 → warning。
    C1  图表缓存值：chart 的 c:numCache / c:strCache 与内嵌 workbook 一致性
        （内嵌表不可解析时降级为「缓存结构自检」：ptCount 与 <c:pt> 条数、
         idx 是否连续、数值是否可解析）

    G7/G8/G9 是本轮（2026-12-01，W5）新增：阈值与字体集合都来自版式签名
    （默认 SKILLs/pptx/signatures/general-deck.json 的口径），可用 --signature 换成
    用户指定的版式基线。G1-G6/C1 的判据不受签名影响，保证既有调用方式行为不变。

输出：结构化 JSON（stdout）+ 人类可读摘要（stderr）。
    每条问题带 slide / shape_id / name / 重叠或溢出多少 EMU，模型可直接照着改。

退出码：0 全部通过 / 1 有 error 级问题 / 2 用法或文件错误。

用法
    python qa_deck.py deck.pptx
    python qa_deck.py deck.pptx --json out.json --skip-structure
    python qa_deck.py deck.pptx --min-font-pt 12 --overlap-ratio 0.05
    python qa_deck.py deck.pptx --signature signatures/general-deck.json
    python qa_deck.py deck.pptx --max-font-pt 30        # 用户指定正文可到 30pt

--signature 的意义（双通道预留）：用户明确指定版式时，断言基准必须随之切换。
    否则用户要 24pt 以上的正文，会被通用基线判 FAIL，随后被「修回」16pt —— 用户口径被
    门禁反向覆盖。传了签名之后，G6 下限 / G7 上限 / G8 字体集合 / G9 一致性开关都从签名读；
    命令行显式参数（--min-font-pt / --max-font-pt）优先于签名。

零额外依赖：只用标准库 + lxml（两份客户端运行时都有）。不依赖 python-pptx / Pillow。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile
from dataclasses import dataclass, field, asdict
from pathlib import Path

# --- Windows embeddable Python（_pth）不把脚本目录放进 sys.path -----------------
# 与 office-base/validate.py、content_assert.py 同一处理：显式前置自身目录与
# office-base（依赖 geometry.py），才能 import。
_HERE = Path(__file__).resolve().parent
_SKILL_ROOT = _HERE.parent.parent          # .../SKILLs
_OFFICE_BASE = _SKILL_ROOT / "office-base"
for _p in (str(_HERE), str(_OFFICE_BASE)):
    if _p not in sys.path:
        sys.path.insert(0, _p)
# ---------------------------------------------------------------------------

from lxml import etree  # noqa: E402

import geometry as G  # noqa: E402

# --- 命名空间 -------------------------------------------------------------
C = "http://schemas.openxmlformats.org/drawingml/2006/chart"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

NS = {"c": C, "a": A, "p": P, "r": R}

EMU_PER_INCH = G.EMU_PER_INCH


# ===========================================================================
# 结果模型
# ===========================================================================
@dataclass
class Issue:
    """一条可执行的问题记录。

    level:      error / warning
    code:       G1 / G2 / G3 / G4 / G5 / G6 / C1 / S1 / S2
    slide:      1-based 页码；结构类问题为 None
    shape:      出问题的 shape 标识（label() 格式）
    detail:     人话描述，写明差多少
    fix:        可直接照做的修法
    metrics:    结构化数字（EMU / 比率 / 字号），供程序消费
    """
    code: str
    level: str
    title: str
    detail: str
    fix: str = ""
    slide: int | None = None
    shape: str | None = None
    other: str | None = None
    metrics: dict = field(default_factory=dict)

    def one_line(self) -> str:
        where = f"P{self.slide}" if self.slide else "-"
        who = f" {self.shape}" if self.shape else ""
        more = f" ↔ {self.other}" if self.other else ""
        return f"[{self.level.upper()}] {self.code} {where}{who}{more}: {self.detail}"


# ===========================================================================
# 几何判据（移植自 canvasGeometryValidator.ts）
# ===========================================================================
def rects_intersect(a, b) -> bool:
    """两个 bbox 相交（严格不等式：贴边不算相交）。"""
    return a.x < b.x + b.w and a.x + a.w > b.x and a.y < b.y + b.h and a.y + a.h > b.y


def rect_contains(outer, inner, pad: int = 0) -> bool:
    return (inner.x >= outer.x + pad and inner.y >= outer.y + pad
            and inner.x + inner.w <= outer.x + outer.w - pad
            and inner.y + inner.h <= outer.y + outer.h - pad)


def intersect_area(a, b) -> int:
    """相交面积（EMU²）。不相交返回 0。"""
    ix = min(a.x + a.w, b.x + b.w) - max(a.x, b.x)
    iy = min(a.y + a.h, b.y + b.h) - max(a.y, b.y)
    if ix <= 0 or iy <= 0:
        return 0
    return ix * iy


def find_containers(shapes) -> set:
    """容器框：完整包住至少一个比它小的形状（背景板、分区底板、卡片底）。

    移植 canvasGeometryValidator.ts:findContainerRects 的判据。容器本来就是装
    东西的，里面的卡片与它相交是正常排版；真正要查的是内容元素互相压。
    """
    containers = set()
    for outer in shapes:
        if outer.w <= 0 or outer.h <= 0:
            continue
        for inner in shapes:
            if inner is outer or inner.w <= 0 or inner.h <= 0:
                continue
            if inner.w * inner.h < outer.w * outer.h and rect_contains(outer, inner, pad=1):
                containers.add(id(outer))
                break
    return containers


def text_bbox(shape):
    """把文本框内文字估算成的实际占据区域（EMU）。

    不是文本框本身，而是「文字真正画到的地方」：从文本框左上角加内边距起。
    宽度取「估算行宽」与「可用宽度」的较小值（超宽时溢出由 G4 单独报）。
    """
    avail_w = max(shape.w - shape.inset_l - shape.inset_r, 0)
    avail_h = max(shape.h - shape.inset_t - shape.inset_b, 0)
    need_h, lines, max_line = G.measure_text_block(shape.paragraphs, avail_w)
    return {
        "x": shape.x + shape.inset_l,
        "y": shape.y + shape.inset_t,
        "w": min(max_line, avail_w) if avail_w else max_line,
        "h": min(need_h, avail_h) if avail_h else need_h,
        "need_h": need_h,
        "need_w": max_line,
        "avail_w": avail_w,
        "avail_h": avail_h,
        "lines": lines,
    }


# ===========================================================================
# G1 越界 / 页边距
# ===========================================================================
def check_bounds(geom, slide_box, min_margin_emu: int) -> list:
    issues = []
    for s in geom.shapes:
        if s.kind == "group":
            continue  # 组合外框可能跨页，子形状单独查更准；本模型不展开，跳过
        # 硬越界（任何形状都不该跑出画布）
        over_r = s.x2 - slide_box.width
        over_b = s.y2 - slide_box.height
        over_l = -s.x
        over_t = -s.y
        worst = max(over_r, over_b, over_l, over_t)
        if worst > 0:
            sides = []
            if over_l > 0:
                sides.append(f"左溢出 {-s.x} EMU")
            if over_t > 0:
                sides.append(f"上溢出 {-s.y} EMU")
            if over_r > 0:
                sides.append(f"右溢出 {over_r} EMU")
            if over_b > 0:
                sides.append(f"下溢出 {over_b} EMU")
            issues.append(Issue(
                code="G1", level="error", title="形状超出画布",
                slide=geom.index, shape=s.label(),
                detail=(f"{s.label()} 超出画布 {'、'.join(sides)}"
                        f"（形状右下 {s.x2},{s.y2} EMU；画布 {slide_box.width}×{slide_box.height} EMU）。"
                        "pptxgenjs 不会裁剪越界坐标，形状只是看不见。"),
                fix="把该形状的 x/y/w/h 收进画布内；放不下时缩小字号或拆页，不要加宽画布。",
                metrics={"over_left": max(over_l, 0), "over_top": max(over_t, 0),
                         "over_right": max(over_r, 0), "over_bottom": max(over_b, 0)},
            ))
            continue
        # 软越界：距页边不足（仅对有面积的内容形状报，纯装饰线与背景板放过）
        if s.kind not in ("sp", "pic", "graphic") or s.is_decoration or s.w <= 0 or s.h <= 0:
            continue
        margins = {"左": s.x, "上": s.y,
                   "右": slide_box.width - s.x2, "下": slide_box.height - s.y2}
        tight = {k: v for k, v in margins.items() if 0 <= v < min_margin_emu}
        if tight:
            desc = "、".join(f"{k}侧 {v} EMU（{v / EMU_PER_INCH:.3f}\"）" for k, v in tight.items())
            issues.append(Issue(
                code="G1", level="warning", title="形状贴近页边",
                slide=geom.index, shape=s.label(),
                detail=f"{s.label()} 距离页边不足 {min_margin_emu / EMU_PER_INCH:.2f}\"：{desc}。",
                fix="把内容形状往页内收，留足 0.5\" 页边距。",
                metrics={"margins_emu": margins},
            ))
    return issues


# ===========================================================================
# G2 shape 重叠
# ===========================================================================
def check_shape_overlap(geom, overlap_ratio: float, overlap_min_emu2: int) -> list:
    """两两 bbox 重叠。判据与 canvasGeometryValidator 一致：相交即报，按面积分级。

    容器框（包住别的形状的底板 / 背景）不参与判定——卡片压在背景板上是正常排版。
    """
    issues = []
    # 候选：有面积的内容形状（文本框、图片、图表、表格），排除纯装饰填充与线条
    candidates = [
        s for s in geom.shapes
        if s.w > 0 and s.h > 0
        and s.kind in ("sp", "pic", "graphic")
    ]
    if len(candidates) < 2:
        return issues
    containers = find_containers(candidates)
    checks = [s for s in candidates if id(s) not in containers]

    for i in range(len(checks)):
        for j in range(i + 1, len(checks)):
            a, b = checks[i], checks[j]
            if not rects_intersect(a, b):
                continue
            # 文字框放进自己的装饰底卡里：容器已被排除，这里再放一次「文本框在卡片内」
            inter = intersect_area(a, b)
            if inter <= 0:
                continue
            smaller = min(a.area, b.area) or 1
            ratio = inter / smaller
            if inter < overlap_min_emu2 and ratio < overlap_ratio:
                continue
            # 完全重合的「卡片 + 其上文字」：文字框四边收在卡片内，且卡片无字 → 正常
            for outer, inner in ((a, b), (b, a)):
                if (not outer.has_text_body and inner.has_text_body
                        and rect_contains(outer, inner, pad=1)):
                    break
            else:
                over_w = min(a.x2, b.x2) - max(a.x, b.x)
                over_h = min(a.y2, b.y2) - max(a.y, b.y)
                level = "error" if ratio >= 0.10 else "warning"
                issues.append(Issue(
                    code="G2", level=level, title="形状重叠",
                    slide=geom.index, shape=a.label(), other=b.label(),
                    detail=(f"{a.label()} 与 {b.label()} 重叠 "
                            f"{over_w}×{over_h} EMU（面积 {inter} EMU²，占较小形状 {ratio:.1%}）。"),
                    fix="把其中一个移开（水平或垂直方向至少错开重叠部分 + 0.2\"），"
                        "或缩小尺寸；若是文字压卡片边，把文字框收进卡片内。",
                    metrics={"overlap_w_emu": over_w, "overlap_h_emu": over_h,
                             "overlap_area_emu2": inter, "ratio_of_smaller": round(ratio, 4)},
                ))
    return issues


# ===========================================================================
# G3 / G4 文本溢出
# ===========================================================================
def check_text_fit(geom) -> list:
    """估算文字是否需要比文本框更多的空间。

    G3 纵向溢出：需要高度 > 可用高度
    G4 横向溢出：单行所需宽度 > 可用宽度且无法折行（无空格长串）
    """
    issues = []
    for s in geom.texts():
        if s.w <= 0 or s.h <= 0:
            continue
        tb = text_bbox(s)
        avail_h, need_h = tb["avail_h"], tb["need_h"]
        avail_w, need_w = tb["avail_w"], tb["need_w"]
        tolerance = max(int(avail_h * 0.02), G.pt2emu(0.75))  # 2% 或 0.75pt，取大
        if need_h > avail_h + tolerance:
            over = need_h - avail_h
            issues.append(Issue(
                code="G3", level="error", title="文本纵向溢出",
                slide=geom.index, shape=s.label(),
                detail=(f"{s.label()} 的文字估算需要 {need_h} EMU 高（{tb['lines']} 行 ≈ "
                        f"{need_h / EMU_PER_INCH:.2f}\"），文本框可用只有 {avail_h} EMU"
                        f"（{avail_h / EMU_PER_INCH:.2f}\"），溢出 {over} EMU。"),
                fix=("减少字数 / 调小字号 / 加高文本框 / 拆页。"
                     "注意正文字号下限：14pt（正文）、10pt（注释）。"),
                metrics={"need_h_emu": need_h, "avail_h_emu": avail_h,
                         "overflow_emu": over, "lines": tb["lines"]},
            ))
        # 横向：单段文字估算宽度超过可用宽度，且该段没有任何可断点（无空格/无中文）
        for para in s.paragraphs:
            if not para.text.strip():
                continue
            pw = G.pt2emu(para.estimate_width_pt())
            if pw <= avail_w + G.pt2emu(0.75):
                continue
            has_breakable = bool(re.search(r"\s", para.text)) or bool(G._CJK_CHAR_RE.search(para.text))
            if has_breakable:
                continue  # 能折行 → 由 G3 的纵向检查兜
            issues.append(Issue(
                code="G4", level="warning", title="文本横向溢出（无法折行）",
                slide=geom.index, shape=s.label(),
                detail=(f"{para.text[:40]!r} 估算宽度 {pw} EMU（{pw / EMU_PER_INCH:.2f}\"），"
                        f"文本框可用宽度 {avail_w} EMU（{avail_w / EMU_PER_INCH:.2f}\"），"
                        f"溢出 {pw - avail_w} EMU；该串无可断点，PPT 只能显示为截断。"),
                fix="换行 / 缩短该串 / 加宽文本框。",
                metrics={"need_w_emu": pw, "avail_w_emu": avail_w,
                         "overflow_emu": pw - avail_w},
            ))
    return issues


# ===========================================================================
# G5 文字互相重叠
# ===========================================================================
def check_text_text_overlap(geom, shrink_emu: int) -> list:
    """两段文字估算 bbox 相交 → 文字压字。

    移植 canvasGeometryValidator.ts:findTextTextOverlaps 的判据：各内缩 1px（这里
    折成 EMU）后仍相交才报，吃掉估宽误差；同内容同位置的重复文字不算。
    """
    issues = []
    boxes = []
    for s in geom.texts():
        if s.w <= 0 or s.h <= 0:
            continue
        tb = text_bbox(s)
        boxes.append((s, tb))
    for i in range(len(boxes)):
        for j in range(i + 1, len(boxes)):
            sa, ta = boxes[i]
            sb, tb_ = boxes[j]

            def shrink(t):
                return {"x": t["x"] + shrink_emu, "y": t["y"] + shrink_emu,
                        "w": max(t["w"] - 2 * shrink_emu, 0),
                        "h": max(t["h"] - 2 * shrink_emu, 0)}

            ra, rb = shrink(ta), shrink(tb_)
            if ra["w"] <= 0 or ra["h"] <= 0 or rb["w"] <= 0 or rb["h"] <= 0:
                continue
            # 内容与位置完全相同（描边衬底写法）不算
            if sa.text == sb.text and ta["x"] == tb_["x"] and ta["y"] == tb_["y"]:
                continue
            if not (ra["x"] < rb["x"] + rb["w"] and ra["x"] + ra["w"] > rb["x"]
                    and ra["y"] < rb["y"] + rb["h"] and ra["y"] + ra["h"] > rb["y"]):
                continue
            over_w = min(ra["x"] + ra["w"], rb["x"] + rb["w"]) - max(ra["x"], rb["x"])
            over_h = min(ra["y"] + ra["h"], rb["y"] + rb["h"]) - max(ra["y"], rb["y"])
            issues.append(Issue(
                code="G5", level="error", title="文字互相重叠",
                slide=geom.index, shape=sa.label(), other=sb.label(),
                detail=(f"{sa.label()} 与 {sb.label()} 的文字估算框重叠 "
                        f"{over_w}×{over_h} EMU。"),
                fix="把两段文字拉开（垂直方向错开行高以上，或水平方向错开），"
                    "各自留回自己的容器。",
                metrics={"overlap_w_emu": over_w, "overlap_h_emu": over_h},
            ))
    return issues


# ===========================================================================
# G6 字号过小
# ===========================================================================
# 装饰元素命名（D6b r4 残留项）：kicker / footer / 页码 / 来源 / meta 本来就
# 允许小字号（8-11pt），且各有自己的位置/存在性检查。只豁免明确装饰命名，
# 不豁免正文（body / takeaway / bullet 等一律照查）。
_DECOR_NAME_RE = re.compile(r"(kicker|footer|page[-_]?num|source|meta)", re.I)


def check_font_size(geom, min_pt: float) -> list:
    issues = []
    for s in geom.texts():
        if _DECOR_NAME_RE.search(s.name or ""):
            continue
        sizes = [p.font_size_pt for p in s.paragraphs if p.text.strip()]
        if not sizes:
            continue
        smallest = min(sizes)
        if smallest < min_pt:
            issues.append(Issue(
                code="G6", level="warning", title="字号过小",
                slide=geom.index, shape=s.label(),
                detail=f"{s.label()} 里有 {smallest:g}pt 文字，低于建议下限 {min_pt:g}pt。",
                fix="调大到下限以上；放不下就减字。",
                metrics={"smallest_pt": smallest, "min_pt": min_pt},
            ))
    return issues


# ===========================================================================
# 版式签名（G7/G8/G9 的阈值来源）
#
# 为什么需要：G1-G6 的判据是「绝对错误」（越界、重叠、溢出、字号过小），
# 与版式无关，必须恒定。G7-G9 判的是「是否符合声明的版式基线」，基线本身
# 随用户口径变——用户要 24pt 以上的正文时，通用基线会把他的版式判 FAIL，
# 然后被「修回」16pt，等于门禁反向覆盖用户口径。所以这三条读签名。
#
# 不传 --signature 时用 BUILTIN_GATE（数值与 signatures/general-deck.json
# 的 qaGate 一致），保证默认行为可预期；命令行显式参数优先于签名。
# ===========================================================================
BUILTIN_GATE = {
    "minFontPt": 10.0,          # G6 下限（与改动前的 --min-font-pt 默认值同值）
    "maxBodyFontPt": 24.0,      # G7 正文上限
    # 能承载中文的字体（G8 的白名单）。表里是「中文字形确实存在」的字体名，
    # 不含任何纯西文字体——纯西文字体进白名单等于把 G8 关掉。
    "zhFonts": ["微软雅黑", "Microsoft YaHei", "等线", "DengXian", "宋体",
                "SimSun", "思源黑体", "Source Han Sans", "Noto Sans CJK SC",
                "苹方", "PingFang SC", "黑体", "SimHei"],
    # 无中文字形的西文字体：承载中文时必然发生系统级回退
    "westernOnlyFonts": ["Arial", "Times New Roman", "Calibri", "Cambria",
                         "Courier New", "Georgia", "Verdana", "Trebuchet MS",
                         "Impact", "Consolas", "Tahoma", "Segoe UI",
                         "Bookman Old Style", "Century Schoolbook",
                         "Palatino Linotype", "Garamond", "Arial Black"],
    "checkConsistency": True,   # G9 开关
    "checkFonts": True,         # G8 开关
    "targetZhFont": "微软雅黑",  # 签名声明应使用的中文字体
}


def load_signature(path: str) -> dict:
    """读版式签名，取出 qaGate 并覆盖 BUILTIN_GATE。

    只认 qaGate 节：签名里的 body.fontSizeMinPt=14 是**编写下限**（低于它
    不该写），不是门禁阈值（门禁查的是 10pt 以下的真不可读），两者语义不同，
    不能混用。签名没写 qaGate 时退回 BUILTIN_GATE，不报错——允许用户只给
    一份精简签名。
    """
    gate = dict(BUILTIN_GATE)
    try:
        with open(path, encoding="utf-8") as fh:
            sig = json.load(fh)
    except (OSError, json.JSONDecodeError) as e:
        raise ValueError(f"无法读取 signature {path}：{e}")
    section = sig.get("qaGate") or {}
    for key, value in section.items():
        if key in gate and value is not None:
            gate[key] = value
    gate["_signatureId"] = sig.get("id") or Path(path).stem
    gate["_signaturePath"] = str(path)
    return gate


# --- 文本角色分类（G7 用） --------------------------------------------------
_TITLE_NAME_RE = re.compile(
    r"(title|heading|head[-_]?line|section[-_]?head|kicker|banner)", re.I)
_CALLOUT_NAME_RE = re.compile(
    r"(stat[-_]?value|stat[-_]?num|stat[-_]?big|big[-_]?num|metric|kpi"
    r"|num[-_]?\d|number|toc[-_]?num|conclusion[-_]?num)", re.I)

_CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")


def _has_cjk(text: str) -> bool:
    return bool(_CJK_RE.search(text or ""))


def _is_callout_text(text: str) -> bool:
    """大数字报的特征：短、以数字/符号为主（"2.86 亿"、"01"、"+18.7%""）。"""
    t = (text or "").strip()
    if not t or len(t) > 12:
        return False
    digits = sum(1 for ch in t if ch.isdigit())
    return digits >= 1


def classify_text_role(shape) -> str:
    """判定一段文字的角色：title / callout / body。

    G7 只判 body。判据分两层，先看 objectName（build_template.js 与
    pptxgenjs 的 objectName 都会写进 cNvPr@name），再看文字特征：

      title    —— 标题、节标题、页眉 kicker：本来就 32-44pt，不判上限
      callout  —— 大数字指标卡（60-72pt 是设计手法）、目录序号、结论编号：
                  短文本 + 含数字 + 较大字号，不判上限
      body     —— 其余全部，判 14-24pt

    只看字号不看名字会把 30pt 的 stat-value 误判成正文（实测样本里
    stat-value-1 就是 30pt），所以名字优先、特征兜底。
    """
    name = shape.name or ""
    if _CALLOUT_NAME_RE.search(name):
        return "callout"
    if _TITLE_NAME_RE.search(name):
        return "title"

    sizes = [p.font_size_pt for p in shape.paragraphs if p.text.strip()]
    if not sizes:
        return "body"
    biggest = max(sizes)
    text = shape.text or ""
    bold = any(p.bold for p in shape.paragraphs if p.text.strip())

    if biggest >= 60 and bold:
        return "callout"           # 60-72pt 大字报
    if biggest >= 32 and bold and len(text) <= 24:
        return "title"             # 32-44pt 短标题
    if biggest >= 20 and bold and _is_callout_text(text):
        return "callout"           # 30pt 的 "2.86 亿" / 26pt 的 "01"
    return "body"


def check_body_font_ceiling(geom, max_pt: float) -> list:
    """G7：正文最大字号超过上限即 FAIL。标题与大字报不判上限。

    为什么上限是必要的：正文一旦越过 Section header 的上沿（24pt），页面
    层级就塌了——正文和节标题同级，读者分不清哪句是标题。此时正确做法是
    把这段改成 big stat callout 显式声明为大字，而不是把正文字号调大。
    """
    issues = []
    if max_pt is None or max_pt <= 0:
        return issues
    for s in geom.texts():
        if classify_text_role(s) != "body":
            continue
        sizes = [p.font_size_pt for p in s.paragraphs if p.text.strip()]
        if not sizes:
            continue
        biggest = max(sizes)
        if biggest <= max_pt + 1e-6:
            continue
        issues.append(Issue(
            code="G7", level="error", title="正文字号超过上限",
            slide=geom.index, shape=s.label(),
            detail=(f"{s.label()} 是正文（role=body），最大字号 {biggest:g}pt，"
                    f"超过上限 {max_pt:g}pt。正文超过 {max_pt:g}pt 会与节标题同级，"
                    "页面层级塌掉。"),
            fix=(f"把正文字号降到 {max_pt:g}pt 以内；若这段确实要当作大字强调，"
                 "改成显式的指标卡（objectName 含 stat-value），"
                 "由 G7 的 callout 白名单放行，不要靠调大正文字号实现。"),
            metrics={"max_ft_pt": biggest, "limit_pt": max_pt,
                     "role": "body"},
        ))
    return issues


# ===========================================================================
# G8 字体名合规
#
# 事实基础（2026-12-01 实测本机产物后确认）：pptxgenjs 写 <a:rPr> 时
# **latin / ea / cs 三处写同一个 typeface**。实测 build_template.js 默认
# fonts.head=Cambria 生成的 slide3.xml：
#     <a:latin typeface="Cambria" .../><a:ea typeface="Cambria" charset="-122"/>
# 也就是说 fontFace 写什么，中文的 a:ea 就是什么 —— 默认 Cambria 的中文
# deck，**每一段中文都在向 PowerPoint 声明「请用 Cambria 排中文」**，而
# Cambria 没有汉字字形，必然落到系统级回退。这不是理论风险，是既有产物的
# 实际状态（本包实测：7 页样本 14 处 warning 全部命中）。
#
# 因此 G8 的判据是「a:ea 是否是会承载中文的合法中文字体」，而不是只看
# <a:latin>（只看 latin 会漏掉一半，只看 ea 会漏掉主题继承）。同时保留
# 主题 Hans 映射这一条兜底：run 没写 a:ea 时，中文来自主题的 Hans 映射。
# ===========================================================================
_A = "http://schemas.openxmlformats.org/drawingml/2006/main"
_P = "http://schemas.openxmlformats.org/presentationml/2006/main"


def read_theme_fonts(deck: G.Pptx) -> dict:
    """读主题的 major/minor 字体与 Hans（简体中文）脚本映射。"""
    out = {"major": {}, "minor": {}, "hans": {}}
    for part, slot in (("ppt/theme/theme1.xml", None),):
        if part not in deck.names:
            continue
        try:
            root = etree.fromstring(deck.z.read(part))
        except etree.XMLSyntaxError:
            continue
        for kind, tag in (("major", "majorFont"), ("minor", "minorFont")):
            el = root.find(f".//{{{_A}}}{tag}")
            if el is None:
                continue
            latin = el.find(f"{{{_A}}}latin")
            ea = el.find(f"{{{_A}}}ea")
            out[kind] = {
                "latin": (latin.get("typeface") if latin is not None else None) or None,
                "ea": (ea.get("typeface") if ea is not None else None) or None,
            }
            for script in el.findall(f"{{{_A}}}font"):
                if script.get("script") == "Hans":
                    out["hans"][kind] = script.get("typeface")
    return out


def _shape_runs(sp_el) -> list:
    """从一个 <p:sp> 里抽出全部 run 的字体信息。"""
    runs = []
    for r in sp_el.iter(f"{{{_A}}}r"):
        t = r.find(f"{{{_A}}}t")
        text = t.text if t is not None and t.text else ""
        rpr = r.find(f"{{{_A}}}rPr")
        latin = ea = None
        sz = None
        if rpr is not None:
            lat = rpr.find(f"{{{_A}}}latin")
            if lat is not None and lat.get("typeface"):
                latin = lat.get("typeface")
            e = rpr.find(f"{{{_A}}}ea")
            if e is not None and e.get("typeface"):
                ea = e.get("typeface")
            if rpr.get("sz"):
                sz = int(rpr.get("sz")) / 100.0
        if text.strip():
            runs.append({"text": text, "latin": latin, "ea": ea, "sz": sz})
    return runs


def _resolve_zh_font(run: dict, theme: dict, role_hint: str = "minor") -> tuple:
    """解析一段文字里中文的**实际**字体，返回 (字体名, 来源)。

    优先级按 OOXML 继承链：run 的 a:ea → 主题的 a:ea → 主题的 Hans 脚本映射
    → 引擎默认。latin 不参与中文解析（它只管西文字形）。
    """
    if run.get("ea"):
        return run["ea"], "run/a:ea"
    entry = theme.get(role_hint) or {}
    if entry.get("ea"):
        return entry["ea"], f"theme/{role_hint}/a:ea"
    hans = (theme.get("hans") or {}).get(role_hint)
    if hans:
        return hans, f"theme/{role_hint}/script=Hans"
    return "（未声明，由引擎决定）", "fallback"


def check_font_compliance(deck: G.Pptx, geoms, gate: dict) -> list:
    """G8：中文字体合规。

    三条判据，全部是 warning（字体不对观感差、字形不可控，但文件仍能打开，
    不构成交付阻断；交付前应修，不该当 error 卡住流水线）：

      1. 承载中文的字体是无中文字形的西文字体（Arial / Cambria / Times New
         Roman…）→ 中文必然落到系统回退，不同客户机字形不同。
      2. run 没声明 a:ea，实际中文来自主题的 Hans 映射（典型是本机实测的
         「等线」）→ 与签名声明的「微软雅黑」不一致。
      3. 纯西文文本用了中文字体 → 数字非等宽、x-height 偏大，与相邻数字列
         对不齐（轻微）。**默认关闭**：中文 deck 的 head/body 就是中文字体，
         数字跟着用中文字形是常见且可接受的取舍，默认开启会在每个干净样本上
         刷出十几条噪音。`qaGate.checkCjkOnWestern: true` 时启用。
    """
    issues = []
    theme = read_theme_fonts(deck)
    zh_fonts = set(gate.get("zhFonts") or [])
    western_only = set(gate.get("westernOnlyFonts") or [])
    target = gate.get("targetZhFont") or "微软雅黑"
    seen = set()   # (slide, shape_id, font, reason) 去重，避免逐 run 刷屏

    for part, geom in zip(deck.slide_parts, geoms):
        try:
            root = etree.fromstring(deck.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        shape_by_id = {s.shape_id: s for s in geom.shapes}
        for sp_el in root.iter(f"{{{_P}}}sp"):
            cnv = sp_el.find(f".//{{{_P}}}cNvPr")
            sid = cnv.get("id") if cnv is not None else ""
            name = cnv.get("name") if cnv is not None else ""
            shape = shape_by_id.get(sid)
            label = shape.label() if shape is not None else f'#{sid} "{name}"'
            for run in _shape_runs(sp_el):
                text = run["text"]
                latin = run["latin"]
                if _has_cjk(text):
                    zh, source = _resolve_zh_font(run, theme, "minor")
                    if zh in western_only and zh not in zh_fonts:
                        key = (geom.index, sid, zh, "western-on-cjk")
                        if key in seen:
                            continue
                        seen.add(key)
                        issues.append(Issue(
                            code="G8", level="warning", title="西文字体承载中文",
                            slide=geom.index, shape=label,
                            detail=(f"{label} 的中文「{text[:16]}」实际字体是 {zh}"
                                    f"（来源 {source}），该字体没有中文字形——"
                                    "中文会落到系统级回退，不同 Windows / Office / WPS "
                                    "版本回退结果不同，行高也随之变化，可能直接截断。"),
                            fix=(f"把中文的 a:ea 设成 {target}。pptxgenjs 的 fontFace 会把 "
                                 "latin/ea/cs 三处写成同一个值，没有单独的 ea 选项——"
                                 "所以正确做法是把 fontFace 直接改成中文字体（中文 deck 的 "
                                 "head/body 都用同一个中文字体，西文由该字体自带的西文字形承担，"
                                 "或生成后改 XML 的 a:ea）。用 build_template.js 时写 "
                                 '{"fonts":{"head":"微软雅黑","body":"微软雅黑"}}。'),
                            metrics={"font": zh, "source": source, "reason": "western-on-cjk"},
                        ))
                    elif zh not in zh_fonts and zh != target:
                        key = (geom.index, sid, zh, "not-target")
                        if key in seen:
                            continue
                        seen.add(key)
                        issues.append(Issue(
                            code="G8", level="warning", title="中文字体与签名不符",
                            slide=geom.index, shape=label,
                            detail=(f"{label} 的中文实际使用 {zh}（来源 {source}），"
                                    f"签名声明的是 {target}。"),
                            fix=f"统一到签名声明的中文字体 {target}，或更新签名的 targetZhFont。",
                            metrics={"font": zh, "source": source, "target": target},
                        ))
                elif latin and latin in zh_fonts and gate.get("checkCjkOnWestern", False):
                    key = (geom.index, sid, latin, "cjk-on-western")
                    if key in seen:
                        continue
                    seen.add(key)
                    issues.append(Issue(
                        code="G8", level="warning", title="中文字体承载西文",
                        slide=geom.index, shape=label,
                        detail=(f"{label} 的西文/数字「{text[:16]}」用了中文字体 "
                                f"{latin}。中文字体的数字非等宽，与相邻数字列对不齐。"),
                        fix="西文与数字改用 Arial（fonts.headingLatin / bodyLatin）。",
                        metrics={"font": latin, "reason": "cjk-on-western"},
                    ))
    return issues


# ===========================================================================
# G9 跨页同类元素一致性
#
# SKILL.md 的 Avoid 节早已要求「同类页的标题位置/字体/字号/对齐一致」与
# 「图表标签跨图一致」，但一直没有断言——模型只能靠肉眼比。这里按
# objectName 归类：同名元素出现在 ≥2 页上，就必须同几何、同字号、同对齐。
#
# 为什么用 objectName 而不是「页型」：页型没有写进 OOXML，无法可靠推断；
# 而 build_template.js 与规范写法都会给元素起稳定的名字（slide-title /
# kicker / stat-value-1…），名字本身就是「同类元素」的定义。没名字的
# 元素不参与比较（无法判断它是不是同类），宁可漏报也不误报。
# ===========================================================================
def check_cross_slide_consistency(geoms, tol_emu: int, tol_pt: float) -> list:
    issues = []
    # name → [(slide_index, shape)]
    buckets = {}
    for geom in geoms:
        for s in geom.shapes:
            if not s.name or s.kind not in ("sp", "pic", "graphic"):
                continue
            buckets.setdefault(s.name, []).append((geom.index, s))

    for name, entries in buckets.items():
        slides_involved = {idx for idx, _ in entries}
        if len(slides_involved) < 2:
            continue   # 只在一页出现，没有可比对象
        base_slide, base = entries[0]
        base_sizes = [p.font_size_pt for p in base.paragraphs if p.text.strip()]
        base_size = max(base_sizes) if base_sizes else None
        base_align = base.paragraphs[0].align if base.paragraphs else None

        for idx, s in entries[1:]:
            drift = []
            if abs(s.x - base.x) > tol_emu or abs(s.y - base.y) > tol_emu:
                drift.append(f"位置 P{base_slide}({base.x},{base.y}) vs "
                             f"P{idx}({s.x},{s.y}) EMU")
            if abs(s.w - base.w) > tol_emu:
                drift.append(f"宽度 {base.w} vs {s.w} EMU")
            sizes = [p.font_size_pt for p in s.paragraphs if p.text.strip()]
            size = max(sizes) if sizes else None
            if base_size is not None and size is not None and abs(size - base_size) > tol_pt:
                drift.append(f"字号 {base_size:g}pt vs {size:g}pt")
            align = s.paragraphs[0].align if s.paragraphs else None
            if base_align and align and align != base_align:
                drift.append(f"对齐 {base_align} vs {align}")
            if not drift:
                continue
            issues.append(Issue(
                code="G9", level="warning", title="同类元素跨页不一致",
                slide=idx, shape=s.label(), other=f'P{base_slide} 同名元素 "{name}"',
                detail=(f'objectName "{name}" 在 P{base_slide} 与 P{idx} 上不一致：'
                        + "；".join(drift) + "。"),
                fix=("把同类页的这个元素对齐到同一套坐标 / 字号 / 对齐；"
                     "确实要不同的页型（如 section divider 把标题放页中）"
                     "请改用不同的 objectName 区分。"),
                metrics={"name": name, "base_slide": base_slide, "drift": drift},
            ))
    return issues


def check_chart_label_consistency(deck: G.Pptx) -> list:
    """G9 的图表分支：跨图标签的字体 / 字号 / 颜色一致。

    只在 deck 里有 ≥2 张图时比较。比较单位是「同一挂载点下的 txPr 签名」：
    c:catAx 的轴标签、c:valAx 的轴标签、c:dLbls 的数据标签各自成组——同一张
    图里这三者本来就可以不同，跨图同一挂载点才应该相同。

    **按集合比，不按列表顺序比**：一张图里 dLbls 出现几次取决于有多少系列设了
    标签（chart8 有 3 个、chart1 有 2 个），列表长度不同不代表样式不一致。
    原实现直接 `a == b` 比较列表，dLbls 全部是同一个签名时也会因为条数不同
    报「标签样式不一致」（A4 r2 实测：两侧打印出来完全相同却判 FAIL）。
    """
    issues = []
    parts = deck.chart_parts()
    if len(parts) < 2:
        return issues
    slots = ("catAx", "valAx", "dLbls", "title", "legend")
    per_part = {}
    for part in parts:
        try:
            root = etree.fromstring(deck.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        sig = {}
        for slot in slots:
            for parent in root.iter(f"{{{C}}}{slot}"):
                tx = parent.find(f".//{{{C}}}txPr")
                if tx is None:
                    continue
                latin = tx.find(f".//{{{A}}}latin")
                ea = tx.find(f".//{{{A}}}ea")
                sz = None
                drpr = tx.find(f".//{{{A}}}defRPr")
                if drpr is not None and drpr.get("sz"):
                    sz = int(drpr.get("sz")) / 100.0
                color = None
                clr = tx.find(f".//{{{A}}}srgbClr")
                if clr is not None:
                    color = (clr.get("val") or "").upper()
                sig.setdefault(slot, []).append(
                    (latin.get("typeface") if latin is not None else None,
                     ea.get("typeface") if ea is not None else None,
                     sz, color))
        if sig:
            per_part[part] = sig
    if len(per_part) < 2:
        return issues

    parts_sorted = sorted(per_part)
    ref_part = parts_sorted[0]
    ref = per_part[ref_part]
    for part in parts_sorted[1:]:
        cur = per_part[part]
        for slot in slots:
            a = ref.get(slot)
            b = cur.get(slot)
            if not a or not b:
                continue
            # 同一挂载点下的样式集合（去重）相同即一致——条数差异是系列数量不同，
            # 不是样式漂移。空集合也跳过，避免「都没设标签」被判不一致。
            if set(a) == set(b):
                continue
            issues.append(Issue(
                code="G9", level="warning", title="图表标签跨图不一致",
                shape=part,
                detail=(f"{part} 的 {slot} 标签样式与 {ref_part} 不同："
                        f"{sorted(set(a))[:2]} vs {sorted(set(b))[:2]}"
                        "（元素顺序为 latin/ea/sz/color）。"),
                fix="同一本 deck 的同类图表标签统一颜色、字体、字号；"
                    "确实需要的差异（第二坐标轴、高亮系列）请在该图单独说明。",
                metrics={"slot": slot, "ref": ref_part,
                         "ref_styles": [list(x) for x in sorted(set(a))],
                         "cur_styles": [list(x) for x in sorted(set(b))]},
            ))
    return issues


# ===========================================================================
# C1 图表缓存值
# ===========================================================================
_CHART_CACHE_TAGS = (
    ("numCache", "numRef"),
    ("strCache", "strRef"),
    ("numLit", None),
    ("strLit", None),
)


def _cache_blocks(chart_root):
    """枚举图表里所有缓存块，返回 [(xpath 位置, 元素, 类型, ptCount)]。"""
    out = []
    for el in chart_root.iter():
        tag = etree.QName(el).localname if el.tag else ""
        if tag not in ("numCache", "strCache", "numLit", "strLit"):
            continue
        kind = "num" if tag.startswith("num") else "str"
        pt_count_el = el.find(f"{{{C}}}ptCount")
        pt_count = int(pt_count_el.get("val", "0")) if pt_count_el is not None else None
        out.append((kind, el, pt_count))
    return out


def _read_cached_points(cache_el):
    """读缓存块里的 <c:pt idx=><c:v>值</c:v>，返回 (idx → value 字符串)。"""
    pts = {}
    for pt in cache_el.findall(f"{{{C}}}pt"):
        idx = pt.get("idx")
        v = pt.find(f"{{{C}}}v")
        pts[int(idx) if idx is not None else -1] = (v.text if v is not None else "")
    return pts


def _parse_inline_workbook(wb_bytes):
    """尽量解析内嵌 workbook（xl/worksheets/sheet1.xml + sharedStrings），
    返回 {sheet_name: [[cell_value, ...], ...]}；解析失败返回 None。

    只读第一张 sheet 的数值与文本（够核对 chart 缓存），不引 openpyxl。
    """
    try:
        z = zipfile.ZipFile(__import__("io").BytesIO(wb_bytes))
    except zipfile.BadZipFile:
        return None
    names = set(z.namelist())
    shared = []
    if "xl/sharedStrings.xml" in names:
        try:
            root = etree.fromstring(z.read("xl/sharedStrings.xml"))
            sst_ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
            for si in root.findall(f"{{{sst_ns}}}si"):
                shared.append("".join(t.text or "" for t in si.iter(f"{{{sst_ns}}}t")))
        except etree.XMLSyntaxError:
            pass
    sheet_ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    sheet_name = "xl/worksheets/sheet1.xml"
    if sheet_name not in names:
        # 找任意 sheet
        candidates = sorted(n for n in names if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", n))
        if not candidates:
            return None
        sheet_name = candidates[0]
    try:
        root = etree.fromstring(z.read(sheet_name))
    except etree.XMLSyntaxError:
        return None
    rows = []
    for row in root.iter(f"{{{sheet_ns}}}row"):
        cells = {}
        for cell in row.findall(f"{{{sheet_ns}}}c"):
            ref = cell.get("r", "")
            col_letters = re.match(r"([A-Z]+)", ref)
            col_idx = 0
            if col_letters:
                for ch in col_letters.group(1):
                    col_idx = col_idx * 26 + (ord(ch) - 64)
                col_idx -= 1
            t = cell.get("t")
            v = cell.find(f"{{{sheet_ns}}}v")
            raw = v.text if v is not None else ""
            if t == "s":
                try:
                    raw = shared[int(raw)]
                except (ValueError, IndexError):
                    pass
            elif t == "inlineStr":
                is_el = cell.find(f"{{{sheet_ns}}}is")
                raw = "".join(x.text or "" for x in is_el.iter(f"{{{sheet_ns}}}t")) if is_el is not None else ""
            cells[col_idx] = raw
        if cells:
            width = max(cells) + 1
            rows.append([cells.get(i, "") for i in range(width)])
    return {"sheet1": rows}


def _norm_num(s: str):
    try:
        return float(str(s).strip())
    except (TypeError, ValueError):
        return None


def check_chart_cache(pptx_obj: G.Pptx, tol: float) -> list:
    """C1：图表缓存值与内嵌 workbook 源数据的一致性。

    分两层：
      1. 缓存结构自检（始终执行）：ptCount 与实际 <c:pt> 条数一致、idx 从 0 连续、
         数值缓存可解析为数字。
      2. 与内嵌 workbook 对账（能解析时执行）：按 <c:f> 的 Sheet!$B$2:$B$4 范围
         从内嵌表取单元格值，与 numCache 逐点比对（数值容差 tol）。

    缓存与源数据不一致时，PowerPoint 打开会显示缓存值；一旦「刷新数据」就变成
    另一个数——这是竞品 QA 抓到过的真实缺陷（图表看着对，数据是错的）。
    """
    issues = []
    for part in pptx_obj.chart_parts():
        try:
            root = etree.fromstring(pptx_obj.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        caches = _cache_blocks(root)
        # 1) 结构自检
        for kind, el, pt_count in caches:
            pts = _read_cached_points(el)
            if pt_count is not None and len(pts) != pt_count:
                issues.append(Issue(
                    code="C1", level="error", title="图表缓存点数不符",
                    detail=(f"{part}: <c:ptCount val=\"{pt_count}\"/> 声明 {pt_count} 个点，"
                            f"实际只有 {len(pts)} 个 <c:pt>。"),
                    fix="在生成代码里确认 labels 与 values 长度一致（含空值占位），重建 deck。",
                    metrics={"pt_count": pt_count, "actual": len(pts), "part": part},
                ))
            if not pts:
                continue
            missing = [i for i in range(len(pts)) if i not in pts]
            if missing:
                issues.append(Issue(
                    code="C1", level="error", title="图表缓存点索引不连续",
                    detail=f"{part}: 缓存缺少 idx {missing}（应为 0..{len(pts) - 1} 连续）。",
                    fix="检查数据数组里是否有空洞（null / undefined），补齐后重建。",
                    metrics={"missing_idx": missing, "part": part},
                ))
            if kind == "num":
                bad = [i for i, v in pts.items() if v != "" and _norm_num(v) is None]
                if bad:
                    issues.append(Issue(
                        code="C1", level="error", title="图表数值缓存无法解析",
                        detail=f"{part}: numCache 里 idx {bad} 的值不是数字。",
                        fix="values 数组里只能放数字；分类名放进 labels。",
                        metrics={"bad_idx": bad, "part": part},
                    ))

        # 2) 与内嵌 workbook 对账
        wb_part = pptx_obj.chart_workbook_map().get(part)
        if not wb_part:
            continue
        sheet_data = _parse_inline_workbook(pptx_obj.z.read(wb_part))
        if not sheet_data:
            continue
        rows = sheet_data["sheet1"]
        for kind, el, _pt in caches:
            if kind != "num":
                continue
            # 找这个缓存所属的 <c:numRef><c:f> 范围
            ref = el.getparent()
            f_el = ref.find(f"{{{C}}}f") if ref is not None else None
            if f_el is None or not f_el.text:
                continue
            m = re.match(r"(?:'?[^']+'?!)?\$?([A-Z]+)\$?(\d+):\$?([A-Z]+)\$?(\d+)$",
                         f_el.text.strip())
            if not m:
                continue
            c1, r1, c2, r2 = m.group(1), int(m.group(2)), m.group(3), int(m.group(4))

            def col_index(letters):
                idx = 0
                for ch in letters:
                    idx = idx * 26 + (ord(ch) - 64)
                return idx - 1

            values_from_sheet = []
            for r in range(r1, r2 + 1):
                if 1 <= r <= len(rows):
                    row = rows[r - 1]
                    ci = col_index(c1)
                    values_from_sheet.append(row[ci] if ci < len(row) else "")
                else:
                    values_from_sheet.append("")
            cached = _read_cached_points(el)
            n = min(len(cached), len(values_from_sheet))
            mismatch = []
            for i in range(n):
                a = _norm_num(cached.get(i, ""))
                b = _norm_num(values_from_sheet[i]) if values_from_sheet[i] != "" else None
                if a is None and b is None:
                    continue
                if a is None or b is None or abs(a - b) > tol:
                    mismatch.append((i, cached.get(i, ""), values_from_sheet[i]))
            if mismatch:
                sample = "；".join(f"idx {i}: 缓存 {cv!r} vs 源 {sv!r}" for i, cv, sv in mismatch[:4])
                issues.append(Issue(
                    code="C1", level="error", title="图表缓存值与源数据不符",
                    detail=(f"{part}: {len(mismatch)} 个数据点的缓存值与内嵌 workbook "
                            f"（{f_el.text.strip()}）不一致 —— {sample}。"
                            "PowerPoint 显示缓存值，刷新数据后会变，等于图表数据是错的。"),
                    fix="在生成代码里用同一份数组同时喂 labels/values；若手改过 chart XML，"
                        "改回与内嵌表一致，或直接重建该图表。",
                    metrics={"part": part, "range": f_el.text.strip(),
                             "mismatch_count": len(mismatch)},
                ))
    return issues


# ===========================================================================
# G10 退化框（宽或高为 0）
#
# 真实事故（D6b r3）：pptxgenjs 占位符写法错误产生 cx=0/cy=0 的幽灵文本框，
# 全页文字堆叠到一个点上，G1-G5 全部查不出（0 面积形状被各处 w<=0/h<=0
# 的守卫直接跳过）。这里直接扫 slide XML 的 shape 树，含 group 内子形状。
#
# 豁免：
#   - 纯连接线（p:cxnSp，或 prstGeom prst="line"/"straightConnector1"）：
#     水平线 cy=0、垂直线 cx=0 是合法写法；
#   - 空 group 容器（grpSp 内没有任何子形状）与 spTree 根节点自带的
#     grpSpPr（其 a:ext 恒为 0×0，不是形状）；
#   - 既无文本、又非占位符、也非图片/图表宿主的 0 尺寸装饰形状不报
#     （与几何检查的口径一致：没有内容就没有可堆叠的东西）。
# ===========================================================================
_CONNECTOR_PRSTS = {"line", "straightConnector1"}


def _iter_degenerate_shapes(block):
    """递归遍历 spTree/grpSp 的形状节点，yield (元素, 本地标签名)。

    只走 spTree / grpSp 的结构子节点，不进入 txBody / graphicData 内部，
    避免把表格单元格之类的非形状 xfrm 误当形状。
    """
    for child in block:
        tag = etree.QName(child).localname if isinstance(child.tag, str) else ""
        if tag == "grpSp":
            yield child, tag
            yield from _iter_degenerate_shapes(child)
        elif tag in ("sp", "pic", "graphicFrame", "cxnSp"):
            yield child, tag


def _own_xfrm(el, tag):
    """取形状自己的 xfrm（不深搜，防止拿到 group 子形状的 xfrm）。"""
    if tag == "graphicFrame":
        return el.find(f"{{{P}}}xfrm")
    holder = el.find(f"{{{P}}}spPr") if tag != "grpSp" else el.find(f"{{{P}}}grpSpPr")
    if holder is None:
        return None
    return holder.find(f"{{{A}}}xfrm")


def check_degenerate_boxes(deck: G.Pptx, geoms) -> list:
    issues = []
    for part, geom in zip(deck.slide_parts, geoms):
        try:
            root = etree.fromstring(deck.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        sp_tree = root.find(f".//{{{P}}}spTree")
        if sp_tree is None:
            continue
        for el, tag in _iter_degenerate_shapes(sp_tree):
            xfrm = _own_xfrm(el, tag)
            if xfrm is None:
                continue    # 占位符从版式继承几何，包内无 ext，不判
            ext = xfrm.find(f"{{{A}}}ext")
            if ext is None:
                continue
            cx = int(G._num(ext.get("cx")))
            cy = int(G._num(ext.get("cy")))
            if cx > 0 and cy > 0:
                continue
            cnv = el.find(f".//{{{P}}}cNvPr")
            sid = cnv.get("id") if cnv is not None else ""
            name = cnv.get("name") if cnv is not None else ""
            label = f'#{sid} "{name}"' if name else f"#{sid}"
            if tag == "cxnSp":
                continue    # 连接线一维为 0 合法
            prst_el = el.find(f".//{{{A}}}prstGeom")
            prst = prst_el.get("prst") if prst_el is not None else None
            if tag == "sp" and prst in _CONNECTOR_PRSTS:
                continue    # 用 sp 画的直线同样豁免
            if tag == "grpSp":
                # 空 group 容器豁免；非空 group 的 0 外框会把子形状压成一个点
                if not any(True for _ in _iter_degenerate_shapes(el)):
                    continue
            has_text = any((t.text or "").strip()
                           for t in el.iter(f"{{{A}}}t"))
            is_ph = el.find(f".//{{{P}}}ph") is not None
            is_host = tag in ("pic", "graphicFrame")
            if not (has_text or is_ph or is_host or tag == "grpSp"):
                continue    # 无内容的 0 尺寸装饰形状：没有可堆叠的东西，不报
            zero_dims = "、".join(
                f"{k}=0" for k, v in (("cx", cx), ("cy", cy)) if v == 0)
            why = ("含文本" if has_text else
                   "占位符派生" if is_ph else
                   "图片/图表宿主" if is_host else "非空 group")
            issues.append(Issue(
                code="G10", level="error", title="退化框（宽或高为0）",
                slide=geom.index, shape=label,
                detail=(f"P{geom.index} {label}（{tag}）的 a:ext {zero_dims}"
                        f"（cx={cx}, cy={cy} EMU），且{why}。"
                        "0 宽/高的框会把内容压到一个点或不可见——"
                        "pptxgenjs 占位符写法错误的典型产物，全页文字可能堆叠。"),
                fix=("检查生成代码里该元素的 w/h（英寸）：占位符写法要求 "
                     "placeholder 选项与 x/y/w/h 同时给全；不要用 0 尺寸占位。"
                     "修复后重建 deck，不要手改打包后的 XML。"),
                metrics={"cx_emu": cx, "cy_emu": cy, "kind": tag,
                         "has_text": has_text, "placeholder": is_ph},
            ))
    return issues


# ===========================================================================
# G11 数值一致性（备注 ↔ 图表 ↔ 页面文本）
#
# 真实事故（A4 跑次）：第 8 页图表数据标签已修成 14.3%，但同页演讲者备注
# 仍写「内容种草社区：问卷171/1200=14.2%」，G1-G9/C1 全部 passed=true 漏网。
#
# 判据（宁漏勿误报）：
#   1. 只比对「同页」的备注/正文百分比字面量与该页图表缓存值；
#   2. 图表值必须有百分比语义信号才入池：formatCode 含 %、数据标签
#      numFmt 含 %、系列名/图表标题含 率/占比/份额/百分比/比例/%、
#      或 pie/doughnut 的 showPercent=1。没有信号的图（销量/金额/NPS）
#      不参与——不同指标本来就不该相等；
#   3. 值域归一：formatCode/numFmt 带 % 时按 OOXML 语义值×100；缓存值
#      全部落在 [-1,1] 且页面存在百分比字面量时也按 0-1 归一×100；
#   4. 字面量只取 1-2 位小数的「X.X%/X.XX%」展示值（备注里的全精度中间
#      计算值如 33.3333333333% 不参与，它们与舍入后的缓存值天然有差）；
#   5. 与池值完全相等、或恰是某池值按该字面量小数位的正确舍入 → 不报；
#      差值落在 [0.01, 0.5] → error（疑似舍入/笔误）；差 >0.5 → 不同指标，不报。
# ===========================================================================
_PCT_LITERAL_RE = re.compile(r"(?<![\d.])(\d+\.\d{1,2})\s*%")
_PCT_SEMANTIC_RE = re.compile(r"率|占比|份额|百分比|比例|percent|%", re.I)
_INT_PCT_RE = re.compile(r"(?<![\d.])\d+\s*%")
# 备注里自带的「分子/分母」算式：260/1,200 或 25,985,334 ÷ 249,883,333
_FRACTION_RE = re.compile(r"([\d][\d,]{0,15})\s*[/÷]\s*([\d][\d,]{0,15})")


def _self_evident_literal(txt: str, pos: int, lit: float, dec: int) -> bool:
    """字面量前文是否自带分子/分母，且独立复算恰好等于该字面量。

    G11 的原判据是「字面量与同页图表缓存值接近但不相等 → 疑似舍入错误」。
    这在**同页有多个指标**时会误报：NW E1 P4 的备注写「凯迪仕 260/1,200 = 21.7%」
    是**样本持有占比**，而该页图表是**销量份额** 21.2%——两个不同指标，数值碰巧
    接近（差 0.5pp），原判据报「疑似舍入错误」，实际字面量算得完全正确。

    判据：字面量前 60 字符内如有 `分子/分母`，就独立复算；复算值按该字面量的
    小数位舍入后与字面量相等 → 字面量自身自洽，属「不同指标」而非「舍入错误」，
    豁免。复算对不上（说明分子分母抄错或算法不同）→ 不豁免，照常报。
    """
    return _recompute_from_context(txt, pos, dec) is not None and \
        abs(_recompute_from_context(txt, pos, dec) - lit) < 1e-9


def _recompute_from_context(txt: str, pos: int, dec: int):
    """取字面量前文最近的「分子/分母」，独立复算成 percent，返回 float 或 None。"""
    from decimal import Decimal, ROUND_HALF_UP, InvalidOperation

    window = txt[max(0, pos - 60):pos]
    matches = list(_FRACTION_RE.finditer(window))
    if not matches:
        return None
    num_s, den_s = matches[-1].group(1), matches[-1].group(2)
    vals = [v for v in _recompute_all(num_s, den_s)
            if abs(v - round(v, dec)) < 1e-9]
    return vals[-1] if vals else None


def _recompute_all(num_s: str, den_s: str) -> list:
    """分子/分母 → 0-100 展示值（1 位与 2 位两种精度都出），Decimal HALF_UP。

    只收 0-100 的百分比语义结果；n/d 明显不是百分比（如 5/2=2.5 也可能是倍数）
    时保留——调用方按「值相等」匹配，多收几个候选只会更宽松地豁免，
    但每个候选都必须是**正确舍入**的值，不能用银行家舍入算出伪合法值。
    """
    from decimal import Decimal, ROUND_HALF_UP, InvalidOperation

    try:
        n = Decimal(num_s.replace(",", ""))
        d = Decimal(den_s.replace(",", ""))
        if d == 0:
            return []
    except (InvalidOperation, ValueError):
        return []
    out = []
    for places in (1, 2):
        q = Decimal(1).scaleb(-places)
        for raw in (n * Decimal(100) / d, n / d):
            v = float(raw.quantize(q, rounding=ROUND_HALF_UP))
            if 0 <= abs(v) <= 1000:
                out.append(v)
    return out


# 变动率前缀：+21.7% / −15.5% / ±3% / →11.4% / ↑5%
# 这些是「增量 / 变化率」，与同页图表里的「存量占比」不是同一指标，
# 数值接近纯属巧合（WB E1 P9：3 月环比 +21.7% vs 收入份额 21.2%）。
_DELTA_PREFIX_RE = re.compile(r"[+\-−–—±→↑↓]\s*$")


def _slide_related_parts(deck: G.Pptx, part: str, rel_type: str) -> list:
    """按关系类型取某 slide 关联的包内 part（chart / notesSlide）。"""
    out = []
    for _rid, (short, full) in deck.rels(part).items():
        if short == rel_type and full in deck.names:
            out.append(full)
    return out


def _percent_display_scale(fmt_code: str, values: list) -> float:
    """百分比语义下的缓存值 → 0-100 展示值的放大系数。

    OOXML 里 formatCode 带 % 表示值是小数（0.143 → 14.3%）；但生成器
    常把 0-100 的值配 General/0.0 格式直接当百分数展示。两种都要覆盖：
    带 % 且值域 [-1,1] → ×100；带 % 但值已 >1 → 视为已是 0-100，×1。
    """
    if "%" not in (fmt_code or ""):
        return 1.0
    if values and max(abs(v) for v in values) <= 1.0:
        return 100.0
    return 1.0


def _chart_percent_pool(deck: G.Pptx, chart_parts: list, page_has_pct: bool) -> set:
    """收集同页图表里「百分比语义」的缓存值（归一到 0-100），返回 set。"""
    pool = set()
    for cp in chart_parts:
        try:
            root = etree.fromstring(deck.z.read(cp))
        except (etree.XMLSyntaxError, KeyError):
            continue
        # 图表级信号：标题文本 / pie 的 showPercent
        title_txt = "".join(t.text or "" for t in root.iter(f"{{{A}}}t"))
        chart_hint = bool(_PCT_SEMANTIC_RE.search(title_txt))
        pie_pct = any(e.get("val") in ("1", "true")
                      for e in root.iter(f"{{{C}}}showPercent"))
        for ser in root.iter(f"{{{C}}}ser"):
            tx = ser.find(f"{{{C}}}tx")
            ser_name = "".join(v.text or "" for v in tx.iter(f"{{{C}}}v")) if tx is not None else ""
            dl = ser.find(f"{{{C}}}dLbls")
            dl_fmt = ""
            if dl is not None:
                nf = dl.find(f"{{{C}}}numFmt")
                if nf is not None:
                    dl_fmt = nf.get("formatCode") or ""
            hint = chart_hint or pie_pct or bool(_PCT_SEMANTIC_RE.search(ser_name))
            for num_parent in ser.iter(f"{{{C}}}val", f"{{{C}}}yVal", f"{{{C}}}bubbleSize"):
                for cache in list(num_parent.iter(f"{{{C}}}numCache")) + \
                        list(num_parent.iter(f"{{{C}}}numLit")):
                    fc_el = cache.find(f"{{{C}}}formatCode")
                    fc = fc_el.text if fc_el is not None else ""
                    fmt_pct = "%" in (fc or "") or "%" in dl_fmt
                    if not (hint or fmt_pct):
                        continue    # 无百分比语义信号 → 不入池
                    values = []
                    for pt in cache.findall(f"{{{C}}}pt"):
                        v = pt.find(f"{{{C}}}v")
                        x = _norm_num(v.text if v is not None else "")
                        if x is not None:
                            values.append(x)
                    if not values:
                        continue
                    scale = _percent_display_scale(fc or dl_fmt, values)
                    if scale == 1.0 and page_has_pct and max(abs(v) for v in values) <= 1.0:
                        scale = 100.0   # 0-1 值域 + 页面有 % 字面量 → 归一
                    for v in values:
                        pool.add(round(v * scale, 4))
    return pool


def _notes_text(deck: G.Pptx, notes_parts: list) -> str:
    """备注页的全部可见文本（跳过 sldImg 占位符与页码字段）。"""
    chunks = []
    for np in notes_parts:
        try:
            root = etree.fromstring(deck.z.read(np))
        except (etree.XMLSyntaxError, KeyError):
            continue
        for sp in root.iter(f"{{{P}}}sp"):
            ph = sp.find(f".//{{{P}}}ph")
            if ph is not None and ph.get("type") in ("sldImg", "sldNum", "dt", "ftr"):
                continue
            for t in sp.iter(f"{{{A}}}t"):
                # 页码等字段值（a:fld 内的 a:t）不算正文
                parent = t.getparent()
                if parent is not None and etree.QName(parent).localname == "fld":
                    continue
                chunks.append(t.text or "")
    return "\n".join(chunks)


def check_numeric_consistency(deck: G.Pptx, geoms) -> tuple:
    """G11：备注/正文百分比 vs 同页图表缓存。返回 (issues, coverage_note)。"""
    issues = []
    covered = []
    checked_literals = 0
    excused = 0
    for part, geom in zip(deck.slide_parts, geoms):
        chart_parts = _slide_related_parts(deck, part, "chart")
        if not chart_parts:
            continue
        try:
            root = etree.fromstring(deck.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        body_txt = "\n".join(t.text or "" for t in root.iter(f"{{{A}}}t"))
        notes_parts = _slide_related_parts(deck, part, "notesSlide")
        notes_txt = _notes_text(deck, notes_parts)
        page_has_pct = bool(_INT_PCT_RE.search(body_txt + "\n" + notes_txt))
        pool = _chart_percent_pool(deck, chart_parts, page_has_pct)
        if not pool:
            continue    # 同页没有百分比语义的图表值 → 无法建立对应，不报
        covered.append(geom.index)
        # 本页所有「分子/分母」算式复算出来的值：它们是页面上真实存在的另一族指标
        # （典型是「样本持有占比」而图表画的是「销量份额」）。同一族里的其它成员
        # 经常离分母很远（「鹿客 16.7%→11.4%、云米 11.7%」），单看邻近判不出来，
        # 但值本身在这份集合里 → 属于同一族，豁免。
        #
        # 关键：必须用 Decimal + ROUND_HALF_UP，不能用 Python 的 round()。
        # 后者是银行家舍入，round(14.25, 1) == 14.2 —— 恰好把 171/1200 这个
        # 真缺陷（正确值 14.3）算成 14.2 并"证明"它合法，等于亲手放走要抓的 bug。
        _excused_members = set()
        for txt_ in (body_txt, notes_txt):
            for fm in _FRACTION_RE.finditer(txt_):
                for value in _recompute_all(fm.group(1), fm.group(2)):
                    _excused_members.add(value)

        seen = set()    # (来源, 字面量, 池值) 去重
        for source, txt in (("正文", body_txt), ("备注", notes_txt)):
            if not txt.strip():
                continue
            for m in _PCT_LITERAL_RE.finditer(txt):
                lit = float(m.group(1))
                checked_literals += 1
                if any(abs(lit - v) < 1e-9 for v in pool):
                    continue    # 完全相等
                dec = len(m.group(1).split(".")[1])
                if any(abs(round(v, dec) - lit) < 1e-9 for v in pool):
                    continue    # 恰是某池值的正确舍入（如 67.3160…→67.3）
                near = sorted((v for v in pool if 0.01 <= abs(lit - v) <= 0.5),
                              key=lambda v: abs(lit - v))
                if not near:
                    continue    # 差 >0.5 视为不同指标；<0.01 视为浮点噪声
                # 字面量自带分子/分母且复算自洽 → 是另一个指标，不是舍入错误
                if _self_evident_literal(txt, m.start(), lit, dec):
                    excused += 1
                    continue
                # 带正负号的百分比是变动率/环比，与存量占比不同指标
                if _DELTA_PREFIX_RE.search(txt[max(0, m.start() - 3):m.start()]):
                    excused += 1
                    continue
                # 同页已有「分子/分母复算自洽」的成员值 → 这是同一组指标的另一个
                # 成员（如「鹿客 16.7%→11.4%、云米 11.7%」里的 11.7% 离分母很远），
                # 整组豁免。只在真的存在自洽成员时才放宽，避免整体丧失判据。
                if lit in _excused_members:
                    excused += 1
                    continue
                v = near[0]     # 每个字面量只报最近的一个候选，避免同池近值刷屏
                diff = abs(lit - v)
                key = (source, m.group(1))
                if key in seen:
                    continue
                seen.add(key)
                ctx = txt[max(0, m.start() - 16):m.start()].replace("\n", " ")
                issues.append(Issue(
                    code="G11", level="error", title="数值一致性（疑似舍入错误）",
                    slide=geom.index,
                    shape=f"{source}「…{ctx}{m.group(0)}」",
                    other=f"图表缓存 {v:g}%",
                    detail=(f"P{geom.index} {source} {lit:g}% vs 图表 {v:g}%"
                            f"（差 {diff:.2f} 个百分点，上下文「{ctx}{m.group(0)}」）。"
                            "接近但不相等，疑似舍入/笔误而非不同指标——"
                            "图表数据修过之后，备注与正文里的旧数值没有同步。"),
                    fix=(f"把{source}里的 {lit:g}% 改成与图表一致的 {v:g}%；"
                         "若确属不同指标，请在文案里写明口径以免混淆。"),
                    metrics={"literal_pct": lit, "chart_pct": v,
                             "diff_pct": round(diff, 4), "source": source,
                             "candidates_pct": near, "chart_parts": chart_parts},
                ))
    note = (f"G11 覆盖 {len(covered)}/{len(deck.slide_parts)} 页"
            f"（有百分比语义图表缓存的页：{covered or '无'}），"
            f"共核对 {checked_literals} 个百分比字面量"
            f"（其中 {excused} 个自带分子/分母且复算自洽，判为不同指标已豁免）；"
            "其余页无同页图表对应关系，按宁漏勿误报原则跳过。")
    return issues, note


# ===========================================================================
# G12 真值复算（页面数值 vs 独立真值声明）
#
# 为什么 G11 不够（A4 r2 复发，P-7）：G11 只查「备注/正文 ↔ 同页图表」三者是否
# 自洽。若错值在**冻结那一步**就产生（float 先除再 round：171/1200*100 得
# 14.249999999999998 → round 成 14.2），错值就进了唯一真值源；随后图表、备注、
# 正文三处都由这个错值派生 → 三方完全自洽 → G11 报不出来 → 全 63 项自审也过。
#
# 要抓这一类，必须有**产物之外**的第二条计算路径。判据：
#   真值声明（真值表 JSON）里每条指标带 numerator / denominator / rounding /
#   单位；本脚本用 Decimal 链独立算出 display，再去产物里找这个值。
#   完全找不到 → error（漏报，产物根本没写出该指标）
#   找到的是「错误舍入版」（如 14.2 而非 14.3）→ error（真值错，A4 复发形态）
#   只找到不同指标的量级 → 不报（宁漏勿误报）
#
# 真值表格式（最小）：
#   {"metrics": {"<key>": {"value": 14.3, "unit": "%",
#                          "numerator": 171, "denominator": 1200}}}
# value 可省略——省略时由 numerator/denominator + unit 现算，这时它才是
# 真正独立的复算（value 存在则仅作交叉校验，不一致会单独报 error）。
# ===========================================================================
_TRUTH_ROUNDING = ("ROUND_HALF_UP", "HALF_UP", "half_up", None, "half-up")


def _truth_expected(metric: dict) -> tuple:
    """按 unit 独立算出 (期望展示值, 小数位)。返回 (None, None) 表示算不出。

    只支持「分子/分母 + 百分比或比率」这一族——它是评测里真出过事故的形态；
    聚合类（sum/mean）分子分母语义不同，宁可跳过也不猜。
    """
    from decimal import Decimal, ROUND_HALF_UP, InvalidOperation

    unit = (metric.get("unit") or "").strip()
    num = metric.get("numerator")
    den = metric.get("denominator")
    rounding = metric.get("rounding", "ROUND_HALF_UP")
    if rounding not in _TRUTH_ROUNDING:
        return None, None
    if not isinstance(num, (int, float)) or not isinstance(den, (int, float)) or not den:
        return None, None
    try:
        n, d = Decimal(str(num)), Decimal(str(den))
        if unit in ("%", "％", "percent"):
            raw = n * Decimal(100) / d
            places = 1
        elif unit in ("x", "倍", "ratio"):
            raw = n / d
            places = 1
        else:
            return None, None
        q = Decimal(1).scaleb(-places)
        return float(raw.quantize(q, rounding=ROUND_HALF_UP)), places
    except (InvalidOperation, ZeroDivisionError):
        return None, None


def _wrong_rounding_variants(expected: float, places: int) -> list:
    """同一真值的「错误舍入版」——float 路径最常掉的那一档。

    171/1200*100 的 float 值是 14.249999999999998，正确 HALF_UP 得 14.3，
    float round 得 14.2。两个方向的偏差都要能认出来。
    """
    step = 10 ** (-places)
    out = []
    for delta in (-step, step):
        v = round(expected + delta, places)
        if abs(v - expected) > 1e-9:
            out.append(round(v, places))
    return out


_DECIMAL_LITERAL_RE = re.compile(r"(?<![\d.])(\d+\.\d{1,3})\s*(%|％)?")


def check_truth_recompute(deck: G.Pptx, truth: dict) -> tuple:
    """G12：产物里的展示值 vs 独立复算真值。返回 (issues, coverage_note)。"""
    issues = []
    metrics = (truth or {}).get("metrics") or {}
    if not isinstance(metrics, dict) or not metrics:
        return issues, "G12 未提供真值声明，跳过（无法发现「错值先入真值源」类问题）。"

    # 产物全文（正文 + 备注），按页切片后拼一起，用于「在不在」与「错版在不在」
    page_texts = []
    for part in deck.slide_parts:
        try:
            root = etree.fromstring(deck.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        body = "\n".join(t.text or "" for t in root.iter(f"{{{A}}}t"))
        notes = _notes_text(deck, _slide_related_parts(deck, part, "notesSlide"))
        page_texts.append(body + "\n" + notes)
    if not page_texts:
        return issues, "G12 读不到页面文本。"

    checked = 0
    skipped = []
    absent = []
    for key, metric in metrics.items():
        expected, places = _truth_expected(metric)
        declared = metric.get("value")
        # 声明值与独立复算不一致 → 真值表自身有问题，先报这个（否则后续判据全不可信）
        if expected is not None and isinstance(declared, (int, float)):
            if abs(float(declared) - expected) > 1e-9:
                issues.append(Issue(
                    code="G12", level="error", title="真值表自相矛盾",
                    shape=f"metrics[{key}]",
                    detail=(f"真值表声明 value={declared}，但按 numerator/denominator "
                            f"独立复算是 {expected}。二者必须一致——"
                            "不一致说明真值表本身就是错值的来源。"),
                    fix=("删掉真值表里手写的 value，让工具按 numerator/denominator "
                         "现算；或核对分子分母是否抄错。"),
                    metrics={"key": key, "declared": declared, "recomputed": expected},
                ))
                continue
        if expected is None:
            skipped.append(key)
            continue

        checked += 1
        unit = (metric.get("unit") or "").strip()
        is_pct = unit in ("%", "％", "percent")
        fmt = f"{expected:.{places}f}" + ("%" if is_pct else "")
        # 无单位指标（分 / 件 / 元）只按数值匹配，不强求不带后缀
        ok_exact = any(fmt in t for t in page_texts) if is_pct else any(
            re.search(rf"(?<![\d.]){re.escape(f'{expected:.{places}f}')}(?![\d])", t)
            for t in page_texts)

        if ok_exact:
            continue

        # 没找到正确值 → 看是不是「错误舍入版」在页面上
        bad_hits = []
        for wrong in (_wrong_rounding_variants(expected, places) if is_pct else []):
            wfmt = f"{wrong:.{places}f}%"
            for idx, t in enumerate(page_texts):
                if wfmt in t:
                    pos = t.find(wfmt)
                    bad_hits.append((idx + 1, wfmt,
                                     t[max(0, pos - 20):pos + len(wfmt)].replace("\n", " ")))
        if bad_hits:
            slide_no, wfmt, ctx = bad_hits[0]
            issues.append(Issue(
                code="G12", level="error", title="真值错（错值先入真值源）",
                slide=slide_no, shape=f"metrics[{key}]「{ctx}」",
                other=f"独立复算 {fmt}",
                detail=(f"{key} 的产物值为 {wfmt}，按 numerator/denominator "
                        f"（{metric.get('numerator')}/{metric.get('denominator')}）"
                        f"Decimal HALF_UP 复算应为 {fmt}。"
                        "典型成因：先做 float 除法再 round（171/1200*100 → "
                        "14.249999999999998 → 14.2）。错值进了真值源后，"
                        "图表/备注/正文三方自洽，G11 查不出——只有独立复算能抓。"),
                fix=(f"把 {key} 的冻结值与所有派生展示改成 {fmt}；"
                     "复算一律用 Decimal(str(分子))*100/Decimal(str(分母)) 后 "
                     "quantize(ROUND_HALF_UP)，禁止 float 先除再 round。"),
                metrics={"key": key, "found": wfmt, "expected": fmt,
                         "numerator": metric.get("numerator"),
                         "denominator": metric.get("denominator"),
                         "unit": unit},
            ))
            continue

        # 既无正确值也无近似错版 → 该指标没写进产物。
        # 不报 issue：真值表通常是「可用的全量指标」，产物只展示其中一部分是常态
        # （A4 r2 的 mom_units_growth / revenue_share_top2_brands 就没用），
        # 报成 warning 只会把真正的 error 淹掉。只在 summary note 里计数。
        absent.append((key, fmt))

    note = (f"G12 复算 {checked}/{len(metrics)} 条指标"
            f"（跳过无法独立复算的：{skipped or '无'}）；"
            f"未在产物中出现、按「未使用」处理："
            f"{[k for k, _ in absent] or '无'}。")
    return issues, note


# ===========================================================================
# S1 / S2 结构校验（复用 office-base）
# ===========================================================================
def _run_python_script(script: Path, args: list, extra_paths: list) -> tuple:
    """用当前解释器跑 office-base 的脚本，返回 (returncode, stdout, stderr)。

    走 subprocess 而不是 import：validate.py 是 CLI（argparse + sys.exit），
    import 会污染本进程的 sys.argv 与退出码。
    """
    env = dict(os.environ)
    pythonpath = [str(p) for p in extra_paths]
    if env.get("PYTHONPATH"):
        pythonpath.append(env["PYTHONPATH"])
    env["PYTHONPATH"] = os.pathsep.join(pythonpath)
    cmd = [sys.executable, str(script)] + args
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300, env=env)
    except (OSError, subprocess.TimeoutExpired) as e:
        return 2, "", f"无法执行 {script.name}: {e}"
    return proc.returncode, proc.stdout, proc.stderr


def check_structure(deck_path: Path) -> list:
    """S1 schema/rels + S2 内容量。两者都是 office-base 的既有资产，直接复用。"""
    issues = []
    validate_py = _OFFICE_BASE / "validate.py"
    content_py = _OFFICE_BASE / "content_assert.py"
    extra = [_OFFICE_BASE / "vendor", _OFFICE_BASE]

    if validate_py.is_file():
        code, out, err = _run_python_script(validate_py, [str(deck_path)], extra)
        if code != 0:
            tail = (out or err or "").strip().splitlines()
            # 摘出 FAILED 行与其后的说明（validate.py 输出形如 "FAILED - ..." + 缩进明细）
            failed = [ln for ln in tail if "FAILED" in ln or ln.strip().startswith("  ")]
            snippet = "\n".join(failed[-12:]) if failed else "\n".join(tail[-8:])
            issues.append(Issue(
                code="S1", level="error", title="结构与 XSD 校验未通过",
                detail=f"office-base/validate.py 退出码 {code}：\n{snippet}",
                fix="按上面的报错逐个修生成代码（不要手改打包后的 XML）；"
                    "模板派生的 deck 要加 --original 基线。",
                metrics={"exit_code": code},
            ))
    else:
        issues.append(Issue(
            code="S1", level="warning", title="找不到结构校验器",
            detail=f"未找到 {validate_py}，跳过 schema/rels 检查。",
            fix="确认 office-base 目录随技能一起分发。",
        ))

    if content_py.is_file():
        code, out, err = _run_python_script(content_py, [str(deck_path)], extra)
        payload = None
        for line in (out or "").splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    payload = json.loads(line)
                except json.JSONDecodeError:
                    pass
        if code != 0 or (payload and not payload.get("passed", True)):
            reason = (payload or {}).get("reason") or (err or out or "").strip()[:400]
            issues.append(Issue(
                code="S2", level="error", title="内容量断言未通过",
                detail=f"content_assert.py: {reason}",
                fix="deck 内容为空或过少（schema 合法 ≠ 有内容）。确认每页都写了内容再交付。",
                metrics={"exit_code": code},
            ))
    else:
        issues.append(Issue(
            code="S2", level="warning", title="找不到内容量断言器",
            detail=f"未找到 {content_py}，跳过空包检查。",
            fix="确认 office-base 目录随技能一起分发。",
        ))
    return issues


# ===========================================================================
# 汇总
# ===========================================================================
def run_all(deck_path: Path, args) -> dict:
    issues = []
    deck_info = {}

    # --- 版式签名：只影响 G6 下限 / G7 上限 / G8 字体集合 / G9 开关 ---
    gate = dict(BUILTIN_GATE)
    if getattr(args, "signature", None):
        gate = load_signature(args.signature)
        deck_info["signature"] = {
            "id": gate.get("_signatureId"),
            "path": gate.get("_signaturePath"),
        }

    if not args.skip_structure:
        issues.extend(check_structure(deck_path))

    with G.Pptx(str(deck_path)) as deck:
        slide_box = deck.slide_size
        deck_info["canvas"] = slide_box.as_dict()
        deck_info["slide_count"] = len(deck.slide_parts)
        deck_info["chart_parts"] = deck.chart_parts()

        min_margin = G.pt2emu(args.min_margin_pt) if args.min_margin_pt else int(0.3 * EMU_PER_INCH)
        overlap_min = int(args.overlap_min_area_in2 * EMU_PER_INCH * EMU_PER_INCH)
        shrink = G.pt2emu(0.75)
        # 命令行显式给了就优先于签名；都没给用签名（默认 BUILTIN_GATE）
        min_font_pt = args.min_font_pt if args.min_font_pt is not None else gate["minFontPt"]
        max_font_pt = args.max_font_pt if args.max_font_pt is not None else gate["maxBodyFontPt"]

        slides_summary = []
        geoms = deck.slide_geometries()
        for geom in geoms:
            slide_issues = []
            slide_issues.extend(check_bounds(geom, slide_box, min_margin))
            slide_issues.extend(check_shape_overlap(geom, args.overlap_ratio, overlap_min))
            slide_issues.extend(check_text_fit(geom))
            slide_issues.extend(check_text_text_overlap(geom, shrink))
            slide_issues.extend(check_font_size(geom, min_font_pt))
            slide_issues.extend(check_body_font_ceiling(geom, max_font_pt))
            issues.extend(slide_issues)
            slides_summary.append({
                "slide": geom.index,
                "part": geom.part,
                "shapes": len(geom.shapes),
                "text_shapes": len(geom.texts()),
                "issues": len(slide_issues),
            })

        # G8 字体名合规（跨页一次性统计，逐页报）
        if gate.get("checkFonts", True):
            issues.extend(check_font_compliance(deck, geoms, gate))

        # G9 跨页同类元素一致性
        if gate.get("checkConsistency", True):
            issues.extend(check_cross_slide_consistency(
                geoms, int(0.02 * EMU_PER_INCH), 0.5))
            if not args.skip_chart:
                issues.extend(check_chart_label_consistency(deck))

        if not args.skip_chart:
            issues.extend(check_chart_cache(deck, args.chart_tolerance))

        # G10 退化框（宽/高为 0 的幽灵形状）
        issues.extend(check_degenerate_boxes(deck, geoms))

        # G11 数值一致性（备注/正文百分比 vs 同页图表缓存）
        g11_issues, g11_note = check_numeric_consistency(deck, geoms)
        issues.extend(g11_issues)

        # G12 真值复算（页面数值 vs 独立真值声明）—— 只有给了真值表才跑
        g12_note = None
        truth = getattr(args, "truth", None)
        if truth:
            g12_issues, g12_note = check_truth_recompute(deck, truth)
            issues.extend(g12_issues)

        deck_info["slides"] = slides_summary
        # 色板统计（信息性启发式：颜色声明次数，非面积/非门禁，不影响 PASS/error/warning）
        deck_info["palette"] = _palette_stats(deck)

    errors = [i for i in issues if i.level == "error"]
    warnings = [i for i in issues if i.level == "warning"]
    notes = [g11_note]
    if g12_note:
        notes.append(g12_note)
    return {
        "passed": not errors,
        "deck": deck_info,
        "gate": {k: v for k, v in gate.items() if not k.startswith("_")},
        "summary": {
            "errors": len(errors),
            "warnings": len(warnings),
            "by_code": _count_by_code(issues),
            "notes": notes,
        },
        "issues": [asdict(i) for i in issues],
    }


def _count_by_code(issues) -> dict:
    out = {}
    for i in issues:
        out[i.code] = out.get(i.code, 0) + 1
    return dict(sorted(out.items()))


def read_theme_colors(deck: G.Pptx) -> dict:
    """读主题 clrScheme 的槽位→hex 映射（dk1/lt1/dk2/lt2/accent1-6/hlink/folHlink）。

    规范要求颜色一律用主题色槽（pptxgenjs 的 SchemeColor），若统计只认字面量
    srgbClr，纯主题色 deck 会被误报成「不同色 1 种 / 单色 100%」。这里一次读
    theme1.xml 供解析 schemeClr 用。
    """
    out = {}
    if "ppt/theme/theme1.xml" not in deck.names:
        return out
    try:
        root = etree.fromstring(deck.z.read("ppt/theme/theme1.xml"))
    except etree.XMLSyntaxError:
        return out
    for scheme in root.iter(f"{{{A}}}clrScheme"):
        for child in scheme:
            tag = child.tag.rsplit("}", 1)[-1] if "}" in child.tag else child.tag
            hexv = None
            srgb = child.find(f"{{{A}}}srgbClr")
            if srgb is not None and srgb.get("val"):
                hexv = srgb.get("val")
            else:
                sysc = child.find(f"{{{A}}}sysClr")
                if sysc is not None and sysc.get("lastClr"):
                    hexv = sysc.get("lastClr")
            if hexv and re.fullmatch(r"[0-9A-Fa-f]{6}", hexv):
                out[tag] = hexv.upper()
        break
    return out


# schemeClr 的别名 → clrScheme 槽位名（OOXML 两套写法并存）
_SCHEME_ALIAS = {"tx1": "dk1", "tx2": "dk2", "bg1": "lt1", "bg2": "lt2"}


def _palette_stats(deck: G.Pptx, theme_colors: dict | None = None) -> dict:
    """统计 deck 里各颜色声明出现次数 —— **信息性启发式，不是门禁**。

    它能做什么：同时认两种写法，给出真实的不同色数与占比，避免纯主题色
    deck 被误报成「不同色 1 种 / 单色 100%」。
      * 字面量 a:solidFill/a:srgbClr —— 直接取 val；
      * 主题色 a:solidFill/a:schemeClr val="accent1|bg2|tx2…" —— 经
        read_theme_colors 的 theme1.xml clrScheme 映射成实际 hex 再计数
        （含 alpha 等修饰符时仍按基础色统计；tint/shade 不还原）。

    它不能做什么（不要当硬门禁用，否则会误判/误返工）：
      * 统计的是「颜色声明出现次数」，不是视觉面积；
      * 不区分强调色与中性色（黑/白/灰/浅灰四种也能给出 distinct≥3、
        max_share<50%，却没有任何强调色）；
      * 别名映射用固定表 tx1→dk1 等、只读 theme1.xml，不按 slide→layout→
        master 的 clrMap 解析，也不还原 tint/shade；多母版/导入模板可能失真。
    因此它只用于人工/模型自查配色多样性，**不影响 PASS、error 或 warning**；
    「每页 ≥3 对比强调色」应回看生成器色板（`PALETTES`）与实际观感，不是
    靠 distinct 直接判。
    只看填充与文字色，不数主题 12 个槽位本身。
    """
    resolved_theme = theme_colors if theme_colors is not None else read_theme_colors(deck)
    counts = {}
    total = 0
    for part in deck.slide_parts:
        try:
            root = etree.fromstring(deck.z.read(part))
        except (etree.XMLSyntaxError, KeyError):
            continue
        for fill in root.iter(f"{{{A}}}solidFill"):
            val = None
            clr = fill.find(f"{{{A}}}srgbClr")
            if clr is not None:
                val = (clr.get("val") or "").upper()
            else:
                sch = fill.find(f"{{{A}}}schemeClr")
                if sch is not None:
                    key = sch.get("val") or ""
                    key = _SCHEME_ALIAS.get(key, key)
                    mapped = resolved_theme.get(key)
                    if mapped:
                        val = mapped
            if not val or not re.fullmatch(r"[0-9A-F]{6}", val):
                continue
            counts[val] = counts.get(val, 0) + 1
            total += 1
    if not total:
        return {"kind": "info", "total_color_uses": 0, "top": [],
                "max_share": 0.0, "distinct": 0}
    top = sorted(counts.items(), key=lambda kv: -kv[1])[:8]
    return {
        "kind": "info",
        "note": "颜色声明次数启发式（非门禁）；不识别强调色/面积/clrMap，勿据此判 error",
        "total_color_uses": total,
        "top": [{"color": c, "uses": n, "share": round(n / total, 3)} for c, n in top],
        "max_share": round(max(counts.values()) / total, 3),
        "distinct": len(counts),
    }


def print_report(result: dict) -> None:
    print("=" * 78)
    print("PPTX QA")
    print("=" * 78)
    canvas = result["deck"].get("canvas", {})
    print(f"画布: {canvas.get('width_inch')}\" × {canvas.get('height_inch')}\"  "
          f"({canvas.get('width_emu')} × {canvas.get('height_emu')} EMU)")
    print(f"页数: {result['deck'].get('slide_count')}   "
          f"图表: {len(result['deck'].get('chart_parts', []))}")
    palette = result["deck"].get("palette") or {}
    if palette.get("total_color_uses"):
        print(f"配色(参考): 不同色声明 {palette['distinct']} 种，最大单色占比 {palette['max_share']:.0%}")
        top = "  ".join(f"{t['color']}×{t['uses']}" for t in palette["top"][:6])
        print(f"      高频色: {top}")
        print("      提示: 统计的是颜色声明次数(非视觉面积/非门禁)，不据此判 error 或推翻模板")
    print()

    if result["deck"].get("slides"):
        print("逐页概况:")
        for s in result["deck"]["slides"]:
            flag = "OK " if s["issues"] == 0 else f"{s['issues']} 项"
            print(f"  P{s['slide']}: shapes={s['shapes']:<3} texts={s['text_shapes']:<3} {flag}")
        print()

    issues = result["issues"]
    if not issues:
        print("未发现问题。")
    else:
        errors = [i for i in issues if i["level"] == "error"]
        warnings = [i for i in issues if i["level"] == "warning"]
        for group, name in ((errors, "ERROR"), (warnings, "WARNING")):
            if not group:
                continue
            print(f"--- {name} ({len(group)}) ---")
            for it in group:
                where = f"P{it['slide']}" if it["slide"] else "-"
                who = f" {it['shape']}" if it["shape"] else ""
                more = f" ↔ {it['other']}" if it["other"] else ""
                print(f"[{it['code']}] {where}{who}{more}")
                print(f"    {it['detail']}")
                if it["fix"]:
                    print(f"    → {it['fix']}")
            print()

    s = result["summary"]
    verdict = "PASS" if result["passed"] else "FAIL"
    by_code = "  ".join(f"{k}:{v}" for k, v in s["by_code"].items()) or "无问题"
    print(f"结果: {verdict}   error={s['errors']}  warning={s['warnings']}   [{by_code}]")


# ===========================================================================
# CLI
# ===========================================================================
def main(argv=None):
    ap = argparse.ArgumentParser(
        description="PPTX 交付前一体化 QA（结构 + 几何 + 图表缓存）",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=(
            "示例：\n"
            "  python qa_deck.py deck.pptx\n"
            "  python qa_deck.py deck.pptx --json qa.json\n"
            "  python qa_deck.py deck.pptx --skip-structure   # 只跑几何\n"
            "  python qa_deck.py deck.pptx --signature signatures/general-deck.json\n"
            "  python qa_deck.py deck.pptx --max-font-pt 30   # 用户指定正文可到 30pt\n"
            "退出码：0 通过 / 1 有 error / 2 用法或文件错误"
        ),
    )
    ap.add_argument("deck", help="要检查的 .pptx 路径")
    ap.add_argument("--json", metavar="FILE", help="把结构化结果另存为 JSON")
    ap.add_argument("--skip-structure", action="store_true",
                    help="跳过 S1/S2（schema 与内容量），只跑几何与图表")
    ap.add_argument("--skip-chart", action="store_true", help="跳过 C1 图表缓存核对")
    ap.add_argument("--overlap-ratio", type=float, default=0.02,
                    help="shape 重叠面积占较小 shape 的比例阈值（默认 0.02）")
    ap.add_argument("--overlap-min-area-in2", type=float, default=0.01,
                    help="重叠面积绝对值下限（平方英寸，默认 0.01）")
    ap.add_argument("--min-font-pt", type=float, default=None,
                    help="字号下限（pt）。省略时用签名的 minFontPt（默认 10）")
    ap.add_argument("--max-font-pt", type=float, default=None,
                    help="正文最大字号（pt）。省略时用签名的 maxBodyFontPt（默认 24）；"
                         "标题与 big stat callout 不受此限")
    ap.add_argument("--signature", metavar="PATH", default=None,
                    help="版式签名 JSON（如 signatures/general-deck.json）。"
                         "读其中的 qaGate 覆盖字号上下限与字体集合；"
                         "用户指定版式时传入，断言基准随之切换")
    ap.add_argument("--min-margin-pt", type=float, default=0.0,
                    help="距页边下限（pt）；0 表示用默认 0.3 英寸")
    ap.add_argument("--chart-tolerance", type=float, default=1e-6,
                    help="图表缓存与源数据的数值容差（默认 1e-6）")
    ap.add_argument("--truth", metavar="FILE", default=None,
                    help="独立真值表 JSON（G12）。给了才做「页面数值 vs 独立复算」"
                         "比对——这是唯一能发现「错值先入真值源」的门禁（G11 只查自洽）。"
                         "格式：{\"metrics\":{\"<key>\":{\"unit\":\"%%\",\"numerator\":171,"
                         "\"denominator\":1200}}}；value 可省略，省略时由分子分母现算。")
    args = ap.parse_args(argv)

    deck_path = Path(args.deck)
    if not deck_path.is_file():
        print(f"Error: {deck_path} 不存在", file=sys.stderr)
        return 2
    if deck_path.suffix.lower() not in (".pptx", ".potx"):
        print(f"Error: 需要 .pptx / .potx，收到 {deck_path.suffix}", file=sys.stderr)
        return 2
    try:
        zipfile.ZipFile(deck_path).close()
    except zipfile.BadZipFile as e:
        print(f"Error: {deck_path} 不是有效 zip（{e}）", file=sys.stderr)
        return 2
    if args.truth:
        tp = Path(args.truth)
        if not tp.is_file():
            print(f"Error: 真值表 {tp} 不存在", file=sys.stderr)
            return 2
        try:
            args.truth = json.loads(tp.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            print(f"Error: 真值表 {tp} 不是合法 JSON（{e}）", file=sys.stderr)
            return 2
        print(f"真值表：{tp}", file=sys.stderr)

    try:
        result = run_all(deck_path, args)
    except ValueError as e:
        # geometry 读不到 sldSz 等 —— 结构损坏，明确报出来
        print(f"Error: 无法读取几何：{e}", file=sys.stderr)
        return 1

    print_report(result)

    if args.json:
        out = Path(args.json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n结构化结果已写入 {out}")

    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())