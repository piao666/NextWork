import { ipcMain } from 'electron';

import {
  AsrApiCode,
  AsrIpcChannel,
  type AsrTranscribeAudioRequest,
  type AsrTranscribeAudioResult,
} from '../../../shared/asr/constants';
import { isTestModeEnabled } from '../../libs/endpoints';

type AuthTokens = {
  accessToken: string;
  refreshToken: string;
};

type AsrResponseBody = {
  code?: number;
  message?: string;
  data?: unknown;
  ok?: boolean;
};

const getAsrTranscribeUrl = (): string => (
  isTestModeEnabled()
    ? 'https://zs-model-proxy-test.maas.com.cn/api/sys/transcribe'
    : 'https://zs-model-proxy.maas.com.cn/api/sys/transcribe'
);

const readAsrResponseBody = async (resp: Response): Promise<AsrResponseBody | null> => (
  await resp.json().catch((): null => null) as AsrResponseBody | null
);

const getAsrResponseMessage = (body: AsrResponseBody | null, resp: Response): string => (
  body?.message || resp.statusText || 'No response message'
);

const extractTranscribedText = (data: unknown): string | null => {
  if (typeof data === 'string') {
    const text = data.trim();
    return text || null;
  }
  if (!data || typeof data !== 'object') {
    return null;
  }

  const record = data as Record<string, unknown>;
  const candidateKeys = [
    'text',
    'transcript',
    'transcription',
    'result',
    'content',
    'recognizedText',
    'recognitionResult',
  ];

  for (const key of candidateKeys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  const nestedKeys = ['data', 'result'];
  for (const key of nestedKeys) {
    const nestedValue = record[key];
    const nestedText = extractTranscribedText(nestedValue);
    if (nestedText) {
      return nestedText;
    }
  }

  return null;
};

const isAsrSuccessResponse = (resp: Response, body: AsrResponseBody | null): boolean => {
  if (!resp.ok || !body) {
    return false;
  }
  return body.ok === true || body.code === 0 || body.code === 200;
};

export interface AsrHandlerDeps {
  getAuthTokens: () => AuthTokens | null;
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
}

export function registerAsrIpcHandlers({
  getAuthTokens,
  fetchWithAuth,
}: AsrHandlerDeps): void {
  ipcMain.handle(
    AsrIpcChannel.TranscribeAudio,
    async (_event, request: AsrTranscribeAudioRequest): Promise<AsrTranscribeAudioResult> => {
      try {
        const tokens = getAuthTokens();
        if (!tokens) {
          console.warn('[ASR] audio transcription request was rejected because no auth tokens are available');
          return { success: false, code: AsrApiCode.Unauthorized, error: 'Unauthorized' };
        }

        const rawAudioData = Array.isArray(request?.audioData)
          ? request.audioData
          : request?.audioData instanceof Uint8Array
            ? request.audioData
            : null;
        if (!rawAudioData || rawAudioData.length === 0) {
          return {
            success: false,
            code: AsrApiCode.AudioInvalid,
            error: 'Audio data is required',
          };
        }

        const mimeType = request.mimeType || 'audio/wav';
        const fileName = request.fileName || 'voice-input.wav';
        const audioBytes = rawAudioData instanceof Uint8Array ? rawAudioData : Uint8Array.from(rawAudioData);
        const audioBuffer = new ArrayBuffer(audioBytes.byteLength);
        new Uint8Array(audioBuffer).set(audioBytes);
        const formData = new FormData();
        formData.set('file', new Blob([audioBuffer], { type: mimeType }), fileName);

        const transcribeUrl = getAsrTranscribeUrl();
        console.log(`[ASR] audio transcription request started for ${transcribeUrl}; fileName=${fileName}, bytes=${audioBytes.byteLength}`);
        const resp = await fetchWithAuth(transcribeUrl, {
          method: 'POST',
          body: formData,
        });
        const body = await readAsrResponseBody(resp);

        if (body && isAsrSuccessResponse(resp, body)) {
          const text = extractTranscribedText(body.data);
          if (text) {
            console.log(`[ASR] audio transcription request succeeded; textLength=${text.length}`);
            return { success: true, text };
          }

          console.warn(`[ASR] audio transcription request succeeded but no text field was returned by the backend. url=${transcribeUrl}, body=${JSON.stringify(body)}`);
          return {
            success: false,
            code: AsrApiCode.RecognitionFailed,
            error: 'No recognized text returned from transcription service',
            message: body?.message,
          };
        }

        console.warn(`[ASR] audio transcription request to ${transcribeUrl} was rejected with code ${body?.code ?? resp.status}, HTTP status ${resp.status}, and message: ${getAsrResponseMessage(body, resp)}; rawBody=${JSON.stringify(body)}`);
        return {
          success: false,
          code: body?.code ?? resp.status,
          error: body?.message || resp.statusText || 'ASR transcription request failed',
          message: body?.message,
        };
      } catch (error) {
        console.warn('[ASR] audio transcription request failed:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'ASR transcription request failed',
        };
      }
    },
  );
}
