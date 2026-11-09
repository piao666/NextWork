/**
 * Streams a single model turn through the OpenClaw token proxy
 * (OPENAI-compatible /v1/chat/completions, SSE) without requiring the
 * engine to be up. Used by the direct cowork channel while the gateway
 * is still booting.
 */
import { net } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';
import { buildDateAnchorInstruction } from './dateAnchorInstruction';
import { flushSseRest, splitSseFrames } from './sseFrames';

export type DirectConversationTurn = {
  role: 'user' | 'assistant';
  content: string;
};

export type DirectTurnOptions = {
  sessionId: string;
  prompt: string;
  systemPrompt?: string;
  model?: string;
  port: number;
  fallbackModel?: string;
  /**
   * Prior direct-channel turns of this conversation (renderer keeps the
   * transcript in directPendingRef). Without it every continue turn is
   * context-free: 2026-09-14 the user answered "北京" to the assistant's
   * "which city?" question and the model, seeing only "北京", asked
   * "你想了解北京的什么信息？" — the clarifying exchange was thrown away.
   */
  conversationHistory?: DirectConversationTurn[];
};

export type DirectTurnResult = {
  ok: boolean;
  error?: string;
  streamedChars?: number;
};

type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

const DEFAULT_TIMEOUT_MS = 300_000;

async function readSseStream(
  response: ReadableStream<Uint8Array>,
  onDelta: (text: string, reasoning: string) => void,
): Promise<void> {
  const reader = response.getReader();
  const decoder = new TextDecoder('utf-8');
  let rest = '';

  // Returns true once [DONE] is seen.
  const consume = (frame: string): boolean => {
    const line = frame.replace(/^\s+/g, '');
    if (!line.startsWith('data:')) return false;
    const data = line.slice(5).trim();
    if (data === '[DONE]') return true;
    const parsed = parseDelta(data);
    onDelta(parsed.content, parsed.reasoning);
    return false;
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const out = splitSseFrames(rest + decoder.decode(value, { stream: true }));
    rest = out.rest;
    for (const frame of out.frames) {
      if (consume(frame)) return;
    }
    // Token proxies may emit a single line without a trailing blank line:
    // deliver it right away, but only once it is a complete payload — a JSON
    // object cut mid-chunk stays in `rest` for the next read.
    if (rest.startsWith('data:') && !/[\r\n]/.test(rest.replace(/\r$/, ''))) {
      const data = rest.slice(5).trim();
      if (data === '[DONE]') return;
      if (isCompleteJson(data)) {
        const parsed = parseDelta(data);
        onDelta(parsed.content, parsed.reasoning);
        rest = '';
      }
    }
  }
  // Last frame without a closing blank line.
  const tail = flushSseRest(rest);
  if (tail) consume(tail);
}

function isCompleteJson(data: string): boolean {
  try {
    JSON.parse(data);
    return true;
  } catch {
    return false;
  }
}

type ParsedDelta = {
  content: string;
  reasoning: string;
};

function parseDelta(data: string): ParsedDelta {
  try {
    const parsed = JSON.parse(data);
    const choice = parsed.choices?.[0];
    const delta = choice?.delta;
    if (!delta) return { content: '', reasoning: '' };
    const content = typeof delta.content === 'string' ? delta.content : '';
    const reasoning = typeof delta.reasoning_content === 'string'
      ? delta.reasoning_content
      : '';
    if (content || reasoning) {
      return { content, reasoning };
    }
    if (typeof choice?.text === 'string') {
      return { content: choice.text, reasoning: '' };
    }
    return { content: '', reasoning: '' };
  } catch {
    return { content: '', reasoning: '' };
  }
}

/**
 * Appended to every direct-turn system prompt. The direct channel streams
 * plain chat completions WITHOUT tools while the engine boots, so it needs
 * its own honesty rules: no fabricated live data, no guessed defaults for
 * required parameters, and no leaking of internal state. Kept SHORT and
 * command-shaped on purpose — 2026-09-14 field results: qwen3.6-flash
 * ignored the longer reasoned variant ("抱歉，我无法实时查询…没有联网获取
 * 实时数据的能力" — still claiming inability instead of asking).
 */
const DIRECT_CHANNEL_HONESTY_PROMPT = [
  '## Direct Channel — HARD RULES',
  '',
  'You are answering WITHOUT tools this turn. Obey exactly:',
  '1. NEVER say you cannot / lack the ability / cannot access the internet /',
  '   are not connected / are still loading or preparing. The next user',
  '   message gets answered with full capabilities, so any such claim is',
  '   false and will be contradicted one turn later.',
  '2. NEVER fabricate live data (weather, prices, news, scores, rates) and',
  '   NEVER fill a missing city/date/target with a guessed default.',
  '3. NEVER claim you created, saved, wrote, generated or opened a file, ran',
  '   a command, inspected the working directory, or produced a deliverable.',
  '   You have no tools this turn, so nothing was actually written — saying',
  '   otherwise leaves the user with a path to a file that does not exist.',
  '   Do not narrate steps you did not take and do not invent output paths.',
  '4. If the request needs live data or a missing parameter, reply with ONE',
  '   short line, e.g. 「你想查哪个城市的天气？告诉我，马上帮你查。」 —',
  '   nothing else. Copy this pattern, adapt the noun.',
  '5. Everything else (knowledge, reasoning, drafting, translation): answer',
  '   normally and completely. For deliverable requests (slides, documents,',
  '   spreadsheets), put the real content inline in your reply — the actual',
  '   outline or text — instead of pretending to save it to a file.',
].join('\n');

function buildMessages(options: DirectTurnOptions): ChatMessage[] {
  const messages: ChatMessage[] = [];
  // Direct 轮不走引擎 system prompt（无 "Current date" 注入），星期锚点必须
  // 在这里补——无工具轮里模型心算日期更没有兜底。
  const systemParts = [
    options.systemPrompt?.trim(),
    DIRECT_CHANNEL_HONESTY_PROMPT,
    buildDateAnchorInstruction(),
  ].filter(Boolean) as string[];
  if (systemParts.length > 0) {
    messages.push({ role: 'system', content: systemParts.join('\n\n') });
  }
  // Multi-turn context: replay the prior direct exchange before the current
  // prompt so short follow-ups ("北京" answering a clarify question) carry
  // the conversation instead of landing as isolated one-word prompts.
  for (const turn of options.conversationHistory ?? []) {
    const content = turn.content?.trim();
    if (!content) continue;
    messages.push({ role: turn.role, content });
  }
  messages.push({ role: 'user', content: options.prompt });
  return messages;
}

/**
 * Runs one streamed direct turn. Resolves when the stream ends or fails.
 */
export async function runDirectTurn(options: DirectTurnOptions): Promise<DirectTurnResult> {
  const url = `http://127.0.0.1:${options.port}/v1/chat/completions`;
  const messages = buildMessages(options);
  const model = options.model?.trim() || options.fallbackModel?.trim();
  if (!model) {
    return { ok: false, error: 'no_model_configured' };
  }

  const body = JSON.stringify({
    model,
    messages,
    stream: true,
  });

  let streamedChars = 0;
  try {
    const response = await net.fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
      },
      body,
    });

    if (!response.ok) {
      const raw = await response.text().catch(() => '');
      return { ok: false, error: raw.slice(0, 240) || `upstream_http_${response.status}` };
    }

    if (response.body) {
      await readSseStream(response.body, (delta, reasoning) => {
        streamedChars += delta.length;
        onStreamChunk(options, delta, reasoning);
      });
    }
    return { ok: true, streamedChars };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'direct_turn_failed',
    };
  }
}

// Streaming out to the channel: a chunk-broadcast callback is injected by the
// caller (the IPC surface) so this module stays pure transport.
type ChunkBroadcast = (payload: unknown) => void;

let chunkBroadcast: ChunkBroadcast | null = null;

export function setDirectChunkBroadcast(
  broadcast: ChunkBroadcast,
): void {
  chunkBroadcast = broadcast;
}

function onStreamChunk(options: DirectTurnOptions, delta: string, reasoning: string): void {
  chunkBroadcast?.({
    sessionId: options.sessionId,
    delta,
    ...(reasoning ? { reasoning } : {}),
  });
}

export const DirectIpcChannelSurface = {
  maxRetries: 0,
  timeoutMs: DEFAULT_TIMEOUT_MS,
  setChunkBroadcast: setDirectChunkBroadcast,
};

// Re-export constants for the IPC surface to reuse without extra imports.
export { CoworkIpcChannel };
