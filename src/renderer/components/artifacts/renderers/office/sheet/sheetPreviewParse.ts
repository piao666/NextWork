// Sheet 只读预览的解析预算（2026-11-27 冻结点实测）。
//
// 实测（dev 梯度 r3，6 列销售明细样本）：预览链把整本工作簿一次性物化成
// CellData[][]，12MB≈158 万格、16MB≈210 万格，主线程连续冻结 11.4s / 11.0s
//（50ms 心跳探针 maxGap）。编辑器链有 SHEET_MAX_CELLS=500k 拒编辑，预览链
// 此前没有任何闸。两道防线：
//   1. 字节闸：包体 > OFFICE_DOC_AUTO_RENDER_MAX_BYTES(8MB) 不自动解析，
//      出确认闸（SheetRenderer），用户点头才继续；
//   2. 解析离线程 + 分块兜底：确认继续后整链走 sheetPreview.worker（XLSX.read +
//      JSZip 公式缓存扫描 + 百万格物化都是同步段，分块救不了 read/scan，只能离线程）；
//      Worker 不可用时回落主线程，按行分块让出，每块预算 SHEET_PREVIEW_CHUNK_MS。
//
// 实测结果（同一样本、同一探针）：12MB maxGap 11358→1285ms、16MB 11029→1681ms，
// 确认闸本身 112/193ms，行数 262,713/350,130 正确。剩余 1.3–1.7s 不在渲染段——
// 阶段埋点显示 Worker 提交后首帧仅 1ms，开销在百万 CellData 对象的结构化克隆
// 反序列化（未证实，如需再压可改传紧凑列式数组）。workerMs 21070/26138 属后台耗时，
// 期间界面可交互。
//
// 2026-11-28 打包态复测（NextWork Test 1.1.44）：12MB maxGap 1130ms、16MB 941ms，
// 日志为 `parse done (worker)` 且无 fallback —— **Worker 从 app.asar 内正常加载**，
// 这是打包链最容易静默降级的一环，已实证通过。首帧 100/172ms（dev 1–3ms），
// 打包态首次布局无热更缓存，仍在百毫秒量级不构成冻结。

/** 单个同步块的毫秒预算：块间让出主线程，交互不被长时间饿死。 */
export const SHEET_PREVIEW_CHUNK_MS = 24;

/** 让出主线程一拍。macrotask 而非 microtask：microtask 不让渲染/输入插队。 */
export function yieldToMain(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

/**
 * 按时间预算分块跑同步循环。每处理一项检查一次时钟（performance.now 开销
 * 纳秒级，相对单格物化可忽略）；超预算即 await 让出，下一拍继续。
 * shouldAbort 在每次让出后检查，组件卸载/换文件时及时止损。
 */
export async function runChunked<T>(
  items: readonly T[],
  worker: (item: T, index: number) => void,
  options: { shouldAbort?: () => boolean; chunkMs?: number } = {},
): Promise<boolean> {
  const chunkMs = options.chunkMs ?? SHEET_PREVIEW_CHUNK_MS;
  let chunkStart = performance.now();
  for (let i = 0; i < items.length; i++) {
    worker(items[i], i);
    if (performance.now() - chunkStart >= chunkMs) {
      await yieldToMain();
      if (options.shouldAbort?.()) return false;
      chunkStart = performance.now();
    }
  }
  return true;
}

