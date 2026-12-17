#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""content_assert.py xlsx 文本口径回归测试（标准库 unittest）。

运行：
    python3 -m unittest discover -s SKILLs/office-base -p "test_content_assert.py" -v

覆盖：
  * 未引用的共享字符串条目不再虚增 text_chars / 污染 leading_text；
  * 富文本多 run 拼接、跳过 <rPh> 注音（sales 看板 + FAKE-PHONETIC 不再出现）；
  * 共享字符串索引越界/非整数/缺 v 显式报错（不静默当空表）；
  * --baseline 仍按四类计数只增不减判定（文档与实现对齐）。
"""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import content_assert as ca  # noqa: E402

SCRIPT = HERE / "content_assert.py"
NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def _sst(*items: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<sst xmlns="{NS}" count="{len(items)}" uniqueCount="{len(items)}">'
        + "".join(items) + "</sst>"
    )


def _sheet(rows: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<worksheet xmlns="{NS}"><sheetData>{rows}</sheetData></worksheet>'
    )


def _write_xlsx(path: Path, *, rows: str, shared_xml: str | None = None,
                extra_parts: dict[str, bytes] | None = None) -> Path:
    wb = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<workbook xmlns="{NS}" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets>'
        '<sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/'
        'officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/></Relationships>'
    )
    parts = {
        "[Content_Types].xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="xml" ContentType="application/xml"/></Types>'
        ),
        "xl/workbook.xml": wb,
        "xl/_rels/workbook.xml.rels": rels,
        "xl/styles.xml": (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<styleSheet xmlns="{NS}"/>'
        ),
        "xl/worksheets/sheet1.xml": _sheet(rows),
    }
    if shared_xml is not None:
        parts["xl/sharedStrings.xml"] = shared_xml
    if extra_parts:
        parts.update(extra_parts)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)
    return path


def _run_cli(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        cwd=str(HERE.parent.parent),
    )


class _TmpDirTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)


class SharedStringPoolTest(_TmpDirTest):
    def test_unreferenced_shared_entry_does_not_count_as_content(self) -> None:
        p = _write_xlsx(
            self.dir / "orphan.xlsx",
            rows="",
            shared_xml=_sst("<si><t>幽灵未引用文本十八个字</t></si>"),
        )
        with zipfile.ZipFile(p) as z:
            _paras, chars = ca._xlsx_counts(z)
        self.assertEqual(chars, 0)

    def test_referenced_shared_entry_counts_once_per_cell(self) -> None:
        p = _write_xlsx(
            self.dir / "ref.xlsx",
            rows='<row r="1"><c r="A1" t="s"><v>0</v></c></row>'
                 '<row r="2"><c r="A2" t="s"><v>0</v></c></row>',
            shared_xml=_sst("<si><t>销售</t></si>", "<si><t>未引用XYZ</t></si>"),
        )
        with zipfile.ZipFile(p) as z:
            _paras, chars = ca._xlsx_counts(z)
        self.assertEqual(chars, 4)  # 「销售」×2 格；未引用的「未引用XYZ」不计

    def test_phonetic_rph_ignored_in_leading_text(self) -> None:
        p = _write_xlsx(
            self.dir / "rph.xlsx",
            rows='<row r="1"><c r="A1" t="s"><v>0</v></c></row>',
            shared_xml=_sst(
                "<si><r><t>销售看板</t></r>"
                '<rPh sb="0" eb="4"><t>FAKE-PHONETIC</t></rPh></si>'
            ),
        )
        with zipfile.ZipFile(p) as z:
            self.assertEqual(ca._xlsx_leading_text(z, 400), "销售看板")
            _paras, chars = ca._xlsx_counts(z)
        self.assertEqual(chars, 4)

    def test_rich_text_runs_concatenated(self) -> None:
        p = _write_xlsx(
            self.dir / "rich.xlsx",
            rows='<row r="1"><c r="A1" t="s"><v>0</v></c></row>',
            shared_xml=_sst(
                "<si><r><t>金</t></r><r><t>额</t></r></si>"
            ),
        )
        with zipfile.ZipFile(p) as z:
            self.assertEqual(ca._xlsx_leading_text(z, 400), "金额")

    def test_inline_str_and_numeric_still_counted(self) -> None:
        p = _write_xlsx(
            self.dir / "inline.xlsx",
            rows=(
                '<row r="1"><c r="A1" t="inlineStr"><is><t>标题</t></is></c>'
                '<c r="B1"><v>42</v></c></row>'
            ),
        )
        with zipfile.ZipFile(p) as z:
            _paras, chars = ca._xlsx_counts(z)
        self.assertEqual(chars, 4)  # 标题(2) + 42(2)

    def test_out_of_range_shared_index_raises(self) -> None:
        p = _write_xlsx(
            self.dir / "oob.xlsx",
            rows='<row r="1"><c r="A1" t="s"><v>5</v></c></row>',
            shared_xml=_sst("<si><t>金额</t></si>"),
        )
        from xlsx_text import SheetTextError

        with zipfile.ZipFile(p) as z:
            with self.assertRaises(SheetTextError) as ctx:
                ca._xlsx_counts(z)
        self.assertIn("越界", str(ctx.exception))

    def test_cli_nonzero_on_oob_index_no_traceback(self) -> None:
        p = _write_xlsx(
            self.dir / "oob-cli.xlsx",
            rows='<row r="1"><c r="A1" t="s"><v>5</v></c></row>',
            shared_xml=_sst("<si><t>金额</t></si>"),
        )
        proc = _run_cli(str(p))
        combined = proc.stdout + proc.stderr
        self.assertNotEqual(proc.returncode, 0, combined)
        self.assertNotIn("Traceback", combined)


class BaselineClaimTest(_TmpDirTest):
    """--baseline 只做四类计数只增不减，不承诺范围外 part 字节/哈希一致。"""

    def _base(self) -> Path:
        return _write_xlsx(
            self.dir / "base.xlsx",
            rows='<row r="1"><c r="A1" t="inlineStr"><is><t>标题</t></is></c></row>',
            extra_parts={"xl/media/image1.png": b"\\x89PNG\\r\\n\\x1a\\n"},
        )

    def test_image_count_decrease_fails(self) -> None:
        base = self._base()
        out = _write_xlsx(
            self.dir / "out-drop.xlsx",
            rows='<row r="1"><c r="A1" t="inlineStr"><is><t>标题</t></is></c></row>',
        )
        proc = _run_cli(str(out), "--baseline", str(base))
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        obj = json.loads(proc.stdout)
        self.assertFalse(obj["passed"])
        self.assertIn("media_count", obj.get("reason", ""))

    def test_image_count_increase_passes(self) -> None:
        base = self._base()
        out = _write_xlsx(
            self.dir / "out-add.xlsx",
            rows='<row r="1"><c r="A1" t="inlineStr"><is><t>标题</t></is></c></row>',
            extra_parts={"xl/media/image2.png": b"\\x89PNG\\r\\n\\x1a\\n"},
        )
        proc = _run_cli(str(out), "--baseline", str(base))
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertTrue(json.loads(proc.stdout)["passed"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
