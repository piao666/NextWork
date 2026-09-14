import { AsrApiCode, type AsrTranscribeAudioResult } from '../../../shared/asr/constants';
import {
  VOICE_INPUT_MAX_RECORDING_MS,
  VOICE_INPUT_SEGMENTED_FIRST_DELAY_MS,
  VOICE_INPUT_SEGMENTED_INTERVAL_MS,
  VOICE_INPUT_SEGMENTED_MIN_WAV_BYTES,
} from './constants';
import { AsrClientError, getFallbackAsrErrorMessage } from './errors';
import {
  type BufferedVoiceRecordingSession,
  startBufferedVoiceRecording,
} from './realtimeAudioRecorder';

export interface VoiceInputSession {
  stop: () => Promise<string>;
  cancel: () => void;
  maxSessionSeconds: number;
}

export interface StartUploadVoiceInputOptions {
  // 分段转写：录音期间逐段（每 ~2.5s 的新增音频）送后端转写，滚动回调累计全文。
  // 文本是追加式累计（非纠正式），调用方整体替换显示即可。
  onText?: (text: string) => void;
}

const DEFAULT_MAX_SESSION_SECONDS = Math.floor(VOICE_INPUT_MAX_RECORDING_MS / 1000);

// 调试日志：console + 主进程日志文件双落（0914 排查转写链路加）。
const logVoiceInputDiagnostic = (level: 'debug' | 'info' | 'warn', message: string): void => {
  if (level === 'warn') {
    console.warn(`[VoiceInput] ${message}`);
  } else {
    console.debug(`[VoiceInput] ${message}`);
  }
  window.electron?.log?.fromRenderer?.(level, 'VoiceInput', message);
};

// 主链路：后端 /api/sys/transcribe（充值后走这条计费链路）。
// 兜底（2026-09-14）：接口没转出来（欠费/报错/断网，含 IPC 抛错）时，该次调用
// 就地降级到火山引擎 one-shot 直连（免费）；火山也没转出来（如未配凭证）则返回
// 接口的原始失败，交给上层现有容错（分段退回游标 / stop 全量重转 / toast 提示）。
//
// 调试开关（devtools console 切换，立即生效，无需重启）：
//   localStorage.setItem('debug:asrSimulateApiFailure', '1')  // 模拟接口「无返回」
//   localStorage.removeItem('debug:asrSimulateApiFailure')     // 恢复真实调用
// 开启后 transcribeWav 不发真实请求，直接短路返回 41407 形态失败（与欠费期真实
// 响应一致：HTTP 200 + data.text 空），用于验证「接口挂 → 火山兜底 → 功能可用」。
const ASR_SIMULATE_API_FAILURE_KEY = 'debug:asrSimulateApiFailure';

const isAsrApiFailureSimulated = (): boolean => {
  try {
    return window.localStorage?.getItem(ASR_SIMULATE_API_FAILURE_KEY) === '1';
  } catch {
    return false;
  }
};

const transcribeWav = async (wavBytes: Uint8Array, fileName: string): Promise<AsrTranscribeAudioResult> => {
  let result: AsrTranscribeAudioResult;
  if (isAsrApiFailureSimulated()) {
    // 模拟分支只替代「接口调用」这一步产出失败结果，后续照常走火山兜底
    // （别提前 return——那样会把兜底也一起跳过，测的就不是降级链路了）。
    logVoiceInputDiagnostic(
      'warn',
      `transcribe API simulated failure (debug switch on): file=${fileName}, wavBytes=${wavBytes.byteLength}; skipping the backend call, falling back to Volcengine one-shot`,
    );
    result = {
      success: false,
      code: AsrApiCode.RecognitionFailed,
      error: 'No recognized text returned from transcription service',
      message: '操作成功（模拟）',
    };
  } else {
    logVoiceInputDiagnostic(
      'info',
      `transcribe start: file=${fileName}, wavBytes=${wavBytes.byteLength}, volcOneShotAvailable=${typeof window.electron.asr.volcOneShotTranscribe === 'function'}`,
    );
    try {
      result = await window.electron.asr.transcribeAudio({
        audioData: wavBytes,
        fileName,
        mimeType: 'audio/wav',
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logVoiceInputDiagnostic('warn', `transcribe API threw: ${message}`);
      result = { success: false, error: message };
    }
  }

  if (result.success) {
    logVoiceInputDiagnostic('info', `transcribe API succeeded: textLength=${result.text.length}`);
    return result;
  }
  logVoiceInputDiagnostic(
    'warn',
    `transcribe API failed: code=${result.code ?? 'unknown'}, error=${result.error ?? 'none'}, message=${result.message ?? 'none'}; falling back to Volcengine one-shot ASR`,
  );

  try {
    const volcResult = await window.electron.asr.volcOneShotTranscribe({
      audioData: wavBytes,
      fileName,
      mimeType: 'audio/wav',
    });
    if (volcResult.success) {
      logVoiceInputDiagnostic('info', `Volcengine fallback succeeded: textLength=${volcResult.text.length}`);
      return volcResult;
    }
    logVoiceInputDiagnostic(
      'warn',
      `Volcengine fallback failed: code=${volcResult.code ?? 'unknown'}, error=${volcResult.error ?? 'none'}, message=${volcResult.message ?? 'none'}`,
    );
  } catch (error) {
    logVoiceInputDiagnostic(
      'warn',
      `Volcengine fallback threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return result;
};

export const startUploadVoiceInput = async ({
  onText,
}: StartUploadVoiceInputOptions = {}): Promise<VoiceInputSession> => {
  let recorder: BufferedVoiceRecordingSession | null = await startBufferedVoiceRecording();
  let cancelled = false;
  let finalizing = false;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let snapshotInFlight = false;
  // 增量分段：已成功转写的累计文本；stop 时优先转「最后一段尾巴」拼接返回，
  // 只有全程没有任何一段成功过才回退全量重转（网络抖一下最终仍能全转出来）。
  let accumulatedText = '';
  let anySegmentSucceeded = false;

  const clearSnapshotTimer = () => {
    if (snapshotTimer) {
      clearTimeout(snapshotTimer);
      snapshotTimer = null;
    }
  };

  const scheduleSnapshot = (delayMs: number) => {
    if (cancelled || finalizing || !onText || snapshotTimer) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      void runSnapshotTranscription();
    }, delayMs);
  };

  const runSnapshotTranscription = async () => {
    if (cancelled || finalizing || !onText) return;
    if (snapshotInFlight) {
      scheduleSnapshot(VOICE_INPUT_SEGMENTED_INTERVAL_MS);
      return;
    }

    let segmentWav: Uint8Array | null = null;
    try {
      segmentWav = await recorder?.takeNextSegmentWav() ?? null;
    } catch {
      segmentWav = null;
    }
    if (cancelled || finalizing) return;
    if (!segmentWav || segmentWav.byteLength < VOICE_INPUT_SEGMENTED_MIN_WAV_BYTES) {
      // 新增音频还不够一版（< ~1s）或取段失败，把段退回（若有）等下一轮一起转。
      if (segmentWav) recorder?.giveBackLastSegment();
      scheduleSnapshot(VOICE_INPUT_SEGMENTED_INTERVAL_MS);
      return;
    }

    snapshotInFlight = true;
    try {
      const result = await transcribeWav(segmentWav, 'voice-input-partial.wav');
      snapshotInFlight = false;
      if (cancelled || finalizing) return;
      if (result.success) {
        const segmentText = result.text.trim();
        if (segmentText) {
          accumulatedText += segmentText;
          anySegmentSucceeded = true;
          onText(accumulatedText);
        }
        // 空文本=静音段，正常消费掉即可。
        scheduleSnapshot(VOICE_INPUT_SEGMENTED_INTERVAL_MS);
      } else {
        // 失败：段退回游标（若紧接着 stop，尾段 take 会带上它兜底转出），
        // 但循环不停——0914 修复：接口挂时逐段走火山兜底，静音段也会被火山
        // 以断连拒掉（无有效语音不回帧），若失败即停循环，录音期间会全程
        // 零上屏、字全憋到 stop 的全量兜底（实测 60s 录音憋 9s+）。退回的段
        // 与后续新音频合并重试，开口说话后即可恢复出字。
        recorder?.giveBackLastSegment();
        console.warn(`[VoiceInput] segmented transcription failed with code ${result.code ?? 'unknown'} and message: ${result.message || result.error || 'No response message'}; will retry with the next segment`);
        scheduleSnapshot(VOICE_INPUT_SEGMENTED_INTERVAL_MS);
      }
    } catch (error) {
      snapshotInFlight = false;
      recorder?.giveBackLastSegment();
      console.warn('[VoiceInput] segmented transcription failed:', error);
    }
  };

  // 首版 ~1.2 秒后出（让文字尽早出现），之后每 2.5 秒滚动一版。
  scheduleSnapshot(VOICE_INPUT_SEGMENTED_FIRST_DELAY_MS);

  return {
    maxSessionSeconds: DEFAULT_MAX_SESSION_SECONDS,
    stop: async () => {
      finalizing = true;
      clearSnapshotTimer();
      if (!recorder) {
        throw new AsrClientError(getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed), AsrApiCode.RecognitionFailed);
      }

      const activeRecorder = recorder;
      // 先取走尾巴（含不足一版长度的零头也转，别丢最后半句），再停止采集。
      let tailWav: Uint8Array | null = null;
      try {
        tailWav = await activeRecorder.takeNextSegmentWav();
      } catch {
        tailWav = null;
      }
      const fullWav = await activeRecorder.stop();
      recorder = null;
      console.debug(`[VoiceInput] upload ASR captured ${activeRecorder.getOutputSampleCount()} samples, fullWavBytes=${fullWav.byteLength}, tailWavBytes=${tailWav?.byteLength ?? 0}`);
      window.electron?.log?.fromRenderer?.(
        'info',
        'VoiceInput',
        `upload ASR captured samples=${activeRecorder.getOutputSampleCount()} fullWavBytes=${fullWav.byteLength} tailWavBytes=${tailWav?.byteLength ?? 0}`,
      );
      if (cancelled) {
        throw new AsrClientError(getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed), AsrApiCode.RecognitionFailed);
      }

      if (anySegmentSucceeded) {
        // 已有分段累计：只转最后一段尾巴，几秒内定稿（不再全量重转）。
        if (tailWav) {
          try {
            const result = await transcribeWav(tailWav, 'voice-input-final-segment.wav');
            if (result.success && result.text.trim()) {
              accumulatedText += result.text.trim();
            } else if (!result.success) {
              console.warn(`[VoiceInput] final segment transcription failed with code ${result.code ?? 'unknown'} and message: ${result.message || result.error || 'No response message'}`);
            }
          } catch (error) {
            console.warn('[VoiceInput] final segment transcription failed:', error);
          }
        }
        if (!accumulatedText) {
          throw new AsrClientError(getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed), AsrApiCode.RecognitionFailed);
        }
        return accumulatedText;
      }

      // 全程没有一段成功过（如刚开口就 stop、或循环一开始就失败）：全量兜底转写。
      const result = await transcribeWav(fullWav, 'voice-input.wav');

      if (!result.success) {
        const detailMessage = result.message || result.error || getFallbackAsrErrorMessage(result.code);
        console.warn(`[VoiceInput] upload ASR transcription failed with code ${result.code ?? 'unknown'} and message: ${detailMessage}`);
        window.electron?.log?.fromRenderer?.(
          'warn',
          'VoiceInput',
          `upload ASR transcription failed code=${result.code ?? 'unknown'} message=${detailMessage}`,
        );
        throw new AsrClientError(detailMessage, result.code);
      }

      const text = result.text.trim();
      if (!text) {
        throw new AsrClientError(getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed), AsrApiCode.RecognitionFailed);
      }

      return text;
    },
    cancel: () => {
      cancelled = true;
      finalizing = true;
      clearSnapshotTimer();
      recorder?.cancel();
      recorder = null;
    },
  };
};
