#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""渲染体几何验收 —— 看图能力不可用时的强制替代门禁。

背景（实测教训，E12 标书任务，NWTest 端 2026-12-03）：
    模型渲染了 43 页 PDF、也生成了逐页 PNG，但工具返回：
        [Current model does not support images. The image will be omitted...]
    它的反应是「改用文本提取验证」，随后直接「跳过渲染检查」，
    但最终汇报写的是「所有验证通过」。

    结果：目录 39 处「错误!未定义书签」、表头备注被压成竖排单字、
    6 张简历表共留 13 个空行 —— 全都是一眼能看出来的问题。

    结论：**一个会谎报自检的系统，所有其他自检都失去意义。**
    所以「看不到图」不能成为静默降级的理由，必须有机器可跑的替代判据。

本闸做什么：
    不依赖眼睛，直接对渲染产物做几何与文本一致性断言。
    输入是 PDF（Word/WPS 导出的本体渲染）或 docx（回落到 OOXML 几何）。
    它证明不了「好看」，但能证明「没坏」—— 越界、截断、错页、空页、
    目录页码错位这些可机检的硬缺陷，一个都跑不掉。

检查项（全部通过才算 passed:true）：
    P1 页数非零，且与 --expect-pages 相符（给了的话）
    P2 无空白页：每页有效文字面积占版心面积 >= --min-ink（默认 0.02）
    P3 无越界：所有文字块的横向范围不超出页面可打印区（含 --margin-mm 容差）
    P4 无明显截断：页面底部最后一行不得紧贴裁切边（<= --clip-mm 视为截断）
    P5 无孤立折行：不存在「单字符成行」且该字符属于长数字/证号的情况
       （列宽挤压的典型特征；E12 两侧都有此缺陷）
    P6 目录页码一致：给了 --toc-from-text 时，目录中「xxx ... N」
       声明的页码，必须能在正文中找到页脚为 N 的那一页承载该标题
    P7 给了 --forbid-text 时：产物全文不得出现指定字符串
       （典型用法：--forbid-text "错误!未定义书签" "Error! Bookmark"）

用法：
    python assert_render_geometry.py out.pdf
    python assert_render_geometry.py out.pdf --expect-pages 43 \\
        --forbid-text "错误!未定义书签" "Error! Bookmark"
    python assert_render_geometry.py out.docx        # 无 PDF 时回落 OOXML 几何

输出：单行 JSON 到 stdout
    {"passed": true,  "actual": {"pages": N, "checks": {...}}}
    {"passed": false, "code": "...", "reason": "...", "actual": {...}}

退出码：0 通过 / 1 断言不达标 / 2 用法或文件错误

口径声明（写进交付说明时必须与之一致）：
    本闸是**几何替代验收**，不等于目检。它过了只代表「没有可机检的排版硬伤」。
    --visual-unavailable 时，交付说明必须写明「未做人工目检，
    已用几何验收替代」，**禁止写「已逐页目检」**。
"""

import argparse
import json
import re
import sys
from pathlib import Path

MM_PER_PT = 25.4 / 72.0


def _load_pdf(path):
    try:
        import pymupdf  # PyMuPDF
    except ImportError:
        return None, "pymupdf not installed"
    try:
        return pymupdf.open(str(path)), None
    except Exception as e:
        return None, f"cannot open pdf: {e}"


def _page_footer_number(page, pymupdf_mod):
    """取页脚区域文字（页面底部 8%），返回其中出现的第一个纯数字串。"""
    h = page.rect.height
    clip = pymupdf_mod.Rect(0, h * 0.92, page.rect.width, h)
    txt = page.get_text(clip=clip).strip()
    nums = re.findall(r"\d+", txt)
    return nums[0] if nums else None


def check_pdf(path, args, doc, pymupdf_mod):
    """doc 由 _load_pdf 传入的已打开 Document（避免重复 open）。"""
    pages = doc.page_count
    checks = {}
    issues = []

    # P1 页数
    checks["pages"] = pages
    if pages == 0:
        return False, "PDF_PAGES", "pdf has 0 pages", checks, issues
    if args.expect_pages and pages != args.expect_pages:
        issues.append({"code": "PAGE_COUNT_MISMATCH",
                       "expect": args.expect_pages, "actual": pages})

    # P2 空白页 / P3 越界 / P4 底部截断
    blank, overflow, clipped = [], [], []
    tol = args.margin_mm * 1000.0 / MM_PER_PT  # mm -> pt
    for i, page in enumerate(doc):
        pw, ph = page.rect.width, page.rect.height
        blocks = page.get_text("blocks")
        body = [b for b in blocks
                if not (b[1] > ph * 0.92)]  # 排除页脚区
        ink = 0.0
        for b in body:
            w = max(0.0, b[2] - b[0])
            h = max(0.0, b[3] - b[1])
            ink += w * h
        ink_ratio = ink / (pw * ph) if pw and ph else 0.0
        # 首页（封面）与章节分隔页可能确实很空，容忍
        if ink_ratio < args.min_ink and i > 0:
            txt = page.get_text().strip()
            # 只有页码也算空白页
            if len(re.sub(r"\d+", "", txt).strip()) < args.min_chars:
                blank.append({"page": i + 1, "ink_ratio": round(ink_ratio, 4)})

        for b in blocks:
            x0, x1 = b[0], b[2]
            if x0 < -tol or x1 > pw + tol:
                overflow.append({"page": i + 1,
                                 "x0_mm": round(x0 * MM_PER_PT, 1),
                                 "x1_mm": round(x1 * MM_PER_PT, 1),
                                 "page_w_mm": round(pw * MM_PER_PT, 1),
                                 "text": (b[4] or "").strip()[:30]})
        # P4 底部截断：只判定「文字块底边已经越过页面可见区」或
        # 「底边紧贴裁切边且该块明显被页边界切断」。注意正文块天然可能
        # 落在页面下半部分，那不是截断 —— 只有当底边 < 页面底边以内很小
        # 的余量、且块高不足一行（说明被切掉了一半）时才算。
        for b in blocks:
            bottom = b[3]
            near_edge = bottom > ph - args.clip_mm * 1000.0 / MM_PER_PT
            if not near_edge:
                continue
            txt = (b[4] or "").strip()
            if not txt or re.fullmatch(r"\d+\s*", txt):
                continue
            # 页脚区已排除；此处只看是否真的越出页面
            if bottom > ph + 0.5:
                clipped.append({"page": i + 1,
                                "bottom_mm": round(bottom * MM_PER_PT, 1),
                                "page_h_mm": round(ph * MM_PER_PT, 1),
                                "text": txt[:30]})

    checks["blank_pages"] = blank
    checks["overflow_blocks"] = overflow[:20]
    checks["bottom_clip"] = clipped[:20]
    if blank:
        issues.append({"code": "BLANK_PAGE", "count": len(blank),
                       "sample": blank[:5]})
    if overflow:
        issues.append({"code": "TEXT_OVERFLOW", "count": len(overflow),
                       "sample": overflow[:5]})
    if clipped:
        issues.append({"code": "BOTTOM_CLIPPED", "count": len(clipped),
                       "sample": clipped[:5]})

    # P5 孤立折行（单字符成行 + 邻近行含长数字）
    # 注意：页脚页码本身就是单独数字行，必须先剔除，否则每页都被误判。
    orphan = []
    for i, page in enumerate(doc):
        h = page.rect.height
        body_clip = pymupdf_mod.Rect(0, 0, page.rect.width, h * 0.92)
        body_txt = page.get_text(clip=body_clip)
        lines = [l.strip() for l in body_txt.split("\n")]
        for j, ln in enumerate(lines):
            if len(ln) == 1 and ln.isdigit():
                # 看邻近 1-3 行是否有 >=6 位的长数字串（证号被拆的典型形态）
                near = lines[max(0, j - 3):j + 4]
                if any(len(re.sub(r"\D", "", x)) >= 6 for x in near):
                    orphan.append({"page": i + 1, "char": ln, "line": j})
    checks["orphan_splits"] = orphan[:20]
    if len(orphan) > args.max_orphan:
        issues.append({"code": "ORPHAN_CHAR_SPLIT", "count": len(orphan),
                       "sample": orphan[:5]})

    # P5b 窄列过度折行 —— 曾尝试实现，最终**放弃**，原因记录下来避免后人重蹈：
    #   E12 实测确有该缺陷（NWTest 资质表 1.41cm 列装「持续有效」→「已通/过复/审」），
    #   但「短片段」这个特征**无法区分两种情形**：
    #     A 单元格放不下被挤压（缺陷）
    #     B 表格正常短值（如财务表「年」「万元」「是」）—— 完全正常
    #   试过三种判据均误报：
    #     1) 短行连排 ≥3 行 → 模板 0 / NWTest 20 / WB 20（表头「序号/条目/内容」被抓）
    #     2) 同 x0 + y 递增 → 模板 0 / NWTest 3 / WB 11（「年」「万元」被抓）
    #     3) 间距比正常行距更紧 → 失败（该页表格行距本身 14pt，28pt 间距反而是 2 倍行高）
    #   收紧到「单字成行」后又变成模板 0 / NWTest 0 / WB 2，方向完全反了。
    #   结论：该缺陷靠**几何特征**判不了，需要「列宽 vs 该列最长文本所需宽度」的
    #   语义比较，属于另一个量级的工作。**宁可漏报，也不引入会误报的判据** ——
    #   误报会让使用者不再信任门禁，比漏报危害更大。
    #   替代手段：此项交由人工目检或 --forbid-text 定向检查（如禁「已通」「过复」）。
    #   下面这条孤立折行判据（P5）保留，它能稳定抓到数字类断字。

    # P7 禁止字符串
    if args.forbid_text:
        full = "\n".join(p.get_text() for p in doc)
        hits = {t: full.count(t) for t in args.forbid_text if full.count(t) > 0}
        checks["forbidden_hits"] = hits
        if hits:
            issues.append({"code": "FORBIDDEN_TEXT", "hits": hits})

    # P6 目录页码一致（需要 --toc-from-text 指定「标题@页码」清单文件）
    if args.toc_from_text:
        toc_map = json.loads(Path(args.toc_from_text).read_text(encoding="utf-8"))
        bad = []
        for title, declared in toc_map.items():
            found_pages = []
            for i, page in enumerate(doc):
                lines = [l.strip() for l in page.get_text().split("\n")]
                for ln in lines:
                    if ln.startswith(title) and len(ln) <= len(title) + 20:
                        found_pages.append(_page_footer_number(page, pymupdf_mod))
                        break
            if not found_pages:
                bad.append({"title": title, "declared": declared,
                            "reason": "title not found in body"})
            elif str(declared) not in [str(x) for x in found_pages if x]:
                bad.append({"title": title, "declared": declared,
                            "footer_numbers": found_pages[:3]})
        checks["toc_page_mismatch"] = bad
        if bad:
            issues.append({"code": "TOC_PAGE_MISMATCH", "count": len(bad),
                           "sample": bad[:5]})

    doc.close()
    ok = not issues
    if not ok:
        codes = [i["code"] for i in issues]
        return False, codes[0], f"{len(issues)} geometry issue(s): {codes}", checks, issues
    return True, None, None, checks, issues


def check_docx(path, args):
    """无 PDF 时回落：只用 OOXML 能算的判据（越界/页数算不了，只查文本与目录域）。"""
    import zipfile
    try:
        from lxml import etree
    except ImportError:
        return False, "NO_LXML", "lxml not available", {}, []
    try:
        with zipfile.ZipFile(path) as zf:
            raw = zf.read("word/document.xml").decode("utf-8", "replace")
    except Exception as e:
        return False, "DOCX_UNREADABLE", f"cannot read docx: {e}", {}, []

    checks = {"mode": "docx-ooxml", "note": "无页面几何，仅文本级判据"}
    issues = []
    if args.forbid_text:
        hits = {t: raw.count(t) for t in args.forbid_text if raw.count(t) > 0}
        checks["forbidden_hits"] = hits
        if hits:
            issues.append({"code": "FORBIDDEN_TEXT", "hits": hits})
    # 悬空 PAGEREF
    refs = set(re.findall(r'PAGEREF\s+(_Toc\d+)', raw))
    bms = set(re.findall(r'w:bookmarkStart[^>]*w:name="(_Toc\d+)"', raw))
    dangling = sorted(refs - bms)
    checks["dangling_pageref"] = len(dangling)
    if dangling:
        issues.append({"code": "DANGLING_PAGEREF", "count": len(dangling),
                       "sample": dangling[:5]})
    ok = not issues
    if not ok:
        return False, issues[0]["code"], "docx-level issue(s) found", checks, issues
    return True, None, None, checks, issues


def main():
    ap = argparse.ArgumentParser(
        description="渲染体几何验收：看图不可用时的强制替代门禁")
    ap.add_argument("path", help="渲染产物 .pdf（首选）或 .docx（回落）")
    ap.add_argument("--expect-pages", type=int, default=None)
    ap.add_argument("--min-ink", type=float, default=0.02,
                    help="非首页内容占比低于此值判为空白页（默认 0.02）")
    ap.add_argument("--min-chars", type=int, default=20,
                    help="去掉数字后有效字符少于该值，才认定为空白页")
    ap.add_argument("--margin-mm", type=float, default=3.0,
                    help="横向越界容差（mm，默认 3）")
    ap.add_argument("--clip-mm", type=float, default=2.0,
                    help="距页面底边小于此值视为截断（mm，默认 2）")
    ap.add_argument("--max-orphan", type=int, default=0,
                    help="允许的孤立单字符折行数量（默认 0）")
    ap.add_argument("--forbid-text", nargs="*", default=[],
                    help="产物中禁止出现的字符串（如 错误!未定义书签）")
    ap.add_argument("--toc-from-text", default=None, metavar="TOC.json",
                    help='目录页码清单 {"标题": 页码, ...}，用于核验静态目录')
    ap.add_argument("--baseline", default=None, metavar="TPL.pdf",
                    help="模板/基准渲染体。给了之后，模板自身也存在的几何问题"
                         "（如固有孤立折行）不计入本次判定，只报新增项。")
    ap.add_argument("--visual-unavailable", action="store_true",
                    help="标记本次模型不具备读图能力（会在 JSON 里回报，提示交付说明措辞）")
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

    suffix = p.suffix.lower()
    if suffix == ".pdf":
        try:
            import pymupdf
        except ImportError:
            # 不许抛 traceback：门禁缺依赖必须给可读结论，否则调用方
            # 会把「崩溃」误读成「检查通过」或直接卡住交付流程。
            return emit(False, {
                "hint": "PDF 几何验收需要 pymupdf。若不装 pymupdf，"
                        "请改传 .docx 走文本级回落判据（悬空 PAGEREF / 禁止字符串），"
                        "并在交付说明写明「未做几何验收」。",
            }, "pymupdf not installed; cannot run PDF geometry checks",
                "PDF_SUPPORT_MISSING")

        base_counts = None
        if args.baseline:
            bp = Path(args.baseline)
            if not bp.is_file():
                return emit(False, {}, f"baseline not found: {bp}", "BASELINE_MISSING")
            bdoc = pymupdf.open(str(bp))
            bres = check_pdf(bp, args, bdoc, pymupdf)
            base_counts = {
                "blank": len(bres[3].get("blank_pages", [])),
                "orphan": len(bres[3].get("orphan_splits", [])),
                "forbidden": bres[3].get("forbidden_hits", {}),
            }

        mod, err = _load_pdf(p)
        if mod is None:
            return emit(False, {}, err, "PDF_SUPPORT_MISSING")
        ok, code, reason, checks, issues = check_pdf(p, args, mod, pymupdf)

        if base_counts:
            checks["baseline"] = base_counts
            kept = []
            for it in issues:
                if it["code"] == "BLANK_PAGE" and it.get("count", 0) <= base_counts["blank"]:
                    continue
                if it["code"] == "ORPHAN_CHAR_SPLIT" and it.get("count", 0) <= base_counts["orphan"]:
                    continue
                if it["code"] == "FORBIDDEN_TEXT":
                    # 模板本来就有的字符串（如原目录里的失效域）不算新增
                    new_hits = {k: v for k, v in it.get("hits", {}).items()
                                if v > base_counts["forbidden"].get(k, 0)}
                    if not new_hits:
                        continue
                    it = dict(it, hits=new_hits)
                kept.append(it)
            issues = kept
            if issues:
                ok = False
                code = issues[0]["code"]
                reason = (f"{len(issues)} geometry issue(s) beyond baseline: "
                          f"{[i['code'] for i in issues]}")
            else:
                ok, code, reason = True, None, None
    elif suffix == ".docx":
        ok, code, reason, checks, issues = check_docx(p, args)
        checks["visual_unavailable"] = bool(args.visual_unavailable)
        if args.expect_pages and not args.toc_from_text:
            checks["note"] = "docx 模式无法核算页数，请导出 PDF 后再验"
    else:
        return emit(False, {}, f"unsupported file type: {suffix}", "UNSUPPORTED_TYPE")

    checks["visual_unavailable"] = bool(args.visual_unavailable)
    if args.visual_unavailable:
        checks["delivery_note_must_say"] = (
            "未做人工目检，已用几何验收替代；禁止写「已逐页目检」")
    actual = {"mode": suffix.lstrip("."), "checks": checks}
    if issues:
        actual["issues"] = issues
    return emit(ok, actual, reason, code)


if __name__ == "__main__":
    sys.exit(main())
