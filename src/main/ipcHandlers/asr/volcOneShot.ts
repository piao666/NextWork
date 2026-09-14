// Volcengine (Doubao) sauc bigmodel 一次性转写（one-shot）——2026-09-14 需求：
// 后端 /api/sys/transcribe 接口有钱时走接口（充值后主链路自动恢复），没转出来
// （账户欠费/网络报错）时降级到这条之前开发好的火山直连链路（免费）。
// 与 volcRealtime 的实时会话三件套（2026-09-11 停用）不同：每次调用独立完成
// 连接 → 描述 → 整段音频 → 收尾 → 结果，专为 uploadAsrClient 分段/全量转写兜底，
// 不维护跨调用的会话状态。
import { ipcMain } from 'electron';

// 0914 修复连接失败：原生 WebSocket 不支持自定义 headers（sauc 鉴权必需），
// 改用 ws 库带 headers 握手。类型声明见 src/main/types/ws.d.ts。
import WebSocket from 'ws';

import {
  AsrApiCode,
  AsrIpcChannel,
  type AsrTranscribeAudioRequest,
  type AsrTranscribeAudioResult,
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
import { getSafeVolcEndpoint, makeVolcFullRequestPayload, resolveVolcCredentials } from './volcRealtime';

// 一段 2.5s 音频的转写通常 1-2s 返回；全量兜底（60s 录音）时服务端要处理整段，
// 留宽到 20s。超时即放弃，调用方回落现有容错（重试/toast）。
const VOLC_ONE_SHOT_TOTAL_TIMEOUT_MS = 20_000;
// 每帧 ~200ms 音频（16k*2bytes*0.2s），与实时链路的节奏一致。
const VOLC_ONE_SHOT_AUDIO_CHUNK_BYTES = 6_400;

type VolcOneShotOutcome = AsrTranscribeAudioResult;

// electron-tsconfig 未开 strictNullChecks：boolean 字面量判别在 if 假分支
// 不收窄（success: true 隐式含 undefined，else 里排除不掉 true 成员），
// 所以失败分支属性一律走这个显式断言，别依赖 `!result.success` 收窄。
type VolcOneShotFailure = Extract<VolcOneShotOutcome, { success: false }>;

const asVolcFailure = (result: VolcOneShotOutcome): VolcOneShotFailure =>
  result as VolcOneShotFailure;

// WAV 容器 → 裸 PCM：遍历 RIFF chunk 定位 data（标准 44 字节头与含额外
// chunk 的变体都能取对）。非 WAV / 无 data chunk 返回 null，调用方按音频
// 参数错误处理。
export const extractPcmFromWav = (wav: Uint8Array): Uint8Array | null => {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  if (wav.byteLength < 12 || view.getUint32(0, false) !== 0x52494646) return null; // 'RIFF'
  let offset = 12;
  while (offset + 8 <= wav.byteLength) {
    const chunkId = view.getUint32(offset, false);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 0x64617461) { // 'data'
      const start = offset + 8;
      const end = Math.min(start + chunkSize, wav.byteLength);
      if (end <= start) return null;
      return wav.slice(start, end);
    }
    // chunk 按 2 字节对齐，padding 字节不属于下一个 chunk 头。
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  return null;
};

const transcribeViaVolcOneShot = async (pcm: Uint8Array): Promise<VolcOneShotOutcome> => {
  // env 优先，项目根/userData 的 volcAsrCredentials.local.json 兜底（0914）。
  const credentials = resolveVolcCredentials(process.env);
  if (!credentials) {
    // 0914 排查：凭证缺失此前静默返回，是「为啥没用本地」最常见的根因，必须留痕。
    console.warn('[ASR] Volcengine one-shot ASR is disabled: neither NEXTWORK_VOLC_ASR_APP_ID/NEXTWORK_VOLC_ASR_ACCESS_KEY env vars nor a volcAsrCredentials.local.json file (project root or userData) was found; the free fallback is unavailable');
    return {
      success: false,
      code: AsrApiCode.ConfigInvalid,
      error: 'Volcengine ASR credentials are not configured',
    };
  }

  console.log(`[ASR] Volcengine one-shot transcription started for ${getSafeVolcEndpoint(credentials.wsUrl)}; pcmBytes=${pcm.byteLength}`);
  return new Promise<VolcOneShotOutcome>((resolve) => {
    let ws: WebSocket;
    try {
      // sauc 鉴权头必须走自定义 headers：原生 WebSocket 构造器不支持
      // （见文件头 0914 注释），ws 库二参原生支持。
      ws = new WebSocket(credentials.wsUrl, {
        headers: {
          'X-Api-App-Key': credentials.appId,
          'X-Api-Access-Key': credentials.accessKey,
          'X-Api-Resource-Id': credentials.resourceId,
          'X-Api-Connect-Id': crypto.randomUUID(),
        },
      });
    } catch (error) {
      console.warn('[ASR] Volcengine one-shot transcription failed to create a WebSocket:', error);
      resolve({ success: false, code: AsrApiCode.UpstreamError, error: 'Failed to open Volcengine ASR connection' });
      return;
    }

    let settled = false;
    let lastText = '';
    // full request 占 sequence 1，音频帧从 2 递增（与实时链路一致）。
    let audioSequence = 2;

    const settle = (result: VolcOneShotOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(totalTimeout);
      // 0914 排查：所有结束路径（错误/超时/关闭/正常）都经此收口，留一行结果账。
      const failure = result.success ? null : asVolcFailure(result);
      console.log(`[ASR] Volcengine one-shot settled: success=${result.success}, code=${failure?.code ?? 'none'}, textLength=${result.success ? result.text.length : 0}, error=${failure?.error ?? 'none'}`);
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close();
        } catch {
          // Ignore close failures for an already broken socket.
        }
      }
      resolve(result);
    };

    const totalTimeout = setTimeout(() => {
      settle({
        success: false,
        code: AsrApiCode.UpstreamError,
        error: 'Volcengine ASR one-shot transcription timed out',
      });
    }, VOLC_ONE_SHOT_TOTAL_TIMEOUT_MS);

    ws.on('error', (wsError: Error) => {
      console.warn('[ASR] Volcengine one-shot WebSocket error:', wsError.message);
      settle({ success: false, code: AsrApiCode.UpstreamError, error: 'Volcengine ASR connection failed' });
    });

    ws.on('close', (code: number, reason: Buffer) => {
      console.log(`[ASR] Volcengine one-shot WebSocket closed: code=${code}, reason=${reason.toString('utf8') || 'none'}, settled=${settled}, lastTextLength=${lastText.length}`);
      if (settled) return;
      settle(lastText
        ? { success: true, text: lastText }
        : { success: false, code: AsrApiCode.RecognitionFailed, error: 'Volcengine ASR connection closed before a result' });
    });

    ws.on('message', (data: Buffer) => {
      const bytes = new Uint8Array(data);
      const frame = parseVolcServerFrame(bytes);
      if (!frame) return;

      if (frame.messageType === MSG_TYPE.SERVER_ERROR_RESPONSE) {
        const { json, text } = readVolcResponsePayload(bytes);
        const volcError = extractVolcError(json, text);
        console.warn(`[ASR] Volcengine one-shot received error frame: code=${volcError.code ?? 'unknown'}, message=${volcError.message || 'none'}`);
        settle({
          success: false,
          code: volcError.code,
          error: volcError.message || 'Volcengine ASR recognition failed',
        });
        return;
      }

      if (frame.messageType !== MSG_TYPE.SERVER_FULL_RESPONSE) return;
      // result_type 'full'：每次响应回传截至目前全文，覆盖更新即可。
      const { json } = readVolcResponsePayload(bytes);
      const text = extractVolcResultText(json);
      if (text) lastText = text;
      console.log(`[ASR] Volcengine one-shot frame: fullResponse, isLast=${frame.isLast}, textLength=${text?.length ?? 0}`);
      if (frame.isLast) {
        settle(lastText
          ? { success: true, text: lastText }
          : { success: false, code: AsrApiCode.RecognitionFailed, error: 'No recognized text' });
      }
    });

    ws.on('open', () => {
      const audioFrameCount = pcm.byteLength === 0
        ? 1
        : Math.ceil(pcm.byteLength / VOLC_ONE_SHOT_AUDIO_CHUNK_BYTES);
      console.log(`[ASR] Volcengine one-shot WebSocket opened; sending 1 full request + ${audioFrameCount} audio frames`);
      try {
        // 音频规格（16k/16bit/mono PCM）由 payload 声明，与录音侧一致，
        // payload 与实时链路同源（makeVolcFullRequestPayload）。
        ws.send(buildVolcFullRequestFrame(1, makeVolcFullRequestPayload()));
        for (let offset = 0; offset < pcm.byteLength; offset += VOLC_ONE_SHOT_AUDIO_CHUNK_BYTES) {
          const chunkEnd = Math.min(offset + VOLC_ONE_SHOT_AUDIO_CHUNK_BYTES, pcm.byteLength);
          const isLast = chunkEnd >= pcm.byteLength;
          ws.send(buildVolcAudioOnlyFrame(audioSequence, pcm.subarray(offset, chunkEnd), isLast));
          audioSequence += 1;
        }
        // 空段（静音）没有可发帧时也要补一个空尾帧，否则服务端不会回最终结果。
        if (pcm.byteLength === 0) {
          ws.send(buildVolcAudioOnlyFrame(audioSequence, new Uint8Array(0), true));
        }
      } catch (error) {
        console.warn('[ASR] Volcengine one-shot transcription failed to send frames:', error);
        settle({ success: false, code: AsrApiCode.UpstreamError, error: 'Failed to send audio to Volcengine ASR' });
      }
    });
  });
};

export function registerVolcOneShotAsrIpcHandler(): void {
  ipcMain.handle(
    AsrIpcChannel.VolcOneShotTranscribe,
    async (_event, request: AsrTranscribeAudioRequest): Promise<AsrTranscribeAudioResult> => {
      try {
        const raw = request?.audioData;
        if (!raw || raw.length === 0) {
          return { success: false, code: AsrApiCode.AudioInvalid, error: 'Audio data is required' };
        }
        const wav = raw instanceof Uint8Array ? raw : Uint8Array.from(raw);
        const pcm = extractPcmFromWav(wav);
        console.log(`[ASR] Volcengine one-shot request received: fileName=${request?.fileName ?? 'unknown'}, wavBytes=${wav.byteLength}, pcmBytes=${pcm?.byteLength ?? 0}`);
        if (!pcm || pcm.byteLength === 0) {
          return { success: false, code: AsrApiCode.AudioInvalid, error: 'Invalid WAV audio data' };
        }
        const outcome = await transcribeViaVolcOneShot(pcm);
        if (outcome.success) {
          console.log(`[ASR] Volcengine one-shot transcription succeeded; textLength=${outcome.text.length}`);
        } else {
          const failure = asVolcFailure(outcome);
          console.warn(`[ASR] Volcengine one-shot transcription failed with code ${failure.code ?? 'unknown'} and error: ${failure.error || 'No message'}`);
        }
        return outcome;
      } catch (error) {
        console.warn('[ASR] Volcengine one-shot transcription request failed:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'ASR transcription request failed',
        };
      }
    },
  );
}
