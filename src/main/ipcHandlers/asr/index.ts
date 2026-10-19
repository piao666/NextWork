export type { AsrHandlerDeps } from './handlers';
export { registerAsrIpcHandlers } from './handlers';
// 2026-09-14 恢复实时：火山 sauc 直连三件套重新注册（main.ts 调用）。
export { registerVolcAsrIpcHandlers } from './volcRealtime';
// 2026-09-14 新增：TranscribeAudio 报错时的免费兜底（见 volcOneShot.ts）。
export { registerVolcOneShotAsrIpcHandler } from './volcOneShot';
