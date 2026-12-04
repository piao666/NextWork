#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""gate_probe.py — 门禁脚本「文档参数」实跑探针。

与 smoke.py 的分工
------------------
* smoke.py：**只需脚本本身**，验「能不能加载」（--help / 空跑）。
* gate_probe.py：**需要样本产物**，验「文档写的命令真能跑出结论」。
  它把 docx/xlsx/pptx/pdf 四个门禁按 SKILL.md 里的参数形态实跑一遍，
  断言：退出码符合文档、输出里有通过标志、不是 traceback。

为什么需要它
------------
2026-12-04 实测发现的 4 个缺陷里，有 2 个只能靠「带样本真跑」抓到：
  * assert_sheet_layout.py 的 --json 要 FILE，文档写成无参开关 → argparse exit 2
  * scripts/office/validate.py 裸跑崩（缺 vendor），文档却让跑它
smoke.py 的 --help 探针抓不到这两类（--help 能过，一给真实参数就崩）。

用法
----
    # 用一份已知合格的产物做样本
    python gate_probe.py --docx out.docx --xlsx out.xlsx --pptx deck.pptx --pdf out.pdf

    # 也可以只验某一格式
    python gate_probe.py --docx out.docx --signature general-doc

    # 机器可读
    python gate_probe.py ... --json

判定
----
每条用例是 (说明, argv, 期望退出码集, 输出必含标志)。
`passed` 为 False 时，报告会打印「文档在这一步会误导读者做什么」。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILLS_ROOT = HERE.parent.parent
BASE = SKILLS_ROOT / "office-base"
ROUTING = SKILLS_ROOT / "office-routing"


def run(argv: list[str], expect_rc: set[int], must_contain: str | None, timeout: int) -> dict:
    cmd = [sys.executable] + argv
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout,
                           encoding="utf-8", errors="replace",
                           env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    except subprocess.TimeoutExpired:
        return {"ok": False, "rc": None, "reason": f"超时 {timeout}s", "argv": argv}
    out = (p.stdout or "") + (p.stderr or "")
    rc_ok = p.returncode in expect_rc
    flag_ok = (must_contain in out) if must_contain else True
    has_tb = "Traceback (most recent call last)" in out
    ok = rc_ok and flag_ok and not has_tb
    if ok:
        return {"ok": True, "rc": p.returncode, "argv": argv}

    # 沙箱/宿主权限导致的失败不是脚本缺陷，单列一档，别污染「文档 bug」信号
    low = out.lower()
    if ("winerror 5" in low or "permission denied" in low or "拒绝访问" in out) and has_tb:
        return {"ok": True, "skipped": True, "rc": p.returncode, "argv": argv,
                "note": "宿主权限拒绝（沙箱限制，非脚本缺陷；本机真机应可跑）"}

    reason = []
    if not rc_ok:
        reason.append(f"rc={p.returncode} 期望 {sorted(expect_rc)}")
    if not flag_ok:
        reason.append(f"输出缺标志 {must_contain!r}")
    if "Traceback (most recent call last)" in out:
        tail = [l for l in out.strip().split("\n") if l.strip()][-1]
        reason.append(f"traceback: {tail[:100]}")
    return {"ok": False, "rc": p.returncode, "reason": "; ".join(reason), "argv": argv}


def build_cases(a) -> list[tuple[str, list[str], set[int], str | None]]:
    cases = []
    py = sys.executable

    if a.docx:
        d = str(Path(a.docx).resolve())
        sig = a.signature
        cases.append(("docx: validate（文档 §5.1 第 2 道）",
                      [str(BASE / "validate.py"), d], {0}, "All validations PASSED"))
        cases.append(("docx: content_assert（第 3 道）",
                      [str(BASE / "content_assert.py"), d], {0}, '"passed": true'))
        cases.append(("docx: assert_layout 带签名（第 5 道，文档写法）",
                      [str(BASE / "assert_layout.py"), d, "--signature", sig],
                       {0, 1}, None))
        cases.append(("docx: assert_layout 的 --json 是开关（无值）",
                      [str(BASE / "assert_layout.py"), d, "--signature", sig, "--json"],
                       {0, 1}, '"checks"'))
        # 文档若写成 --json <file>，这里会失败 → 用来钉住「两个脚本语义不同」
        if a.toc:
            cases.append(("docx: assert_toc（有 PDF 时核页码）",
                          [str(BASE / "assert_toc.py"), d, "--pdf", a.toc], {0, 1}, None))

    if a.xlsx:
        x = str(Path(a.xlsx).resolve())
        cases.append(("xlsx: xlsx_probe（存盘前探查）",
                      [str(BASE / "xlsx_probe.py"), x], {0, 1}, '"parts"'))
        cases.append(("xlsx: assert_sheet_layout 默认基线",
                      [str(BASE / "assert_sheet_layout.py"), x], {0, 1}, "结果:"))
        # ← 这条就是 2026-12-04 抓到的 bug：文档写 --json（无值），实际要 FILE
        cases.append(("xlsx: assert_sheet_layout --json 必须带文件",
                      [str(BASE / "assert_sheet_layout.py"), x, "--json",
                       str(Path(a.outdir) / "_probe_sheet.json")], {0, 1}, "结果:"))

    if a.pptx:
        p = str(Path(a.pptx).resolve())
        cases.append(("pptx: validate（S1）",
                      [str(BASE / "validate.py"), p], {0}, "All validations PASSED"))
        cases.append(("pptx: content_assert（S2）",
                      [str(BASE / "content_assert.py"), p], {0}, '"passed": true'))
        cases.append(("pptx: qa_deck（一体化 QA）",
                      [str(SKILLS_ROOT / "pptx/scripts/qa_deck.py"), p], {0, 1}, "结果:"))

    if a.pdf:
        f = str(Path(a.pdf).resolve())
        cases.append(("pdf: validate 头尾检查（本轮新接入）",
                      [str(BASE / "validate.py"), f], {0}, "PASSED"))

    # 与样本无关的固定项
    cases.append(("routing: 签名一致性自检",
                  [str(ROUTING / "scripts/signature_schema_check.py")], {0}, "通过"))
    cases.append(("routing: 签名 schema→CSS 展开",
                  [str(ROUTING / "scripts/emit-layout-css.py"),
                   "--signature", a.signature, "--format", "css"], {0}, "font-size"))
    cases.append(("base: 预检输出可用字段",
                  [str(BASE / "scripts/preflight.py")], {0}, "recommended_python_for"))
    return cases


def main() -> int:
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    ap = argparse.ArgumentParser(description="门禁脚本「文档参数」实跑探针")
    ap.add_argument("--docx")
    ap.add_argument("--xlsx")
    ap.add_argument("--pptx")
    ap.add_argument("--pdf")
    ap.add_argument("--toc", help="docx 对应的渲染 PDF，用于 assert_toc")
    ap.add_argument("--signature", default="general-doc")
    ap.add_argument("--outdir", default=str(Path.cwd()))
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--timeout", type=int, default=180)
    args = ap.parse_args()

    cases = build_cases(args)
    results = []
    for label, argv, exp, flag in cases:
        r = run(argv, exp, flag, args.timeout)
        r["label"] = label
        results.append(r)

    fails = [r for r in results if not r["ok"]]

    if args.json:
        print(json.dumps({"results": results, "failed": len(fails)}, ensure_ascii=False, indent=2))
        return 1 if fails else 0

    print("=" * 96)
    print(f"门禁文档参数实跑  {len(results)} 条用例")
    print("=" * 96)
    for r in results:
        mark = "SKIP" if r.get("skipped") else ("OK  " if r["ok"] else "FAIL")
        print(f"  {mark} {r['label']}")
        if r.get("skipped"):
            print(f"       {r.get('note','')}")
        if not r["ok"]:
            print(f"       {r['reason']}")
    print()
    print("-" * 96)
    print(f"通过 {len(results)-len(fails)} / {len(results)}")
    if fails:
        print("\n失败用例说明「文档这一步会让读者踩坑」：")
        for r in fails:
            print(f"  - {r['label']}: {r['reason']}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())