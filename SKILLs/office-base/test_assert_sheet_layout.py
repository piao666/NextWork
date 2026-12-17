#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""assert_sheet_layout.py 专项回归测试（标准库 unittest）。

运行（仓库根目录）：
    python3 -m unittest discover -s SKILLs/office-base -p "test_assert_sheet_layout.py" -v
    python3 SKILLs/office-base/test_assert_sheet_layout.py -v

覆盖：
  * 真实 xlsxwriter 默认 sharedStrings（含公式列）全过 X1-X7；
  * 多 sheet 共用 sharedStrings、constant_memory 的 inlineStr；
  * 富文本多 run CJK 拼接、忽略 rPh 注音、空共享字符串仍为空；
  * t=s 缺 sharedStrings / 缺 v / 非整数 / 负索引 / 越界显式报错；
  * 错字体、金额写死值仍 FAIL（门禁未放宽）；0/1/2 退出码语义。
"""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

from lxml import etree

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import assert_sheet_layout as asl  # noqa: E402

try:
    import xlsxwriter
except ImportError:  # 仅影响真实 xlsxwriter 工作簿用例
    xlsxwriter = None

SCRIPT = HERE / "assert_sheet_layout.py"
NS = asl.NS_MAIN


def _run_cli(path: Path, *extra: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
    return subprocess.run(
        [sys.executable, str(SCRIPT), str(path), *extra],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        env=env, cwd=str(HERE.parent.parent),
    )


# ---------------------------------------------------------------------------
# 最小 zip fixture（用于富文本 / 空共享串 / 畸形输入等边界）
# ---------------------------------------------------------------------------
def _styles_xml() -> str:
    """font: 0 Calibri11 / 1 雅黑11粗 / 2 雅黑11 / 3 Arial8; fill: 2 表头, 3 斑马。"""
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<styleSheet xmlns="{NS}">'
        '<fonts count="4">'
        '<font><sz val="11"/><name val="Calibri"/></font>'
        '<font><b/><sz val="11"/><name val="微软雅黑"/></font>'
        '<font><sz val="11"/><name val="微软雅黑"/></font>'
        '<font><sz val="8"/><name val="Arial"/></font>'
        '</fonts>'
        '<fills count="4">'
        '<fill><patternFill patternType="none"/></fill>'
        '<fill><patternFill patternType="gray125"/></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFF2F2F2"/></patternFill></fill>'
        '<fill><patternFill patternType="solid"><fgColor rgb="FFF7F9FC"/></patternFill></fill>'
        '</fills>'
        '<cellXfs count="5">'
        '<xf fontId="0" fillId="0"/>'
        '<xf fontId="1" fillId="2"/>'
        '<xf fontId="2" fillId="0"/>'
        '<xf fontId="2" fillId="3"/>'
        '<xf fontId="3" fillId="0"/>'
        '</cellXfs>'
        '</styleSheet>'
    )


def _worksheet_xml(rows: list[str]) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<worksheet xmlns="{NS}"><sheetViews><sheetView showGridLines="0">'
        '<pane ySplit="1" topLeftCell="A2" state="frozen"/>'
        '</sheetView></sheetViews><sheetData>'
        + "".join(rows) +
        '</sheetData></worksheet>'
    )


def _write_minimal_xlsx(path: Path, rows: list[str], *,
                        shared_xml: str | None = None) -> Path:
    wb = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<workbook xmlns="{NS}" xmlns:r="{asl.NS_REL}"><sheets>'
        '<sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<Relationships xmlns="{asl.NS_PKG}">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/'
        'officeDocument/2006/relationships/worksheet" '
        'Target="worksheets/sheet1.xml"/></Relationships>'
    )
    parts = {
        "xl/workbook.xml": wb,
        "xl/_rels/workbook.xml.rels": rels,
        "xl/styles.xml": _styles_xml(),
        "xl/worksheets/sheet1.xml": _worksheet_xml(rows),
    }
    if shared_xml is not None:
        parts["xl/sharedStrings.xml"] = shared_xml
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in parts.items():
            z.writestr(name, data)
    return path


def _sst(*items: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<sst xmlns="{NS}" count="{len(items)}" uniqueCount="{len(items)}">'
        + "".join(items) + '</sst>'
    )


def _si(text: str) -> str:
    return f"<si><t>{text}</t></si>"


def _row(n: int, *cells: str) -> str:
    return f'<row r="{n}">{"".join(cells)}</row>'


def _c(ref: str, *, s: int | None = None, t: str | None = None,
       v: str | None = None, f: str | None = None, inner: str = "") -> str:
    attrs = f' r="{ref}"'
    if s is not None:
        attrs += f' s="{s}"'
    if t is not None:
        attrs += f' t="{t}"'
    body = ""
    if f is not None:
        body += f"<f>{f}</f>"
    if v is not None:
        body += f"<v>{v}</v>"
    body += inner
    return f"<c{attrs}>{body}</c>"


# ---------------------------------------------------------------------------
# 真实 xlsxwriter 工作簿
# ---------------------------------------------------------------------------
def _build_xlsxwriter_table(path: Path, *, body_font: str = "微软雅黑",
                            amount_as_values: bool = False,
                            two_sheets: bool = False,
                            constant_memory: bool = False) -> None:
    opts = {"constant_memory": True} if constant_memory else {}
    wb = xlsxwriter.Workbook(str(path), opts)
    header_fmt = wb.add_format({
        "bold": True, "font_name": "微软雅黑", "font_size": 11,
        "bg_color": "#F2F2F2", "pattern": 1,
    })
    body_fmt = wb.add_format({"font_name": body_font, "font_size": 11})
    zebra_fmt = wb.add_format({
        "font_name": body_font, "font_size": 11,
        "bg_color": "#F7F9FC", "pattern": 1,
    })
    ws = wb.add_worksheet("汇总")
    ws.hide_gridlines(2)
    ws.freeze_panes(1, 0)
    if two_sheets:
        ws2 = wb.add_worksheet("明细")
        # 先写第二张表，让共享池前部是它写入的文本，首表索引不从 0 开始。
        ws2.write_row(0, 0, ["明细备注", "其他文本"], header_fmt)
        ws2.write_row(1, 0, ["明细值", 99], body_fmt)
    ws.write_row(0, 0, ["名称", "数量", "单价", "金额"], header_fmt)
    data = [("华东区", 2, 3), ("华南区", 4, 5), ("华北区", 6, 7)]
    for i, (name, qty, price) in enumerate(data):
        r = i + 1
        excel_row = r + 1
        fmt = zebra_fmt if excel_row % 2 == 0 else body_fmt
        ws.write_string(r, 0, name, fmt)
        ws.write_number(r, 1, qty, fmt)
        ws.write_number(r, 2, price, fmt)
        if amount_as_values:
            ws.write_number(r, 3, qty * price, fmt)
        else:
            ws.write_formula(r, 3, f"=B{excel_row}*C{excel_row}", fmt)
    wb.close()


class _TmpDirTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)


@unittest.skipUnless(xlsxwriter is not None, "需要 xlsxwriter 生成真实共享字符串工作簿")
class XlsxWriterGateTest(_TmpDirTest):
    ALL_IDS = ("X1", "X2", "X2b", "X3", "X4", "X4b", "X5", "X6", "X7")

    def _assert_all_pass(self, path: Path, expect_x7: str = "3/3") -> None:
        res = asl.check_sheet(path, asl.DEFAULT_GATE, True, "金额")
        self.assertEqual(res.failed, [], [c for c in res.failed])
        by_id = {c["id"]: c for c in res.checks}
        for cid in self.ALL_IDS:
            self.assertIn(cid, by_id)
            self.assertEqual(by_id[cid]["status"], "PASS", cid)
        self.assertIn(expect_x7, by_id["X7"]["detail"])

    def test_default_shared_strings_table_passes_all_checks(self) -> None:
        p = self.dir / "xlsxwriter-default.xlsx"
        _build_xlsxwriter_table(p)
        with zipfile.ZipFile(p) as z:
            names = z.namelist()
            self.assertIn("xl/sharedStrings.xml", names)
            root = etree.fromstring(z.read("xl/worksheets/sheet1.xml"))
            d1 = root.find(f'.//{{{NS}}}c[@r="D1"]')
            self.assertIsNotNone(d1)
            self.assertEqual(d1.get("t"), "s")
            shared = asl.load_shared_strings(z)
        self.assertIsNotNone(shared)
        d1_idx = int(d1.find(f"{{{NS}}}v").text)
        self.assertEqual(shared[d1_idx], "金额")
        self.assertEqual(asl._cell_text(d1, shared), "金额")

        self._assert_all_pass(p)
        proc = _run_cli(p, "--check-formulas", "--formula-column", "金额")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("结果: PASS", proc.stdout)
        self.assertIn("pass=9 fail=0 skip=0", proc.stdout)
        self.assertNotIn("Traceback", proc.stdout + proc.stderr)

    def test_multiple_sheets_share_one_shared_string_table(self) -> None:
        p = self.dir / "two-sheets.xlsx"
        _build_xlsxwriter_table(p, two_sheets=True)
        with zipfile.ZipFile(p) as z:
            shared = asl.load_shared_strings(z)
            self.assertIsNotNone(shared)
            self.assertEqual(shared[0], "明细备注")
            root1 = etree.fromstring(z.read("xl/worksheets/sheet1.xml"))
            root2 = etree.fromstring(z.read("xl/worksheets/sheet2.xml"))
            d1 = root1.find(f'.//{{{NS}}}c[@r="D1"]')
            a2 = root2.find(f'.//{{{NS}}}c[@r="A1"]')
            b2 = root2.find(f'.//{{{NS}}}c[@r="B1"]')
            self.assertEqual(d1.get("t"), "s")
            self.assertNotEqual(d1.find(f"{{{NS}}}v").text, "0")
            self.assertEqual(asl._cell_text(d1, shared), "金额")
            self.assertEqual(a2.get("t"), "s")
            self.assertEqual(asl._cell_text(a2, shared), "明细备注")
            self.assertEqual(asl._cell_text(b2, shared), "其他文本")
        self._assert_all_pass(p)
        proc = _run_cli(p, "--check-formulas", "--formula-column", "金额")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)

    def test_wrong_body_font_still_fails(self) -> None:
        p = self.dir / "wrong-font.xlsx"
        _build_xlsxwriter_table(p, body_font="Arial")
        res = asl.check_sheet(p, asl.DEFAULT_GATE, True, "金额")
        self.assertEqual([c["id"] for c in res.failed], ["X1"])
        proc = _run_cli(p, "--check-formulas", "--formula-column", "金额")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("结果: FAIL", proc.stdout)
        self.assertNotIn("Traceback", proc.stdout + proc.stderr)

    def test_hardcoded_amount_values_still_fail(self) -> None:
        p = self.dir / "hardcoded-amount.xlsx"
        _build_xlsxwriter_table(p, amount_as_values=True)
        res = asl.check_sheet(p, asl.DEFAULT_GATE, True, "金额")
        self.assertEqual([c["id"] for c in res.failed], ["X7"])
        x7 = next(c for c in res.checks if c["id"] == "X7")
        self.assertIn("0/3", x7["detail"])
        proc = _run_cli(p, "--check-formulas", "--formula-column", "金额")
        self.assertEqual(proc.returncode, 1, proc.stdout + proc.stderr)
        self.assertIn("结果: FAIL", proc.stdout)
        self.assertNotIn("Traceback", proc.stdout + proc.stderr)

    def test_constant_memory_inline_strings_pass_without_shared_table(self) -> None:
        p = self.dir / "inline-strings.xlsx"
        _build_xlsxwriter_table(p, constant_memory=True)
        with zipfile.ZipFile(p) as z:
            self.assertNotIn("xl/sharedStrings.xml", z.namelist())
            xml = z.read("xl/worksheets/sheet1.xml")
            self.assertIn(b't="inlineStr"', xml)
            root = etree.fromstring(xml)
            d1 = root.find(f'.//{{{NS}}}c[@r="D1"]')
            self.assertEqual(d1.get("t"), "inlineStr")
            self.assertEqual(asl._cell_text(d1, None), "金额")
        self._assert_all_pass(p)
        proc = _run_cli(p, "--check-formulas", "--formula-column", "金额")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)


class CliExitCodeTest(_TmpDirTest):
    def test_file_and_usage_errors_keep_exit_code_2(self) -> None:
        proc = _run_cli(self.dir / "missing.xlsx")
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("不存在", proc.stderr)
        txt = self.dir / "note.txt"
        txt.write_text("x", encoding="utf-8")
        proc = _run_cli(txt)
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("需要 .xlsx", proc.stderr)
        badzip = self.dir / "bad.xlsx"
        badzip.write_bytes(b"not a zip")
        proc = _run_cli(badzip)
        self.assertEqual(proc.returncode, 2, proc.stdout + proc.stderr)
        self.assertIn("不是有效 zip", proc.stderr)
        self.assertNotIn("Traceback", proc.stdout + proc.stderr)


class SharedStringsUnitTest(_TmpDirTest):
    def _sst_zip(self, xml_text: str) -> Path:
        p = self.dir / "sst-only.xlsx"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("xl/sharedStrings.xml", xml_text)
        return p

    def test_rich_text_runs_prefixed_namespace_and_rph(self) -> None:
        xml_text = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            f'<x:sst xmlns:x="{NS}" count="6" uniqueCount="6">'
            '<x:si><x:t>金额</x:t></x:si>'
            '<x:si><x:r><x:rPr><x:b/></x:rPr><x:t>金</x:t></x:r>'
            '<x:r><x:t>额</x:t></x:r></x:si>'
            '<x:si><x:t>总</x:t><x:r><x:t>额</x:t></x:r></x:si>'
            '<x:si><x:r><x:t>合</x:t></x:r>'
            '<x:rPh sb="0" eb="1"><x:t>ごう</x:t></x:rPh>'
            '<x:r><x:t>计</x:t></x:r><x:phoneticPr fontId="0"/></x:si>'
            '<x:si><x:t></x:t></x:si>'
            '<x:si><x:r><x:t xml:space="preserve"> 单</x:t></x:r>'
            '<x:r><x:t xml:space="preserve">价 </x:t></x:r></x:si>'
            '</x:sst>'
        )
        p = self._sst_zip(xml_text)
        with zipfile.ZipFile(p) as z:
            shared = asl.load_shared_strings(z)
        self.assertEqual(shared, ["金额", "金额", "总额", "合计", "", " 单价 "])

        def cell(v: str):
            return etree.fromstring(
                f'<x:c xmlns:x="{NS}" r="B2" t="s"><x:v>{v}</x:v></x:c>'
            )
        self.assertEqual(asl._cell_text(cell("1"), shared), "金额")
        self.assertEqual(asl._cell_text(cell("3"), shared), "合计")
        self.assertEqual(asl._cell_text(cell("4"), shared), "")
        self.assertEqual(asl._cell_text(cell("5"), shared), " 单价 ")
        self.assertEqual(asl._cell_text(cell(" 2 "), shared), "总额")

    def test_inline_str_str_and_numeric_cache_are_kept(self) -> None:
        def parse(inner: str):
            return etree.fromstring(f'<c xmlns="{NS}" {inner}</c>')

        plain = parse('r="A1" t="inlineStr"><is><t xml:space="preserve"> 金额 </t></is>')
        self.assertEqual(asl._cell_text(plain), " 金额 ")
        rich = parse('r="A2" t="inlineStr"><is><r><t>金</t></r><r><t>额</t></r></is>')
        self.assertEqual(asl._cell_text(rich), "金额")
        phonetic = parse(
            'r="A3" t="inlineStr"><is><r><t>合</t></r>'
            '<rPh><t>ごう</t></rPh><r><t>计</t></r></is>'
        )
        self.assertEqual(asl._cell_text(phonetic), "合计")
        empty_inline = parse('r="A4" t="inlineStr"><is><t/></is>')
        self.assertEqual(asl._cell_text(empty_inline), "")
        cached_str = parse('r="A5" t="str"><f>A1</f><v>缓存文本</v>')
        self.assertEqual(asl._cell_text(cached_str), "缓存文本")
        numeric = parse('r="A6"><v>123.5</v>')
        self.assertEqual(asl._cell_text(numeric), "123.5")
        numeric_t = parse('r="A7" t="n"><v>42</v>')
        self.assertEqual(asl._cell_text(numeric_t), "42")
        blank = etree.fromstring(f'<c xmlns="{NS}" r="A8" s="2"/>')
        self.assertEqual(asl._cell_text(blank), "")
        shared_cell = parse('r="A9" t="s"><v>1</v>')
        self.assertEqual(asl._cell_text(shared_cell, ["零", "共享文本"]), "共享文本")

    def test_missing_shared_table_part_returns_none(self) -> None:
        p = self.dir / "no-sst.xlsx"
        with zipfile.ZipFile(p, "w") as z:
            z.writestr("xl/workbook.xml", f'<workbook xmlns="{NS}"/>')
        with zipfile.ZipFile(p) as z:
            self.assertIsNone(asl.load_shared_strings(z))


class WorkbookTextSemanticsTest(_TmpDirTest):
    ALL_IDS = ("X1", "X2", "X2b", "X3", "X4", "X4b", "X5", "X6", "X7")

    def _assert_pass(self, path: Path, expect_x7: str) -> None:
        res = asl.check_sheet(path, asl.DEFAULT_GATE, True, "金额")
        self.assertEqual(res.failed, [], [c for c in res.failed])
        by_id = {c["id"]: c for c in res.checks}
        for cid in self.ALL_IDS:
            self.assertEqual(by_id[cid]["status"], "PASS", cid)
        self.assertIn(expect_x7, by_id["X7"]["detail"])

    def test_empty_shared_strings_not_header_or_valued_data(self) -> None:
        shared_xml = _sst(_si(""), _si("名称"), _si("金额"), _si("华东"))
        rows = [
            _row(1, _c("A1", t="s", s=0, v="0"), _c("B1", t="s", s=0, v="0")),
            _row(2, _c("A2", t="s", s=1, v="1"), _c("B2", t="s", s=1, v="2")),
            # A3 空共享串且样式是错误字体 Arial8：不算有字，X1 应跳到 B3 正文字体。
            _row(3, _c("A3", t="s", s=4, v="0"), _c("B3", s=2, f="1+1", v="0")),
            _row(4, _c("A4", t="s", s=3, v="3"), _c("B4", s=3, f="2+2", v="0")),
            # B5 空共享串不算 X7 的有值数据，不应计入总格数。
            _row(5, _c("A5", t="s", s=2, v="0"), _c("B5", t="s", s=2, v="0")),
        ]
        p = _write_minimal_xlsx(self.dir / "empty-shared.xlsx", rows,
                                shared_xml=shared_xml)
        self._assert_pass(p, "2/2")
        with zipfile.ZipFile(p) as z:
            root = etree.fromstring(z.read("xl/worksheets/sheet1.xml"))
            a1 = root.find(f'.//{{{NS}}}c[@r="A1"]')
            b5 = root.find(f'.//{{{NS}}}c[@r="B5"]')
            shared = asl.load_shared_strings(z)
        self.assertEqual(asl._cell_text(a1, shared), "")
        self.assertEqual(asl._cell_text(b5, shared), "")

    def test_rich_text_shared_header_matches_formula_column_end_to_end(self) -> None:
        rich_amount = (
            '<si><r><t>金</t></r>'
            '<rPh sb="0" eb="1"><t>きん</t></rPh>'
            '<r><t>额</t></r></si>'
        )
        shared_xml = _sst(_si("销售汇总"), rich_amount, _si("数量"))
        rows = [
            _row(1, _c("A1", t="s", s=0, v="0")),
            _row(2, _c("A2", t="s", s=1, v="1"), _c("B2", t="s", s=1, v="2")),
            _row(3, _c("A3", s=2, f="1+1", v="0"), _c("B3", s=2, v="2")),
            _row(4, _c("A4", s=3, f="2+2", v="0"), _c("B4", s=3, v="3")),
        ]
        p = _write_minimal_xlsx(self.dir / "rich-header.xlsx", rows,
                                shared_xml=shared_xml)
        with zipfile.ZipFile(p) as z:
            shared = asl.load_shared_strings(z)
            root = etree.fromstring(z.read("xl/worksheets/sheet1.xml"))
            a2 = root.find(f'.//{{{NS}}}c[@r="A2"]')
            self.assertEqual(shared[1], "金额")
            self.assertEqual(asl._cell_text(a2, shared), "金额")
        self._assert_pass(p, "2/2")


class FormulaGateTest(_TmpDirTest):
    """X7 判据 = 单元格有没有 <f>，不是显示缓存有没有文本。

    回归背景：openpyxl 写正常公式不写缓存（<f>B2*C2</f><v></v>，甚至无 <v>），
    旧实现先看显示文本为空就跳过 → 正确公式被判「0/0 个是公式」FAIL。
    """

    ALL_IDS = ("X1", "X2", "X2b", "X3", "X4", "X4b", "X5", "X6", "X7")

    def _x7(self, path: Path) -> dict:
        res = asl.check_sheet(path, asl.DEFAULT_GATE, True, "金额")
        return next(c for c in res.checks if c["id"] == "X7")

    def _fixture(self, name: str, amount_cells: list[str]) -> Path:
        shared_xml = _sst(_si("名称"), _si("金额"), _si("华东"), _si("WRITTEN"))
        rows = [
            _row(1, _c("A1", t="s", s=1, v="0"), _c("B1", t="s", s=1, v="1")),
            _row(2, _c("A2", t="s", s=3, v="2"), amount_cells[0]),
            _row(3, _c("A3", t="s", s=3, v="3"), amount_cells[1]),
            _row(4, _c("A4", t="s", s=3, v="2"), amount_cells[2]),
        ]
        return _write_minimal_xlsx(self.dir / name, rows, shared_xml=shared_xml)

    def test_uncached_formula_counts_as_formula(self) -> None:
        # openpyxl 风格：<f>B2*C2</f> 无 <v>，显示文本为空
        p = self._fixture("uncached.xlsx", [
            _c("B2", s=3, f="1*2"),
            _c("B3", s=3, f="2*3", v=""),
            _c("B4", s=3, f="3*4", v="0"),
        ])
        x7 = self._x7(p)
        self.assertEqual(x7["status"], "PASS", x7)
        self.assertIn("3/3", x7["detail"])

    def test_shared_formula_follower_counts_as_formula(self) -> None:
        # 共享公式从属格只有 <f t="shared" si="0"/>，自身无文本无缓存
        p = self._fixture("shared-formula.xlsx", [
            _c("B2", s=3, f="1*2", v="2"),
            '<c r="B3" s="3"><f t="shared" si="0"/></c>',
            '<c r="B4" s="3"><f t="shared" si="0"/><v></v></c>',
        ])
        x7 = self._x7(p)
        self.assertEqual(x7["status"], "PASS", x7)
        self.assertIn("3/3", x7["detail"])

    def test_mixed_cached_uncached_and_hardcoded_fails(self) -> None:
        p = self._fixture("mixed.xlsx", [
            _c("B2", s=3, f="1*2", v="2"),      # 公式+缓存
            _c("B3", s=3, f="2*3"),              # 公式无缓存
            _c("B4", s=3, v="99"),               # 写死值
        ])
        x7 = self._x7(p)
        self.assertEqual(x7["status"], "FAIL", x7)
        self.assertIn("2/3", x7["detail"])

    def test_all_blank_column_fails_not_false_pass(self) -> None:
        p = self._fixture("blank.xlsx", [
            _c("B2", s=3),
            _c("B3", s=3, v=""),
            _c("B4", s=3),
        ])
        x7 = self._x7(p)
        self.assertEqual(x7["status"], "FAIL", x7)
        self.assertIn("0/0", x7["detail"])

    def test_uncached_formula_only_fails_nothing_when_other_checks_ignored(self) -> None:
        p = self._fixture("single-uncached.xlsx", [
            _c("B2", s=3, f="1*2"),
            _c("B3", s=3, f="2*3"),
            _c("B4", s=3, f="3*4"),
        ])
        proc = _run_cli(p, "--check-formulas", "--formula-column", "金额")
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("pass=9 fail=0", proc.stdout)

    def _openpyxl_wb(self, path: Path) -> bool:
        try:
            import openpyxl
        except ImportError:
            return False
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(["名称", "数量", "单价", "金额"])
        ws.append(["华东", 2, 3, "=B2*C2"])
        ws.append(["华南", 4, 5, "=B3*C3"])
        wb.save(path)
        return True

    def test_openpyxl_uncached_formulas_pass_x7(self) -> None:
        p = self.dir / "openpyxl-formulas.xlsx"
        if not self._openpyxl_wb(p):
            self.skipTest("需要 openpyxl")
        with zipfile.ZipFile(p) as z:
            xml = z.read("xl/worksheets/sheet1.xml")
            root = etree.fromstring(xml)
            d2 = root.find(f'.//{{{NS}}}c[@r="D2"]')
            self.assertIsNotNone(d2.find(f"{{{NS}}}f"))
            self.assertTrue(d2.find(f"{{{NS}}}v") is None
                            or not (d2.find(f"{{{NS}}}v").text or "").strip())
        res = asl.check_sheet(p, asl.DEFAULT_GATE, True, "金额")
        x7 = next(c for c in res.checks if c["id"] == "X7")
        self.assertEqual(x7["status"], "PASS", x7)
        self.assertIn("2/2", x7["detail"])

    def test_openpyxl_hardcoded_still_fails_x7(self) -> None:
        try:
            import openpyxl
        except ImportError:
            self.skipTest("需要 openpyxl")
        p = self.dir / "openpyxl-hardcoded.xlsx"
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.append(["名称", "数量", "单价", "金额"])
        ws.append(["华东", 2, 3, 6])
        ws.append(["华南", 4, 5, 20])
        wb.save(p)
        res = asl.check_sheet(p, asl.DEFAULT_GATE, True, "金额")
        x7 = next(c for c in res.checks if c["id"] == "X7")
        self.assertEqual(x7["status"], "FAIL", x7)
        self.assertIn("0/2", x7["detail"])


class MalformedSharedStringsTest(_TmpDirTest):
    def _workbook_with_cell(self, name: str, cell_xml: str,
                            shared_xml: str | None) -> Path:
        rows = [_row(1, cell_xml)]
        return _write_minimal_xlsx(self.dir / name, rows, shared_xml=shared_xml)

    def _assert_raises(self, path: Path, *needles: str) -> str:
        with self.assertRaises(asl.SheetTextError) as ctx:
            asl.check_sheet(path, asl.DEFAULT_GATE, False, None)
        msg = str(ctx.exception)
        for needle in needles:
            self.assertIn(needle, msg)
        return msg

    def test_missing_shared_strings_part_fails_with_cell_and_index(self) -> None:
        p = self._workbook_with_cell("missing-sst.xlsx",
                                     _c("A1", t="s", s=1, v="0"), None)
        self._assert_raises(p, "A1", "索引 0", "缺少 xl/sharedStrings.xml")

    def test_missing_v_in_shared_cell_fails_with_cell(self) -> None:
        p = self._workbook_with_cell("missing-v.xlsx",
                                     _c("A1", t="s", s=1),
                                     _sst(_si("金额"), _si("数量")))
        self._assert_raises(p, "A1", "缺少 <v>", "共享字符串索引")

    def test_non_integer_index_fails_with_cell_and_raw_value(self) -> None:
        for raw in ("abc", "1.5", ""):
            with self.subTest(raw=raw):
                p = self._workbook_with_cell(
                    f"bad-index-{len(raw)}.xlsx", _c("A1", t="s", s=1, v=raw),
                    _sst(_si("金额"), _si("数量")),
                )
                needles = ["A1", "不是整数"]
                if raw:
                    needles.append(raw)
                self._assert_raises(p, *needles)

    def test_negative_index_fails_with_cell_and_index(self) -> None:
        for raw in ("-1", "-99"):
            with self.subTest(raw=raw):
                p = self._workbook_with_cell(
                    f"neg-index-{raw}.xlsx", _c("A1", t="s", s=1, v=raw),
                    _sst(_si("金额"), _si("数量")),
                )
                self._assert_raises(p, "A1", raw, "负数")

    def test_out_of_range_index_fails_with_cell_index_and_size(self) -> None:
        for raw in ("2", "99"):
            with self.subTest(raw=raw):
                p = self._workbook_with_cell(
                    f"oob-index-{raw}.xlsx", _c("A1", t="s", s=1, v=raw),
                    _sst(_si("金额"), _si("数量")),
                )
                self._assert_raises(p, "A1", f"越界：{raw}", "只有 2 项")

    def test_malformed_shared_strings_xml_fails_loudly(self) -> None:
        p = self._workbook_with_cell("broken-sst-xml.xlsx",
                                     _c("A1", t="s", s=1, v="0"),
                                     "<sst><si><t>金额")
        self._assert_raises(p, "xl/sharedStrings.xml", "不是合法 XML")
        p2 = self._workbook_with_cell("wrong-sst-root.xlsx",
                                      _c("A1", t="s", s=1, v="0"),
                                      f'<notSst xmlns="{NS}"/>')
        self._assert_raises(p2, "xl/sharedStrings.xml", "根元素应为 sst")

    def test_cli_malformed_input_non_success_with_clear_diagnostics(self) -> None:
        cases = [
            (self._workbook_with_cell("cli-missing-sst.xlsx",
                                      _c("A1", t="s", s=1, v="0"), None),
             ["A1", "索引 0", "xl/sharedStrings.xml"]),
            (self._workbook_with_cell("cli-oob.xlsx",
                                      _c("A1", t="s", s=1, v="99"),
                                      _sst(_si("金额"), _si("数量"))),
             ["A1", "99", "越界"]),
        ]
        for path, needles in cases:
            with self.subTest(path=path.name):
                proc = _run_cli(path)
                combined = proc.stdout + proc.stderr
                self.assertEqual(proc.returncode, 1, combined)
                self.assertNotIn("Traceback", combined)
                self.assertIn("SheetTextError", proc.stderr)
                for needle in needles:
                    self.assertIn(needle, proc.stderr)
                self.assertNotIn("结果: PASS", proc.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
