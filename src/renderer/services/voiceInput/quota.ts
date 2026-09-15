import { VOICE_INPUT_TARGET_SAMPLE_RATE } from './constants';

// e441cca9 删了旧网易式 realtimeAsrClient 及其 AsrRealtimeSessionData 类型
// （火山链路不用）；快照字段独立声明，语义与原 Pick 等价。
export interface VoiceInputQuotaSnapshot {
  usedSecondsToday: number;
  remainingSecondsToday: number;
  limitSecondsToday: number;
}

const normalizeSeconds = (seconds: number): number => (
  Number.isFinite(seconds) ? Math.max(0, Math.ceil(seconds)) : 0
);

export const calculateVoiceInputConsumedSeconds = (outputSampleCount: number): number => {
  if (!Number.isFinite(outputSampleCount) || outputSampleCount <= 0) {
    return 0;
  }
  return Math.ceil(Math.floor(outputSampleCount) / VOICE_INPUT_TARGET_SAMPLE_RATE);
};

export const applyVoiceInputQuotaConsumption = (
  quota: VoiceInputQuotaSnapshot,
  consumedSeconds: number,
): VoiceInputQuotaSnapshot => {
  const availableSeconds = Math.max(0, quota.remainingSecondsToday);
  const appliedSeconds = Math.min(availableSeconds, normalizeSeconds(consumedSeconds));
  return {
    usedSecondsToday: Math.min(
      quota.limitSecondsToday,
      Math.max(0, quota.usedSecondsToday) + appliedSeconds,
    ),
    remainingSecondsToday: availableSeconds - appliedSeconds,
    limitSecondsToday: quota.limitSecondsToday,
  };
};
