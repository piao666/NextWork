import fs from 'fs';

import { BRAND_MIGRATION_STARTUP_UNITS, type BrandMigrationProgress, type BrandMigrationScope, BrandMigrationStep, type BrandMigrationWork } from '../../shared/branding/migration';

export type BrandMigrationProgressListener = (progress: BrandMigrationProgress) => void;
const REPORT_INTERVAL_MS = 100;
const COPY_CHUNK_BYTES = 1024 * 1024;

/** One ledger is shared by every migration directory. Its denominator is fixed
 * before copying starts; scope/step changes never reset it. */
export class BrandMigrationWorkTracker {
  private completed = 0;
  private fileBytes = 0;
  private fileTotal = 0;
  private fraction = 0;

  constructor(private readonly migrationUnits: number) {}

  beginFile(size: number): void {
    this.fileTotal = size;
    this.fileBytes = 0;
    this.fraction = 0;
  }

  advanceFile(bytes: number): void {
    this.fileBytes += bytes;
    if (this.fileTotal > 0) this.fraction = Math.min(1, this.fileBytes / this.fileTotal);
  }

  completeTask(): void {
    this.completed++;
    this.fileTotal = 0;
    this.fileBytes = 0;
    this.fraction = 0;
  }

  snapshot(): BrandMigrationWork {
    return {
      // External workspace edits can change entry counts after scanning. Never
      // borrow the startup units or fail a safe migration just for display counts.
      completedUnits: Math.min(this.migrationUnits, this.completed + this.fraction),
      totalUnits: this.migrationUnits + BRAND_MIGRATION_STARTUP_UNITS,
    };
  }
}

/** Wall time only throttles IPC; it never contributes to the reported progress. */
export class BrandMigrationProgressReporter {
  private state: BrandMigrationProgress;
  private lastReportedAt = -Infinity;

  constructor(scope: BrandMigrationScope, private readonly listener: BrandMigrationProgressListener, private readonly work: BrandMigrationWorkTracker) {
    this.state = { scope, step: BrandMigrationStep.Scanning, completedBytes: 0, totalBytes: 0, work: work.snapshot() };
    this.report();
  }

  startCopy(totalBytes: number): void {
    this.state = { ...this.state, totalBytes, completedBytes: 0, step: BrandMigrationStep.Copying };
    this.report();
  }

  setStep(step: BrandMigrationStep): void {
    if (this.state.step === step) return;
    this.state = { ...this.state, step };
    this.report();
  }

  beginFile(size: number): void {
    this.work.beginFile(size);
  }

  completeTask(): void {
    this.work.completeTask();
    this.reportIfDue();
  }

  flush(): void {
    this.report();
  }

  private reportIfDue(): void {
    if (performance.now() - this.lastReportedAt >= REPORT_INTERVAL_MS) this.report();
  }

  advance(bytes: number): void {
    this.work.advanceFile(bytes);
    this.state = { ...this.state, completedBytes: this.state.completedBytes + bytes };
    if (this.state.completedBytes >= this.state.totalBytes || performance.now() - this.lastReportedAt >= REPORT_INTERVAL_MS) {
      this.report();
    }
  }

  private report(): void {
    this.lastReportedAt = performance.now();
    this.listener({ ...this.state, work: this.work.snapshot() });
  }
}

/** Preserve copyFile's exclusive destination and permissions while reporting only
 * bytes successfully written. Keep partial output in the existing migration stage. */
export function copyBrandFileWithProgress(source: string, target: string, mode: number, progress: BrandMigrationProgressReporter): void {
  const input = fs.openSync(source, 'r');
  try {
    const output = fs.openSync(target, 'wx', mode);
    try {
      const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
      let read: number;
      while ((read = fs.readSync(input, buffer, 0, buffer.length, null)) > 0) {
        let written = 0;
        while (written < read) {
          const bytes = fs.writeSync(output, buffer, written, read - written);
          if (bytes === 0) throw new Error('Migration file write made no progress');
          written += bytes;
          progress.advance(bytes);
        }
      }
      fs.fchmodSync(output, mode);
    } finally {
      fs.closeSync(output);
    }
  } finally {
    fs.closeSync(input);
  }
}
