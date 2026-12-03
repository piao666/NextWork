#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""xlsx 保存前探查 —— 在动任何保存动作之前，先看清包里有什么会丢。

背景（实测事故）：
    WPS 表格把单元格图片存成 DISPIMG 公式 + 全局 xl/cellimages.xml，
    openpyxl / SheetJS 全量重写保存会把这两个 part 连同 xl/media 一起丢掉
    （实测一份 738 张图的表，保存后一张不剩，且文件仍能正常打开 —— 无声失效）。
    本脚本只读、零解压落盘，给出后续必须遵守的风险提示。

用法：
    python xlsx_probe.py <file.xlsx>

输出：单行 JSON 到 stdout
    {"file": "...", "parts": 12,
     "sheets": [{"name": "Sheet1", "part": "xl/worksheets/sheet1.xml"}],
     "cellimages_part": true, "dispimg_cells": 738,
     "media_count": 738, "drawings_count": 0, "charts_count": 1,
     "warnings": ["检测到 WPS 私有单元格图片……"]}

    warnings 为空数组表示未发现会因全量重写而丢失的 part。
    文件打不开 / 非 zip：{"error": "..."}，退出码 1。

退出码：0 正常（有风险也在 warnings 里报）/ 1 无法读取
"""

import json
import sys
import zipfile
from pathlib import Path

# --- Windows embeddable Python（_pth）不把脚本目录放进 sys.path ---------------
# 与 validate.py 同一处理：显式前置自身目录，才能 `from xlsx_facts import ...`。
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))
# ---------------------------------------------------------------------------

from xlsx_facts import xlsx_facts  # noqa: E402

RISK_WARNING = (
    "检测到 WPS 私有单元格图片（DISPIMG/cellimages.xml），openpyxl/SheetJS "
    "全量重写保存会丢失全部单元格图片；编辑须走保 part 路径（应用内编辑器或 "
    "zip 级只增不改），保存后必须跑 content_assert --baseline"
)


def probe(path: Path) -> dict:
    """读取 xlsx 包结构事实，附加风险 warnings。"""
    with zipfile.ZipFile(path) as zf:
        facts = xlsx_facts(zf)

    warnings = []
    if facts["cellimages_part"] or facts["dispimg_cells"]:
        warnings.append(RISK_WARNING)

    return {
        "file": str(path),
        "parts": facts["parts"],
        "sheets": facts["sheets"],
        "cellimages_part": facts["cellimages_part"],
        "dispimg_cells": facts["dispimg_cells"],
        "media_count": facts["media_count"],
        "drawings_count": facts["drawings_count"],
        "charts_count": facts["charts_count"],
        "warnings": warnings,
    }


def main() -> int:
    # nextclaw-mod 2026-12-02: GBK 控制台打印中文结果会 UnicodeEncodeError 假失败，统一 UTF-8。
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    if len(sys.argv) != 2 or sys.argv[1] in ("-h", "--help"):
        print("usage: python xlsx_probe.py <file.xlsx>", file=sys.stderr)
        return 1

    path = Path(sys.argv[1])
    try:
        result = probe(path)
    except (zipfile.BadZipFile, OSError, KeyError) as e:
        print(json.dumps({"error": f"{type(e).__name__}: {e}", "file": str(path)},
                         ensure_ascii=False))
        return 1
    except Exception as e:  # XML 损坏等：仍给结构化错误，不抛栈
        print(json.dumps({"error": f"{type(e).__name__}: {e}", "file": str(path)},
                         ensure_ascii=False))
        return 1

    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())