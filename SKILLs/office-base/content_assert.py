#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""最小内容量断言 —— 拦截「空包假通过」。

背景（实测教训）：
    上游 XSD 校验器对只含骨架、Paragraphs: 0 的空文档仍会输出
    「All validations PASSED!」。schema 合法 ≠ 文档有内容。
    交付前必须再过这一道内容量断言。

检查项（全部通过才算 passed:true）：
    1. zip 可打开，且 package 内 part 数 >= --min-parts
    2. 主文档段落数 >= --min-paragraphs
    3. 主文档文本字符总数 >= --min-text-chars

主文档定位：
    docx -> word/document.xml
    pptx -> ppt/presentation.xml 中的 <p:sldIdLst> 引用的每个 slide*.xml 汇总
    xlsx -> xl/sharedStrings.xml 的 <t> 汇总（单元格文本实际存于此）
    其余扩展名 -> 报错，不做猜测

用法：
    python content_assert.py <file> [--min-parts N] [--min-paragraphs N] [--min-text-chars N]

输出：单行 JSON 到 stdout
    {"passed": true,  "actual": {"parts": .., "paragraphs": .., "text_chars": ..}}
    {"passed": false, "reason": "...", "actual": {...}}

退出码：0 通过 / 1 断言不达标 / 2 用法或文件错误
"""

import argparse
import json
import sys
import zipfile
from pathlib import Path

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
P = "http://schemas.openxmlformats.org/presentationml/2006/main"
S = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"

# 各家族默认阈值：docx 最小包结构约 8 个 part（Content_Types / rels /
# document / styles / fontTable / settings / webSettings / theme）
DEFAULTS = {
    "docx": {"min_parts": 8, "min_paragraphs": 1, "min_text_chars": 1},
    "pptx": {"min_parts": 8, "min_paragraphs": 1, "min_text_chars": 1},
    "xlsx": {"min_parts": 5, "min_paragraphs": 0, "min_text_chars": 1},
}
FAMILY_BY_EXT = {
    ".docx": "docx", ".dotx": "docx", ".docm": "docx",
    ".pptx": "pptx", ".potx": "pptx", ".pptm": "pptx",
    ".xlsx": "xlsx", ".xltx": "xlsx", ".xlsm": "xlsx",
}


def _lname(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _docx_counts(zf: zipfile.ZipFile):
    """返回 (paragraphs, text_chars)。段落含表格/文本框内段落。"""
    from lxml import etree

    try:
        root = etree.fromstring(zf.read("word/document.xml"))
    except KeyError:
        return 0, 0
    paras = 0
    chars = 0
    for el in root.iter():
        name = _lname(el.tag)
        if name == "p":
            paras += 1
        elif name == "t":
            chars += len(el.text or "")
    return paras, chars


def _pptx_counts(zf: zipfile.ZipFile):
    """返回 (paragraphs, text_chars)，汇总所有 ppt/slides/slideN.xml 与备注页。"""
    from lxml import etree

    names = [
        n for n in zf.namelist()
        if n.startswith("ppt/slides/slide") and n.endswith(".xml")
    ]
    if not names:
        return 0, 0
    paras = 0
    chars = 0
    for n in sorted(names):
        root = etree.fromstring(zf.read(n))
        for el in root.iter():
            name = _lname(el.tag)
            if name == "p":
                paras += 1
            elif name == "t":
                chars += len(el.text or "")
    return paras, chars


def _xlsx_counts(zf: zipfile.ZipFile):
    """返回 (0, text_chars)。xlsx 无「段落」概念，直接汇总单元格文本。

    单元格文本有三种落点，必须都算，否则会误判有内容的表为空：
      1. t="s"        -> 索引，文本在 xl/sharedStrings.xml 的 <t>
      2. t="inlineStr"-> 文本在该单元格 <is> 的 <t>
      3. 其余(含 t="str" 与无 t 的数值) -> 文本/数值在该单元格的 <v>
    纯数值表也算有内容：<v> 非空即计入。
    """
    from lxml import etree

    chars = 0

    # 1. 共享字符串表
    if "xl/sharedStrings.xml" in zf.namelist():
        root = etree.fromstring(zf.read("xl/sharedStrings.xml"))
        for el in root.iter():
            if _lname(el.tag) == "t":
                chars += len(el.text or "")

    # 2/3. 各工作表单元格
    for n in zf.namelist():
        if not (n.startswith("xl/worksheets/sheet") and n.endswith(".xml")):
            continue
        root = etree.fromstring(zf.read(n))
        for c in root.iter():
            if _lname(c.tag) != "c":
                continue
            ctype = c.get("t") or ""
            if ctype == "s":
                continue  # <v> 是 sharedStrings 索引，不重复计
            if ctype == "inlineStr":
                for el in c.iter():
                    if _lname(el.tag) == "t":
                        chars += len(el.text or "")
                continue
            for el in c:
                if _lname(el.tag) == "v":
                    chars += len((el.text or "").strip())

    return 0, chars


def _cell_text(c) -> str:
    """取单元格自身文本（与 _xlsx_counts 同口径，三种落点都认）。

    t="s" 的 <v> 是 sharedStrings 索引，不是文本，返回空串由调用方查表。
    """
    from lxml import etree  # noqa: F401  仅保证 lxml 可用；遍历用 iter 不依赖命名空间

    ctype = c.get("t") or ""
    if ctype == "s":
        return ""
    if ctype == "inlineStr":
        return "".join(el.text or "" for el in c.iter() if _lname(el.tag) == "t")
    for el in c:
        if _lname(el.tag) == "v":
            return (el.text or "").strip()
    return ""


def _xlsx_leading_text(zf: zipfile.ZipFile, limit: int) -> str:
    """按「工作簿顺序 + 行序 + 列序」取开头可见文本。

    nextclaw-mod 2026-11-27：旧实现只读 sharedStrings 且用裸正则，实测两处致命：
      1. xlsxwriter/openpyxl 常把文本写成 inlineStr，包内根本没有
         xl/sharedStrings.xml → 恒返回空串 → --expect-title 对一切 xlsx 假阴性
         （Q3 单价公式版 text_chars=33263 却 leading_text=""，门禁误杀真品）。
      2. sharedStrings 是「首次使用序」的去重池，不是阅读顺序；标题若先出现在
         别的 sheet，池首就可能是别的内容。
    故改为与 _xlsx_counts 相同的 lxml 口径，按 workbook.xml + rels 解析 sheet
    真实顺序逐格取文本；t="s" 查共享池，inlineStr/str/数值直接取。
    """
    from lxml import etree

    # 共享字符串池（可能不存在；富文本 <si> 内多个 <r><t> 需拼接）
    shared: list[str] = []
    if "xl/sharedStrings.xml" in zf.namelist():
        root = etree.fromstring(zf.read("xl/sharedStrings.xml"))
        for si in root:
            if _lname(si.tag) != "si":
                continue
            shared.append("".join(el.text or "" for el in si.iter()
                                  if _lname(el.tag) == "t"))

    # workbook.xml 的 sheet 顺序 + r:id → 实际 part 路径
    rid_to_target: dict[str, str] = {}
    if "xl/_rels/workbook.xml.rels" in zf.namelist():
        rels = etree.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
        for rel in rels:
            target = rel.get("Target") or ""
            if rel.get("TargetMode") == "External":
                continue
            target = target.lstrip("/")
            if not target.startswith("xl/"):
                target = "xl/" + target
            rid_to_target[rel.get("Id") or ""] = target

    ordered: list[str] = []
    if "xl/workbook.xml" in zf.namelist():
        wb = etree.fromstring(zf.read("xl/workbook.xml"))
        for sh in wb.iter():
            if _lname(sh.tag) != "sheet":
                continue
            rid = next((v for k, v in sh.attrib.items()
                        if _lname(k) == "id"), "")
            target = rid_to_target.get(rid)
            if target and target in zf.namelist():
                ordered.append(target)
    # rels 缺失/损坏时退回文件名自然序（sheet2 排在 sheet10 前）
    if not ordered:
        import re as _re

        def _key(n: str):
            m = _re.search(r"sheet(\d+)\.xml$", n)
            return (int(m.group(1)) if m else 0, n)

        ordered = sorted(
            (n for n in zf.namelist()
             if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")),
            key=_key,
        )

    parts: list[str] = []
    total = 0
    for name in ordered:
        root = etree.fromstring(zf.read(name))
        for row in root.iter():
            if _lname(row.tag) != "row":
                continue
            for c in row:
                if _lname(c.tag) != "c":
                    continue
                txt = _cell_text(c)
                if not txt and (c.get("t") or "") == "s":
                    v = next((el for el in c if _lname(el.tag) == "v"), None)
                    try:
                        idx = int((v.text or "").strip()) if v is not None else -1
                    except ValueError:
                        idx = -1
                    if 0 <= idx < len(shared):
                        txt = shared[idx]
                if txt:
                    parts.append(txt)
                    total += len(txt) + 1
                    if total >= limit:
                        return " ".join(parts).strip()
    return " ".join(parts).strip()


def _leading_text(zf: zipfile.ZipFile, family: str, limit: int = 400) -> str:
    """取包内前若干字符的可见文本，用于标题一致性断言。

    docx 取 word/document.xml 的 <w:t>；pptx 取第一张 slide；
    xlsx 按工作簿顺序逐格取（见 _xlsx_leading_text）。
    只需开头片段即可判「文件名说合同、内容却是公文」这类串写。
    """
    import re

    if family == "docx":
        xml = zf.read("word/document.xml").decode("utf-8", "replace")
        parts = re.findall(r"<w:t[^>]*>([^<]*)</w:t>", xml)
    elif family == "pptx":
        slides = sorted(n for n in zf.namelist()
                        if re.match(r"ppt/slides/slide\d+\.xml$", n))
        if not slides:
            return ""
        xml = zf.read(slides[0]).decode("utf-8", "replace")
        parts = re.findall(r"<a:t>([^<]*)</a:t>", xml)
    else:
        return _xlsx_leading_text(zf, limit)
    out = ""
    for p in parts:
        out += p + " "
        if len(out) >= limit:
            break
    return out.strip()


def main() -> int:
    ap = argparse.ArgumentParser(
        description="Assert minimum content volume in an OOXML package "
                    "(guards against empty-package false passes)."
    )
    ap.add_argument("path", help="Path to .docx / .pptx / .xlsx file")
    ap.add_argument("--min-parts", type=int, default=None)
    ap.add_argument("--min-paragraphs", type=int, default=None)
    ap.add_argument("--min-text-chars", type=int, default=None)
    # nextclaw-mod 2026-11-27：拦「产物串写」。实测事故：并行跑合同与公文两个任务，
    # 中间产物共用固定名 layout.html 互相覆盖，`软件外包服务合同.docx` 里装的是
    # 安全生产通知全文。结构与内容量都合法 → 三道门禁全过，废品照样交付。
    # --expect-title 传入期望标题的关键片段，命中首段文本才算通过。
    ap.add_argument("--expect-title", default=None,
                    help="Substring that MUST appear in the leading text "
                         "(guards against cross-task content mix-ups)")
    args = ap.parse_args()

    path = Path(args.path)

    def emit(passed, actual, reason=None):
        obj = {"passed": passed, "actual": actual}
        if reason is not None:
            obj["reason"] = reason
        print(json.dumps(obj, ensure_ascii=False))
        return 0 if passed else 1

    family = FAMILY_BY_EXT.get(path.suffix.lower())
    if family is None:
        print(
            json.dumps(
                {"passed": False, "reason": f"unsupported extension: {path.suffix!r} "
                 f"(expected one of {', '.join(sorted(FAMILY_BY_EXT))})",
                 "actual": {}},
                ensure_ascii=False,
            ),
            file=sys.stdout,
        )
        return 2

    if not path.is_file():
        print(
            json.dumps({"passed": False, "reason": f"file not found: {path}", "actual": {}},
                       ensure_ascii=False)
        )
        return 2

    d = DEFAULTS[family]
    min_parts = d["min_parts"] if args.min_parts is None else args.min_parts
    min_paras = d["min_paragraphs"] if args.min_paragraphs is None else args.min_paragraphs
    min_chars = d["min_text_chars"] if args.min_text_chars is None else args.min_text_chars

    # --- 1. zip 可开 ---------------------------------------------------
    try:
        zf = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as e:
        return emit(False, {"parts": 0, "paragraphs": 0, "text_chars": 0},
                    f"not a readable zip container: {e}")

    with zf:
        names = [n for n in zf.namelist() if not n.endswith("/")]
        actual = {"parts": len(names), "paragraphs": 0, "text_chars": 0}

        if actual["parts"] < min_parts:
            return emit(False, actual,
                        f"parts {actual['parts']} < min_parts {min_parts}")

        # 必须存在 [Content_Types].xml，否则不是 OPC 包
        if "[Content_Types].xml" not in zf.namelist():
            return emit(False, actual, "missing [Content_Types].xml (not an OPC package)")

        # --- 2/3. 内容量 ------------------------------------------------
        try:
            if family == "docx":
                paras, chars = _docx_counts(zf)
            elif family == "pptx":
                paras, chars = _pptx_counts(zf)
            else:
                paras, chars = _xlsx_counts(zf)
        except Exception as e:
            return emit(False, actual, f"cannot parse content parts: {type(e).__name__}: {e}")

        actual["paragraphs"] = paras
        actual["text_chars"] = chars

        if paras < min_paras:
            return emit(False, actual,
                        f"paragraphs {paras} < min_paragraphs {min_paras}")
        if chars < min_chars:
            return emit(False, actual,
                        f"text_chars {chars} < min_text_chars {min_chars}")

        # --- 4. 标题一致性（仅在显式传入 --expect-title 时生效）-----------
        if args.expect_title:
            try:
                head = _leading_text(zf, family)
            except Exception as e:
                return emit(False, actual,
                            f"cannot read leading text: {type(e).__name__}: {e}")
            actual["leading_text"] = head[:120]
            if args.expect_title not in head:
                return emit(False, actual,
                            f"expect_title {args.expect_title!r} not found in leading text "
                            f"{head[:80]!r} (possible cross-task content mix-up)")

    return emit(True, actual)


if __name__ == "__main__":
    sys.exit(main())