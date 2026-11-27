#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""带修订留痕的文本替换 —— 编辑族「把 A 改成 B」的唯一正确出口。

为什么需要它（2026-11-27 实测事故）：
    用户要求「读取文档，把"测试"改为"探测"」。模型写了 replace-text.js 做纯文本
    替换，产物 w:ins=0 / w:del=0 —— 改动没有任何留痕，用户看不出改了哪里，
    也无法接受/拒绝。这不是模型不听话，是本机整条留痕链断了：
      1. SKILL.md 教的 `zip -XrDy` —— 本机没有 zip 命令；
      2. `scripts/office/soffice.py` —— 本机没有 LibreOffice；
      3. merge_runs.py / comment.py 的 `from office.helpers import ...`
         —— 工具迁到 office-base 后 import 未同步，ModuleNotFoundError。
    于是模型只能退化成直接改 <w:t> 文本。本脚本把这条链补成可用的。

做法（OOXML 修订语义）：
    命中的原文本包进 <w:del>，其 <w:t> 改为 <w:delText>；
    紧随其后插入 <w:ins> 包裹的新文本 run。二者都带 w:id / w:author / w:date。
    新 run 继承原 run 的 <w:rPr>，保证字体字号不变。
    Word/WPS 打开即显示为「删除线旧文 + 下划线新文」，可逐条接受或拒绝。

只改 word/document.xml。不动页眉页脚脚注（需要时另行处理）。
不依赖 zip / soffice / pandoc，纯 Python + office-base 的 vendored defusedxml。

用法：
    python track_replace.py in.docx out.docx --old 测试 --new 探测 --author 张三
    python track_replace.py in.docx out.docx --old 测试 --new 探测 --all
    python track_replace.py in.docx out.docx --old 测试 --new ""      # 纯删除

    默认只替换第一处；--all 替换全部。--dry-run 只报告命中数不写文件。

输出：单行 JSON
    {"ok":true,"replaced":N,"author":"...","out":"..."}
退出码：0 成功 / 1 未命中或失败 / 2 用法错误

交付前必须再跑（校验每处改动都已留痕）：
    python "$SKILLS_ROOT/office-base/validate.py" out.docx --original in.docx --author 张三
"""

import argparse
import json
import os
import re
import sys
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path


def _bootstrap_office_base() -> Path:
    """定位 office-base 并前置其目录与 vendor/（与 merge_runs.py 同口径）。"""
    here = Path(__file__).resolve()
    candidates = []
    env_root = os.environ.get("SKILLS_ROOT")
    if env_root:
        candidates.append(Path(env_root) / "office-base")
    candidates.append(here.parents[2] / "office-base")
    for base in candidates:
        if (base / "helpers" / "__init__.py").is_file():
            vendor = base / "vendor"
            if vendor.is_dir() and str(vendor) not in sys.path:
                sys.path.insert(0, str(vendor))
            if str(base) not in sys.path:
                sys.path.insert(0, str(base))
            return base
    raise SystemExit(
        "找不到 office-base（需含 helpers/）。请设 SKILLS_ROOT 指向技能根目录。"
        f"已尝试：{', '.join(str(c) for c in candidates)}"
    )


_OFFICE_BASE = _bootstrap_office_base()

from defusedxml import minidom  # noqa: E402
from helpers import rezip, safe_extract  # noqa: E402

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_SPACE = "{http://www.w3.org/XML/1998/namespace}space"


def _w(tag: str) -> str:
    return f"{{{W}}}{tag}"


def _text_of(run) -> str:
    """run 内可见文本（w:t 与 w:delText 都算，制表/换行按字面近似）。"""
    out = []
    for node in run.getElementsByTagNameNS(W, "t"):
        out.append("".join(c.data for c in node.childNodes if c.nodeType == c.TEXT_NODE))
    for node in run.getElementsByTagNameNS(W, "delText"):
        out.append("".join(c.data for c in node.childNodes if c.nodeType == c.TEXT_NODE))
    return "".join(out)


def _set_text(node, value: str, tag: str = "t"):
    """把 run 的文本节点重写为单一 w:t / w:delText，保留 xml:space。"""
    for existing in list(node.getElementsByTagNameNS(W, "t")) + list(
        node.getElementsByTagNameNS(W, "delText")
    ):
        existing.parentNode.removeChild(existing)
    doc = node.ownerDocument
    el = doc.createElementNS(W, f"w:{tag}")
    el.setAttributeNS(XML_SPACE, "xml:space", "preserve")
    el.appendChild(doc.createTextNode(value))
    node.appendChild(el)


def _clone_rpr(run, doc):
    """复制原 run 的 rPr（字体字号），没有则返回 None。"""
    for child in run.childNodes:
        if child.nodeType == child.ELEMENT_NODE and child.localName == "rPr":
            return child.cloneNode(deep=True)
    return None


def _in_tracked(node) -> bool:
    """祖先里已有 w:ins / w:del 的 run 不再二次包裹（避免嵌套修订）。"""
    p = node.parentNode
    while p is not None and p.nodeType == p.ELEMENT_NODE:
        if p.localName in ("ins", "del") and p.namespaceURI == W:
            return True
        p = p.parentNode
    return False


def track_replace(doc_xml: Path, old: str, new: str, author: str,
                  replace_all: bool, date: str) -> int:
    dom = minidom.parse(str(doc_xml))
    next_id = 1
    for el in dom.getElementsByTagNameNS(W, "*"):
        v = el.getAttribute("w:id")
        if v.isdigit():
            next_id = max(next_id, int(v) + 1)

    replaced = 0
    # 快照 run 列表：循环中会插入新节点，避免遍历到刚插入的 ins
    runs = [r for r in dom.getElementsByTagNameNS(W, "r") if not _in_tracked(r)]
    for run in runs:
        text = _text_of(run)
        if old not in text:
            continue
        hits = text.count(old) if replace_all else 1
        parent = run.parentNode
        if parent is None:
            continue
        rpr = _clone_rpr(run, dom)

        # 用占位切分，保留命中前后的原文
        parts = text.split(old) if replace_all else text.split(old, 1)
        # 重建：前段原文 run + (del旧 + ins新) * n + 尾段原文 run
        frag = []
        for i, seg in enumerate(parts):
            if i > 0:
                # 删除标记：旧文本
                d = dom.createElementNS(W, "w:del")
                d.setAttribute("w:id", str(next_id)); next_id += 1
                d.setAttribute("w:author", author)
                d.setAttribute("w:date", date)
                dr = dom.createElementNS(W, "w:r")
                if rpr is not None:
                    dr.appendChild(rpr.cloneNode(deep=True))
                _set_text(dr, old, tag="delText")
                d.appendChild(dr)
                frag.append(d)
                # 插入标记：新文本（new 为空则是纯删除，不建 ins）
                if new:
                    ins = dom.createElementNS(W, "w:ins")
                    ins.setAttribute("w:id", str(next_id)); next_id += 1
                    ins.setAttribute("w:author", author)
                    ins.setAttribute("w:date", date)
                    ir = dom.createElementNS(W, "w:r")
                    if rpr is not None:
                        ir.appendChild(rpr.cloneNode(deep=True))
                    _set_text(ir, new, tag="t")
                    ins.appendChild(ir)
                    frag.append(ins)
            if seg:
                keep = dom.createElementNS(W, "w:r")
                if rpr is not None:
                    keep.appendChild(rpr.cloneNode(deep=True))
                _set_text(keep, seg, tag="t")
                frag.append(keep)
            elif i == len(parts) - 1 and not seg:
                pass  # 命中在末尾，无需空 run

        anchor = run.nextSibling
        parent.removeChild(run)
        for node in frag:
            parent.insertBefore(node, anchor)
        replaced += hits
        if not replace_all:
            break

    if replaced:
        # 不做 pretty-print：Word 对空白敏感，toxml 保持单行紧凑
        doc_xml.write_text(dom.toxml(encoding="UTF-8").decode("utf-8"), encoding="utf-8")
    return replaced


def main() -> int:
    ap = argparse.ArgumentParser(
        description="Replace text in a DOCX with tracked changes (w:ins / w:del)."
    )
    ap.add_argument("input")
    ap.add_argument("output")
    ap.add_argument("--old", required=True, help="Text to replace (must be non-empty)")
    ap.add_argument("--new", required=True, help="Replacement text; empty string = pure deletion")
    ap.add_argument("--author", default="NextWork")
    ap.add_argument("--all", action="store_true", help="Replace every occurrence")
    ap.add_argument("--date", default=None, help="ISO 8601, e.g. 2026-11-27T12:00:00Z")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    if not args.old:
        print(json.dumps({"ok": False, "reason": "--old must not be empty"}, ensure_ascii=False))
        return 2

    src, dst = Path(args.input), Path(args.output)
    if not src.is_file():
        print(json.dumps({"ok": False, "reason": f"file not found: {src}"}, ensure_ascii=False))
        return 2
    date = args.date or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    with tempfile.TemporaryDirectory() as td:
        work = Path(td) / "unpacked"
        work.mkdir()
        try:
            with zipfile.ZipFile(src) as zf:
                safe_extract(zf, work)
        except (zipfile.BadZipFile, ValueError, OSError) as e:
            print(json.dumps({"ok": False, "reason": f"cannot unpack: {e}"}, ensure_ascii=False))
            return 1

        doc_xml = work / "word" / "document.xml"
        if not doc_xml.is_file():
            print(json.dumps({"ok": False, "reason": "missing word/document.xml"}, ensure_ascii=False))
            return 1

        # 先合并碎片 run，否则跨 run 的短语搜不到（Word 常把一句话拆成多个 run）
        try:
            from merge_runs import merge_runs as _merge
            _merge(str(work))
        except Exception:
            pass  # 合并不是硬前提，失败仍继续（可能少命中跨 run 的情况）

        try:
            n = track_replace(doc_xml, args.old, args.new, args.author, args.all, date)
        except Exception as e:
            print(json.dumps({"ok": False, "reason": f"{type(e).__name__}: {e}"}, ensure_ascii=False))
            return 1

        if n == 0:
            print(json.dumps({
                "ok": False, "replaced": 0,
                "reason": f"old text {args.old!r} not found "
                          "(若短语跨多个 run，先单独跑 merge_runs.py 再试)",
            }, ensure_ascii=False))
            return 1

        if args.dry_run:
            print(json.dumps({"ok": True, "replaced": n, "dry_run": True}, ensure_ascii=False))
            return 0

        dst.parent.mkdir(parents=True, exist_ok=True)
        rezip(work, dst)

    print(json.dumps({"ok": True, "replaced": n, "author": args.author,
                      "out": str(dst)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
