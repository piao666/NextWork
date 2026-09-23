export const DialogIpc = {
  StatFile: 'dialog:statFile',
  ReadTextFile: 'dialog:readTextFile',
  /**
   * 读文本文件全文（上限比 ReadTextFile 大得多）。
   *
   * 存在的理由：产物预览这条链原本走 readFileAsDataUrl —— 整个文件 base64 过
   * IPC，再在 renderer 主线程上用 `Uint8Array.from(atob(...), charCodeAt)` 逐字节
   * 解码。20MB 的文件就是两千万次 JS 闭包调用，主线程被占死数秒；切会话时这条
   * 链会把整个会话的文件批量重读一遍，于是「连续切换会话 → 整窗无响应」。
   * 文本产物改走这里：解码在 Node 侧用 Buffer.toString('utf8') 完成，renderer
   * 拿到的直接就是字符串。
   */
  ReadTextFileFull: 'dialog:readTextFileFull',
  SaveFileCopy: 'dialog:saveFileCopy',
  GenerateThumbnail: 'dialog:generateThumbnail',
  CancelThumbnail: 'dialog:cancelThumbnail',
} as const;

export type DialogIpc = typeof DialogIpc[keyof typeof DialogIpc];
