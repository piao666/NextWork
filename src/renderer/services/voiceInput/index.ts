export {
  VOICE_INPUT_MAX_RECORDING_MS,
} from './constants';
export {
  AsrClientError,
  getAsrErrorMessage,
} from './errors';
export {
  applyVoiceInputQuotaConsumption,
  calculateVoiceInputConsumedSeconds,
  type VoiceInputQuotaSnapshot,
} from './quota';
// 2026-09-11 拍板：暂停 Volcengine 实时 ASR 直连（需控制台付费凭证），语音输入
// 走 upload 转写 + 逐段增量伪实时。volcAsrClient 保留备用，恢复见 useCoworkVoiceInput 内注释。
export {
  startUploadVoiceInput,
  type VoiceInputSession,
} from './uploadAsrClient';
export {
  type RealtimeVoiceInputSession,
  startRealtimeVoiceInput,
} from './volcAsrClient';
