import { AsrApiCode } from '../../../shared/asr/constants';
import { VOICE_INPUT_MAX_RECORDING_MS } from './constants';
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

const DEFAULT_MAX_SESSION_SECONDS = Math.floor(VOICE_INPUT_MAX_RECORDING_MS / 1000);

export const startUploadVoiceInput = async (): Promise<VoiceInputSession> => {
  let recorder: BufferedVoiceRecordingSession | null = await startBufferedVoiceRecording();
  let cancelled = false;

  return {
    maxSessionSeconds: DEFAULT_MAX_SESSION_SECONDS,
    stop: async () => {
      if (!recorder) {
        throw new AsrClientError(getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed), AsrApiCode.RecognitionFailed);
      }

      const activeRecorder = recorder;
      recorder = null;
      const wavBytes = await activeRecorder.stop();
      console.debug(`[VoiceInput] upload ASR captured ${activeRecorder.getOutputSampleCount()} samples, wavBytes=${wavBytes.byteLength}`);
      window.electron?.log?.fromRenderer?.(
        'info',
        'VoiceInput',
        `upload ASR captured samples=${activeRecorder.getOutputSampleCount()} wavBytes=${wavBytes.byteLength}`,
      );
      if (cancelled) {
        throw new AsrClientError(getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed), AsrApiCode.RecognitionFailed);
      }

      const result = await window.electron.asr.transcribeAudio({
        audioData: wavBytes,
        fileName: 'voice-input.wav',
        mimeType: 'audio/wav',
      });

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
      recorder?.cancel();
      recorder = null;
    },
  };
};
