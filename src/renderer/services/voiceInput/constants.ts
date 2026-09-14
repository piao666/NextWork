export const VOICE_INPUT_TARGET_SAMPLE_RATE = 16000;
export const VOICE_INPUT_MAX_RECORDING_MS = 60_000;
export const VOICE_INPUT_MIN_RECORDING_MS = 300;
// 分段转写：录音期间逐段（每轮只转「上次之后新增的音频」）送后端转写、文本追加。
// 增量段恒短 → 单轮转写耗时恒定，长录音不劣化，也不撞后端长音频限制。
// 首次约 1.2 秒（让文字尽早出现），之后每 2.5 秒一段；段不足 ~1 秒音频不发送。
export const VOICE_INPUT_SEGMENTED_FIRST_DELAY_MS = 1_200;
export const VOICE_INPUT_SEGMENTED_INTERVAL_MS = 2_500;
export const VOICE_INPUT_SEGMENTED_MIN_WAV_BYTES = VOICE_INPUT_TARGET_SAMPLE_RATE * 2;
