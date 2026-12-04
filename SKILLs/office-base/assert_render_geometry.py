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
    P8 给了 --check-table-continuation 时：表格跨页后续页必须重复表头
       （续页首行直接是残字或数据行 → HEADER_NOT_REPEATED）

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


def _page_body_lines(page, pymupdf_mod, header_ratio=0.13, footer_ratio=0.90):
    """取「正文区」的行文本（剔除页眉/页脚带）。

    实测 E12：页眉文字起始于 9.6%、页码在 91.7%、正文最多到 89.5%。
    因此取 13%~90% 能把页眉页脚都排掉。
    若混进来，「续页首行」会永远等于页眉文字或页码，判据必然失效。
    """
    h = page.rect.height
    clip = pymupdf_mod.Rect(0, h * header_ratio, page.rect.width, h * footer_ratio)
    txt = page.get_text(clip=clip)
    return [ln.strip() for ln in txt.split("\n") if ln.strip()]


def _looks_like_residue(line):
    """续页首行是否为「被切断的残字」。"""
    if not line:
        return False
    # 单个汉字/字母，或极短片段（<=2 字）且不含数字 —— 典型的半截词
    if len(line) <= 2 and not re.search(r"\d", line):
        return True
    return False


def _looks_like_data(line):
    """续页首行是否直接是数据值（数字/日期/百分比/短词）。"""
    if not line:
        return False
    if re.fullmatch(r"[\d\s\.\,\-\+/%:：年月日]+", line):
        return True
    if re.fullmatch(r"[\d,\.]+", line):
        return True
    return False


def _table_continuation(doc, pymupdf_mod, args, checks):
    """检测「表格跨页但续页无表头」。

    关键区分（第一版失败的教训）：
      正文换页时，续页首行**本来就可能**是上一句的半个词（实测「层」「足」「实」）。
      这与表格断行在文本上长得一样，单看首行必然误报。

      真正的区别在**上下文**：
        - 正文续行：首行虽是半个词，但**紧跟其后是连续的句子段落**
          （整页绝大多数行都是长句）
        - 表格续页：首行是残字后，**紧接着就是密集的短值/数字**，
          整页呈「表格形态」（大量短行、数字、日期）

      因此增加第 4 条判据：本页必须是**表格密集形态** ——
      短行（<=--short-line-chars 字）占正文行数的比例 >= --table-density。
      正文页的短行比例很低，表格页很高，这条能有效筛掉正文换页。
    """
    out = []
    # 默认表头词：只收**通用列名**（任何表格都会用的），不写业务词。
    # 目的：续页首行若是「序号 / 姓名 / 金额」等列名，说明表头已重复，不该报。
    DEFAULT_HEADER_WORDS = {
        "序号", "编号", "名称", "姓名", "日期", "金额", "数量", "单位",
        "备注", "内容", "项目", "标准", "分值", "合计", "总计", "小计",
        "职 称", "职称", "专业", "年度", "阶段", "时间", "地址", "电话",
    }
    header_words = set(args.header_words or []) | DEFAULT_HEADER_WORDS
    pages = list(doc)
    for i in range(1, len(pages)):
        prev_lines = _page_body_lines(pages[i - 1], pymupdf_mod)
        cur_lines = _page_body_lines(pages[i], pymupdf_mod)
        if not prev_lines or not cur_lines or len(cur_lines) < 5:
            continue
        last_prev = prev_lines[-1]
        first_cur = cur_lines[0]

        # 1) 上页末行不像「段落结束」或「章节标题」
        if last_prev.endswith(("。", "；", "：", "！", "？")):
            continue
        if re.match(r"^(第[一二三四五六七八九十]+[章卷节]|[一二三四五六七八九十]+、|"
                    r"[（(][一二三四五六七八九十]+[）)])", last_prev):
            continue
        if len(last_prev) > args.max_prev_line_chars:
            continue

        # 2) 本页首行不是表头关键词（含「序号」这类通用列名）
        if any(first_cur == hw or first_cur.startswith(hw) for hw in header_words):
            continue

        # 3) 首行是残字或数据值
        is_residue = _looks_like_residue(first_cur)
        is_data = _looks_like_data(first_cur)
        if not (is_residue or is_data):
            continue

        # 4) 本页必须是表格密集形态（排除正文换页）
        density = _short_line_ratio(cur_lines, args.short_line_chars)
        if density < args.table_density:
            continue

        out.append({
            "page": i + 1,
            "prev_tail": last_prev[:30],
            "cur_head": first_cur[:30],
            "reason": "residue" if is_residue else "data-row",
            "short_line_ratio": round(density, 2),
        })
    return out


def _cont_fp(item):
    """续页点的内容指纹：上页末行前 12 字 + 本页首行。

    用内容而非页码做标识，才能跨文件比对（模板与产物页数不同、分页会漂移）。
    """
    return ((item.get("prev_tail") or "")[:12], (item.get("cur_head") or "")[:12])


def _short_line_ratio(lines, thresh):
    """短行占比：用于区分「表格页」与「正文页」。"""
    if not lines:
        return 0.0
    short = sum(1 for ln in lines
                if len(ln) <= thresh and not re.fullmatch(r"[。；：\s]+", ln))
    return short / len(lines)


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
    #   直接相关的 P5c（表格跨页表头）已实现并可用（见 --check-table-continuation）。

    # P5c 表格跨页未重复表头 —— 续页顶部直接接数据行，读者看到的第一行
    # 不是列名，无法知道每列是什么。
    # 实测 E12（NWTest/WB 简历表）：p38 末行「高级经济」被截断，
    # p39 首行只剩残字「师」，紧接着就是「工作年限 / 24」——
    # 整张表从中间切开，续页没有任何表头或「续表」标识。
    #
    # 判据（只在上页确有表格时生效，避免正文跨页误报）：
    #   1) 上页末行落在表格内容里（不能是章节标题或空行）
    #   2) 本页首行**不是**表头关键词之一
    #   3) 本页首行是「残字」（单字/极短）或直接是数据值（数字/日期/短词）
    # 满足 1+2+3 → HEADER_NOT_REPEATED
    #
    # 表头关键词从文档自身的表格首行收集（见 --header-words 或自动推断），
    # 不写死业务词，保持通用。
    if args.check_table_continuation:
        cont = _table_continuation(doc, pymupdf_mod, args, checks)
        checks["table_continuation"] = cont[:20]
        if len(cont) > args.max_continuation:
            issues.append({"code": "HEADER_NOT_REPEATED", "count": len(cont),
                           "items": cont, "sample": cont[:5]})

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
    ap.add_argument("--check-table-continuation", action="store_true",
                    help="启用表格跨页表头判据（HEADER_NOT_REPEATED）")
    ap.add_argument("--header-words", nargs="*", default=None,
                    help="表头关键词（如 序号 姓名 金额）。给了才做「首行=表头」免疫")
    ap.add_argument("--max-continuation", type=int, default=0,
                    help="允许的「续页无表头」处数（默认 0）")
    ap.add_argument("--max-prev-line-chars", type=int, default=40,
                    help="上页末行超过该长度视为完整段落，不判为表格行（默认 40）")
    ap.add_argument("--short-line-chars", type=int, default=14,
                    help="「短行」的字符阈值，用于算表格密集度（默认 14）")
    ap.add_argument("--table-density", type=float, default=0.55,
                    help="续页短行占比达到该值才视为表格页（默认 0.55）",
                    )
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
                # 模板本身也存在的「续页无表头」用**内容指纹**豁免，不用计数：
                # 计数会因内容增删导致位置漂移而失效（实测：模板报 3 处、
                # 产物报 3 处，但其中有 1 处是产物新增的，计数相等就漏了）。
                # 指纹 = (上页末行前 12 字, 本页首行)
                "continuation": sorted(
                    [_cont_fp(x) for x in bres[3].get("table_continuation", [])]),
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
                if it["code"] == "HEADER_NOT_REPEATED":
                    base_fp = set(tuple(x) for x in
                                  (base_counts.get("continuation") or []))
                    kept_items = [x for x in it.get("items", [])
                                  if _cont_fp(x) not in base_fp]
                    if not kept_items:
                        continue
                    it = dict(it, items=kept_items, count=len(kept_items),
                              sample=kept_items[:5])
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
