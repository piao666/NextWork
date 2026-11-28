import { OfficeEditorId } from '../core/officeEditor';
import { type OfficeFileBridge, officeFileChannels, type OfficePackageInfo, type OfficePackageLimits } from '../core/officeFile';

export const SheetFileIpc = officeFileChannels(OfficeEditorId.Sheet);

/** Content the editor cannot keep consistent while cells change; such workbooks open read only. */
export const SheetReadOnlyReason = {
  Protection: 'protection',
  PivotTables: 'pivot-tables',
  ArrayFormulas: 'array-formulas',
  ExternalLinks: 'external-links',
  DataConnections: 'data-connections',
  Signature: 'signature',
  Macros: 'macros',
} as const;
export type SheetReadOnlyReason = typeof SheetReadOnlyReason[keyof typeof SheetReadOnlyReason];

/** Content saved back untouched but not shown by the editor. */
export const SheetHiddenContent = {
  /** Links the grid cannot show (on numbers or formulas, or to names); found by the renderer. */
  Hyperlinks: 'hyperlinks',
  ChartSheets: 'chart-sheets',
  /** Shapes, groups and pictures the editor cannot draw; found by the renderer when it loads the file. */
  Drawings: 'drawings',
} as const;
export type SheetHiddenContent = typeof SheetHiddenContent[keyof typeof SheetHiddenContent];

export interface SheetPackageInfo extends OfficePackageInfo<SheetReadOnlyReason> {
  hidden: SheetHiddenContent[];
}

export const SHEET_PACKAGE_LIMITS: OfficePackageLimits = {
  maxFileBytes: 20 * 1024 * 1024,
  maxExpandedBytes: 200 * 1024 * 1024,
  maxPartBytes: 100 * 1024 * 1024,
  maxParts: 4096,
};

/**
 * Workbooks with more stored cells than this open in the read-only preview.
 *
 * 2026-11-27 冻结点实测：这是 Sheet 编辑链的**第一约束**，比 8MB 字节闸先撞上。
 * 6 列紧凑样本 4MB 就有 52.6 万格 → 4/6/7.5MB 三档全部由本闸拒开（TooLarge），
 * `OFFICE_DOC_EDIT_SAFE_MAX_BYTES_BY_FORMAT.sheet` 的 8MB 只对低密度大文件兜底。
 * 拒开后主线程 maxGap 仅 85–226ms（导入在 file worker 里做），代价是 3–5.6s 的
 * 导入耗时而非冻结。数据见 output/freeze-test/dev-results-r3.jsonl。
 */
export const SHEET_MAX_CELLS = 500_000;

export type SheetFileBridge = OfficeFileBridge<SheetPackageInfo>;
