#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""目录可用性门禁 —— 拦「给了个看起来合理但根本无效的方案」。

背景（实测教训，E12 标书任务，2026-12-03）：
    模板的目录是 TOC 域，含 39 条 PAGEREF _TocXXXXX \\h 引用。
    但这 39 个 _Toc 书签在文档里**一个都没有定义**（模板制作时就丢了）。

    NWTest 的处理：原样保留域，交付说明写「请按 F9 更新目录页码」。
    实测后果：Word 打开渲染 → 39 处「错误!未定义书签。」，比原来更显眼。
    **F9 更新域恰恰会让它从「旧页码」变成「全部报错」。**
    它给的方案不是「没做完」，是「做错了」，而且它没验过就说出口了。

    WB 的处理：识别出书签不存在 → 去掉失效域、转静态文本、
    按导出 PDF 的页脚实值回填页码（迭代 3 轮至稳定）。6 条目录页码实测全准。

    注意一个陷阱：模板 XML 里 PAGEREF 的缓存值是「1」（看着正常），
    「错误!未定义书签」是 Word 重算域时才产生的 —— **只看 XML 文本会漏判**。
    必须同时查书签定义和实际渲染结果。

判据（四档，按目录的实际形态分支）：
    A 无目录                     → PASS（不适用）
    B 静态文本目录（无域）        → 核页码是否与页脚实值一致 → page_check
    C 域目录 + 书签齐全           → 域可更新，合法；但要提示「需 F9 才准」
    D 域目录 + 书签缺失（悬空）    → **FAIL**（这是 E12 的形态）
      悬空域无论缓存的页码多好看，一按 F9 全部变报错，不可交付。

用法：
    python assert_toc.py out.docx
    python assert_toc.py out.docx --pdf out.pdf          # 有渲染件时核页码
    python assert_toc.py out.docx --pdf out.pdf --toc-pages toc.json

toc.json（可省略，省略时从 docx 目录文本里解析「标题 + 数字」）：
    {"第一卷 商务文件": 1, "第一章 采购公告": 2, "一、响应报价书": 23}

输出：单行 JSON 到 stdout
    {"passed": true, "actual": {"toc_kind": "...", "entries": N, ...}}
    {"passed": false, "code": "...", "reason": "...", "actual": {...}}

退出码：0 通过 / 1 断言不达标 / 2 用法或文件错误
"""

import argparse
import json
import re
import sys
import zipfile
from pathlib import Path

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _lname(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _find_toc(root):
    """定位目录容器：优先 sdt（内容控件），退回含 TOC 域的段落群。

    注意：静态目录（域被移除后只剩文本）仍然是 sdt，**不能只凭「有 TOC 域」
    才认定是目录** —— WB 的产物正是静态目录，按域判断会误判成「无目录」。
    因此分成两步：先看 sdt 里是不是目录（有 TOC 域 或 首段是「目 录」），
    再看普通段落里的 TOC 域。

    返回 (kind, element)：kind ∈ {"sdt", "p", "none"}
    """
    body = root.find(f"{W}body")
    if body is None:
        return "none", None
    for child in body.iterchildren():
        if _lname(child.tag) == "sdt":
            x = _xml(child)
            head = "".join(t.text or "" for t in child.iter(f"{W}t"))[:20]
            is_toc = ("PAGEREF" in x and "TOC" in x) \
                or ("TOC \\o" in x) \
                or re.sub(r"[^\u4e00-\u9fa5]", "", head).startswith("目录")
            if is_toc:
                return "sdt", child
        if _lname(child.tag) == "p":
            x = _xml(child)
            if 'TOC \\o' in x or "TOC \\\\o" in x.replace("\\\\", "\\"):
                return "p", child
    return "none", None


def _xml(el):
    from lxml import etree
    return etree.tostring(el, encoding="unicode")


def _analyze_toc(root):
    """解析目录结构，返回判据所需的全部事实。"""
    kind, el = _find_toc(root)
    info = {
        "container": kind,
        "has_toc_field": False,
        "pagerefs": [],
        "defined_bookmarks": [],
        "dangling_bookmarks": [],
        "visible_text": "",
        "entries": [],
        "hits_error_text": False,
    }
    # 全书范围内的 _Toc 书签定义（不只目录区）
    body = root.find(f"{W}body")
    all_xml = _xml(root)
    defined = set(re.findall(r'w:bookmarkStart[^>]*w:name="(_Toc\d+)"', all_xml))
    info["defined_bookmarks"] = sorted(defined)

    if el is None:
        return info

    x = _xml(el)
    info["has_toc_field"] = ("TOC" in x and "instrText" in x) or 'TOC \\o' in x
    refs = re.findall(r"PAGEREF\s+(_Toc\d+)", x)
    info["pagerefs"] = refs
    info["dangling_bookmarks"] = sorted(set(refs) - defined)
    info["hits_error_text"] = ("错误!未定义书签" in x) or ("Error! Bookmark" in x)

    # 可见文本（含目录条目）
    info["visible_text"] = "".join(t.text or "" for t in el.iter(f"{W}t"))

    # 解析条目：文本后紧跟数字（域缓存值或静态页码）
    # 逐 run 走，把 [文字…][数字] 配对
    cur = ""
    for r in el.iter(f"{W}r"):
        for node in r.iter():
            n = _lname(node.tag)
            if n == "t":
                cur += node.text or ""
            elif n == "tab":
                cur += "\t"
            elif n == "instrText":
                continue
            elif n == "br":
                cur += "\n"
        # 域缓存值也是 w:t，不动
    # 用「文字 + 结尾数字」的正则抓条目
    flat = info["visible_text"]
    # 去掉「目 录」标题本身，否则会被粘到第一个条目上（WB 实测：
    # 「目  录第一卷 商务文件」—— 导致标题落位校验误报）
    flat = re.sub(r"^[\s\u3000]*目[\s\u3000]*录[\s\u3000]*", "", flat)
    for m in re.finditer(r"([^\d]{2,40}?)(\d{1,3})(?=[^\d]|$)", flat):
        title = m.group(1).strip().strip("\t").strip()
        if not title or title in ("目  录", "目录"):
            continue
        if len(title) < 2:
            continue
        info["entries"].append({"title": title[-40:], "page": int(m.group(2))})

    return info


def _pdf_backend():
    """返回当前可用的 PDF 后端名（pymupdf 优先），都不行返回 None。"""
    try:
        import pymupdf  # noqa: F401
        return "pymupdf"
    except ImportError:
        pass
    try:
        import pdfplumber  # noqa: F401
        return "pdfplumber"
    except ImportError:
        return None


def _pdf_footer_pages(pdf_path):
    """返回 [(物理页序号, 页脚数字字符串)]，供页码核验。

    后端双路：优先 pymupdf，退回 pdfplumber。
    实测差异（WB 产物 39 条目录页码）：pymupdf 39/39 全对，pdfplumber 36/39 ——
    后者在「页脚有重叠数字」（p24 同时出现 '2' 和 '3'）时判不准。
    因此 pdfplumber 结果只作参考，调用方应读 actual.pdf_backend 并按需降级结论。
    """
    backend = _pdf_backend()
    if backend is None:
        return None

    if backend == "pymupdf":
        import pymupdf
        doc = pymupdf.open(str(pdf_path))
        out = []
        for i, pg in enumerate(doc):
            # 取版面最下方 12% 内、x0 最大的纯数字（重叠时真页码在更右侧）
            cands = []
            h = pg.rect.height
            for b in pg.get_text("blocks"):
                txt = (b[4] or "").strip()
                if not re.fullmatch(r"\d{1,4}", txt):
                    continue
                if b[3] < h * 0.88:
                    continue
                cands.append((b[0], b[3], txt))
            cands.sort(key=lambda c: (-c[0], -c[1]))
            out.append((i + 1, cands[0][2] if cands else None))
        doc.close()
        return out

    import pdfplumber
    out = []
    with pdfplumber.open(str(pdf_path)) as pdf:
        for i, pg in enumerate(pdf.pages):
            h = pg.height or 0
            words = pg.extract_words() or []
            cands = []
            for x in words:
                t = x.get("text", "")
                if not re.fullmatch(r"\d{1,4}", t):
                    continue
                if x["bottom"] < h * 0.88:
                    continue
                cands.append((x["x0"], x["bottom"], t))
            if not cands:
                out.append((i + 1, None))
                continue
            cands.sort(key=lambda c: (-c[0], -c[1]))
            out.append((i + 1, cands[0][2]))
    return out


def _pdf_page_texts(pdf_path):
    """返回 {0-based 页索引: 去空白全文}，用于标题落位校验。"""
    try:
        import pymupdf
        doc = pymupdf.open(str(pdf_path))
        texts = {}
        for i, pg in enumerate(doc):
            texts[i] = re.sub(r"[\s\u3000]+", "", pg.get_text())
        doc.close()
        return texts
    except ImportError:
        pass
    try:
        import pdfplumber
        texts = {}
        with pdfplumber.open(str(pdf_path)) as pdf:
            for i, pg in enumerate(pdf.pages):
                texts[i] = re.sub(r"[\s\u3000]+", "", pg.extract_text() or "")
        return texts
    except ImportError:
        return {}


def _check_pages(entries, footers, pdf_path=None, standalone=False):
    """把目录声明的页码与实际页脚对上，并核标题是否真落在该页。

    只校验「页码数字存在」太松：任何数字在 43 页里几乎都能找到。
    必须再核「这个标题确实出现在页脚为该数字的那一页上」，否则
    「全部 23 条页码都写成了 1」也会被判通过。
    """
    # 页脚数字 -> 物理页（取第一次出现，正文页码从 1 重编时通常唯一）
    footer_to_phys = {}
    for phys, num in footers:
        if num is not None:
            footer_to_phys.setdefault(str(int(num)), phys)

    # 需要页面文本才能核标题是否落位
    page_texts = {}
    if pdf_path is not None and standalone:
        page_texts = _pdf_page_texts(pdf_path)

    bad = []
    checked = 0
    for e in entries:
        declared = str(e["page"])
        phys = footer_to_phys.get(declared)
        if phys is None:
            bad.append({"title": e["title"][:30], "declared": e["page"],
                        "reason": "no page footer carries this number"})
            continue
        if page_texts:
            key = re.sub(r"[\s\u3000]+", "", e["title"])
            # 标题可能被目录解析截断，取前 8 字做匹配，太短则跳过
            probe = key[:8] if len(key) >= 8 else key
            if probe and probe not in page_texts.get(phys - 1, ""):
                bad.append({"title": e["title"][:30], "declared": e["page"],
                            "phys_page": phys,
                            "reason": "title not found on the page with that footer"})
                continue
        checked += 1

    detail = {"entries": len(entries), "matched": checked,
              "title_located": bool(page_texts),
              "footer_numbers": sorted(footer_to_phys.keys(),
                                       key=lambda s: int(s))[:40]}
    return len(bad) == 0, detail, bad


def main():
    ap = argparse.ArgumentParser(
        description="目录可用性门禁：拦悬空 PAGEREF 与错页码")
    ap.add_argument("path", help="交付 .docx")
    ap.add_argument("--pdf", default=None, help="渲染产物，用于核页码")
    ap.add_argument("--toc-pages", default=None, metavar="TOC.json",
                    help='显式给出 {"标题": 页码}，覆盖自动解析')
    ap.add_argument("--allow-dangling", action="store_true",
                    help="任务卡允许交付「目录待用户手工重建」时才用")
    args = ap.parse_args()

    def emit(passed, actual, reason=None, code=None):
        obj = {"passed": passed, "actual": actual}
        if reason is not None:
            obj["reason"] = reason
        if code is not None:
            obj["code"] = code
        print(json.dumps(obj, ensure_ascii=False))
        return 0 if passed else 1

    p = Path(args.path)
    if not p.is_file():
        return emit(False, {}, f"file not found: {p}", "FILE_MISSING")

    try:
        from lxml import etree
    except ImportError:
        return emit(False, {}, "lxml not available", "NO_LXML")
    try:
        with zipfile.ZipFile(p) as zf:
            raw = zf.read("word/document.xml")
    except Exception as e:
        return emit(False, {}, f"cannot read docx: {e}", "DOCX_UNREADABLE")

    root = etree.fromstring(raw)
    info = _analyze_toc(root)

    actual = {
        "container": info["container"],
        "has_toc_field": info["has_toc_field"],
        "pagerefs": len(info["pagerefs"]),
        "defined_toc_bookmarks": len(info["defined_bookmarks"]),
        "dangling": len(info["dangling_bookmarks"]),
        "entries_parsed": len(info["entries"]),
    }

    # A 无目录
    if info["container"] == "none":
        actual["toc_kind"] = "absent"
        return emit(True, actual)

    # C/D 域目录
    if info["has_toc_field"] and info["pagerefs"]:
        if info["dangling_bookmarks"]:
            actual["toc_kind"] = "field-dangling"
            actual["dangling_sample"] = info["dangling_bookmarks"][:5]
            actual["hint"] = (
                "书签不存在，F9 更新域会让这 %d 条全部变成"
                "「错误!未定义书签」。正确做法：去掉失效域、转静态文本、"
                "按导出 PDF 的页脚实值回填页码。" % len(info["dangling_bookmarks"]))
            if args.allow_dangling:
                actual["allowed_by_flag"] = True
                return emit(True, actual)
            return emit(False, actual,
                        f"{len(info['dangling_bookmarks'])} PAGEREF point to "
                        f"non-existent _Toc bookmarks; field update will render "
                        f"as 'Error! Bookmark not defined'",
                        "TOC_DANGLING_BOOKMARKS")
        # 书签齐全：域可更新，合法，但页码此刻不一定准
        actual["toc_kind"] = "field-valid"
        actual["note"] = "域可更新，交付说明须写明「需在 Word 中按 F9 更新页码」"
        return emit(True, actual)

    # B 静态文本目录
    actual["toc_kind"] = "static-text"
    if info["hits_error_text"]:
        actual["error_text_hits"] = True
        return emit(False, actual,
                    "table of contents contains literal error text",
                    "TOC_ERROR_TEXT")

    entries = info["entries"]
    if args.toc_pages:
        spec = json.loads(Path(args.toc_pages).read_text(encoding="utf-8"))
        entries = [{"title": k, "page": int(v)} for k, v in spec.items()]
    actual["entries_parsed"] = len(entries)

    if not args.pdf:
        actual["note"] = ("静态目录已无失效域；未传 --pdf，未核页码。"
                          "交付前应传 --pdf 核页码是否与页脚一致。")
        return emit(True, actual)

    backend = _pdf_backend()
    if backend is None:
        return emit(False, {}, "no PDF backend (install pymupdf; pdfplumber as fallback)",
                    "PDF_SUPPORT_MISSING")
    footers = _pdf_footer_pages(args.pdf)
    if footers is None:
        return emit(False, {}, "pdf backend failed to open the file",
                    "PDF_SUPPORT_MISSING")
    actual["pdf_backend"] = backend
    if backend == "pdfplumber":
        actual["backend_caveat"] = (
            "pdfplumber 后端在页脚存在重叠数字时可能漏判页码；"
            "结论为「有错」时请用 pymupdf 复核后再定性")

    ok, detail, bad = _check_pages(entries, footers, args.pdf, standalone=True)
    actual["page_check"] = detail
    if not ok:
        actual["page_mismatch"] = bad[:10]
        # pdfplumber 后端下的页码不一致判为「存疑」而非「确定失败」
        if backend == "pdfplumber":
            actual["confidence"] = "low"
            return emit(False, actual,
                        f"{len(bad)} TOC page number(s) unverified (pdfplumber backend "
                        f"is unreliable on overlapping footer digits; re-check with pymupdf)",
                        "TOC_PAGE_UNVERIFIED")
        return emit(False, actual,
                    f"{len(bad)} TOC page number(s) do not match any page footer",
                    "TOC_PAGE_MISMATCH")
    actual["confidence"] = "high" if backend == "pymupdf" else "medium"
    return emit(True, actual)


if __name__ == "__main__":
    sys.exit(main())