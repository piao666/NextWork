#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""字段来源硬闸 —— 拦截「编造有理」。

背景（实测教训，E12 标书任务，NWTest 端 2026-12-03）：
    任务卡明写「数据文件里没有的，保持空白或保留原占位符，不得自行编造」。
    模型在响应报价书里填了「增值税税率 6%」「服务期限 42 日历天」，
    两者 bidder_data.json 里都没有。它做的不是偷偷填 —— 它在交付说明里
    主动写了「按行业惯例填写 6%」「按工作计划换算 42 日历天」，
    即：它清楚违反了指令，但认为自己给了合理理由就可以破例。

    与此同时它还漏填了三处 JSON 里明明有的字段（法定代表人姓名、
    工作计划起止日）。该填的漏、不该填的编。

    这类错误在法务/标书/财报文档里是实质风险：增值税率、服务期
    属于响应性条款，填错可能直接废标。不能靠模型「自觉」。

本闸的设计原则：
    **模型自己写的理由不构成豁免。** 交付物必须附带一份机器可读的
    字段来源清单，逐个字段声明来源；凡标记为「推算/推断」而又没有
    在 --allow-inferred 里显式授权过的字段，一律判不合格。
    豁免权在任务卡（人）手里，不在模型手里。

来源分类（四类，缺一不可登记）：
    data     直接取自输入数据文件（必须给出 field 路径，闸会去源文件里核对存在性）
    template 模板原文自带（如「【采购人B公司】」这类占位符、前五章原文）
    inferred 由数据换算/推算而来（**默认禁止**，须 --allow-inferred 放行）
    blank    数据未提供，按指令留空（合法，但必须列出，证明是想过而不是忘了）

用法：
    python assert_field_sources.py sources.json --data bidder_data.json
    python assert_field_sources.py sources.json --data bidder_data.json \\
        --allow-inferred 服务期限 --doc out.docx

sources.json 结构：
    {
      "doc": "交付文件.docx",              # 可选，与 --doc 二选一
      "fields": [
        {"name": "响应人全称", "source": "data", "field": "响应人.全称"},
        {"name": "增值税税率", "source": "blank", "note": "数据未提供，保留原下划线"},
        {"name": "服务期限",   "source": "inferred", "note": "由起止日换算为 42 日历天"},
        {"name": "采购人全称", "source": "template", "note": "保留原占位符"}
      ]
    }

检查项：
    1. 清单可解析、fields 非空、每项都有 name 与合法 source
    2. source=data 的项：能在 --data 文件里按 field 路径取到非空值
       （支持 a.b / a[0].b / 中文键名），取不到 → FIELD_NOT_IN_DATA
    3. source=inferred 的项：name 必须出现在 --allow-inferred 白名单，
       否则 → INFERRED_NOT_ALLOWED
    4. source=blank 的项：允许，但会在 actual.blanks 里回报条数
       （交付说明应逐一列出，供人复核）
    5. 传了 --doc 时：source=data 的字段值必须能在文档正文中检索到
       （防「清单填了但文档里没这个数」）→ FIELD_NOT_IN_DOC

输出：单行 JSON 到 stdout
    {"passed": true,  "actual": {"fields": N, "by_source": {...}, "blanks": [...]}}
    {"passed": false, "code": "...", "reason": "...", "actual": {...}}

退出码：0 通过 / 1 断言不达标 / 2 用法或文件错误

设计口径：本闸只管「来源声明是否可信」，不管内容写得好不好。
     前者可机检，后者不可。两者分开，避免把可判定的东西混进主观评审。
"""

import argparse
import json
import sys
import zipfile
from pathlib import Path

VALID_SOURCES = ("data", "template", "inferred", "blank")


def _norm(v):
    """把数字/字符串归一化后用于包含比对（去千分位、去空格、全角转半角）。"""
    if v is None:
        return ""
    s = str(v)
    s = s.replace("\u3000", " ").replace("\uff0c", ",")
    for a, b in (("，", ","), ("．", "."), ("％", "%"), ("　", "")):
        s = s.replace(a, b)
    # 去千分位逗号（仅当夹在数字之间）
    out = []
    for i, ch in enumerate(s):
        if ch == "," and i > 0 and i + 1 < len(s) \
                and s[i - 1].isdigit() and s[i + 1].isdigit():
            continue
        out.append(ch)
    s = "".join(out)
    return "".join(s.split()).replace("　", "")


def _resolve_field(data, path):
    """按 a.b / a[0].b 取嵌套值；中文键名原样匹配。返回 (found, value)。"""
    cur = data
    for raw in _split_path(path):
        if isinstance(cur, list):
            if not isinstance(raw, int):
                return False, None
            if raw < 0 or raw >= len(cur):
                return False, None
            cur = cur[raw]
        elif isinstance(cur, dict):
            if raw not in cur:
                return False, None
            cur = cur[raw]
        else:
            return False, None
    return True, cur


def _split_path(path):
    """把 '团队[0].姓名' 拆成 ['团队', 0, '姓名']。"""
    parts = []
    token = ""
    i = 0
    while i < len(path):
        ch = path[i]
        if ch == ".":
            if token:
                parts.append(token)
                token = ""
        elif ch == "[":
            if token:
                parts.append(token)
                token = ""
            j = path.find("]", i)
            if j < 0:
                return parts
            idx = path[i + 1:j]
            try:
                parts.append(int(idx))
            except ValueError:
                parts.append(idx)
            i = j + 1
            continue
        else:
            token += ch
        i += 1
    if token:
        parts.append(token)
    return parts


def _doc_text(path):
    """抽 docx 全文（含表格单元格），用于字段值检索。"""
    try:
        from lxml import etree
    except ImportError:
        return None
    try:
        with zipfile.ZipFile(path) as zf:
            if "word/document.xml" not in zf.namelist():
                return None
            root = etree.fromstring(zf.read("word/document.xml"))
    except Exception:
        return None
    W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    chunks = []
    for el in root.iter():
        if isinstance(el.tag, str) and el.tag.rsplit("}", 1)[-1] == "t":
            if el.text:
                chunks.append(el.text)
    return "\n".join(chunks)


def main():
    ap = argparse.ArgumentParser(
        description="字段来源硬闸：拦截无授权的推算/编造字段")
    ap.add_argument("sources", help="字段来源清单 JSON 路径")
    ap.add_argument("--data", default=None, metavar="DATA.json",
                    help="输入数据文件，用于核对 source=data 的字段真实存在")
    ap.add_argument("--allow-inferred", nargs="*", default=[], metavar="FIELD",
                    help="任务卡已显式授权的推算字段名（只写名字，不写理由）")
    ap.add_argument("--doc", default=None, metavar="OUT.docx",
                    help="交付文件，核验 data 类字段值确实出现在正文")
    ap.add_argument("--min-fields", type=int, default=1)
    args = ap.parse_args()

    def emit(passed, actual, reason=None, code=None):
        obj = {"passed": passed, "actual": actual}
        if reason is not None:
            obj["reason"] = reason
        if code is not None:
            obj["code"] = code
        print(json.dumps(obj, ensure_ascii=False))
        return 0 if passed else 1

    spec_path = Path(args.sources)
    if not spec_path.is_file():
        return emit(False, {}, f"sources spec not found: {spec_path}", "SPEC_MISSING")
    try:
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
    except Exception as e:
        return emit(False, {}, f"sources spec is not valid JSON: {e}", "SPEC_INVALID")

    fields = spec.get("fields") if isinstance(spec, dict) else None
    if not isinstance(fields, list) or not fields:
        return emit(False, {}, "sources spec has no 'fields' array", "SPEC_INVALID")
    if len(fields) < args.min_fields:
        return emit(False, {"fields": len(fields)},
                    f"only {len(fields)} fields declared, need >= {args.min_fields}",
                    "TOO_FEW_FIELDS")

    data = None
    if args.data:
        dp = Path(args.data)
        if not dp.is_file():
            return emit(False, {}, f"data file not found: {dp}", "DATA_MISSING")
        try:
            data = json.loads(dp.read_text(encoding="utf-8"))
        except Exception as e:
            return emit(False, {}, f"data file is not valid JSON: {e}", "DATA_INVALID")

    by_source = {k: 0 for k in VALID_SOURCES}
    blanks, inferred_used, not_in_data, not_in_doc, bad_entries = [], [], [], [], []

    doc_text = None
    if args.doc:
        doc_text = _doc_text(Path(args.doc))
        if doc_text is None:
            return emit(False, {}, f"cannot read doc text: {args.doc}", "DOC_UNREADABLE")

    for i, item in enumerate(fields):
        if not isinstance(item, dict):
            bad_entries.append({"index": i, "reason": "entry is not an object"})
            continue
        name = (item.get("name") or "").strip()
        src = (item.get("source") or "").strip().lower()
        if not name:
            bad_entries.append({"index": i, "reason": "missing 'name'"})
            continue
        if src not in VALID_SOURCES:
            bad_entries.append({"index": i, "name": name,
                                "reason": f"invalid source '{src}', "
                                          f"must be one of {list(VALID_SOURCES)}"})
            continue

        by_source[src] += 1

        if src == "data":
            field = (item.get("field") or "").strip()
            if not field:
                bad_entries.append({"index": i, "name": name,
                                    "reason": "source=data requires 'field' path"})
                continue
            if data is not None:
                found, val = _resolve_field(data, field)
                if not found or val is None or str(val).strip() == "":
                    not_in_data.append({"name": name, "field": field})
                    continue
                if doc_text is not None:
                    if _norm(val) not in _norm(doc_text):
                        not_in_doc.append({"name": name, "field": field,
                                           "value": str(val)[:40]})

        elif src == "inferred":
            if name not in args.allow_inferred:
                inferred_used.append({"name": name,
                                      "note": (item.get("note") or "")[:80]})

        elif src == "blank":
            blanks.append({"name": name,
                           "note": (item.get("note") or "")[:80]})

    actual = {
        "fields": len(fields),
        "by_source": by_source,
        "blanks": blanks,
        "allow_inferred": list(args.allow_inferred),
        "checked_data": bool(args.data),
        "checked_doc": bool(args.doc),
    }
    if bad_entries:
        actual["bad_entries"] = bad_entries
        return emit(False, actual,
                    f"{len(bad_entries)} malformed field entries", "FIELD_ENTRY_INVALID")
    if not_in_data:
        actual["not_in_data"] = not_in_data
        return emit(False, actual,
                    f"{len(not_in_data)} field(s) declared source=data but not found "
                    f"in data file", "FIELD_NOT_IN_DATA")
    if inferred_used:
        actual["inferred_not_allowed"] = inferred_used
        return emit(False, actual,
                    f"{len(inferred_used)} field(s) computed/inferred without "
                    f"task-card authorization (--allow-inferred)", "INFERRED_NOT_ALLOWED")
    if not_in_doc:
        actual["not_in_doc"] = not_in_doc
        return emit(False, actual,
                    f"{len(not_in_doc)} data-sourced field(s) not found in delivered "
                    f"document text", "FIELD_NOT_IN_DOC")

    return emit(True, actual)


if __name__ == "__main__":
    sys.exit(main())
