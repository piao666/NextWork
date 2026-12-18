#!/usr/bin/env python3
"""Python 3.9 技能脚本兼容回归（标准库 unittest）。

运行：
    python3 -m unittest discover -s SKILLs/office-base -p "test_py39_compat.py" -v

背景：macOS 系统 Python 3.9.6 会作为 exec 里的 python3 被模型直接调用。技能脚本
曾因 PEP 604 注解（`X | None` 未加 future import）和 `match` 语句（3.10+ 语法）
在 3.9 下直接报 TypeError/SyntaxError，导致 preflight 崩溃、validate 挂掉、
qa_deck 的 S1 假失败。本测试固定两件事：
  1. SKILLs/**/*.py 在 3.9 语法下全部可解析（ast feature_version=(3,9)）；
  2. 所有含 `X | None` 注解的文件必须有 `from __future__ import annotations`。
"""
from __future__ import annotations

import ast
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]  # repo root
SKILLS = ROOT / "SKILLs"


def _py_files():
    for p in SKILLS.rglob("*.py"):
        parts = set(p.parts)
        if "node_modules" in parts or "__pycache__" in parts or ".git" in parts:
            continue
        yield p


class Py39CompatTest(unittest.TestCase):
    def test_all_skill_scripts_parse_under_python39(self) -> None:
        failures = []
        for p in _py_files():
            src = p.read_text(encoding="utf-8", errors="replace")
            try:
                ast.parse(src, filename=str(p), feature_version=(3, 9))
            except SyntaxError as e:
                failures.append((str(p), e.lineno, e.msg))
        self.assertEqual(failures, [], f"{len(failures)} files not 3.9-compatible")

    def test_pep604_annotations_guarded_by_future_import(self) -> None:
        missing = []
        for p in _py_files():
            src = p.read_text(encoding="utf-8", errors="replace")
            if "from __future__ import annotations" in src:
                continue
            try:
                tree = ast.parse(src, filename=str(p))
            except SyntaxError:
                continue
            has_union = False
            for node in ast.walk(tree):
                anns = []
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    anns = [a.annotation for a in node.args.args
                            + node.args.kwonlyargs
                            + getattr(node.args, "posonlyargs", [])
                            if a.annotation]
                    if node.returns:
                        anns.append(node.returns)
                elif isinstance(node, ast.AnnAssign) and node.annotation:
                    anns = [node.annotation]
                for a in anns:
                    for x in ast.walk(a):
                        if isinstance(x, ast.BinOp) and isinstance(x.op, ast.BitOr):
                            has_union = True
                            break
                    if has_union:
                        break
                if has_union:
                    break
            if has_union:
                missing.append(str(p))
        self.assertEqual(missing, [], "PEP 604 annotations without future import")

    def test_validate_scripts_compile_under_python39(self) -> None:
        """4 份 validate.py 不能再依赖 match 语句（3.10+）。"""
        for rel in (
            "office-base/validate.py",
            "xlsx/scripts/office/validate.py",
            "pptx/scripts/office/validate.py",
            "docx/scripts/office/validate.py",
        ):
            p = SKILLS / rel
            src = p.read_text(encoding="utf-8", errors="replace")
            ast.parse(src, filename=str(p), feature_version=(3, 9))
            self.assertNotIn("match family:", src, str(p))


if __name__ == "__main__":
    unittest.main(verbosity=2)
