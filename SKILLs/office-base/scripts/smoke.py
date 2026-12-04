#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""smoke.py — Skill 脚本可执行性冒烟测试（文档-实现一致性）。

为什么要它
----------
SKILL.md 里写的命令，靠 grep / 读代码都验不出「能不能跑」。实测过的三类致命偏差：
  1. 文档写 `--json` 无值，脚本要求 `--json FILE`（argparse exit 2）
  2. 文档让跑 `scripts/office/validate.py`，该副本无 vendor/，裸跑 ModuleNotFoundError
  3. 文档说「Pillow 缺失所以不可用」，实测 PIL 可用，真正崩点是 soffice 的 AF_UNIX

本脚本只做一件事：**把每个脚本按它该有的方式真跑一遍，记录退出码与失败首因**，
再与 `--baseline` 里的「上次已知状态」比对。新增崩溃 = 回归，直接非零退出。

用法
----
    # 用随包 Python 跑（必须，系统 Python 缺包会造成假失败）
    resources/python-win/python.exe SKILLs/office-base/scripts/smoke.py

    # 只跑某几个技能
    ... smoke.py --only pptx,xlsx

    # 更新基线（确认新状态是对的之后）
    ... smoke.py --update

    # 机器可读
    ... smoke.py --json

判定口径（重要）
----------------
每个脚本有一个「探针」——一条无害且能验证它可加载的命令。按脚本类型选：
  * argparse 脚本  → `--help`（能进 argparse 就说明 import 全部通过）
  * 位置参数脚本    → 不带参数（应打印 usage 并 exit 2；这也算「可加载」）
  * 自带 CLI 的模块 → `--help` 或 空跑

**退出码不是唯一判据**：`--help` 因 argparse 缺失而 exit 2，与「import 崩了」exit 1
必须区分。故失败时解析 traceback 末行，归类到：
  OK / NEEDS_BOOTSTRAP（缺 sys.path 引导）/ MISSING_DEP（缺三方包）/ NO_HELP / OTHER
只有 OK 与 NEEDS_BOOTSTRAP 是「文档该写引导写法」的状态；
MISSING_DEP 是「真装不上，文档应标注不可用」；OTHER 是待查异常。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
SKILLS_ROOT = HERE.parent.parent  # SKILLs/
BASELINE = HERE / "smoke-baseline.json"

# ---------------------------------------------------------------- 探针定义
# 探针不写死 `--help`：不同脚本的 CLI 形态不同，硬写会造成「本来就没 --help」的假失败。
# 规则（按脚本源码自动选）：
#   * 用了 argparse          → `--help`（能进 argparse 即证明 import 全通）
#   * 没用 argparse（裸 sys.argv）→ 空跑，接受任何退出码（只要不是 traceback）
#   * 有 `--selftest` 类自检 → 优先用它（比 --help 更能证明真的能跑）
# 每个条目：[相对路径, 探针参数 or None(自动), 期望退出码集合 or None(任意), 说明]
SCRIPTS = [
    # ── office-base 门禁（文档承诺「可直连」）──
    ("office-base/validate.py",              ["--help"], {0}, "docx/pptx/xlsx/pdf 统一校验"),
    ("office-base/normalize_ooxml.py",       [],         None, "子元素序归一化（无参数校验，裸跑必 IndexError）"),
    ("office-base/content_assert.py",        ["--help"], {0}, "内容量断言"),
    ("office-base/assert_layout.py",         ["--help"], {0}, "docx 版式门禁"),
    ("office-base/assert_sheet_layout.py",   ["--help"], {0}, "xlsx 版式门禁"),
    ("office-base/assert_toc.py",            ["--help"], {0}, "目录门禁"),
    ("office-base/assert_render_geometry.py", ["--help"], {0}, "渲染几何验收"),
    ("office-base/assert_field_sources.py",  ["--help"], {0}, "字段来源闸"),
    ("office-base/assert_delivery_claims.py", ["--help"], {0}, "交付声明闸"),
    ("office-base/extract_layout_facts.py",  ["--help"], {0}, "模板版式提取"),
    ("office-base/xlsx_probe.py",            None,       None, "xlsx 探查"),
    ("office-base/geometry.py",              ["--help"], {0}, "几何库（import 用）"),

    # ── office-base 预检 / 渲染 ──
    ("office-base/scripts/preflight.py",     ["--help"], {0}, "环境预检（唯一权威）"),

    # ── office-routing 签名链 ──
    ("office-routing/scripts/apply-signature.py",    ["--help"], {0}, "六类版式补丁"),
    ("office-routing/scripts/emit-layout-css.py",    ["--help"], {0}, "签名展开为 CSS"),
    ("office-routing/scripts/signature_loader.py",   ["--help"], {0, 1}, "签名加载（库）"),
    ("office-routing/scripts/signature_schema_check.py", [],    {0}, "签名一致性自检"),
    ("office-routing/scripts/signature_loader_test.py", [],     {0}, "签名加载单测"),

    # ── pptx ──
    ("pptx/scripts/qa_deck.py",              ["--help"], {0}, "PPT 一体化 QA"),
    ("pptx/scripts/qa_deck_selftest.py",     [],         {0}, "QA 自测"),
    ("pptx/scripts/add_slide.py",            ["--help"], {0}, "复制/新建幻灯片"),
    ("pptx/scripts/clean.py",                ["--help"], {0}, "清理孤儿部件"),
    ("pptx/scripts/thumbnail.py",            ["--help"], {0}, "缩略图（依赖 soffice）"),
    ("pptx/scripts/slide_text.py",           None,       None, "导文本（依赖 python-pptx）"),

    # ── xlsx ──
    ("xlsx/scripts/fix_image_anchors.py",    ["--help"], {0}, "图片锚点后处理"),
    ("xlsx/scripts/recalc.py",               None,       None, "上游 recalc（依赖 soffice）"),
]


def pick_probe(path: Path, declared: list[str] | None, expected: set | None):
    """按源码特征决定探针。declared 为准；None 表示自动。"""
    if declared is not None:
        return declared, expected
    try:
        src = path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return [], None
    if "argparse" in src or "add_argument" in src:
        return ["--help"], {0}
    # 裸 sys.argv 脚本：空跑，任何退出码都接受（判据是「有没有 traceback」）
    return [], None


def classify(rc: int, stdout: str, stderr: str, expected: set | None) -> tuple[str, str]:
    """返回 (状态, 首因)。状态五档见模块 docstring。

    expected=None 表示「探针是空跑，退出码无约束」——此时唯一判据是**有没有 traceback**。
    """
    blob = (stdout + "\n" + stderr).strip()
    last = ""
    for line in reversed(blob.split("\n")):
        if line.strip():
            last = line.strip()
            break

    low = blob.lower()
    has_tb = "traceback (most recent call last)" in low

    # 优先判 import 类崩溃（这是最值得归因的一类）
    if "modulenotfounderror" in low:
        mod = ""
        for line in blob.split("\n"):
            if "ModuleNotFoundError" in line and "'" in line:
                mod = line.split("'")[1] if line.count("'") >= 2 else ""
                break
        local = list(SKILLS_ROOT.rglob(f"{mod}.py")) if mod else []
        pkg = list(SKILLS_ROOT.rglob(f"{mod}")) if mod else []
        if local or pkg:
            return "NEEDS_BOOTSTRAP", f"缺 sys.path 引导：{mod}"
        return "MISSING_DEP", f"缺三方包：{mod}"

    if "no attribute 'af_unix'" in low:
        return "MISSING_DEP", "soffice wrapper 在 Windows 崩（AF_UNIX）"

    if expected is None:
        # 空跑探针：只要不是 traceback 就算能加载
        if has_tb:
            return "OTHER", last[:160]
        return "OK", last[:160] or "(空跑无输出)"

    if rc in expected:
        return "OK", last[:160]

    if "does not exist" in low and "help" in low:
        return "NO_HELP", last[:160]
    if "usage:" in low:
        return "OTHER", f"usage 但 rc={rc}"

    return "OTHER", last[:160]


def run_one(rel: str, declared: list[str] | None, expected: set | None, timeout: int) -> dict:
    path = SKILLS_ROOT / rel
    if not path.is_file():
        return {"script": rel, "status": "ABSENT", "detail": "文件不存在", "rc": None}
    probe, exp = pick_probe(path, declared, expected)
    if exp is None:
        exp = None  # 空跑探针，退出码不约束
    cmd = [sys.executable, str(path)] + probe
    try:
        p = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=timeout, encoding="utf-8", errors="replace",
                           cwd=str(path.parent),
                           env={**os.environ,
                                "PYTHONIOENCODING": "utf-8",
                                # 让脚本的临时目录落到脚本同级，绕开沙箱对系统 Temp 的拒绝
                                "TMPDIR": str(path.parent),
                                "TEMP": str(path.parent),
                                "TMP": str(path.parent)})
    except subprocess.TimeoutExpired:
        return {"script": rel, "status": "TIMEOUT", "detail": f">{timeout}s", "rc": None}
    status, detail = classify(p.returncode, p.stdout or "", p.stderr or "", exp)
    # 沙箱/宿主权限导致的失败：不是脚本问题，单列一档避免污染回归信号
    blob = ((p.stdout or "") + (p.stderr or "")).lower()
    if status in ("OTHER", "MISSING_DEP") and (
        "winerror 5" in blob or "permission denied" in blob
        or "拒绝访问" in (p.stdout or "") + (p.stderr or "")
    ):
        status, detail = "ENV_LIMIT", "宿主权限拒绝（沙箱限制，非脚本缺陷）"
    return {"script": rel, "status": status, "detail": detail, "rc": p.returncode,
            "probe": " ".join(probe) or "(空跑)"}


def main() -> int:
    for s in (sys.stdout, sys.stderr):
        try:
            s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    ap = argparse.ArgumentParser(description="Skill 脚本可执行性冒烟测试")
    ap.add_argument("--only", help="只跑这些前缀，逗号分隔（如 pptx,xlsx）")
    ap.add_argument("--update", action="store_true", help="把当前状态写成新基线")
    ap.add_argument("--json", action="store_true", help="只输出 JSON")
    ap.add_argument("--timeout", type=int, default=90)
    ap.add_argument("--baseline", type=Path, default=BASELINE)
    args = ap.parse_args()

    only = [x.strip() for x in args.only.split(",")] if args.only else None
    todo = [s for s in SCRIPTS if only is None or any(s[0].startswith(o) for o in only)]

    results = [run_one(rel, extra, exp, args.timeout) for rel, extra, exp, _ in todo]
    cur = {r["script"]: r["status"] for r in results}

    # ---- 与基线比对 ----
    prev = {}
    if args.baseline.is_file():
        try:
            prev = json.loads(args.baseline.read_text(encoding="utf-8")).get("status", {})
        except Exception:
            prev = {}

    regressions = [r for r in results
                   if prev.get(r["script"]) in ("OK", "NEEDS_BOOTSTRAP")
                   and r["status"] in ("MISSING_DEP", "OTHER", "TIMEOUT", "ABSENT")]

    if args.update:
        payload = {
            "_comment": "由 smoke.py --update 生成。只记录状态，detail 供人读。",
            "status": cur,
            "detail": {r["script"]: r["detail"] for r in results},
        }
        args.baseline.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
                                 encoding="utf-8")

    if args.json:
        print(json.dumps({"results": results, "regressions": regressions,
                          "baseline_updated": args.update}, ensure_ascii=False, indent=2))
        return 1 if regressions else 0

    # ---- 人读报告 ----
    order = ["OK", "NEEDS_BOOTSTRAP", "NO_HELP", "MISSING_DEP", "ENV_LIMIT",
             "OTHER", "TIMEOUT", "ABSENT"]
    icon = {"OK": "OK  ", "NEEDS_BOOTSTRAP": "BOOT", "NO_HELP": "NOHP",
            "MISSING_DEP": "DEP ", "ENV_LIMIT": "ENV ", "OTHER": "ERR ",
            "TIMEOUT": "TMO ", "ABSENT": "MISS"}
    counts = {}
    for r in results:
        counts[r["status"]] = counts.get(r["status"], 0) + 1

    print("=" * 96)
    print(f"Skill 脚本可执行性冒烟  {len(results)} 个脚本   {sys.version.split()[0]}")
    print("=" * 96)
    for st in order:
        group = [r for r in results if r["status"] == st]
        if not group:
            continue
        print(f"\n[{st}]  {len(group)} 个")
        for r in group:
            mark = " *" if r in regressions else "  "
            print(f" {mark}{icon[st]} {r['script']:<44} {r['detail'][:52]}")

    print()
    print("-" * 96)
    print("汇总：" + "  ".join(f"{k}={counts.get(k,0)}" for k in order if counts.get(k)))
    if args.update:
        print(f"基线已写入 {args.baseline.name}")
    if regressions:
        print(f"\n*** 回归 {len(regressions)} 项（上次可跑，现在不行）***")
        for r in regressions:
            print(f"  {r['script']}: {prev.get(r['script'])} -> {r['status']}  {r['detail'][:60]}")
        return 1
    print("无回归。")
    return 0


if __name__ == "__main__":
    sys.exit(main())