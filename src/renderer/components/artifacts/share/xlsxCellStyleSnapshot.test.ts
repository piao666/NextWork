import { describe, expect, test } from 'vitest';

import { XlsxStyles } from '../../../services/office/sheet/xlsxStyles';
import { cellStyleCss, createSheetCellCssResolver, sheetCellStyleIndexes, sheetFontFamilyCss } from './xlsxCellStyleSnapshot';

const STYLES_XML = [
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
  '<fonts count="5">',
  '<font><sz val="11"/><color theme="1"/><name val="宋体"/></font>',
  '<font><b/><sz val="11"/><name val="宋体"/></font>',
  '<font><i/><sz val="11"/><name val="宋体"/></font>',
  '<font><u/><sz val="11"/><name val="宋体"/></font>',
  '<font><strike/><sz val="16.5"/><color rgb="FFFF0000"/><name val="Arial"/></font>',
  '</fonts>',
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>',
  '<fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/></patternFill></fill></fills>',
  '<borders count="2"><border/><border><left style="thin"><color rgb="FF000000"/></left><bottom style="medium"/></border></borders>',
  '<cellXfs count="6">',
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0"/>',
  '<xf numFmtId="0" fontId="2" fillId="0" borderId="0"/>',
  '<xf numFmtId="0" fontId="3" fillId="0" borderId="0"/>',
  '<xf numFmtId="0" fontId="4" fillId="0" borderId="1"><alignment horizontal="center" vertical="center"/></xf>',
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>',
  '</cellXfs>',
  '</styleSheet>',
].join('');

const SHEET_XML = [
  '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
  '<row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="1" t="s"><v>1</v></c></row>',
  '<row r="2"><c r="A2" s="2"><v>1</v></c><c s="3"><v>2</v></c><c r="C2"><v>3</v></c></row>',
  '<row r="3"><c r="AA3" s="4"/><c r="AB3" s="5"/></row>',
  '</sheetData></worksheet>',
].join('');

describe('xlsxCellStyleSnapshot', () => {
  test('maps every styled cell address to its cellXfs index', () => {
    const indexes = sheetCellStyleIndexes(SHEET_XML);
    expect(Object.fromEntries(indexes)).toEqual({ A1: 1, B1: 1, A2: 2, B2: 3, AA3: 4, AB3: 5 });
  });

  test('turns fonts, fills, alignment and borders into inline css', () => {
    const styles = new XlsxStyles(STYLES_XML, undefined, 'zh');
    const { sheetCss, baseFontFamily } = createSheetCellCssResolver(styles);
    const { cells } = sheetCss(SHEET_XML);

    expect(baseFontFamily).toContain("'宋体'");
    expect(cells.get('A1')).toBe('font-weight:bold;background-color:#FFFF00');
    expect(cells.get('A2')).toBe('font-weight:normal;font-style:italic');
    expect(cells.get('B2')).toBe('font-weight:normal;text-decoration:underline');
    const fancy = cells.get('AA3')!;
    expect(fancy).toContain("font-family:'Arial',sans-serif");
    expect(fancy).toContain('font-size:19.5px');
    expect(fancy).toContain('text-decoration:line-through');
    expect(fancy).toContain('color:#FF0000');
    expect(fancy).toContain('text-align:center');
    expect(fancy).toContain('vertical-align:middle');
    expect(fancy).toContain('border-left:1px solid #000000');
    expect(fancy).toContain('border-bottom:2px solid #000000');
    // Same look as the default font: nothing to emit.
    expect(cells.has('AB3')).toBe(false);
    expect(cells.has('C2')).toBe(false);
  });

  test('adds platform look-alikes for Chinese office fonts', () => {
    expect(sheetFontFamilyCss('宋体')).toBe("'宋体','SimSun','Songti SC','STSong',serif");
    expect(sheetFontFamilyCss('Calibri')).toBe("'Calibri',sans-serif");
  });

  test('font names cannot break out of the css value', () => {
    expect(sheetFontFamilyCss('x\';}</style><script>')).toBe("'x/stylescript',sans-serif");
    expect(sheetFontFamilyCss('  ')).toBeUndefined();
  });

  test('plain style emits nothing', () => {
    const base = { name: 'Calibri', size: 11, bold: false, italic: false, strike: false };
    expect(cellStyleCss({ font: { ...base }, border: {}, alignment: { wrap: false, shrink: false } }, base)).toBe('');
  });
});
