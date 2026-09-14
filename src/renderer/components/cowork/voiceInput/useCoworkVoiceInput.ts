import { type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useRef, useState } from 'react';
import { useDispatch } from 'react-redux';

import { AsrApiCode } from '../../../../shared/asr/constants';
import {
  applyVoiceInputQuotaConsumption,
  AsrClientError,
  getAsrErrorMessage,
  startRealtimeVoiceInput,
  startUploadVoiceInput,
  VOICE_INPUT_MAX_RECORDING_MS,
  type VoiceInputSession,
} from '../../../services/voiceInput';
import {
  getLocalAsrQuotaDayKey,
  markAsrQuotaExhausted,
} from '../../../store/slices/asrQuotaSlice';
import { setDraftPrompt } from '../../../store/slices/coworkSlice';

const VoiceInputState = {
  Idle: 'idle',
  Recording: 'recording',
  Recognizing: 'recognizing',
} as const;

type VoiceInputState = typeof VoiceInputState[keyof typeof VoiceInputState];

const VOICE_INPUT_TIMER_INTERVAL_MS = 250;

// 0914 语音输入两条链路：volc-realtime（火山 sauc 直连实时会话，真·边说边出字，
// 免费）与 upload（后端接口分段转写，接口欠费时段级还有 volcOneShot 兜底）。
// 启动时实时优先，起不来再降级 upload；两条链路 onText 都回调累计全文，UI 逻辑复用。
type VoiceInputMode = 'volc-realtime' | 'upload';

interface UseCoworkVoiceInputOptions {
  draftKey: string;
  value: string;
  setValue: Dispatch<SetStateAction<string>>;
  textareaRef: RefObject<HTMLTextAreaElement>;
  isLoggedIn: boolean;
  disabled: boolean;
  onQuotaExhausted?: () => void;
}

const showToast = (message: string): void => {
  window.dispatchEvent(new CustomEvent('app:showToast', { detail: message }));
};

const logVoiceInputDiagnostic = (level: 'debug' | 'info' | 'warn', message: string): void => {
  if (level === 'warn') {
    console.warn(`[VoiceInput] ${message}`);
  } else {
    console.debug(`[VoiceInput] ${message}`);
  }
  window.electron?.log?.fromRenderer?.(level, 'VoiceInput', message);
};

export const useCoworkVoiceInput = ({
  draftKey,
  value,
  setValue,
  textareaRef,
  isLoggedIn,
  disabled,
  onQuotaExhausted,
}: UseCoworkVoiceInputOptions) => {
  const dispatch = useDispatch();
  const [voiceInputState, setVoiceInputState] = useState<VoiceInputState>(VoiceInputState.Idle);
  const [recordingElapsedSeconds, setRecordingElapsedSeconds] = useState(0);
  const [partialTranscript, setPartialTranscript] = useState('');
  const voiceRecordingRef = useRef<VoiceInputSession | null>(null);
  const voiceAutoStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceRecordingStartedAtRef = useRef<number | null>(null);
  const voiceRecordingMaxMsRef = useRef(VOICE_INPUT_MAX_RECORDING_MS);
  const voiceInputStartingRef = useRef(false);
  const realtimeVoiceBaseValueRef = useRef<string | null>(null);
  const activeVoiceDraftKeyRef = useRef<string | null>(null);
  const voiceInputGenerationRef = useRef(0);
  const latestDraftKeyRef = useRef(draftKey);
  const valueRef = useRef(value);
  const partialTranscriptRef = useRef('');
  const partialTextRafRef = useRef<number | null>(null);
  const realtimeErrorHandledRef = useRef(false);
  const voiceInputModeRef = useRef<VoiceInputMode>('upload');
  latestDraftKeyRef.current = draftKey;

  const setPromptValue = useCallback((targetDraftKey: string, nextValue: string) => {
    dispatch(setDraftPrompt({ sessionId: targetDraftKey, draft: nextValue }));
    if (targetDraftKey !== latestDraftKeyRef.current) {
      return;
    }

    setValue(nextValue);
    valueRef.current = nextValue;
    // Height sync happens in the prompt input's auto-resize effect.
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      textarea.focus();
      textarea.selectionStart = nextValue.length;
      textarea.selectionEnd = nextValue.length;
    });
  }, [dispatch, setValue, textareaRef]);

  const markQuotaExhaustedIfNeeded = useCallback((error: unknown) => {
    if (!(error instanceof AsrClientError)) return false;
    if (error.code !== AsrApiCode.DailyLimitExceeded) return false;
    dispatch(markAsrQuotaExhausted({
      dayKey: getLocalAsrQuotaDayKey(),
      errorCode: error.code,
    }));
    onQuotaExhausted?.();
    return true;
  }, [dispatch, onQuotaExhausted]);

const schedulePartialTextUpdate = useCallback(() => {
    if (partialTextRafRef.current !== null) return;
    partialTextRafRef.current = requestAnimationFrame(() => {
      partialTextRafRef.current = null;
      setPartialTranscript(partialTranscriptRef.current);
    });
  }, []);

  const resetPartialTranscriptState = useCallback(() => {
    if (partialTextRafRef.current !== null) {
      cancelAnimationFrame(partialTextRafRef.current);
      partialTextRafRef.current = null;
    }
    partialTranscriptRef.current = '';
    setPartialTranscript('');
  }, []);

  const updateQuotaAfterRecording = useCallback((recording: RealtimeVoiceInputSession | VoiceInputSession) => {
    if (!('quota' in recording)) return false;
    const consumedSeconds = recording.getConsumedSeconds();
    if (consumedSeconds <= 0) return false;
    const quota = applyVoiceInputQuotaConsumption(recording.quota, consumedSeconds);
    dispatch(updateAsrQuotaFromSession({
      dayKey: getLocalAsrQuotaDayKey(),
      data: quota,
    }));
    const quotaExhausted = recording.quota.remainingSecondsToday > 0
      && quota.remainingSecondsToday <= 0;
    if (quotaExhausted) {
      onQuotaExhausted?.();
    }
    return quotaExhausted;
  }, [dispatch, onQuotaExhausted]);

  const replaceRealtimeRecognizedVoiceText = useCallback((targetDraftKey: string, recognizedText: string): string | null => {
    const text = recognizedText.trim();
    if (!text) return null;
    const baseValue = realtimeVoiceBaseValueRef.current ?? valueRef.current;
    const separator = baseValue.trim() ? (baseValue.endsWith('\n') ? '' : '\n') : '';
    const nextValue = `${baseValue}${separator}${text}`;
    setPromptValue(targetDraftKey, nextValue);
    return nextValue;
  }, [setPromptValue]);

  const clearVoiceAutoStopTimer = useCallback(() => {
    if (voiceAutoStopTimerRef.current) {
      clearTimeout(voiceAutoStopTimerRef.current);
      voiceAutoStopTimerRef.current = null;
    }
  }, []);

  const cancelActiveVoiceInput = useCallback((reason: string, resetUiState = true) => {
    const hadActiveVoiceInput = voiceInputStartingRef.current || voiceRecordingRef.current || activeVoiceDraftKeyRef.current;
    voiceInputGenerationRef.current += 1;
    voiceInputStartingRef.current = false;
    clearVoiceAutoStopTimer();
    voiceRecordingRef.current?.cancel();
    voiceRecordingRef.current = null;
    voiceRecordingStartedAtRef.current = null;
    voiceRecordingMaxMsRef.current = VOICE_INPUT_MAX_RECORDING_MS;
    realtimeVoiceBaseValueRef.current = null;
    activeVoiceDraftKeyRef.current = null;
    realtimeErrorHandledRef.current = false;
    resetPartialTranscriptState();
    if (resetUiState) {
      setVoiceInputState(VoiceInputState.Idle);
      setRecordingElapsedSeconds(0);
    }
    if (hadActiveVoiceInput) {
      logVoiceInputDiagnostic('info', `voice input was cancelled because ${reason}.`);
    }
  }, [clearVoiceAutoStopTimer, resetPartialTranscriptState]);

  const stopVoiceRecordingAndRecognize = useCallback(async (): Promise<string | null> => {
    const activeRecording = voiceRecordingRef.current;
    if (!activeRecording) return valueRef.current;
    const targetDraftKey = activeVoiceDraftKeyRef.current;
    if (!targetDraftKey || targetDraftKey !== latestDraftKeyRef.current) {
      cancelActiveVoiceInput('the active draft changed before stop');
      return null;
    }
    const generation = voiceInputGenerationRef.current;
    logVoiceInputDiagnostic('info', `voice input stop requested for draft ${targetDraftKey} in ${voiceInputModeRef.current} mode.`);
    voiceInputStartingRef.current = false;
    voiceRecordingRef.current = null;
    voiceRecordingStartedAtRef.current = null;
    voiceRecordingMaxMsRef.current = VOICE_INPUT_MAX_RECORDING_MS;
    activeVoiceDraftKeyRef.current = null;
    clearVoiceAutoStopTimer();
    setVoiceInputState(VoiceInputState.Recognizing);
    setRecordingElapsedSeconds(0);
    try {
      const text = await activeRecording.stop();
      if (generation !== voiceInputGenerationRef.current) return null;
      const nextValue = replaceRealtimeRecognizedVoiceText(targetDraftKey, text);
      updateQuotaAfterRecording(activeRecording);
      logVoiceInputDiagnostic('debug', `voice input was finalized for draft ${targetDraftKey} in ${voiceInputModeRef.current} mode.`);
      realtimeVoiceBaseValueRef.current = null;
      return nextValue ?? valueRef.current;
    } catch (error) {
      if (generation !== voiceInputGenerationRef.current) return null;
      console.warn('[VoiceInput] voice input recognition failed:', error);
      window.electron?.log?.fromRenderer?.('warn', 'VoiceInput', `voice input recognition failed for draft ${targetDraftKey}.`);
const quotaExhausted = markQuotaExhaustedIfNeeded(error)
        || updateQuotaAfterRecording(activeRecording);
      if (!quotaExhausted && !realtimeErrorHandledRef.current) {
        showToast(getAsrErrorMessage(error));
      }
      return null;
    } finally {
      if (generation === voiceInputGenerationRef.current) {
        realtimeVoiceBaseValueRef.current = null;
        realtimeErrorHandledRef.current = false;
        resetPartialTranscriptState();
        setVoiceInputState(VoiceInputState.Idle);
      }
    }
  }, [
    cancelActiveVoiceInput,
    clearVoiceAutoStopTimer,
    markQuotaExhaustedIfNeeded,
    replaceRealtimeRecognizedVoiceText,
    updateQuotaAfterRecording,
    resetPartialTranscriptState,
  ]);

  const handleVoiceInput = useCallback(async () => {
    if (voiceInputStartingRef.current) return;
    if (voiceInputState === VoiceInputState.Recording) {
      await stopVoiceRecordingAndRecognize();
      return;
    }
    if (!isLoggedIn || disabled) return;
    if (voiceInputState === VoiceInputState.Recognizing) return;

    const generation = voiceInputGenerationRef.current + 1;
    voiceInputGenerationRef.current = generation;
    activeVoiceDraftKeyRef.current = draftKey;

    try {
      voiceInputStartingRef.current = true;
      setVoiceInputState(VoiceInputState.Recognizing);
      textareaRef.current?.focus();
      realtimeVoiceBaseValueRef.current = valueRef.current;
      realtimeErrorHandledRef.current = false;
      resetPartialTranscriptState();
      logVoiceInputDiagnostic('info', `voice input start requested for draft ${draftKey} in auto mode (volc-realtime preferred, upload fallback).`);

      const handleSessionText = (text: string) => {
        if (generation !== voiceInputGenerationRef.current) return;
        const targetDraftKey = activeVoiceDraftKeyRef.current;
        if (!targetDraftKey) return;
        partialTranscriptRef.current = text;
        replaceRealtimeRecognizedVoiceText(targetDraftKey, text);
        schedulePartialTextUpdate();
      };

      // 调试开关（devtools console 切换，立即生效）：跳过火山实时直连、强制走
      // upload 链路——配合 debug:asrSimulateApiFailure 可完整验证「接口挂 +
      // 实时挂 → one-shot 兜底出字」的最深降级路径。
      //   localStorage.setItem('debug:asrDisableRealtime', '1')  // 强制 upload 模式
      //   localStorage.removeItem('debug:asrDisableRealtime')    // 恢复实时优先
      const isRealtimeDisabledForDebug = (() => {
        try {
          return window.localStorage?.getItem('debug:asrDisableRealtime') === '1';
        } catch {
          return false;
        }
      })();

      // 0914 真实时优先（用户要「一边说一边转」）：先开火山 sauc 直连会话
      // （免费、即时上屏）；起不来（未配凭证/连接失败）再降级 upload 分段
      // 转写（接口欠费期间段级还有 volcOneShot 兜底）。两条链路 onText 都是
      // 累计全文，UI 逻辑共用。
      let voiceSession: VoiceInputSession;
      if (isRealtimeDisabledForDebug) {
        logVoiceInputDiagnostic('info', 'volc-realtime disabled by debug switch; starting upload transcription directly.');
        voiceSession = await startUploadVoiceInput({ onText: handleSessionText });
        voiceInputModeRef.current = 'upload';
      } else {
        try {
          voiceSession = await startRealtimeVoiceInput({
            onText: handleSessionText,
            onError: (error) => {
              if (generation !== voiceInputGenerationRef.current) return;
              // 实时会话中途出错：终止本次语音输入并提示，已识别文本保留在
              // 输入框（录音中途无缝切 upload 的状态机太复杂，不做）。
              // realtimeErrorHandledRef 置位防 stop 路径重复 toast。
              realtimeErrorHandledRef.current = true;
              const message = error instanceof Error ? error.message : String(error);
              cancelActiveVoiceInput(`the realtime ASR session failed: ${message}`);
              const quotaExhausted = markQuotaExhaustedIfNeeded(error);
              if (!quotaExhausted) showToast(getAsrErrorMessage(error));
            },
          });
          voiceInputModeRef.current = 'volc-realtime';
        } catch (realtimeError) {
          const realtimeMessage = realtimeError instanceof Error ? realtimeError.message : String(realtimeError);
          logVoiceInputDiagnostic('warn', `volcengine realtime voice input unavailable, falling back to upload transcription: ${realtimeMessage}`);
          voiceSession = await startUploadVoiceInput({ onText: handleSessionText });
          voiceInputModeRef.current = 'upload';
        }
      }

      if (generation !== voiceInputGenerationRef.current || activeVoiceDraftKeyRef.current !== latestDraftKeyRef.current) {
        voiceSession.cancel();
        return;
      }
      voiceRecordingRef.current = voiceSession;
      voiceRecordingMaxMsRef.current = Math.max(1, voiceSession.maxSessionSeconds) * 1000;
      voiceRecordingStartedAtRef.current = Date.now();
      voiceInputStartingRef.current = false;
      setRecordingElapsedSeconds(0);
      setVoiceInputState(VoiceInputState.Recording);
      logVoiceInputDiagnostic('info', `voice input started for draft ${draftKey} in ${voiceInputModeRef.current} mode.`);
      voiceAutoStopTimerRef.current = setTimeout(() => {
        void stopVoiceRecordingAndRecognize();
      }, voiceRecordingMaxMsRef.current);
    } catch (error) {
      if (generation !== voiceInputGenerationRef.current) return;
      console.warn('[VoiceInput] failed to start voice input:', error);
      window.electron?.log?.fromRenderer?.('warn', 'VoiceInput', `failed to start voice input for draft ${draftKey}.`);
      const quotaExhausted = markQuotaExhaustedIfNeeded(error);
      voiceInputStartingRef.current = false;
      voiceRecordingRef.current?.cancel();
      voiceRecordingRef.current = null;
      voiceRecordingStartedAtRef.current = null;
      voiceRecordingMaxMsRef.current = VOICE_INPUT_MAX_RECORDING_MS;
      realtimeVoiceBaseValueRef.current = null;
      activeVoiceDraftKeyRef.current = null;
      realtimeErrorHandledRef.current = false;
      resetPartialTranscriptState();
      clearVoiceAutoStopTimer();
      setVoiceInputState(VoiceInputState.Idle);
      setRecordingElapsedSeconds(0);
      if (!quotaExhausted) {
        showToast(getAsrErrorMessage(error));
      }
    }
  }, [
    cancelActiveVoiceInput,
    clearVoiceAutoStopTimer,
    disabled,
    draftKey,
    isLoggedIn,
    markQuotaExhaustedIfNeeded,
    replaceRealtimeRecognizedVoiceText,
    resetPartialTranscriptState,
    schedulePartialTextUpdate,
    stopVoiceRecordingAndRecognize,
    textareaRef,
    voiceInputState,
  ]);

  useEffect(() => {
    if (!activeVoiceDraftKeyRef.current) return;
    if (activeVoiceDraftKeyRef.current === draftKey) return;
    cancelActiveVoiceInput('the input draft changed');
  }, [cancelActiveVoiceInput, draftKey]);

  useEffect(() => {
    return () => {
      cancelActiveVoiceInput('the input component unmounted', false);
    };
  }, [cancelActiveVoiceInput]);

  useEffect(() => {
    if (voiceInputState !== VoiceInputState.Recording) {
      return;
    }

    const updateElapsedSeconds = () => {
      const startedAt = voiceRecordingStartedAtRef.current;
      if (!startedAt) return;
      const elapsedSeconds = Math.floor((Date.now() - startedAt) / 1000);
      setRecordingElapsedSeconds(Math.min(elapsedSeconds, voiceRecordingMaxMsRef.current / 1000));
    };

    updateElapsedSeconds();
    const interval = window.setInterval(updateElapsedSeconds, VOICE_INPUT_TIMER_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [voiceInputState]);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  return {
    handleVoiceInput,
    stopVoiceRecordingAndRecognize,
    isVoiceRecording: voiceInputState === VoiceInputState.Recording,
    isVoiceRecognizing: voiceInputState === VoiceInputState.Recognizing,
    recordingElapsedSeconds,
    partialTranscript,
  };
};
