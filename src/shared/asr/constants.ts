export const AsrIpcChannel = {
  TranscribeAudio: 'asr:transcribeAudio',
  // 2026-09-14：火山引擎一次性转写（one-shot）——作为 TranscribeAudio 报错
  // （账户欠费/网络故障）时的免费兜底，每次调用独立完成整段转写。实时会话
  // 三件套（VolcRealtime*）仍处 2026-09-11 停用状态，两者互不依赖。
  VolcOneShotTranscribe: 'asr:volcOneShot:transcribe',
  VolcRealtimeStart: 'asr:volcRealtime:start',
  VolcRealtimeSendAudio: 'asr:volcRealtime:sendAudio',
  VolcRealtimeFinish: 'asr:volcRealtime:finish',
  VolcRealtimeCancel: 'asr:volcRealtime:cancel',
  VolcRealtimeTextEvent: 'asr:volcRealtime:text',
  VolcRealtimeErrorEvent: 'asr:volcRealtime:error',
} as const;

export type AsrIpcChannel = typeof AsrIpcChannel[keyof typeof AsrIpcChannel];

export const AsrApiCode = {
  Unauthorized: 401,
  AuthTokenInvalid: 40100,
  ConfigInvalid: 41400,
  AudioInvalid: 41401,
  AudioTooLarge: 41402,
  AudioTooLong: 41403,
  DailyLimitExceeded: 41404,
  UpstreamAuthFailed: 41405,
  UpstreamRateLimited: 41406,
  RecognitionFailed: 41407,
  UpstreamError: 50201,
  UpstreamBalanceInsufficient: 50203,
  UpstreamInvalidParams: 50204,
} as const;

export type AsrApiCode = typeof AsrApiCode[keyof typeof AsrApiCode];

export interface AsrTranscribeAudioRequest {
  audioData: Uint8Array | number[];
  fileName?: string;
  mimeType?: string;
}

export type AsrTranscribeAudioResult =
  | { success: true; text: string }
  | { success: false; code?: number; error?: string; message?: string };

// Volcengine (Doubao) streaming ASR — the client connects directly to
// openspeech.bytedance.com with long-lived console credentials, so no backend
// session ticket is required. Credentials live in the main process only.
export const VOLC_ASR_WS_URL = 'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel';
export const VOLC_ASR_RESOURCE_ID = 'volc.bigasr.sauc.duration';
export const VOLC_ASR_MODEL_NAME = 'bigmodel';
export const VOLC_ASR_SAMPLE_RATE = 16000;
export const VOLC_ASR_BITS = 16;
export const VOLC_ASR_CHANNELS = 1;
export const VOLC_ASR_CHUNK_INTERVAL_MS = 200;
export const VOLC_ASR_MAX_SESSION_SECONDS = 60;

export type VolcAsrRealtimeStartResult =
  | { success: true; sessionId: string; maxSessionSeconds: number }
  | { success: false; code?: number; error?: string; message?: string };

export interface VolcAsrSendAudioRequest {
  sessionId: string;
  chunk: Uint8Array;
}

export interface VolcAsrFinishRequest {
  sessionId: string;
}

export interface VolcAsrCancelRequest {
  sessionId: string;
}

export type VolcAsrRealtimeFinishResult =
  | { success: true; text: string }
  | { success: false; code?: number; error?: string; message?: string };

export interface VolcAsrTextEvent {
  sessionId: string;
  text: string;
}

export interface VolcAsrErrorEvent {
  sessionId: string;
  code?: number;
  message?: string;
}
