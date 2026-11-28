// Sheet 只读预览解析 Worker（2026-11-27 冻结点实测）。
//
// 12MB 样本（26 万行×6 列）在主线程 XLSX.read + 公式缓存扫描 + 物化，
// 即便物化分块后仍余 9.1s 连续冻结（read/扫描是 SheetJS/JSZip 同步段，
// 无法分块）。整条解析链搬进 Worker：主线程只接收成品 SheetData[]，
// 期间界面完全响应。小文件（≤8MB）仍走主线程原路径，口径由
// sheetPreviewModel 共享保证一致。
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

import { createSheetFormulaPreview } from './sheetFormulaPreview';
import {
  finalizeSheet,
  getColumnWidths,
  materializeRow,
  type SheetData,
  type SheetMaterializeContext,
} from './sheetPreviewModel';

export interface SheetPreviewWorkerRequest {
  data: ArrayBuffer;
  fileName: string;
  pendingLabel: string;
}

export type SheetPreviewWorkerResponse =
  | { ok: true; sheets: SheetData[] }
  | { ok: false; error: string };

self.onmessage = async (event: MessageEvent<SheetPreviewWorkerRequest>) => {
  const { data, fileName, pendingLabel } = event.data;
  try {
    const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
    const workbook = ext === '.csv' || ext === '.tsv'
      ? XLSX.read(new TextDecoder('utf-8').decode(new Uint8Array(data)), {
          type: 'string',
          FS: ext === '.tsv' ? '\t' : undefined,
        })
      : XLSX.read(new Uint8Array(data), {
          type: 'array',
          cellStyles: true,
          cellFormula: true,
          cellNF: true,
          sheetStubs: true,
        });
    // zip 只解一次：公式缓存扫描复用（主线程路径里 read 与扫描各解一次，
    // Worker 里顺手省掉重复解压）。
    const header = new Uint8Array(data, 0, Math.min(2, data.byteLength));
    const zip = header[0] === 0x50 && header[1] === 0x4b ? await JSZip.loadAsync(data) : undefined;
    const getCellDisplay = await createSheetFormulaPreview(workbook, data, XLSX, zip);

    const sheets: SheetData[] = [];
    for (const name of workbook.SheetNames) {
      const sheet = workbook.Sheets[name];
      const range = XLSX.utils.decode_range(sheet['!ref'] || 'A1');
      const colCount = range.e.c - range.s.c + 1;
      const ctx: SheetMaterializeContext = {
        name,
        sheet: sheet as Record<string, unknown>,
        range,
        colWidths: getColumnWidths(sheet as Record<string, unknown>, range, colCount),
        utils: XLSX.utils,
        getCellDisplay,
        pendingLabel,
      };
      const rows = [];
      let hasPendingFormulas = false;
      for (let r = range.s.r; r <= range.e.r; r++) {
        const { row, pending } = materializeRow(ctx, r);
        if (pending) hasPendingFormulas = true;
        rows.push(row);
      }
      sheets.push(finalizeSheet(ctx, rows, hasPendingFormulas));
    }
    (self as unknown as Worker).postMessage({ ok: true, sheets } satisfies SheetPreviewWorkerResponse);
  } catch (e) {
    (self as unknown as Worker).postMessage({
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    } satisfies SheetPreviewWorkerResponse);
  }
};
