import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import * as XLSX from 'xlsx';

import { createSheetFormulaPreview } from './sheetFormulaPreview';

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const numberCell = (address: string, value: number): string => `<c r="${address}" t="n"><v>${value}</v></c>`;
const textCell = (address: string, value: string): string => `<c r="${address}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
const formulaCell = (address: string, formula: string, cache = '<v/>', attributes = ''): string => (
  `<c r="${address}" ${attributes}><f>${escapeXml(formula)}</f>${cache}</c>`
);

async function fixture(sheets: Array<{ name: string; cells: string[] }>) {
  const zip = new JSZip();
  const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const relNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  zip.file('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/worksheets/data${index}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`);
  zip.file('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="root" Type="${relNamespace}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<workbook xmlns="${namespace}" xmlns:r="${relNamespace}"><sheets>${sheets.map((sheet, index) => `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 7}" r:id="relation${index + 9}"/>`).join('')}</sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, index) => `<Relationship Id="relation${index + 9}" Type="${relNamespace}/worksheet" Target="worksheets/data${index}.xml"/>`).join('')}</Relationships>`);
  sheets.forEach((sheet, index) => {
    const rows = new Map<string, string[]>();
    for (const cell of sheet.cells) {
      const row = cell.match(/r="[A-Z]+(\d+)"/)![1];
      rows.set(row, [...(rows.get(row) ?? []), cell]);
    }
    zip.file(`xl/worksheets/data${index}.xml`, `<worksheet xmlns="${namespace}"><sheetData>${[...rows].map(([row, cells]) => `<row r="${row}">${cells.join('')}</row>`).join('')}</sheetData></worksheet>`);
  });
  const data = await zip.generateAsync({ type: 'arraybuffer' });
  const workbook = XLSX.read(data, { type: 'array', cellFormula: true, cellStyles: true, cellNF: true, sheetStubs: true });
  return { data, workbook, get: await createSheetFormulaPreview(workbook, data, XLSX) };
}

describe('spreadsheet formula preview', () => {
  test('reproduces SheetJS missing-cache zero and calculates the supplied minimal example', async () => {
    const { workbook, get } = await fixture([
      { name: '汇总', cells: [
        formulaCell('B1', 'SUM(数据!A1:A5)'),
        formulaCell('B2', 'COUNTIF(数据!B1:B5,"甲")'),
        formulaCell('B3', '数据!A1*2'),
        numberCell('B4', 99),
      ] },
      { name: '数据', cells: [10, 20, 30, 40, 50].flatMap((value, index) => [
        numberCell(`A${index + 1}`, value), textCell(`B${index + 1}`, index === 0 ? '甲' : '乙'),
      ]) },
    ]);
    expect(workbook.Sheets['汇总'].B1.v).toBe(0);
    expect([1, 2, 3, 4].map(row => get('汇总', `B${row}`).text)).toEqual(['150', '1', '20', '99']);
    expect(get('汇总', 'B1').pending).toBe(false);
    expect(workbook.Sheets['汇总'].B1.v).toBe(0);
    expect(workbook.Sheets['汇总'].B1.f).toBe('SUM(数据!A1:A5)');
  });

  test('calculates the diagnostic report COUNTA, absolute COUNTIF, totals and percentages', async () => {
    const { workbook, get } = await fixture([
      { name: '汇总', cells: [
        numberCell('B7', 612), numberCell('B9', 288),
        formulaCell('B10', 'COUNTA(明细!A2:A186)'), formulaCell('B11', 'B9/B7'),
        formulaCell('B17', 'COUNTIF(明细!$L$2:$L$186,"requests 和 limits 均未设置")'),
        formulaCell('B18', 'COUNTIF(明细!$L$2:$L$186,"requests 未设置")'),
        formulaCell('B19', 'COUNTIF(明细!$L$2:$L$186,"limits 未设置")'),
        formulaCell('B20', 'SUM(B17:B19)'),
        formulaCell('B24', 'COUNTIF(明细!$B$2:$B$186,"kube-system")'),
      ] },
      { name: '明细', cells: Array.from({ length: 185 }, (_, index) => [
        numberCell(`A${index + 2}`, index + 1),
        textCell(`B${index + 2}`, index < 29 ? 'kube-system' : 'other'),
        textCell(`L${index + 2}`, index < 149 ? 'requests 和 limits 均未设置' : 'limits 未设置'),
      ]).flat() },
    ]);
    workbook.Sheets['汇总'].B11.z = '0.0%';
    expect(['B10', 'B11', 'B17', 'B18', 'B19', 'B20', 'B24'].map(address => get('汇总', address).text))
      .toEqual(['185', '47.1%', '149', '0', '36', '185', '29']);
  });

  test('preserves genuine cached zero, formatted values and cached unsupported formulas', async () => {
    const { workbook, get } = await fixture([{ name: 'Sheet', cells: [
      formulaCell('A1', 'UNSUPPORTED()', '<v>0</v>'),
      formulaCell('A2', 'UNSUPPORTED()', '<v>0.25</v>'),
      formulaCell('A3', 'UNSUPPORTED()', '<v/>', 't="str"'),
      numberCell('A4', 0),
    ] }]);
    workbook.Sheets.Sheet.A2.w = '25%';
    expect(['A1', 'A2', 'A3', 'A4'].map(address => get('Sheet', address)))
      .toEqual([
        { text: '0', formula: '=UNSUPPORTED()', pending: false },
        { text: '25%', formula: '=UNSUPPORTED()', pending: false },
        { text: '', formula: '=UNSUPPORTED()', pending: false },
        { text: '0', formula: undefined, pending: false },
      ]);
  });

  test.each(['<v/>', '<v></v>', '<v> </v>', ''])('handles missing numeric cache %s without using formatted zero', async cache => {
    const { get } = await fixture([{ name: 'Sheet', cells: [formulaCell('A1', '3+4', cache)] }]);
    expect(get('Sheet', 'A1')).toEqual({ text: '7', formula: '=3+4', pending: false });
  });

  test('handles explicitly numeric cells with missing cache and preserves their formulas', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [formulaCell('A1', '3+4', '<v/>', 't="n"')] }]);
    expect(get('Sheet', 'A1').text).toBe('7');
  });

  test('supports quoted and case-insensitive sheet names, arithmetic, and formula dependencies', async () => {
    const { get } = await fixture([
      { name: 'Summary', cells: [
        formulaCell('A1', "'Data & O''Brien'!$A$1 * (2 + 3) - 10 / 2"),
        formulaCell('A2', 'A1*10%'), formulaCell('A3', 'SUM(a2,1e2,-2)'),
        formulaCell('A4', 'A1-Summary!A2'), formulaCell('A5', 'COUNTA(A1:A4)'),
      ] },
      { name: "Data & O'Brien", cells: [numberCell('A1', 10)] },
    ]);
    expect([1, 2, 3, 4, 5].map(row => get('Summary', `A${row}`).text)).toEqual(['45', '4.5', '102.5', '40.5', '4']);
  });

  test('COUNTA includes empty strings and zero, but not blank cells', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [
      numberCell('A1', 0), textCell('A2', ''), formulaCell('A3', '""'),
      formulaCell('B1', 'COUNTA(A1:A5)'), formulaCell('B2', 'SUM(A1:A5)'),
    ] }]);
    expect(get('Sheet', 'B1').text).toBe('3');
    expect(get('Sheet', 'B2').text).toBe('0');
  });

  test.each([
    'UNSUPPORTED(A1)', 'COUNTIF(A1:A3,"*")', 'SUM(Missing!A1:A3)',
    '1/0', '1e308*1e308', "'[external.xlsx]Sheet1'!A1", 'SUM(A1:XFD1048576)',
    'globalThis.alert(1)', 'SUM(A1:A3);alert(1)', 'A:A', '2^3',
  ])('shows pending instead of fake zero for unavailable formula %s', async formula => {
    const { get } = await fixture([{ name: 'Sheet', cells: [numberCell('A1', 3), formulaCell('B1', formula)] }]);
    expect(get('Sheet', 'B1')).toEqual({ text: '', formula: `=${formula}`, pending: true });
  });

  test('rejects cycles and propagates unresolved dependencies instead of counting them as blanks', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [
      formulaCell('A1', 'A2'), formulaCell('A2', 'A1'), formulaCell('B1', 'SUM(A1:A2)'),
      formulaCell('B2', 'COUNTA(A1:A2)'), formulaCell('B3', 'COUNTIF(A1:A2,"x")'),
    ] }]);
    expect(['A1', 'A2', 'B1', 'B2', 'B3'].every(address => get('Sheet', address).pending)).toBe(true);
  });

  test('keeps CSV plain text and numbers unchanged', async () => {
    const data = new TextEncoder().encode('name,value\n甲,99').buffer;
    const workbook = XLSX.read('name,value\n甲,99', { type: 'string' });
    const get = await createSheetFormulaPreview(workbook, data, XLSX);
    expect(get('Sheet1', 'A2').text).toBe('甲');
    expect(get('Sheet1', 'B2').text).toBe('99');
  });

  test('counts a formula referencing an empty cell as zero rather than an empty cell', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [
      formulaCell('A1', 'C1'), formulaCell('B1', 'COUNTA(A1:A2)'),
    ] }]);
    expect(get('Sheet', 'A1').text).toBe('0');
    expect(get('Sheet', 'B1').text).toBe('1');
  });

  test('calculates shared formulas reconstructed by SheetJS', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [
      numberCell('A1', 10), numberCell('A2', 20),
      '<c r="B1"><f t="shared" ref="B1:B2" si="0">A1*2</f><v/></c>',
      '<c r="B2"><f t="shared" si="0"/><v/></c>',
    ] }]);
    expect(get('Sheet', 'B1').text).toBe('20');
    expect(get('Sheet', 'B2')).toEqual({ text: '40', formula: '=A2*2', pending: false });
  });

  test('marks uncached array formulas pending and shows the actual anchor formula', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [
      numberCell('A1', 10), numberCell('A2', 20),
      '<c r="B1"><f t="array" ref="B1:B2">A1:A2*2</f><v/></c>',
      '<c r="B2"><v/></c>',
    ] }]);
    expect(get('Sheet', 'B1')).toEqual({ text: '', formula: '=A1:A2*2', pending: true });
    expect(get('Sheet', 'B2')).toEqual({ text: '', formula: '=A1:A2*2', pending: true });
  });

  test('limits deep expressions and dependency chains without affecting cached cells', async () => {
    const { get } = await fixture([{ name: 'Sheet', cells: [
      ...Array.from({ length: 80 }, (_, index) => formulaCell(`A${index + 1}`, `A${index + 2}`)),
      formulaCell('B1', `${'('.repeat(80)}1${')'.repeat(80)}`),
      formulaCell('B2', '1+'.repeat(5000) + '1'),
      formulaCell('B3', 'UNSUPPORTED()', '<v>99</v>'),
    ] }]);
    expect(get('Sheet', 'A1').pending).toBe(true);
    expect(get('Sheet', 'B1').pending).toBe(true);
    expect(get('Sheet', 'B2').pending).toBe(true);
    expect(get('Sheet', 'B3').text).toBe('99');
  });

  test('does not trust synthetic zero when ZIP cache metadata cannot be read', async () => {
    const { workbook } = await fixture([{ name: 'Sheet', cells: [
      formulaCell('A1', 'UNSUPPORTED()'), formulaCell('B1', '1+2'),
    ] }]);
    const get = await createSheetFormulaPreview(workbook, new Uint8Array([0x50, 0x4b, 0, 0]).buffer, XLSX);
    expect(get('Sheet', 'A1').pending).toBe(true);
    expect(get('Sheet', 'B1').text).toBe('3');
  });

  test('reads non-self-closing relationships and ignores self-closing blank cells', async () => {
    const { data, workbook } = await fixture([{ name: 'Sheet', cells: [
      '<c r="A1"/>', formulaCell('B1', 'UNSUPPORTED()', '<v>99</v>'),
    ] }]);
    const zip = await JSZip.loadAsync(data);
    for (const path of ['_rels/.rels', 'xl/_rels/workbook.xml.rels']) {
      const xml = await zip.file(path)!.async('string');
      zip.file(path, xml.replace(/(<Relationship\b[^>]*)\/>/g, '$1></Relationship>'));
    }
    const get = await createSheetFormulaPreview(workbook, await zip.generateAsync({ type: 'arraybuffer' }), XLSX);
    expect(get('Sheet', 'B1')).toEqual({ text: '99', formula: '=UNSUPPORTED()', pending: false });
  });
});
