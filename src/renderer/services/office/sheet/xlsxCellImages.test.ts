import { describe, expect, test } from 'vitest';

import { makeSheetFixture, SHEET_FIXTURE_PARTS as PARTS } from '../../../../../tests/fixtures/sheet';
import { editorImport } from './sheetEditorImport';
import { importXlsx } from './xlsxImport';

const OPTIONS = { name: 'fixture.xlsx', univerLocale: 'zhCN', formatLocale: 'zh' as const, maxCells: 100_000 };

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const CELL_IMAGES = 'xl/cellimages.xml';

/** WPS cell pictures: the private part plus the `DISPIMG` formulas that show them. */
const WPS_SHEET = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + `<worksheet xmlns="${NS}"><dimension ref="A1:B3"/><sheetFormatPr defaultRowHeight="15"/><sheetData>`
  + '<row r="1"><c r="A1" t="str"><f>DISPIMG("ID_0A1B2C",1)</f><v>#NAME?</v></c><c r="B1"><v>1</v></c></row>'
  + '<row r="2"><c r="A2" t="str"><f>DISPIMG("ID_3D4E5F",1)</f><v>#NAME?</v></c></row>'
  + '<row r="3"><c r="A3" t="inlineStr"><is><t>note</t></is></c></row>'
  + '</sheetData></worksheet>';

const CELL_IMAGES_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<etc:cellImages xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData">'
  + '<etc:cellImage><xdr:pic xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">'
  + '<xdr:nvPicPr><xdr:cNvPr id="2" name="ID_0A1B2C"/><xdr:cNvPicPr/></xdr:nvPicPr>'
  + '<xdr:blipFill><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></xdr:blipFill>'
  + '<xdr:spPr/></xdr:pic></etc:cellImage></etc:cellImages>';

describe('WPS cell pictures', () => {
  test('a workbook with WPS cell pictures reports the part and the DISPIMG cells', async () => {
    const imported = importXlsx(await makeSheetFixture({ [PARTS.data]: WPS_SHEET, [CELL_IMAGES]: CELL_IMAGES_XML }), OPTIONS);
    expect(imported.wpsCellImages).toEqual({ partPresent: true, dispimgCount: 2 });
    // The formulas stay in the snapshot so that a save writes them back untouched.
    expect(imported.data.sheets['sheet-0'].cellData![0][0].f).toBe('=DISPIMG("ID_0A1B2C",1)');
    // The editor's copy of the import carries the warning on to the view.
    expect(editorImport(imported).wpsCellImages).toEqual({ partPresent: true, dispimgCount: 2 });
  });

  test('DISPIMG formulas without the private part are still reported', async () => {
    const imported = importXlsx(await makeSheetFixture({ [PARTS.data]: WPS_SHEET }), OPTIONS);
    expect(imported.wpsCellImages).toEqual({ partPresent: false, dispimgCount: 2 });
  });

  test('the private part without DISPIMG formulas is reported with no cells', async () => {
    const imported = importXlsx(await makeSheetFixture({ [CELL_IMAGES]: CELL_IMAGES_XML }), OPTIONS);
    expect(imported.wpsCellImages).toEqual({ partPresent: true, dispimgCount: 0 });
  });

  test('an ordinary workbook has no warning at all', async () => {
    const imported = importXlsx(await makeSheetFixture(), OPTIONS);
    expect(imported.wpsCellImages).toBeUndefined();
    expect('wpsCellImages' in imported).toBe(false);
    expect(editorImport(imported).wpsCellImages).toBeUndefined();
  });
});
// 2026-11-27 冻结点实测发现的错误码缺陷：>SHEET_MAX_CELLS 的 too-large 拒开被包成裸
// Error → initialize 按码发布认不出 → Unsupported「加密/损坏」误导文案。修复后必须带
// TooLarge 原码，走只读预览轻提示（与压缩闸同语义）。
describe('workbookImportFailure', () => {
  test('a too-large import refusal carries the TooLarge code', async () => {
    const { workbookImportFailure, XlsxImportError } = await import('./xlsxImport');
    const { OfficeFileError } = await import('../../../../shared/office/core/officeFile');
    const wrapped = workbookImportFailure(new XlsxImportError('too-large', 'Too many cells to edit'));
    expect(wrapped.code).toBe(OfficeFileError.TooLarge);
    expect(wrapped.message).toContain('Too many cells to edit');
  });

  test('an invalid-package refusal stays uncoded (Unsupported fallback)', async () => {
    const { workbookImportFailure, XlsxImportError } = await import('./xlsxImport');
    const wrapped = workbookImportFailure(new XlsxImportError('invalid', 'Missing worksheet'));
    expect(wrapped.code).toBeUndefined();
  });
});
