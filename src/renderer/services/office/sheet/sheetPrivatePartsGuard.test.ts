import { describe, expect, test, vi } from 'vitest';

import { makeSheetFixture, SHEET_FIXTURE_PARTS as PARTS } from '../../../../../tests/fixtures/sheet';

/** Lets one test make the guard reject, to prove the exporter wires it in. */
const guard = vi.hoisted(() => ({ reject: false }));

vi.mock('./sheetPrivatePartsGuard', async importOriginal => {
  const actual = await importOriginal<typeof import('./sheetPrivatePartsGuard')>();
  return {
    ...actual,
    assertPrivatePartsPreserved: (baseline: ReadonlyMap<string, Uint8Array>, output: ReadonlyMap<string, Uint8Array>) => {
      if (guard.reject) throw new actual.PrivatePartsGuardError(actual.inspectPrivateParts(baseline, output));
      return actual.assertPrivatePartsPreserved(baseline, output);
    },
  };
});

import {
  assertPrivatePartsPreserved, inspectPrivateParts, PrivatePartProblem, privatePictureParts, snapshotPrivateParts,
} from './sheetPrivatePartsGuard';
import { exportXlsx, SheetExportIssue, XlsxExportError } from './xlsxExport';
import { importXlsx } from './xlsxImport';
import { updateWorkbookRelationships } from './xlsxStructureExport';

const OPTIONS = { name: 'wps.xlsx', univerLocale: 'zhCN', formatLocale: 'zh' as const, maxCells: 100_000 };
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WPS_CELL_IMAGE_REL = 'http://www.wps.cn/officeDocument/2020/cellImage';

const CELL_IMAGES = 'xl/cellimages.xml';
const CELL_IMAGES_RELS = 'xl/_rels/cellimages.xml.rels';
const MEDIA = 'xl/media/image1.png';
const SHEET_TWO_RELS = 'xl/worksheets/_rels/sheet2.xml.rels';

/** The two pictures the worksheet shows. */
const WPS_SHEET = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + `<worksheet xmlns="${NS}"><dimension ref="A1:B3"/><sheetFormatPr defaultRowHeight="15"/><sheetData>`
  + '<row r="1"><c r="A1" t="str"><f>DISPIMG("ID_0A1B2C",1)</f><v>#NAME?</v></c><c r="B1"><v>1</v></c></row>'
  + '<row r="2"><c r="A2" t="str"><f>DISPIMG("ID_3D4E5F",1)</f><v>#NAME?</v></c></row>'
  + '<row r="3"><c r="A3" t="inlineStr"><is><t>note</t></is></c></row>'
  + '</sheetData></worksheet>';

const cellImagesXml = (names: string[]): string => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  + '<etc:cellImages xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData">'
  + names.map(name => '<etc:cellImage><xdr:pic xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">'
    + `<xdr:nvPicPr><xdr:cNvPr id="2" name="${name}"/><xdr:cNvPicPr/></xdr:nvPicPr>`
    + '<xdr:blipFill><a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:embed="rId1"'
    + ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></xdr:blipFill>'
    + '<xdr:spPr/></xdr:pic></etc:cellImage>').join('')
  + '</etc:cellImages>';

const CELL_IMAGES_XML = cellImagesXml(['ID_0A1B2C', 'ID_3D4E5F']);

const CELL_IMAGES_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">`
  + `<Relationship Id="rId1" Type="${WPS_CELL_IMAGE_REL}" Target="../media/image1.png"/></Relationships>`;

/** A minimal PNG: the guard compares bytes, so it must survive the round trip unchanged. */
const MEDIA_BYTES = '\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR\u0000\u0000\u0000\u0001\u0000\u0000\u0000\u0001';

/** The private part is reachable only through the sheet that shows it — the reachability trap. */
const SHEET_TWO_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}">`
  + `<Relationship Id="rId9" Type="${WPS_CELL_IMAGE_REL}" Target="../cellimages.xml"/></Relationships>`;

/** The WPS parts a real file carries, plus the DISPIMG cells that show them. */
const wpsOverrides = (overrides: Record<string, string> = {}): Record<string, string> => ({
  [PARTS.data]: WPS_SHEET,
  [SHEET_TWO_RELS]: SHEET_TWO_RELS_XML,
  [CELL_IMAGES]: CELL_IMAGES_XML,
  [CELL_IMAGES_RELS]: CELL_IMAGES_RELS_XML,
  [MEDIA]: MEDIA_BYTES,
  ...overrides,
});

const encode = (text: string) => new TextEncoder().encode(text);

/** Baseline package of the WPS workbook, as the exporter sees it. */
async function wpsBaseline() {
  const bytes = await makeSheetFixture(wpsOverrides());
  return { bytes, imported: importXlsx(bytes, OPTIONS) };
}

describe('private part inventory', () => {
  test('reports media, the picture list, its relationships and the DISPIMG references', async () => {
    const { imported } = await wpsBaseline();
    const snapshot = snapshotPrivateParts(imported.baseline.pkg.files);
    expect(snapshot.media.map(entry => entry.name)).toEqual([MEDIA]);
    expect(snapshot.cellImages.map(entry => entry.name)).toEqual([CELL_IMAGES]);
    expect(snapshot.cellImagesRelationships.map(entry => entry.name)).toEqual([CELL_IMAGES_RELS]);
    expect(snapshot.relationships.map(entry => entry.type)).toEqual([WPS_CELL_IMAGE_REL]);
    expect(snapshot.dispimg).toEqual(['ID_0A1B2C', 'ID_3D4E5F']);
    expect(snapshot.declared).toEqual(['ID_0A1B2C', 'ID_3D4E5F']);
  });

  test('a workbook without pictures has nothing to protect', async () => {
    const imported = importXlsx(await makeSheetFixture(), OPTIONS);
    expect(inspectPrivateParts(imported.baseline.pkg.files, imported.baseline.pkg.files)).toMatchObject({
      ok: true, problems: [], missingMedia: [], danglingImages: [],
    });
  });
});

describe('private part guard', () => {
  test('an unchanged package passes', async () => {
    const { imported } = await wpsBaseline();
    const files = imported.baseline.pkg.files;
    expect(inspectPrivateParts(files, new Map(files)).ok).toBe(true);
  });

  test('losing a picture is refused', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.delete(MEDIA);
    const diff = inspectPrivateParts(imported.baseline.pkg.files, output);
    expect(diff.ok).toBe(false);
    expect(diff.problems).toContain(PrivatePartProblem.MediaMissing);
    expect(diff.missingMedia).toEqual([MEDIA]);
    expect(() => assertPrivatePartsPreserved(imported.baseline.pkg.files, output)).toThrow(/Refusing to save/);
  });

  test('rewriting a picture is refused as well', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.set(MEDIA, encode('recompressed'));
    const diff = inspectPrivateParts(imported.baseline.pkg.files, output);
    expect(diff.problems).toContain(PrivatePartProblem.MediaModified);
    expect(diff.modifiedMedia).toEqual([MEDIA]);
  });

  test('losing the picture list is refused', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.delete(CELL_IMAGES);
    expect(inspectPrivateParts(imported.baseline.pkg.files, output).problems).toContain(PrivatePartProblem.CellImagesMissing);
  });

  test('losing the picture list relationships is refused', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.delete(CELL_IMAGES_RELS);
    expect(inspectPrivateParts(imported.baseline.pkg.files, output).problems)
      .toContain(PrivatePartProblem.CellImagesRelationshipsMissing);
  });

  test('dropping the WPS private relationship is refused', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.set(SHEET_TWO_RELS, encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}"/>`));
    const diff = inspectPrivateParts(imported.baseline.pkg.files, output);
    expect(diff.problems).toContain(PrivatePartProblem.PrivateRelationshipMissing);
    expect(diff.missingRelationships).toHaveLength(1);
  });

  test('deleting a rels part whose host survives is refused', async () => {
    // WPS reaches cellimages.xml through a private relationship on a .rels file. Dropping that
    // file while its host stays leaves cellimages.xml and every picture byte intact yet
    // unreachable — as damaging as deleting them. Only a host deleted alongside its rels
    // (the sheet-removal case below) is a legitimate reclaim.
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    const host = SHEET_TWO_RELS.replace('/_rels/', '/').replace(/\.rels$/, '');
    output.delete(SHEET_TWO_RELS);
    expect(output.has(host)).toBe(true);
    expect(output.has(CELL_IMAGES)).toBe(true);
    expect(output.has(MEDIA)).toBe(true);
    const diff = inspectPrivateParts(imported.baseline.pkg.files, output);
    expect(diff.problems).toContain(PrivatePartProblem.PrivateRelationshipMissing);
    expect(diff.ok).toBe(false);
  });

  test('a DISPIMG formula pointing at a missing picture is refused', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.set(PARTS.data, encode(WPS_SHEET.replace('ID_3D4E5F', 'ID_GONE')));
    const diff = inspectPrivateParts(imported.baseline.pkg.files, output);
    expect(diff.problems).toContain(PrivatePartProblem.DispimgDangling);
    expect(diff.danglingImages).toEqual(['ID_GONE']);
  });

  test('a picture that was already dangling in the file is not blamed on the save', async () => {
    // A WPS workbook whose DISPIMG cells outlive their cellimages.xml: saving must not be
    // blocked forever by a defect the user cannot fix in this editor.
    const bytes = await makeSheetFixture(wpsOverrides({ [CELL_IMAGES]: undefined as unknown as string }));
    const imported = importXlsx(bytes, OPTIONS);
    expect(inspectPrivateParts(imported.baseline.pkg.files, new Map(imported.baseline.pkg.files)).ok).toBe(true);
  });

  test('pictures added while editing pass', async () => {
    const { imported } = await wpsBaseline();
    const output = new Map(imported.baseline.pkg.files);
    output.set('xl/media/image2.png', encode('new picture'));
    expect(inspectPrivateParts(imported.baseline.pkg.files, output).ok).toBe(true);
  });
});

describe('private parts survive a save', () => {
  const current = (imported: ReturnType<typeof importXlsx>) => {
    const snapshot = structuredClone(imported.data);
    (snapshot.sheets['sheet-0'].cellData![0] as Record<number, { v?: number }>)[1].v = 7;
    return snapshot;
  };

  test('an incremental save keeps every picture part byte for byte', async () => {
    const { bytes, imported } = await wpsBaseline();
    const saved = exportXlsx({ baseline: imported.baseline, current: current(imported), resolveFormula: () => undefined }, bytes);
    expect(saved.changed).toBe(true);
    const output = new Map(Object.entries(await unzip(saved.bytes)));
    expect(output.has(CELL_IMAGES)).toBe(true);
    expect(output.has(CELL_IMAGES_RELS)).toBe(true);
    expect(new TextDecoder().decode(output.get(MEDIA)!)).toBe(MEDIA_BYTES);
    expect(inspectPrivateParts(imported.baseline.pkg.files, output).ok).toBe(true);
  });

  test('deleting the sheet that shows the pictures keeps them', async () => {
    const { bytes, imported } = await wpsBaseline();
    const snapshot = structuredClone(imported.data);
    delete snapshot.sheets['sheet-1'];
    snapshot.sheetOrder = snapshot.sheetOrder.filter(id => id !== 'sheet-1');
    const saved = exportXlsx({ baseline: imported.baseline, current: snapshot, resolveFormula: () => undefined }, bytes);
    const output = new Map(Object.entries(await unzip(saved.bytes)));
    expect(output.has(CELL_IMAGES)).toBe(true);
    expect(output.has(CELL_IMAGES_RELS)).toBe(true);
    expect(new TextDecoder().decode(output.get(MEDIA)!)).toBe(MEDIA_BYTES);
  });

  test('the reachability reclamation leaves private parts alone', async () => {
    const { imported } = await wpsBaseline();
    const files = new Map(imported.baseline.pkg.files);
    const sheetTwo = imported.baseline.sheets.find(sheet => sheet.part === PARTS.summary)!;
    updateWorkbookRelationships(files, imported.baseline, [], [sheetTwo]);
    expect(files.has(PARTS.summary)).toBe(false);
    expect(files.has(CELL_IMAGES)).toBe(true);
    expect(files.has(CELL_IMAGES_RELS)).toBe(true);
    expect(files.has(MEDIA)).toBe(true);
  });

  test('the guard runs on the export path that both save and flush take', async () => {
    const { bytes, imported } = await wpsBaseline();
    expect(() => exportXlsx({ baseline: imported.baseline, current: current(imported), resolveFormula: () => undefined }, bytes)).not.toThrow();
  });

  test('a save the guard rejects is refused with the private-parts issue', async () => {
    const { bytes, imported } = await wpsBaseline();
    guard.reject = true;
    try {
      let caught: unknown;
      try {
        exportXlsx({ baseline: imported.baseline, current: current(imported), resolveFormula: () => undefined }, bytes);
      } catch (error) {
        caught = error;
      }
      // The worker and the session only recognise XlsxExportError: without the wrap the refusal
      // would surface as a generic IO error with no explanation.
      expect(caught).toBeInstanceOf(XlsxExportError);
      expect((caught as XlsxExportError).issue).toBe(SheetExportIssue.PrivateParts);
      expect((caught as XlsxExportError).message).toContain('Refusing to save');
    } finally {
      guard.reject = false;
    }
  });
});

describe('private part whitelist', () => {
  test('covers the picture list, its relationships and the pictures they reach', async () => {
    const { imported } = await wpsBaseline();
    const whitelist = privatePictureParts(imported.baseline.pkg.files);
    expect([...whitelist].sort()).toEqual([CELL_IMAGES, CELL_IMAGES_RELS, MEDIA].sort());
  });

  test('leaves an ordinary workbook nothing to protect', async () => {
    const imported = importXlsx(await makeSheetFixture(), OPTIONS);
    expect(privatePictureParts(imported.baseline.pkg.files).size).toBe(0);
  });
});

describe('export refusals', () => {
  test('the private-parts issue is part of the export issue set', () => {
    expect(SheetExportIssue.PrivateParts).toBe('private-parts');
    expect(new XlsxExportError(SheetExportIssue.PrivateParts, 'x').issue).toBe('private-parts');
  });
});

/** Minimal OPC reader: enough to inspect the saved package. */
async function unzip(bytes: Uint8Array): Promise<Record<string, Uint8Array>> {
  const { unzipSync } = await import('fflate');
  return unzipSync(bytes);
}
