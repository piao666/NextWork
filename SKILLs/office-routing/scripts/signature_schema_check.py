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

    return errors, info


def main() -> int:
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