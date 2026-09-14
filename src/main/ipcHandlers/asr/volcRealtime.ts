// 2026-09-14 恢复启用（用户要求「一边说一边转」真·实时）：火山 sauc 直连
// 实时会话（免费），渲染端 useCoworkVoiceInput 实时优先、起不来降级 upload
// 分段转写。此前 2026-09-11 曾拍板暂停走 upload（凭证当时未配）。
// 本模块的凭证读取（env 优先、volcAsrCredentials.local.json 兜底）/连接/
// payload 工具同时供 volcOneShot.ts 的兜底转写复用。
import { app, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';

// 0914 修复连接失败（50201）：Node/Electron 主进程的原生 WebSocket 构造函数
// 不支持自定义 headers（undici 只接受 protocols），sauc 鉴权头发不出去、握手
// 被火山拒绝。改用 ws 库（node_modules 传递依赖 8.21.1），其二参原生支持
// { headers }。类型声明见 src/main/types/ws.d.ts。
import WebSocket from 'ws';

import {
  AsrApiCode,
  AsrIpcChannel,
  VOLC_ASR_BITS,
  VOLC_ASR_CHANNELS,
  VOLC_ASR_MAX_SESSION_SECONDS,
  VOLC_ASR_MODEL_NAME,
  VOLC_ASR_RESOURCE_ID,
  VOLC_ASR_SAMPLE_RATE,
  VOLC_ASR_WS_URL,
  type VolcAsrCancelRequest,
  type VolcAsrErrorEvent,
  type VolcAsrFinishRequest,
  type VolcAsrRealtimeFinishResult,
  type VolcAsrRealtimeStartResult,
  type VolcAsrSendAudioRequest,
  type VolcAsrTextEvent,
} from '../../../shared/asr/constants';
import {
  buildVolcAudioOnlyFrame,
  buildVolcFullRequestFrame,
  extractVolcError,
  extractVolcResultText,
  MSG_TYPE,
  parseVolcServerFrame,
  readVolcResponsePayload,
} from './volcProtocol';

// Volcengine (Doubao) streaming ASR over the sauc bigmodel binary WebSocket
// protocol. The main process owns the connection because the renderer
// WebSocket API cannot set the X-Api-* auth headers the protocol requires.
// Credentials are long-lived console values provided through environment
// variables; no backend session endpoint and no login token are involved.
const VOLC_ASR_APP_ID_ENV = 'NEXTWORK_VOLC_ASR_APP_ID';
const VOLC_ASR_ACCESS_KEY_ENV = 'NEXTWORK_VOLC_ASR_ACCESS_KEY';
const VOLC_ASR_RESOURCE_ID_ENV = 'NEXTWORK_VOLC_ASR_RESOURCE_ID';
const VOLC_ASR_WS_URL_ENV = 'NEXTWORK_VOLC_ASR_WS_URL';

const VOLC_ASR_OPEN_TIMEOUT_MS = 10_000;
const VOLC_ASR_FINAL_WAIT_MS = 4_000;

type VolcSessionState = {
  id: string;
  ws: WebSocket;
  sender: Electron.WebContents | null;
  lastText: string;
  terminalError: { code?: number; message?: string } | null;
  finished: boolean;
  audioSequence: number;
  finishWaiters: Array<() => void>;
  finalWaitTimeout: ReturnType<typeof setTimeout> | null;
};

type VolcCredentials = {
  appId: string;
  accessKey: string;
  resourceId: string;
  wsUrl: string;
};

// 供 volcOneShot.ts 兜底转写复用的凭证读取（凭证只存在主进程）。
export const readVolcCredentials = (env: NodeJS.ProcessEnv): VolcCredentials | null => {
  const appId = env[VOLC_ASR_APP_ID_ENV]?.trim();
  const accessKey = env[VOLC_ASR_ACCESS_KEY_ENV]?.trim();
  if (!appId || !accessKey) return null;
  return {
    appId,
    accessKey,
    resourceId: env[VOLC_ASR_RESOURCE_ID_ENV]?.trim() || VOLC_ASR_RESOURCE_ID,
    wsUrl: env[VOLC_ASR_WS_URL_ENV]?.trim() || VOLC_ASR_WS_URL,
  };
};

// 0914：本机没配系统环境变量时，凭证可放本地文件兜底（gitignore，不入仓库）：
// - 项目根 volcAsrCredentials.local.json（dev 调用，最常用）
// - userData/volcAsrCredentials.local.json（打包后手工放置，这台机器可用）
// env 优先，文件其次；格式 { "appId": "...", "accessKey": "...", "resourceId"?, "wsUrl"? }。
// 其中 accessKey 填控制台「访问令牌 Access Token」（sauc 协议 X-Api-Access-Key）。
const VOLC_CREDENTIALS_FILE_NAME = 'volcAsrCredentials.local.json';

const readVolcCredentialsFile = (): Partial<VolcCredentials> | null => {
  const candidateRoots: string[] = [];
  try { candidateRoots.push(app.getPath('userData')); } catch { /* userData 尚未就绪 */ }
  try { candidateRoots.push(app.getAppPath()); } catch { /* app 尚未就绪 */ }
  if (process.cwd()) candidateRoots.push(process.cwd());
  const seenRoots = new Set<string>();
  for (const root of candidateRoots) {
    if (!root || seenRoots.has(root)) continue;
    seenRoots.add(root);
    const filePath = path.join(root, VOLC_CREDENTIALS_FILE_NAME);
    try {
      if (!fs.existsSync(filePath)) continue;
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^﻿/, '');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const appId = typeof parsed.appId === 'string' ? parsed.appId.trim() : '';
      const accessKey = typeof parsed.accessKey === 'string' ? parsed.accessKey.trim() : '';
      if (!appId || !accessKey) continue;
      const optional = (value: unknown): string | undefined => (
        typeof value === 'string' && value.trim() ? value.trim() : undefined
      );
      return {
        appId,
        accessKey,
        resourceId: optional(parsed.resourceId),
        wsUrl: optional(parsed.wsUrl),
      };
    } catch (error) {
      console.warn(`[ASR] Failed to read Volcengine credentials file ${filePath}:`, error);
    }
  }
  return null;
};

// env 优先、本地凭证文件兜底的完整解析（volcOneShot 用）。
export const resolveVolcCredentials = (env: NodeJS.ProcessEnv): VolcCredentials | null => {
  const fromEnv = readVolcCredentials(env);
  if (fromEnv) return fromEnv;
  const fromFile = readVolcCredentialsFile();
  if (!fromFile) return null;
  return {
    appId: fromFile.appId,
    accessKey: fromFile.accessKey,
    resourceId: fromFile.resourceId ?? VOLC_ASR_RESOURCE_ID,
    wsUrl: fromFile.wsUrl ?? VOLC_ASR_WS_URL,
  };
};

// 供 volcOneShot.ts 兜底转写复用的连接地址脱敏（日志用，避免带出 query）。
export const getSafeVolcEndpoint = (wsUrl: string): string => {
  try {
    const url = new URL(wsUrl);
    return `${url.origin}${url.pathname}`;
  } catch {
    return 'unknown';
  }
};

export const makeVolcFullRequestPayload = (): Record<string, unknown> => ({
  user: { uid: 'nextwork' },
  audio: {
    format: 'pcm',
    codec: 'raw',
    rate: VOLC_ASR_SAMPLE_RATE,
    bits: VOLC_ASR_BITS,
    channel: VOLC_ASR_CHANNELS,
  },
  request: {
    model_name: VOLC_ASR_MODEL_NAME,
    enable_itn: true,
    enable_punc: true,
    result_type: 'full',
  },
});

const volcSessions = new Map<string, VolcSessionState>();

const resolveVolcFinishWaiters = (session: VolcSessionState): void => {
  if (session.finalWaitTimeout) {
    clearTimeout(session.finalWaitTimeout);
    session.finalWaitTimeout = null;
  }
  session.finishWaiters.forEach((resolve) => resolve());
  session.finishWaiters = [];
};

const cleanupVolcSession = (session: VolcSessionState): void => {
  if (volcSessions.get(session.id) !== session) return;
  volcSessions.delete(session.id);
  resolveVolcFinishWaiters(session);
  if (session.ws.readyState === WebSocket.OPEN || session.ws.readyState === WebSocket.CONNECTING) {
    try {
      session.ws.close();
    } catch {
      // Ignore close failures for an already broken socket.
    }
  }
};

const notifySessionError = (session: VolcSessionState): void => {
  if (!session.terminalError || !session.sender || session.sender.isDestroyed()) return;
  const errorEvent: VolcAsrErrorEvent = {
    sessionId: session.id,
    code: session.terminalError.code,
    message: session.terminalError.message,
  };
  try {
    session.sender.send(AsrIpcChannel.VolcRealtimeErrorEvent, errorEvent);
  } catch {
    // Window already closed.
  }
};

const notifySessionText = (session: VolcSessionState, text: string): void => {
  if (!session.sender || session.sender.isDestroyed()) return;
  const textEvent: VolcAsrTextEvent = { sessionId: session.id, text };
  try {
    session.sender.send(AsrIpcChannel.VolcRealtimeTextEvent, textEvent);
  } catch {
    // Window already closed.
  }
};

const handleVolcServerMessage = (session: VolcSessionState, data: Buffer): void => {
  const bytes = new Uint8Array(data);
  const frame = parseVolcServerFrame(bytes);
  if (!frame) return;

  if (frame.messageType === MSG_TYPE.SERVER_ERROR_RESPONSE) {
    const { json, text } = readVolcResponsePayload(bytes);
    const volcError = extractVolcError(json, text);
    console.warn(`[ASR] Volcengine realtime ASR session ${session.id} reported an error; code=${volcError.code ?? 'unknown'}, message=${volcError.message || 'No message'}`);
    session.terminalError = { code: volcError.code, message: volcError.message };
    session.finished = true;
    notifySessionError(session);
    cleanupVolcSession(session);
    return;
  }

  if (frame.messageType !== MSG_TYPE.SERVER_FULL_RESPONSE) return;

  const { json } = readVolcResponsePayload(bytes);
  const text = extractVolcResultText(json);
  if (text) {
    session.lastText = text;
    notifySessionText(session, text);
  }

  if (frame.isLast) {
    resolveVolcFinishWaiters(session);
  }
};

export function registerVolcAsrIpcHandlers(): void {
  ipcMain.handle(
    AsrIpcChannel.VolcRealtimeStart,
    (event): Promise<VolcAsrRealtimeStartResult> => {
      const credentials = resolveVolcCredentials(process.env);
      if (!credentials) {
        console.warn(`[ASR] Volcengine realtime ASR is disabled: neither ${VOLC_ASR_APP_ID_ENV}/${VOLC_ASR_ACCESS_KEY_ENV} env vars nor a ${VOLC_CREDENTIALS_FILE_NAME} file (project root or userData) was found`);
        return Promise.resolve({
          success: false,
          code: AsrApiCode.ConfigInvalid,
          error: 'Volcengine ASR credentials are not configured',
        });
      }

      const sessionId = crypto.randomUUID();
      const connectId = crypto.randomUUID();
      console.log(`[ASR] Volcengine realtime ASR session ${sessionId} connecting to ${getSafeVolcEndpoint(credentials.wsUrl)} with resourceId=${credentials.resourceId}`);

      let ws: WebSocket;
      try {
        ws = new WebSocket(credentials.wsUrl, {
          headers: {
            'X-Api-App-Key': credentials.appId,
            'X-Api-Access-Key': credentials.accessKey,
            'X-Api-Resource-Id': credentials.resourceId,
            'X-Api-Connect-Id': connectId,
          },
        });
      } catch (error) {
        console.warn(`[ASR] Volcengine realtime ASR session ${sessionId} failed to create a WebSocket:`, error);
        return Promise.resolve({
          success: false,
          code: AsrApiCode.UpstreamError,
          error: 'Failed to open Volcengine ASR connection',
        });
      }

      const session: VolcSessionState = {
        id: sessionId,
        ws,
        sender: event.sender,
        lastText: '',
        terminalError: null,
        finished: false,
        audioSequence: 1,
        finishWaiters: [],
        finalWaitTimeout: null,
      };
      volcSessions.set(sessionId, session);

      ws.on('message', (data: Buffer) => {
        handleVolcServerMessage(session, data);
      });

      ws.on('close', (code: number, reason: Buffer) => {
        if (volcSessions.get(sessionId) !== session) return;
        console.log(`[ASR] Volcengine realtime ASR session ${sessionId} WebSocket closed: code=${code}, reason=${reason.toString('utf8') || 'none'}`);
        cleanupVolcSession(session);
      });

      return new Promise<VolcAsrRealtimeStartResult>((resolve) => {
        let settled = false;
        const settle = (result: VolcAsrRealtimeStartResult) => {
          if (settled) return;
          settled = true;
          if (openTimeout) {
            clearTimeout(openTimeout);
          }
          if (!result.success) {
            cleanupVolcSession(session);
          }
          resolve(result);
        };

        const openTimeout = setTimeout(() => {
          settle({
            success: false,
            code: AsrApiCode.UpstreamError,
            error: 'Volcengine ASR connection timed out',
          });
        }, VOLC_ASR_OPEN_TIMEOUT_MS);

        ws.on('open', () => {
          try {
            ws.send(buildVolcFullRequestFrame(1, makeVolcFullRequestPayload()));
            session.audioSequence = 2;
            settle({ success: true, sessionId, maxSessionSeconds: VOLC_ASR_MAX_SESSION_SECONDS });
          } catch (error) {
            console.warn(`[ASR] Volcengine realtime ASR session ${sessionId} failed to send the initial request frame:`, error);
            settle({
              success: false,
              code: AsrApiCode.UpstreamError,
              error: 'Failed to start Volcengine ASR session',
            });
          }
        });

        ws.on('error', (wsError: Error) => {
          console.warn(`[ASR] Volcengine realtime ASR session ${sessionId} WebSocket error:`, wsError.message);
          if (settled) {
            session.terminalError = session.terminalError ?? {
              code: AsrApiCode.UpstreamError,
              message: 'Volcengine ASR connection failed',
            };
            return;
          }
          settle({
            success: false,
            code: AsrApiCode.UpstreamError,
            error: 'Volcengine ASR connection failed',
          });
        });
      });
    },
  );

  ipcMain.handle(
    AsrIpcChannel.VolcRealtimeSendAudio,
    (event, request: VolcAsrSendAudioRequest): void => {
      const session = volcSessions.get(request?.sessionId);
      if (!session || session.finished) return;
      if (!session.sender || session.sender.isDestroyed()) {
        session.sender = event.sender;
      }
      const chunk = request?.chunk instanceof Uint8Array ? request.chunk : null;
      if (!chunk || chunk.byteLength === 0) return;
      if (session.ws.readyState !== WebSocket.OPEN) return;

      const sequence = session.audioSequence;
      session.audioSequence += 1;
      try {
        session.ws.send(buildVolcAudioOnlyFrame(sequence, chunk, false));
      } catch (error) {
        console.warn(`[ASR] Volcengine realtime ASR session ${session.id} failed to send an audio frame:`, error);
      }
    },
  );

  ipcMain.handle(
    AsrIpcChannel.VolcRealtimeFinish,
    (event, request: VolcAsrFinishRequest): Promise<VolcAsrRealtimeFinishResult> => {
      const session = volcSessions.get(request?.sessionId);
      if (!session || session.finished) {
        return Promise.resolve({
          success: false,
          code: AsrApiCode.RecognitionFailed,
          error: 'Volcengine ASR session is not active',
        });
      }
      if (!session.sender || session.sender.isDestroyed()) {
        session.sender = event.sender;
      }
      session.finished = true;

      return new Promise<VolcAsrRealtimeFinishResult>((resolve) => {
        let settled = false;
        const settle = (result: VolcAsrRealtimeFinishResult) => {
          if (settled) return;
          settled = true;
          if (session.finalWaitTimeout) {
            clearTimeout(session.finalWaitTimeout);
            session.finalWaitTimeout = null;
          }
          cleanupVolcSession(session);
          resolve(result);
        };

        const failWithTerminalError = (): VolcAsrRealtimeFinishResult => ({
          success: false,
          code: session.terminalError?.code,
          error: session.terminalError?.message || 'Volcengine ASR recognition failed',
          message: session.terminalError?.message,
        });

        const finish = () => {
          if (session.ws.readyState !== WebSocket.OPEN) {
            if (session.terminalError) {
              settle(failWithTerminalError());
              return;
            }
            const text = session.lastText;
            if (text) {
              settle({ success: true, text });
              return;
            }
            settle({ success: false, code: AsrApiCode.RecognitionFailed, error: 'No recognized text' });
            return;
          }

          const sequence = session.audioSequence;
          session.audioSequence += 1;
          try {
            session.ws.send(buildVolcAudioOnlyFrame(sequence, new Uint8Array(0), true));
          } catch (error) {
            console.warn(`[ASR] Volcengine realtime ASR session ${session.id} failed to send the last frame:`, error);
          }

          session.finishWaiters.push(() => {
            if (session.terminalError) {
              settle(failWithTerminalError());
              return;
            }
            const text = session.lastText;
            if (!text) {
              settle({ success: false, code: AsrApiCode.RecognitionFailed, error: 'No recognized text' });
              return;
            }
            settle({ success: true, text });
          });

          session.finalWaitTimeout = setTimeout(() => {
            console.warn(`[ASR] Volcengine realtime ASR session ${session.id} timed out waiting for the final result; textLength=${session.lastText.length}`);
            if (session.terminalError) {
              settle(failWithTerminalError());
              return;
            }
            if (session.lastText) {
              settle({ success: true, text: session.lastText });
              return;
            }
            settle({ success: false, code: AsrApiCode.RecognitionFailed, error: 'No recognized text' });
          }, VOLC_ASR_FINAL_WAIT_MS);
        };

        finish();
      });
    },
  );

  ipcMain.handle(AsrIpcChannel.VolcRealtimeCancel, (_event, request: VolcAsrCancelRequest) => {
    const session = volcSessions.get(request?.sessionId);
    if (!session) return;
    session.finished = true;
    cleanupVolcSession(session);
  });
}
