#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""signature_loader 单测（纯标准库）。

运行：
    python SKILLs/office-routing/scripts/signature_loader_test.py
    # 或
    python -m unittest SKILLs/office-routing/scripts/signature_loader_test.py -v

覆盖：①父独有字段可取 ②子覆盖父 ③数组整体替换 ④循环继承报错 ⑤override 生效
外加：null 显式清空、真实签名 contract/bid 能取到 general-doc 的字段。
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from signature_loader import (  # noqa: E402
    SignatureCycleError,
    SignatureFormatError,
    SignatureNotFoundError,
    deep_merge,
    list_signatures,
    load,
    resolve,
)


def _write(dir_path: Path, name: str, payload: dict) -> None:
    (dir_path / f"{name}.json").write_text(
        json.dumps(payload, ensure_ascii=False), encoding="utf-8"
    )


class MergeSemanticsTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)
        _write(self.dir, "base", {
            "id": "base",
            "extends": None,
            "fonts": {"body": "宋体", "heading1": "黑体", "bodyLatin": "Times New Roman"},
            "figure": {"maxWidthPx": 540, "align": "center"},
            "body": {"fontSizePt": 10.5, "lineHeight": 1.0},
            "when": ["a", "b"],
            "toc": {"required": True},
        })
        _write(self.dir, "child", {
            "id": "child",
            "extends": "base",
            "fonts": {"heading1": "楷体"},
            "body": {"lineHeight": 1.5},
            "when": ["c"],
            "toc": None,
        })
        _write(self.dir, "grand", {
            "id": "grand",
            "extends": "child",
            "figure": {"maxHeightPx": 900},
        })

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_parent_only_field_visible(self) -> None:
        """①只存在于父签名的字段，子签名也能取到。"""
        sig = load("child", signature_dir=self.dir)
        self.assertEqual(sig["fonts"]["body"], "宋体")
        self.assertEqual(sig["fonts"]["bodyLatin"], "Times New Roman")
        self.assertEqual(sig["figure"]["maxWidthPx"], 540)
        self.assertEqual(sig["figure"]["align"], "center")
        self.assertEqual(sig["body"]["fontSizePt"], 10.5)

    def test_child_overrides_parent(self) -> None:
        """②子覆盖父，兄弟键不丢。"""
        sig = load("child", signature_dir=self.dir)
        self.assertEqual(sig["fonts"]["heading1"], "楷体")   # 子覆盖
        self.assertEqual(sig["fonts"]["body"], "宋体")       # 父保留
        self.assertEqual(sig["body"]["lineHeight"], 1.5)     # 子覆盖
        self.assertEqual(sig["body"]["fontSizePt"], 10.5)    # 父保留
        self.assertEqual(sig["id"], "child")

    def test_array_replaced_not_concatenated(self) -> None:
        """③数组整体替换，不拼接。"""
        sig = load("child", signature_dir=self.dir)
        self.assertEqual(sig["when"], ["c"])

    def test_null_clears_inherited_value(self) -> None:
        """null 视为显式清空，不继承父值。"""
        sig = load("child", signature_dir=self.dir)
        self.assertIsNone(sig["toc"])

    def test_multi_level_chain(self) -> None:
        """多级继承（grand -> child -> base）逐级合并。"""
        sig = load("grand", signature_dir=self.dir)
        self.assertEqual(sig["figure"]["maxWidthPx"], 540)   # 来自 base
        self.assertEqual(sig["figure"]["maxHeightPx"], 900)  # 来自 grand
        self.assertEqual(sig["fonts"]["heading1"], "楷体")   # 来自 child
        self.assertEqual(sig["id"], "grand")

    def test_cycle_raises(self) -> None:
        """④循环继承必须报错，不能无限递归。"""
        _write(self.dir, "loop-a", {"id": "loop-a", "extends": "loop-b"})
        _write(self.dir, "loop-b", {"id": "loop-b", "extends": "loop-a"})
        with self.assertRaises(SignatureCycleError):
            load("loop-a", signature_dir=self.dir)

    def test_self_cycle_raises(self) -> None:
        _write(self.dir, "selfish", {"id": "selfish", "extends": "selfish"})
        with self.assertRaises(SignatureCycleError):
            load("selfish", signature_dir=self.dir)

    def test_override_applied(self) -> None:
        """⑤override 补丁深合并到已合并结果上。"""
        sig = resolve(
            "child",
            {"margins": {"topMm": 40}, "fonts": {"body": "仿宋_GB2312"}},
            signature_dir=self.dir,
        )
        self.assertEqual(sig["margins"]["topMm"], 40)            # override 新增
        self.assertEqual(sig["fonts"]["body"], "仿宋_GB2312")     # override 覆盖
        self.assertEqual(sig["fonts"]["heading1"], "楷体")        # 子签名值仍在
        self.assertEqual(sig["fonts"]["bodyLatin"], "Times New Roman")
        self.assertEqual(sig["id"], "child")

    def test_override_does_not_mutate_cache(self) -> None:
        """override 不得污染后续 load 的结果。"""
        resolve("child", {"fonts": {"body": "仿宋_GB2312"}}, signature_dir=self.dir)
        self.assertEqual(load("child", signature_dir=self.dir)["fonts"]["body"], "宋体")

    def test_missing_signature(self) -> None:
        with self.assertRaises(SignatureNotFoundError):
            load("nope", signature_dir=self.dir)

    def test_bad_extends_type(self) -> None:
        _write(self.dir, "weird", {"id": "weird", "extends": 42})
        with self.assertRaises(SignatureFormatError):
            load("weird", signature_dir=self.dir)

    def test_deep_merge_pure(self) -> None:
        base = {"a": {"b": 1}, "list": [1, 2]}
        patch = {"a": {"c": 2}}
        out = deep_merge(base, patch)
        self.assertEqual(out, {"a": {"b": 1, "c": 2}, "list": [1, 2]})
        self.assertEqual(base, {"a": {"b": 1}, "list": [1, 2]})  # 入参未被改


class RealSignatureTest(unittest.TestCase):
    """真实签名目录：contract / bid 声明了 extends general-doc，必须能取到父字段。"""

    def test_real_signature_ids(self) -> None:
        self.assertEqual(list_signatures(), ["bid", "contract", "general-doc", "gongwen"])

    def test_contract_inherits_figure_and_latin(self) -> None:
        sig = load("contract")
        self.assertEqual(sig["figure"]["maxWidthPx"], 540)
        self.assertEqual(sig["fonts"]["bodyLatin"], "Times New Roman")
        self.assertEqual(sig["fonts"]["headingLatin"], "Arial")
        self.assertEqual(sig["body"]["lineHeight"], 1.5)  # contract 自己覆盖回 1.5

    def test_bid_inherits_and_overrides(self) -> None:
        sig = load("bid")
        self.assertEqual(sig["fonts"]["bodyLatin"], "Times New Roman")
        self.assertEqual(sig["figure"]["align"], "center")
        self.assertEqual(sig["margins"]["leftTwips"], 1587)  # bid 自己覆盖
        self.assertTrue(sig["heading"]["h1"]["pageBreakBefore"])

    def test_gongwen_heading_alias_consistent(self) -> None:
        sig = load("gongwen")
        for n in ("1", "2", "3"):
            self.assertEqual(sig["fonts"][f"heading{n}"], sig["fonts"][f"h{n}"])
            self.assertEqual(sig["fonts"][f"heading{n}"], sig["heading"][f"h{n}"]["font"])


if __name__ == "__main__":
    unittest.main(verbosity=2)