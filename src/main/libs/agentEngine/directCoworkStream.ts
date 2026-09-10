/**
 * Streams a single model turn through the OpenClaw token proxy
 * (OPENAI-compatible /v1/chat/completions, SSE) without requiring the
 * engine to be up. Used by the direct cowork channel while the gateway
 * is still booting.
 */
import { net } from 'electron';

import { CoworkIpcChannel } from '../../../shared/cowork/constants';

export type DirectTurnOptions = {
  sessionId: string;
  prompt: string;
  systemPrompt?: string;
  model?: string;
  port: number;
  fallbackModel?: string;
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
  let buffer = '';

  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // SSE frames are blank-line terminated; token proxies may emit single
    // lines without a trailing blank line, so flush on newline too.
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const rawLine = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const line = rawLine.replace(/^\s+/g, '').replace(/\r$/g, '');
      if (line.startsWith('data:')) {
        const data = line.slice(5).trim();
        if (data === '[DONE]') {
          buffer = '';
          return;
        }
        const parsed = parseDelta(data);
        onDelta(parsed.content, parsed.reasoning);
      }
      boundary = buffer.indexOf('\n\n');
    }
    // Handle a lone final line with no trailing blank line.
    if (buffer.startsWith('data:') && buffer.includes('\n') === false) {
      const data = buffer.slice(5).trim();
      if (data === '[DONE]') return;
      const parsed = parseDelta(data);
      onDelta(parsed.content, parsed.reasoning);
      buffer = '';
    }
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

function buildMessages(options: DirectTurnOptions): ChatMessage[] {
  const messages: ChatMessage[] = [];
  const system = options.systemPrompt?.trim();
  if (system) {
    messages.push({ role: 'system', content: system });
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