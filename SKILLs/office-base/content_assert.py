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
    4. 传了 --baseline 时：媒体/图形/图表 part 数与 cellimages 存在性
       相对原文件只增不减（见下）

--baseline <原文件>（仅 xlsx 族，docx/pptx 传了直接报错退出 2）：
    背景：WPS 表格的单元格图片存在 xl/cellimages.xml + xl/media/*，
    openpyxl / SheetJS 全量重写保存会静默丢掉这些 part，而 parts/文本
    字符数这些指标完全不掉 → 「图片全灭」仍能 passed:true。
    断言：media 文件数、xl/drawings/drawing*.xml 数、xl/charts/chart*.xml 数
    相对 baseline 均不得减少，且 baseline 有 cellimages.xml 时产物也必须仍有。
    任一减少 → passed:false，actual.baseline_diff 给出 baseline/actual 对比。
    计数口径由 xlsx_facts.py 统一提供，与 xlsx_probe.py 完全一致。
    可与 --min-parts / --expect-title 叠加，全部通过才算 PASS。

--expect-round-snapshots <json路径>（多轮产物存续检查，F-14 断言侧）：
    背景：多轮迭代任务每轮各产一份文件，实测事故（B4）：第 2 轮产物
    `_价格低于30.xlsx` 在后续轮次中被静默丢失，只剩第 1 轮文件，
    而单文件门禁只看最终件 → 丢失完全不可见。
    JSON 形如 {"rounds":[{"path":"...r1.xlsx","sha256":"可选"},
                        {"path":"...r2.xlsx"}],"final":"...r3.xlsx"}。
    检查：每轮登记路径必须存在（文件级）；给了 sha256 则校验；
    final 必须存在且为有效 zip。任一缺失/不符 → FAIL 项 code="ROUND_LOST"，
    exit 1，actual.round_snapshots 给出逐轮明细。
    不传该参数时行为完全不变。可与其余参数叠加。

主文档定位：
    docx -> word/document.xml
    pptx -> ppt/presentation.xml 中的 <p:sldIdLst> 引用的每个 slide*.xml 汇总
    xlsx -> xl/sharedStrings.xml 的 <t> 汇总（单元格文本实际存于此）
    其余扩展名 -> 报错，不做猜测

用法：
    python content_assert.py <file> [--min-parts N] [--min-paragraphs N] [--min-text-chars N]
                             [--expect-title TEXT] [--baseline <original.xlsx>]

输出：单行 JSON 到 stdout
    {"passed": true,  "actual": {"parts": .., "paragraphs": .., "text_chars": ..}}
    {"passed": false, "reason": "...", "actual": {...}}

退出码：0 通过 / 1 断言不达标 / 2 用法或文件错误
"""

import argparse
import hashlib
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


def _baseline_compare(zf, baseline_path: Path) -> tuple:
    """包完整性断言：产物相对 baseline 的图片/图形/图表 part 只增不减。

    返回 (ok, detail, reason)。detail 为 baseline/actual 对比明细，直接写进 JSON。
    计数口径来自 xlsx_facts（与 xlsx_probe.py 共用，避免两份口径漂移）。
    """
    from xlsx_facts import xlsx_facts

    with zipfile.ZipFile(baseline_path) as bzf:
        base = xlsx_facts(bzf)
    cur = xlsx_facts(zf)

    detail = {}
    for k in ("media_count", "drawings_count", "charts_count", "dispimg_cells"):
        detail[k] = {"baseline": base[k], "actual": cur[k]}
    detail["cellimages_part"] = {
        "baseline": base["cellimages_part"],
        "actual": cur["cellimages_part"],
    }

    lost = [
        f"{k} {cur[k]} < baseline {base[k]}"
        for k in ("media_count", "drawings_count", "charts_count")
        if cur[k] < base[k]
    ]
    if base["cellimages_part"] and not cur["cellimages_part"]:
        lost.append("cellimages.xml 存在，产物中已消失")
    if lost:
        return False, detail, (
            "package integrity regressed vs baseline: " + "; ".join(lost)
            + " (a full rewrite save (openpyxl/SheetJS) drops WPS cell images - "
            "use a part-preserving path)"
        )
    return True, detail, None


def _round_snapshots_check(spec_path: Path) -> tuple:
    """多轮产物存续检查（F-14 断言侧）。返回 (ok, detail, reason)。

    spec JSON: {"rounds":[{"path":"...","sha256":"可选"},...],"final":"..."}
    每轮路径必须存在；给 sha256 则校验；final 存在且为有效 zip。
    任一缺失/不符 → ok=False，detail 里逐条 code="ROUND_LOST"。
    """
    try:
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        return False, {}, f"cannot read round snapshots spec: {type(e).__name__}: {e}"

    rounds = spec.get("rounds")
    if not isinstance(rounds, list) or not rounds:
        return False, {}, "round snapshots spec: 'rounds' must be a non-empty list"

    detail = {"spec": str(spec_path), "rounds": [], "final": None}
    lost = []

    for i, r in enumerate(rounds):
        row = {"index": i, "path": (r or {}).get("path")}
        p = Path(row["path"]) if row["path"] else None
        if p is None or not p.is_file():
            row["exists"] = False
            row["code"] = "ROUND_LOST"
            lost.append(f"round[{i}] {row['path']} missing")
        else:
            row["exists"] = True
            want = (r or {}).get("sha256")
            if want:
                got = hashlib.sha256(p.read_bytes()).hexdigest()
                row["sha256"] = got
                if got.lower() != str(want).lower():
                    row["code"] = "ROUND_LOST"
                    lost.append(f"round[{i}] {row['path']} sha256 mismatch "
                                f"(expect {want}, got {got})")
        detail["rounds"].append(row)

    fin = spec.get("final")
    frow = {"path": fin}
    fp = Path(fin) if fin else None
    if fp is None or not fp.is_file():
        frow["exists"] = False
        frow["code"] = "ROUND_LOST"
        lost.append(f"final {fin} missing")
    else:
        frow["exists"] = True
        try:
            with zipfile.ZipFile(fp) as z:
                bad = z.testzip()
            if bad is not None:
                raise zipfile.BadZipFile(f"corrupt member: {bad}")
            frow["valid_zip"] = True
        except (zipfile.BadZipFile, OSError) as e:
            frow["valid_zip"] = False
            frow["code"] = "ROUND_LOST"
            lost.append(f"final {fin} not a valid zip: {e}")
    detail["final"] = frow

    if lost:
        return False, detail, "round snapshots lost: " + "; ".join(lost)
    return True, detail, None


def main() -> int:
    # nextclaw-mod 2026-12-02: GBK 控制台打印中文结果会 UnicodeEncodeError 假失败，统一 UTF-8。
    for _s in (sys.stdout, sys.stderr):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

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
    # nextclaw-mod 2026-11-27：拦「图片全灭」。WPS 把单元格图片放 xl/cellimages.xml +
    # xl/media，openpyxl/SheetJS 全量重写保存静默丢光（实测 738 张归零），而
    # parts/文本字符数一个不掉 → 上一版门禁照样 PASS。--baseline 传原文件，
    # 断言 media/drawings/charts 数只增不减、cellimages 存在性不退化。
    # 仅 xlsx 族有效（其余家族的图片落点在别处，本断言不覆盖，故直接报错而非放行）。
    ap.add_argument("--baseline", default=None, metavar="ORIG.xlsx",
                    help="xlsx-family only: original file to compare package "
                         "integrity against (media/drawings/charts must not decrease)")
    # nextclaw-mod 2026-12-01：拦「多轮产物静默丢失」（F-14 断言侧）。实测事故 B4：
    # 第 2 轮 _价格低于30.xlsx 丢失，单文件门禁只看最终件 → 完全不可见。
    # 传登记 JSON（rounds + final），逐轮核存在性/可选 sha256/final 有效 zip。
    ap.add_argument("--expect-round-snapshots", default=None, metavar="ROUNDS.json",
                    help="JSON registering per-round product paths (and final); "
                         "each must exist, optional sha256 verified, final must be "
                         "a valid zip. Missing -> FAIL code=ROUND_LOST")
    args = ap.parse_args()

    path = Path(args.path)

    def emit(passed, actual, reason=None, code=None):
        obj = {"passed": passed, "actual": actual}
        if reason is not None:
            obj["reason"] = reason
        if code is not None:
            obj["code"] = code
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

    # --baseline 只覆盖 xlsx 族的 part 布局（cellimages/media/drawings/charts）。
    # docx/pptx 的图片落在 word/media、ppt/media 且由 rels 引用，此处不做断言，
    # 明示报错好过静默忽略让调用方误以为「已做包完整性检查」。
    baseline_path = None
    if args.baseline is not None:
        if family != "xlsx":
            print(json.dumps({"passed": False,
                              "reason": f"--baseline is xlsx-family only; {path.suffix!r} "
                                        f"is {family}. Usage: content_assert.py "
                                        f"<file.xlsx> --baseline <original.xlsx>",
                              "actual": {}}, ensure_ascii=False))
            return 2
        baseline_path = Path(args.baseline)
        if not baseline_path.is_file():
            print(json.dumps({"passed": False,
                              "reason": f"baseline not found: {baseline_path}", "actual": {}},
                             ensure_ascii=False))
            return 2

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

        # --- 5. 包完整性 vs 原文件（仅 --baseline 时生效）------------------
        if baseline_path is not None:
            try:
                ok, detail, reason = _baseline_compare(zf, baseline_path)
            except Exception as e:
                return emit(False, actual,
                            f"cannot compare against baseline: {type(e).__name__}: {e}")
            actual["baseline_diff"] = detail
            if not ok:
                return emit(False, actual, reason)

    # --- 6. 多轮产物存续（仅 --expect-round-snapshots 时生效）-------------
    # 放在主文件检查之后：即使主文件本身合格，历史轮次产物丢失也必须拦下。
    if args.expect_round_snapshots is not None:
        spec_path = Path(args.expect_round_snapshots)
        if not spec_path.is_file():
            print(json.dumps({"passed": False,
                              "reason": f"round snapshots spec not found: {spec_path}",
                              "actual": {}}, ensure_ascii=False))
            return 2
        ok, detail, reason = _round_snapshots_check(spec_path)
        actual["round_snapshots"] = detail
        if not ok:
            return emit(False, actual, reason, code="ROUND_LOST")

    return emit(True, actual)


if __name__ == "__main__":
    sys.exit(main())