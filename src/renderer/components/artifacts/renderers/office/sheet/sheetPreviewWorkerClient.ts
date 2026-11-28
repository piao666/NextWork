// 预览解析 Worker 的一次性客户端：post → 等结果 → terminate。
// 任何失败（Worker 起不来/解析抛错/超时）都 reject，由调用方决定回落。
import type { SheetPreviewWorkerRequest, SheetPreviewWorkerResponse } from './sheetPreview.worker';
import type { SheetData } from './sheetPreviewModel';

/** 大工作簿解析上限：12MB 样本 Worker 内约 10–20s，留足余量；超时回落主线程分块。 */
const PREVIEW_WORKER_TIMEOUT_MS = 120_000;

export function parseSheetPreviewInWorker(
  data: ArrayBuffer,
  fileName: string,
  pendingLabel: string,
  isAborted?: () => boolean,
): Promise<SheetData[]> {
  return new Promise<SheetData[]>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sheetPreview.worker.ts', import.meta.url), { type: 'module' });
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Sheet preview worker timed out'));
    }, PREVIEW_WORKER_TIMEOUT_MS);
    const cleanup = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    worker.onmessage = (event: MessageEvent<SheetPreviewWorkerResponse>) => {
      cleanup();
      if (isAborted?.()) { reject(new Error('Aborted')); return; }
      const response = event.data;
      if (response.ok) resolve(response.sheets);
      else reject(new Error(response.error));
    };
    worker.onerror = event => {
      cleanup();
      reject(new Error(event.message || 'Sheet preview worker failed'));
    };
    if (isAborted?.()) {
      cleanup();
      reject(new Error('Aborted'));
      return;
    }
    const request: SheetPreviewWorkerRequest = { data, fileName, pendingLabel };
    // data 不 transfer：调用方（主线程回落路径）可能还要用同一份 buffer。
    worker.postMessage(request);
  });
}
