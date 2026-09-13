/**
 * Direct-channel complexity classifier.
 *
 * Runs one small LLM call through the OpenClaw token proxy (same loopback
 * channel the direct stream uses) to label the user's message with
 * {category, complexity}. Consumed by both routing steps: the direct channel
 * (Step 2, main.ts DirectStart) and the engine sessions.patch channel
 * (Step 3, openclawRuntimeAdapter runTurn) — complex/reasoning upgrades the
 * turn to DIRECT_STRONG_TIER_MODEL. Also stored on the pending direct
 * transcript by the renderer for observability.
 *
 * Design constraints (from docs/复杂度路由/问题统计与处置台账.md, measured):
 * - Thinking text arrives on the content channel with no marker and the JSON
 *   may be emitted twice → parse with brace balancing, take the first
 *   complete object, never the naive first-`{`-to-last-`}` slice.
 * - Thinking length is bimodal even at temperature=0 → a hard timeout race
 *   is mandatory; a slow or failed classification silently returns null.
 * - Once a balanced JSON object is seen the rest of the stream is waste →
 *   abort the request as soon as the object parses.
 */
import { net } from 'electron';

export type DirectComplexity = 'simple' | 'medium' | 'complex' | 'reasoning';

export type DirectClassification = {
  category: string;
  complexity: DirectComplexity;
};

export type ClassifyDirectComplexityOptions = {
  prompt: string;
  /** Recent user-side questions (assistant replies stripped) for reference
   * resolution; at most the last 2 are used. */
  historyUserMessages?: string[];
  port: number;
  model: string;
  /** Hard ceiling for the whole classification call. Default 4000ms
   * (2026-09-13 §九: four PPT messages all hit the old 2500ms wall at
   * 2511-2515ms while steady-state successes run 1618-2420ms — long
   * deliverable prompts need the wider window). */
  timeoutMs?: number;
};

const CLASSIFY_PROMPT = `你是模型路由系统的意图与复杂度分类器。只对「当前请求」输出 JSON，格式 {"category":"...","complexity":"..."}。

输入分两部分：「历史提问」仅供理解上下文，不是判定对象；「当前请求」才是判定对象。若当前请求是短指代（继续/那这个呢/改成这个呢/再X一次），按它指代的历史提问的真实任务定档；当前请求字面已足够时按它本身判。

category 枚举：qa:knowledge | code:generation | code:debugging | agent:multi_step_planning | writing:draft | summary:short | translation | reasoning:math | reasoning:analysis | chitchat
complexity 枚举：simple（一句话可答）| medium（需组织知识但不复杂）| complex（涉及代码/多步/技术深度）| reasoning（需逐步推理/权衡/证明）

注意：翻译/总结/润色/简化不是 simple——复杂度取决于被处理的内容（翻译技术文档、总结长报告应判 medium 或更高）。simple 只用于打招呼、简单事实问答、单个短句翻译。

禁止输出分析过程，直接输出 JSON。`;

const VALID_COMPLEXITIES: readonly string[] = ['simple', 'medium', 'complex', 'reasoning'];
/** Default classification window (ms) — callers re-export the resolved value
 * into the routing ledger so nullReason (timeout vs thinking-tail) is
 * derivable from the record alone. 4000ms since 2026-09-13 (§九): the old
 * 2500ms wall rejected every long deliverable prompt (4/4 PPT messages
 * timed out at 2511-2515ms); successful classifications run 1618-2420ms so
 * the wider window only extends the timeout tail's wait, never the
 * successful path. */
export const DEFAULT_CLASSIFY_TIMEOUT_MS = 4000;
const MAX_HISTORY = 2;

/**
 * Strong-tier model for complexity routing (direct channel Step 2 and engine
 * sessions.patch channel Step 3). Chosen from measured ttft through the token
 * proxy (2026-09-11, max_tokens=256): g-5.5 ttft 1.88s total 2.05s — the
 * flagship pick costs only +0.3s first-token over the flash baseline.
 * Rejected: qwen3.7-max ttft 8.99s, glm-5 14.83s. See
 * docs/复杂度路由/问题统计与处置台账.md §三.
 */
export const DIRECT_STRONG_TIER_MODEL = 'g-5.5';

/**
 * FIXED classifier model. The classifier is routing infrastructure, not part
 * of the user's conversation: deriving it from the agent modelRef made the
 * classifier drift with agent model swaps (2026-09-13 ledger line 22: agent
 * moved to qwen3.6-flash → classify also on qwen3.6 → guaranteed timeout —
 * the Step 0 rejected pick, long English thinking vs the 2.5s window).
 * deepseek-v4-flash-0731 is the measured primary (§三 Step 0). Override for
 * experiments: COWORK_DIRECT_CLASSIFY_MODEL.
 */
export const DIRECT_CLASSIFY_MODEL = 'deepseek-v4-flash-0731';

/** Classifier model with the env override applied (empty env → default). */
export function resolveClassifyModel(): string {
  return (process.env.COWORK_DIRECT_CLASSIFY_MODEL || '').trim()
    || DIRECT_CLASSIFY_MODEL;
}

/**
 * Engine-side tier routing is ON by default in production (0913 review
 * decision ①). Opt out explicitly with COWORK_ENGINE_ROUTE_TIER=0. The
 * literal '1' keeps working (verification symmetry with the direct-channel
 * flags, which stay opt-in — decision ① leaves those default-off).
 */
export function isEngineRouteTierEnabled(): boolean {
  return process.env.COWORK_ENGINE_ROUTE_TIER !== '0';
}

function buildClassifyUserMessage(options: ClassifyDirectComplexityOptions): string {
  const history = (options.historyUserMessages ?? [])
    .filter((h) => typeof h === 'string' && h.trim())
    .slice(-MAX_HISTORY);
  if (!history.length) return options.prompt;
  const lines = history.map((h, i) => `${i + 1}. ${h}`).join('\n');
  return `以下是用户之前问过的问题（仅供理解上下文，不是判定对象）：\n${lines}\n\n当前请求：${options.prompt}`;
}

/**
 * Braces-balanced extraction of the first complete JSON object. The naive
 * first-`{`-to-last-`}` slice grabs a string that spans thinking text plus a
 * duplicated JSON body and fails to parse; see the measurement log.
 */
function extractFirstJsonObject(text: string): { category?: unknown; complexity?: unknown } | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Classify one direct message. Resolves to null on timeout, HTTP error,
 * unparsable output or invalid enum — callers fall back to the default
 * behavior. Never rejects.
 */
export async function classifyDirectComplexity(
  options: ClassifyDirectComplexityOptions,
): Promise<DirectClassification | null> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLASSIFY_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Diag switch: turn on with CR_CLASSIFY_DIAG=1 to see where time goes
  // (headers / first chunk / chunk count / abort reason).
  const diag = process.env.CR_CLASSIFY_DIAG === '1';
  const t0 = Date.now();
  let chunkCount = 0;
  const diagLog = (stage: string): void => {
    if (diag) console.log(`[CoworkDirect][classify-diag] ${stage} at +${Date.now() - t0}ms`);
  };
  let text = '';
  const collect = (delta: string, reasoning: string): void => {
    // Thinking rides the content channel; reasoning_content exists on some
    // models only. Accumulate both so a JSON inside either is found.
    if (delta) text += delta;
    if (reasoning) text += reasoning;
  };
  try {
    const body = JSON.stringify({
      model: options.model,
      stream: true,
      temperature: 0,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: CLASSIFY_PROMPT },
        { role: 'user', content: buildClassifyUserMessage(options) },
      ],
    });
    const response = await net.fetch(`http://127.0.0.1:${options.port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body,
      signal: controller.signal,
    });
    if (!response.ok || !response.body) {
      diagLog(`headers status=${response.status} ok=${response.ok} body=${Boolean(response.body)} → bail`);
      return null;
    }
    diagLog(`headers status=${response.status}`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (chunkCount === 0) diagLog(`first read done=${done} bytes=${value?.length ?? 0}`);
      chunkCount++;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary).replace(/^\s+/, '').replace(/\r$/, '');
        buffer = buffer.slice(boundary + 2);
        consumeFrame(frame);
        boundary = buffer.indexOf('\n\n');
      }
      // Stop as soon as a complete JSON object has been seen: everything
      // after it (duplicate JSON, trailing thinking) is waste.
      if (text.includes('}')) {
        const parsed = extractFirstJsonObject(text);
        if (parsed) {
          diagLog(`balanced JSON found chunks=${chunkCount} chars=${text.length} → abort`);
          controller.abort();
          return toClassification(parsed);
        }
      }
    }
    const parsed = extractFirstJsonObject(text);
    diagLog(`stream end chunks=${chunkCount} chars=${text.length} parsed=${Boolean(parsed)}`);
    return parsed ? toClassification(parsed) : null;
  } catch (err) {
    diagLog(`abort/err chunks=${chunkCount} chars=${text.length} name=${(err as { name?: string })?.name ?? 'unknown'}`);
    return null; // timeout / network / stream error → silent fallback
  } finally {
    clearTimeout(timer);
  }

  function consumeFrame(frame: string): void {
    if (!frame.startsWith('data:')) return;
    const data = frame.slice(5).trim();
    if (data === '[DONE]') return;
    try {
      const parsed = JSON.parse(data);
      const delta = parsed.choices?.[0]?.delta;
      if (!delta) return;
      const content = typeof delta.content === 'string' ? delta.content : '';
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
      if (content || reasoning) collect(content, reasoning);
    } catch {
      // Ignore non-JSON frames (comments/keepalives).
    }
  }
}

function toClassification(parsed: { category?: unknown; complexity?: unknown }): DirectClassification | null {
  const complexity = parsed.complexity;
  const category = parsed.category;
  if (typeof complexity !== 'string' || !VALID_COMPLEXITIES.includes(complexity)) return null;
  if (typeof category !== 'string' || !category.trim()) return null;
  return { complexity: complexity as DirectComplexity, category: category.trim() };
}
