import { AsrApiCode, VOLC_ASR_CHUNK_INTERVAL_MS } from '../../../shared/asr/constants';
import { AsrClientError, getFallbackAsrErrorMessage } from './errors';
import {
  type RealtimeVoiceRecordingSession,
  startRealtimeVoiceRecording,
} from './realtimeAudioRecorder';

// Volcengine realtime ASR renderer glue. The main process owns the WebSocket
// connection (see src/main/ipcHandlers/asr/volcRealtime.ts) because the sauc
// protocol authenticates through HTTP headers the renderer WebSocket API
// cannot set. This module records PCM audio locally and pipes it over IPC.
export interface RealtimeVoiceInputSession {
  stop: () => Promise<string>;
  cancel: () => void;
  maxSessionSeconds: number;
}

interface StartRealtimeVoiceInputOptions {
  onText: (text: string) => void;
  onError: (error: unknown) => void;
}

export const startRealtimeVoiceInput = async ({
  onText,
  onError,
}: StartRealtimeVoiceInputOptions): Promise<RealtimeVoiceInputSession> => {
  const volcRealtime = window.electron?.asr?.volcRealtime;
  if (!volcRealtime) {
    throw new AsrClientError(
      getFallbackAsrErrorMessage(AsrApiCode.ConfigInvalid),
      AsrApiCode.ConfigInvalid,
    );
  }

  const started = await volcRealtime.start();
  if (!started.success) {
    console.warn(`[VoiceInput] Volcengine realtime ASR failed to start with code ${started.code ?? 'unknown'} and message: ${started.message || started.error || 'No response message'}`);
    throw new AsrClientError(
      getFallbackAsrErrorMessage(started.code),
      started.code,
    );
  }
  const sessionId = started.sessionId;

  let recorder: RealtimeVoiceRecordingSession | null = null;
  let finished = false;
  let terminalError: AsrClientError | null = null;

  const unsubscribeText = volcRealtime.onText((event) => {
    if (event.sessionId !== sessionId) return;
    const text = event.text?.trim();
    if (!text) return;
    onText(text);
  });

  const unsubscribeError = volcRealtime.onError((event) => {
    if (event.sessionId !== sessionId) return;
    if (terminalError || finished) return;
    console.warn(`[VoiceInput] Volcengine realtime ASR session reported an error; code=${event.code ?? 'unknown'}, message=${event.message || 'No message'}`);
    terminalError = new AsrClientError(
      getFallbackAsrErrorMessage(event.code),
      event.code,
    );
    recorder?.cancel();
    onError(terminalError);
  });

  const cleanupIpc = () => {
    unsubscribeText();
    unsubscribeError();
  };

  const cancelIpc = () => {
    cleanupIpc();
    volcRealtime.cancel({ sessionId }).catch(() => {
      // The main process already cleans up closed sessions.
    });
  };

  try {
    recorder = await startRealtimeVoiceRecording({
      chunkIntervalMillis: VOLC_ASR_CHUNK_INTERVAL_MS,
      onPcmChunk: (chunk) => {
        if (terminalError || finished) return;
        volcRealtime.sendAudio({ sessionId, chunk }).catch(() => {
          // Delivery failures surface through the session error event.
        });
      },
    });
  } catch (error) {
    cancelIpc();
    throw error;
  }

  return {
    maxSessionSeconds: started.maxSessionSeconds,
    stop: async () => {
      try {
        await recorder?.stop();
      } catch (error) {
        // The recorder rejected the capture (e.g. too-short audio); cancel the
        // main-process session so the WebSocket does not linger until the
        // server-side timeout.
        finished = true;
        cancelIpc();
        throw error;
      } finally {
        finished = true;
      }

      const result = await volcRealtime.finish({ sessionId });
      cleanupIpc();

      if (!result.success) {
        throw new AsrClientError(
          result.message || result.error || getFallbackAsrErrorMessage(result.code),
          result.code,
        );
      }

      const text = result.text.trim();
      if (!text) {
        throw new AsrClientError(
          getFallbackAsrErrorMessage(AsrApiCode.RecognitionFailed),
          AsrApiCode.RecognitionFailed,
        );
      }
      return text;
    },
    cancel: () => {
      finished = true;
      recorder?.cancel();
      cancelIpc();
    },
  };
};
