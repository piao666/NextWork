#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""signature_schema_check.py —— 四份签名的字段名一致性自查（resolve 之后的最终形态）。

检查项（缺任一即 FAIL，退出码 1）：
  - fonts.heading1 / heading2 / heading3 存在且为非空字符串
  - fonts.bodyLatin / fonts.headingLatin 存在
  - figure 节存在，且 maxWidthPx / maxHeightPx / align / captionPosition /
    captionFontSizePt / captionNumbering / wrapInParagraph / requireBase64 /
    preserveAspectRatio 九个字段齐全
  - margins 的 top/bottom/left/right/header/footer 六个 Twips 齐全
  - gongwen 的 fonts.hN 兼容别名与 headingN 逐项相等（其余签名不要求）
  - body.fontSizeHalfPt == body.fontSizePt * 2（半磅与磅值不打架）

用法：
    python SKILLs/office-routing/scripts/signature_schema_check.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from signature_loader import list_signatures, load  # noqa: E402

FIGURE_FIELDS = (
    "maxWidthPx", "maxHeightPx", "align", "captionPosition", "captionFontSizePt",
    "captionNumbering", "wrapInParagraph", "requireBase64", "preserveAspectRatio",
)
MARGIN_FIELDS = ("topTwips", "bottomTwips", "leftTwips", "rightTwips", "headerTwips", "footerTwips")


def check(sig_id: str) -> tuple[list[str], dict]:
    sig = load(sig_id)
    errors: list[str] = []
    info: dict = {}

    fonts = sig.get("fonts") or {}
    for key in ("heading1", "heading2", "heading3", "bodyLatin", "headingLatin"):
        value = fonts.get(key)
        if not isinstance(value, str) or not value.strip():
            errors.append(f"fonts.{key} 缺失或为空（实际 {value!r}）")
    info["heading"] = f"{fonts.get('heading1')}/{fonts.get('heading2')}/{fonts.get('heading3')}"
    info["latin"] = f"{fonts.get('bodyLatin')} + {fonts.get('headingLatin')}"

    figure = sig.get("figure")
    if not isinstance(figure, dict):
        errors.append("figure 节缺失")
    else:
        for key in FIGURE_FIELDS:
            if key not in figure:
                errors.append(f"figure.{key} 缺失")
        info["figure"] = f"{figure.get('maxWidthPx')}×{figure.get('maxHeightPx')}px {figure.get('captionNumbering')}@{figure.get('captionFontSizePt')}pt"

    margins = sig.get("margins") or {}
    for key in MARGIN_FIELDS:
        if not isinstance(margins.get(key), int) or margins[key] <= 0:
            errors.append(f"margins.{key} 缺失或非正整数（实际 {margins.get(key)!r}）")
    info["header/footer"] = f"{margins.get('headerTwips')}/{margins.get('footerTwips')}tw=" \
                            f"{round(margins.get('headerTwips', 0) / 1440 * 25.4, 1)}/" \
                            f"{round(margins.get('footerTwips', 0) / 1440 * 25.4, 1)}mm"

    body = sig.get("body") or {}
    if body.get("fontSizeHalfPt") != body.get("fontSizePt", 0) * 2:
        errors.append(
            f"body.fontSizeHalfPt({body.get('fontSizeHalfPt')}) != fontSizePt×2({body.get('fontSizePt')})"
        )
    info["body"] = f"{body.get('fontSizePt')}pt ×{body.get('lineHeight')} indent {body.get('textIndentPt')}pt"

    s3 = sig.get("s3") or {}
    if s3.get("fontSizeHalfPt") != body.get("fontSizeHalfPt"):
        errors.append(
            f"s3.fontSizeHalfPt({s3.get('fontSizeHalfPt')}) != body.fontSizeHalfPt({body.get('fontSizeHalfPt')})"
        )

    if sig_id == "gongwen":
        for n in ("1", "2", "3"):
            if fonts.get(f"h{n}") != fonts.get(f"heading{n}"):
                errors.append(f"gongwen fonts.h{n}({fonts.get(f'h{n}')}) != heading{n}({fonts.get(f'heading{n}')})")
        info["alias"] = "h1/h2/h3 与 heading1/2/3 一致"

    # --- 段距/缩进字段的唯一来源 -----------------------------------------
    # 背景：四签名里标题类段落有两套字段——heading.hN（普通文档）与 clause.hN
    # （合同条款）。两者都能写 fontSizePt / spaceBeforePt / spaceAfterPt /
    # textIndentPt，若不指明以谁为准，「第一条」会被按 heading.hN（16pt）渲染
    # 而正确值在 clause.hN（12pt）里，产物对了反而被判 FAIL。
    #
    # 唯一来源规则（apply-signature.py 的 _resolve_heading_node 即按此实现）：
    #   1) 有 headingLevelMap.headingN → 以映射目标（clause.hN）为唯一来源；
    #   2) 无映射 → 以 heading.hN 为唯一来源。
    # 违反的形态有两种，都会被这里拦住：
    #   a) 同时写了 heading.hN 与 clause.hN 的段距字段，却**没有** headingLevelMap
    #      → 无法判断用哪套（歧义）。
    #   b) 写了 headingLevelMap，但映射到一个不存在的节点 → 静默回退到 heading.hN。
    _STYLE_KEYS = ("fontSizePt", "spaceBeforePt", "spaceAfterPt", "textIndentPt")
    heading = sig.get("heading") or {}
    clause = sig.get("clause") or {}
    level_map = {k: v for k, v in (sig.get("headingLevelMap") or {}).items()
                 if k != "note"}
    ignored = []
    for level in ("1", "2", "3"):
        h_node = heading.get(f"h{level}") or {}
        c_node = clause.get(f"h{level}") or {}
        h_keys = {k for k in _STYLE_KEYS if k in h_node}
        c_keys = {k for k in _STYLE_KEYS if k in c_node}
        mapped_to = level_map.get(f"heading{level}")

        if mapped_to:
            # 映射指向的节点必须真实存在，否则会静默回退
            sect, _, node = mapped_to.partition(".")
            target = (sig.get(sect) or {}).get(node)
            if not isinstance(target, dict) or not target:
                errors.append(
                    f"headingLevelMap.heading{level} → {mapped_to} 指向的节点不存在或为空"
                    f"（会静默回退到 heading.h{level}，与映射意图不符）")
                continue
            # 有映射时 heading.hN 与 clause.hN 并存是**正常**的：contract extends
            # general-doc，heading.hN 是从父签名继承下来的、渲染时被映射覆盖不读。
            # 这种情况不再判冲突，改为记入 info 提示「已忽略继承值」，避免误报。
            if h_keys & c_keys:
                ignored.append(f"h{level}")
        elif h_keys and c_keys:
            errors.append(
                f"heading.h{level} 与 clause.h{level} 同时定义了段距字段"
                f"（{sorted(h_keys & c_keys)}）却没有 headingLevelMap——无法判断以谁为准")

    # 记录最终解析出的唯一来源，便于人工速读
    sources = []
    for level in ("1", "2", "3"):
        mapped_to = level_map.get(f"heading{level}")
        sources.append(mapped_to or f"heading.h{level}")
    info["spacingSource"] = " / ".join(sources)
    if ignored:
        info["ignoredHeading"] = (f"{'/'.join(ignored)} 的 heading.hN 存于继承但被 "
                                  f"headingLevelMap 覆盖，渲染不读")

    return errors, info


def main() -> int:
    # nextclaw-mod 2026-12-02: GBK 控制台打印中文结果会 UnicodeEncodeError 假失败，统一 UTF-8。
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    failed = 0
    rows = []
    for sig_id in list_signatures():
        errors, info = check(sig_id)
        status = "PASS" if not errors else "FAIL"
        if errors:
            failed += 1
        rows.append((sig_id, status, info, errors))

    width = max(len(r[0]) for r in rows) + 2
    print("=" * 100)
    print("signature 字段一致性自查（resolve 后）")
    print("=" * 100)
    for sig_id, status, info, errors in rows:
        print(f"[{status}] {sig_id.ljust(width)} heading={info.get('heading')}  "
              f"latin={info.get('latin')}")
        print(f"{''.ljust(8)}{''.ljust(width)} figure={info.get('figure')}  "
              f"hdr/ftr={info.get('header/footer')}")
        print(f"{''.ljust(8)}{''.ljust(width)} body={info.get('body')}"
              + (f"  ({info['alias']})" if "alias" in info else ""))
        for err in errors:
            print(f"{''.ljust(8)}{''.ljust(width)} !! {err}")
        print("-" * 100)

    print(f"结果：{len(rows) - failed}/{len(rows)} 通过")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())