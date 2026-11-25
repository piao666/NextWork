/**
 * Office 预览/编辑链的耗时埋点（2026-11-23 调试用）。
 *
 * 背景：10MB docx 预览把渲染进程冻结到会话切不动（诊断包 2eb16678 +
 * 本机复现）。冻结期间渲染进程连 IPC 都打不出日志，所以埋点必须：
 *   1. 用 console.error 打 —— 主进程的 console-message 转发只转 error 级别
 *      （见 main.ts 的 web-contents-created），info/warn 不落盘；
 *   2. 每步都带耗时和字节数，卡在哪一步一目了然；
 *   3. start/end 分行打——即使卡死，start 行也已经在日志里。
 *
 * 打完点后判据：最后一条 start 没有 end = 卡在那一步。
 * ⚠️ 调试期专用：定位完成后把 error 降回 info 或删除调用点。
 */

const TAG = '[OfficeDocDiag]';

export interface DocDiagStage {
  end: (extra?: Record<string, unknown>) => void;
}

export function docDiagStart(stage: string, bytes?: number): DocDiagStage {
  const startedAt = performance.now();
  const sizeNote = bytes !== undefined ? ` bytes=${bytes}` : '';
  console.error(`${TAG} ${stage} start${sizeNote}`);
  return {
    end: (extra) => {
      const elapsed = performance.now() - startedAt;
      const extraNote = extra ? ` ${JSON.stringify(extra)}` : '';
      console.error(`${TAG} ${stage} end elapsedMs=${Math.round(elapsed)}${extraNote}`);
    },
  };
}

/** 阶段说明：一次性事件（比如闸触发、走编辑器还是预览链）。 */
export function docDiagEvent(event: string, detail?: Record<string, unknown>): void {
  const detailNote = detail ? ` ${JSON.stringify(detail)}` : '';
  console.error(`${TAG} ${event}${detailNote}`);
}