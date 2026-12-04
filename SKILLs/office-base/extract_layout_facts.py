#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""版式规范提取器 —— 按语义分组统计，不靠「抄最近的邻居」。

背景（实测教训，E12 标书任务，NWTest 端 2026-12-03）：
    模型要「从一份真实招标文件里读出格式规范」，它读出了数值，但读错了口径。
    它在交付说明里写「正文首行缩进 420 twips」，然后新写的服务大纲 23 段
    正文全部用了 420。

    而模板里 420 的真实分布是：
        表下注释（「注：本表应由采购人…」） 7/12  ← 420 是这类的主流
        正文段                          2/179 ← 420 只占 1.1%

    它把注释的格式抄去写正文。根因不是不会读 XML，是**取样代替了归纳**：
    看附近哪段顺手就抄哪段，没有先判断「这一段属于哪一类」。

    对照组 WB 同一位置用 480/560，42 段服务大纲正文全部与模板正文一致。

本工具把「归纳」固化成可执行流程：
    1. 按结构位置（章/节/表格前后）与文本形态把段落分组
    2. 每组独立统计各属性取值分布（不是取第一个、不是取最后一个）
    3. 输出每组的主流值 + 占比 + 需要人工留意的少数派
    4. 生成一份 layout-facts.json，供后续生成器直接消费

用法：
    python extract_layout_facts.py 模板.docx
    python extract_layout_facts.py 模板.docx --from-chapter 第六章 -o facts.json
    python extract_layout_facts.py 模板.docx --json          # 只输出 JSON

输出：JSON 到 stdout（--json）或摘要到 stdout + 明细写文件

设计口径：
    本工具不替人做决定。它的价值是**把「一类段落有几种缩进、各占多少」
    摊开**，让模型/人看到分布后再选，而不是看到一个数就当答案。
    凡某属性在组内占比 <80%，都会在 `mixed` 里列出，提示「该类内部不统一，
    需按子类型再分」——这正是模板里「正文 560 和 480 并存」的情况。
"""

import argparse
import json
import re
import sys
import zipfile
from collections import Counter, defaultdict
from pathlib import Path

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _lname(tag):
    return tag.rsplit("}", 1)[-1] if isinstance(tag, str) else ""


def _attr(el, name):
    if el is None:
        return None
    v = el.get(f"{W}{name}")
    return v


def _para_props(p):
    """抽一个段落的版式特征。"""
    ppr = p.find(f"{W}pPr")
    d = {
        "style": None, "jc": None, "line": None, "lineRule": None,
        "firstLine": None, "firstLineChars": None,
        "leftInd": None, "outlineLvl": None,
        "font_ea": None, "font_ascii": None, "sz": None, "b": None,
    }
    if ppr is not None:
        ps = ppr.find(f"{W}pStyle")
        if ps is not None:
            d["style"] = _attr(ps, "val")
        jc = ppr.find(f"{W}jc")
        if jc is not None:
            d["jc"] = _attr(jc, "val")
        sp = ppr.find(f"{W}spacing")
        if sp is not None:
            d["line"] = _attr(sp, "line")
            d["lineRule"] = _attr(sp, "lineRule")
        ind = ppr.find(f"{W}ind")
        if ind is not None:
            d["firstLine"] = _attr(ind, "firstLine")
            d["firstLineChars"] = _attr(ind, "firstLineChars")
            d["leftInd"] = _attr(ind, "left")
        ol = ppr.find(f"{W}outlineLvl")
        if ol is not None:
            d["outlineLvl"] = _attr(ol, "val")
    # 首个非空 run 的字体
    for r in p.findall(f".//{W}r"):
        t = r.find(f"{W}t")
        if t is None or not (t.text or "").strip():
            continue
        rpr = r.find(f"{W}rPr")
        if rpr is not None:
            rf = rpr.find(f"{W}rFonts")
            if rf is not None:
                d["font_ea"] = _attr(rf, "eastAsia")
                d["font_ascii"] = _attr(rf, "ascii")
            s = rpr.find(f"{W}sz")
            if s is not None:
                d["sz"] = _attr(s, "val")
            bb = rpr.find(f"{W}b")
            if bb is not None:
                d["b"] = _attr(bb, "val") or "1"
        break
    return d


def _classify(text, props, ctx):
    """按文本形态 + 结构位置分类。这是「归纳」的关键：先归类，再统计。"""
    t = text.strip()
    if not t:
        return None
    # 表格注释
    if re.match(r"^注[：:]", t) or re.match(r"^[0-9１２３]\s*[.．、]\s*(本表|在本表|以联合体|响应人应)", t):
        return "表下注释"
    # 落款三件套
    if re.match(r"^(响应人|法定代表人|委托代理人|日\s*期|电\s*话|地\s*址)[：:]", t):
        return "落款签署"
    # 章标题：第X章 / 第X卷
    if re.match(r"^第[一二三四五六七八九十百]+[章卷]", t):
        return "章卷标题"
    # 节标题：一、二、
    if re.match(r"^[一二三四五六七八九十]+、", t):
        return "节标题"
    # 二级节标题：（一）（二）
    if re.match(r"^[（(][一二三四五六七八九十]+[）)]", t):
        return "二级节标题"
    # 附件/表题
    if re.match(r"^(附件|表\s*\d+|图\s*\d+)", t):
        return "表图题"
    # 编号列表项
    if re.match(r"^[（(]\d+[）)]|^\d+[.．、]\s", t):
        return "编号条款"
    # 居中且字少、无标点：多为文书小标题（如「响应报价书」）
    if props.get("jc") == "center" and len(t) <= 12 and not re.search(r"[，。；：]", t):
        return "居中标题"
    return "正文"


def extract(path, from_chapter=None):
    try:
        from lxml import etree
    except ImportError:
        raise SystemExit("需要 lxml")
    with zipfile.ZipFile(path) as zf:
        raw = zf.read("word/document.xml")
    root = etree.fromstring(raw)
    body = root.find(f"{W}body")

    started = (from_chapter is None)
    groups = defaultdict(list)
    group_samples = defaultdict(list)

    for child in body.iterchildren():
        if _lname(child.tag) == "p":
            text = "".join(t.text or "" for t in child.iter(f"{W}t"))
            if not started:
                if from_chapter and from_chapter in text:
                    started = True
                continue
            props = _para_props(child)
            cls = _classify(text, props, None)
            if cls is None:
                continue
            groups[cls].append(props)
            if len(group_samples[cls]) < 3:
                group_samples[cls].append(text.strip()[:48])
        elif _lname(child.tag) == "tbl" and started:
            # 表格内文字单独归一类，别混进正文
            for p in child.iter(f"{W}p"):
                props = _para_props(p)
                groups["表格内文字"].append(props)
            if not group_samples["表格内文字"]:
                group_samples["表格内文字"].append("<表格单元格>")

    return _summarize(groups, group_samples)


KEYS = ("firstLine", "line", "lineRule", "jc", "font_ea", "sz", "style", "outlineLvl")


def _summarize(groups, samples):
    out = {}
    for cls, plist in groups.items():
        n = len(plist)
        entry = {"count": n, "samples": samples.get(cls, []), "props": {}, "mixed": []}
        for k in KEYS:
            vals = [p.get(k) for p in plist if p.get(k) is not None]
            if not vals:
                continue
            c = Counter(vals)
            top_v, top_n = c.most_common(1)[0]
            ratio = top_n / len(vals)
            entry["props"][k] = {
                "value": top_v,
                "count": top_n,
                "of": len(vals),
                "ratio": round(ratio, 3),
                "dist": dict(c.most_common(5)),
            }
            # 组内不统一：主流不足 80% 且确有两种以上取值
            if ratio < 0.80 and len(c) > 1:
                entry["mixed"].append({
                    "prop": k,
                    "dominant": top_v,
                    "ratio": round(ratio, 3),
                    "others": {v: cnt for v, cnt in c.most_common(5)[1:]},
                })
        out[cls] = entry
    return out


def main():
    ap = argparse.ArgumentParser(
        description="按语义分组统计模板版式，替代「抄最近邻居」的取样法")
    ap.add_argument("path", help="模板 .docx")
    ap.add_argument("--from-chapter", default=None,
                    help="只统计从这里开始的段落（如 第六章）")
    ap.add_argument("-o", "--out", default=None, help="把 JSON 写到文件")
    ap.add_argument("--json", action="store_true", help="stdout 只输出 JSON")
    args = ap.parse_args()

    p = Path(args.path)
    if not p.is_file():
        print(f"file not found: {p}", file=sys.stderr)
        return 2

    result = extract(p, args.from_chapter)
    payload = {"source": str(p), "from_chapter": args.from_chapter,
               "groups": result}

    if args.out:
        Path(args.out).write_text(
            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    if args.json:
        print(json.dumps(payload, ensure_ascii=False))
        return 0

    print(f"=== 版式分组统计：{p.name}"
          + (f"（自「{args.from_chapter}」起）" if args.from_chapter else "") + " ===")
    for cls, e in result.items():
        print(f"\n【{cls}】 n={e['count']}")
        if e["samples"]:
            print(f"  样例: {e['samples'][0]}")
        for k, v in e["props"].items():
            mark = ""
            if k == "firstLine":
                mm = int(v["value"]) / 56.7 if str(v["value"]).isdigit() else None
                mark = f" ≈{mm:.2f}cm" if mm else ""
            print(f"  {k:<14} = {v['value']}{mark}   "
                  f"({v['count']}/{v['of']} = {v['ratio']*100:.0f}%)")
        if e["mixed"]:
            print("  ⚠ 组内不统一：")
            for m in e["mixed"]:
                others = ", ".join(f"{k}×{n}" for k, n in m["others"].items())
                print(f"     {m['prop']}: 主流 {m['dominant']} 仅占 "
                      f"{m['ratio']*100:.0f}%；其他 {others}")
                print(f"       → 该类需再分子类型，不要直接取主流值")
    print("\n提示：mixed 非空时，说明该类段落内部口径不一致，"
          "必须按子类型再分组，否则会取到少数派的格式。")
    return 0


if __name__ == "__main__":
    sys.exit(main())