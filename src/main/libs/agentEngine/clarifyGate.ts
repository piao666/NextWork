/**
 * Deterministic city-clarification gate (hard gate, no model involvement).
 *
 * Why this exists: across 2026-09-14 the engine models (DeepSeek-V4-Flash and
 * qwen3.6-flash) repeatedly defaulted a city-less weather request — "今日啥
 * 天气" — to Shanghai while the user is in Beijing, DESPITE the AGENTS.md
 * "Ask Before Assuming" rule being verified live in the workspace. Rules were
 * re-worded twice and ignored twice; the gateway log shows the model composing
 * `https://wttr.in/Shanghai` itself. So the decision moves OUT of the model
 * and INTO code: a plain-text weather ask without a named city never reaches
 * the engine. It gets one fixed clarifying reply, and the user's next short
 * city answer is composed into the full query the engine actually needs.
 *
 * Scope is deliberately narrow (weather + city): the gate must never
 * misfire on a turn the engine could handle correctly. A request that
 * already names a city, or that carries a genuinely rich payload (images,
 * media, browser selection, workflow), passes straight through untouched.
 * Skills/kits do NOT exempt a turn: a weather ask riding the weather skill
 * burned 50+ tool calls before defaulting to Shanghai (2026-09-14 night),
 * so skills were dropped from the bypass conditions on both gates.
 *
 * Misfire direction (2026-09-14 night, packaged build): "根据这个天气做个
 * ppt" — a follow-up task referencing the forecast the engine just produced —
 * was intercepted as a city-less weather ask. A false intercept blocks the
 * user's real task outright; a false pass only degrades to the model-layer
 * discipline. The gate therefore errs toward passing through: follow-up task
 * shapes (see WEATHER_TASK_REFERENCE_PATTERN) and non-asking noun phrases
 * never intercept.
 */

import { CITY_TOKENS, containsCityToken, findCityToken } from '../../../shared/cowork/cityTokens';

export { CITY_TOKENS, containsCityToken, findCityToken };

const WEATHER_QUERY_PATTERN = /天气|气温|降雨|下雨|下雪|weather|forecast/i;

/**
 * Sentences that USE the word 天气 but are not weather QUERIES — they are
 * follow-up tasks built on weather data (usually the result from an earlier
 * turn in the same session). Live misfire (2026-09-14 night, packaged build):
 * "根据这个天气做个ppt" matched the old pattern (contains 天气, no city,
 * short) and got the "which city?" reply — the user was obviously referring
 * to the Beijing forecast the engine just produced. The gate MUST NOT
 * misfire like this: a false intercept blocks the user's real task outright,
 * while a false pass merely falls back to the model-layer discipline (skill
 * rules + retry caps + the 60-call tool limit). So anything deliverable-ish
 * or reference-shaped passes through to the engine.
 */
const WEATHER_TASK_REFERENCE_PATTERN = new RegExp(
  [
    // deliverable nouns: the user is producing an artifact out of weather data
    'ppt|pptx|docx|word|excel|pdf|表格|报表|报告|周报|日报|月报|总结|摘要',
    '幻灯片|演示|图表|chart|海报|文案|推文|邮件|壁纸|对比表',
    // task verbs that turn data into something else
    '做个|做一|做成|转成|生成|导出|整理|翻译|画|绘制|写|编写|记下|记录|备忘',
    '分析|对比|提醒|安排|计划|行程|建议|推荐|存|保存|发',
  ].join('|'),
  'i',
);

/**
 * A weather QUERY has an asking shape — question particles or lookup verbs.
 * "今日啥天气" (啥), "明天天气如何" (如何), "查下天气" (查). A bare noun
 * phrase like "今日天气" with no asking signal passes through; the model
 * layer's discipline (ask-first rules in the weather skill prompt) covers
 * that residue.
 */
const WEATHER_QUERY_SIGNAL_PATTERN = /啥|什么|怎么|怎样|怎么样|如何|呢|吧|吗|查|看看|看下|报|预报|告诉|播|了解|知道|几度|多少度|下雨|下雪|what|how|will|does|tell|check|today|tomorrow|forecast/i;

/**
 * Sentences that REFER BACK to weather already discussed in this session —
 * the user is asking about the previous RESULT, not issuing a new query.
 * Live case (2026-09-14 night): minutes after a Beijing forecast the user
 * asked "之前的天气是什么？" — the gate matched it as a city-less weather
 * ask and re-asked "which city?", which is both off-topic and condescending
 * ("驴唇不对马嘴，我不需要查"). These pass straight to the engine, whose
 * session context holds the earlier forecast. Same err-toward-passing
 * rationale as WEATHER_TASK_REFERENCE_PATTERN: a false pass lands on a
 * model that can see the conversation; a false intercept blocks the user.
 */
const WEATHER_HISTORY_REFERENCE_PATTERN = /之前|刚才|刚刚|前面|此前|上次|刚说|刚查|上面的|上面说|上面提到|上文/i;

/**
 * Pending city clarifications, keyed by session id → the original city-less
 * weather prompt. Lives here (not in main.ts) so BOTH the IPC handlers and
 * the runtime adapter can read/write it: the adapter-level gate is the last
 * line of defense and must record state the same way the IPC-level gate does,
 * or the follow-up city answer would arrive with no pending entry to compose
 * against and the engine would get a bare "北京" with no context.
 */
export const pendingCityClarifications = new Map<string, string>();

/**
 * Session-scoped city memory (2026-09-14 night). Once the user answers a
 * "which city?" clarification in a session, later city-less weather asks in
 * the SAME session reuse that city instead of re-asking. Live case: the user
 * clarified 北京, got the forecast, then asked "今日啥天气" again minutes
 * later — and got the "which city?" reply a second time ("我之前是不是查过
 * 了？…后面不知道前面问了啥？"). Asking again reads as the app forgetting
 * its own conversation; the user already told us. Session lifetime only —
 * never persisted, never shared across sessions, and a fresh ask that NAMES
 * a city passes the gate untouched anyway (so switching cities is just
 * "查上海天气").
 */
export const lastResolvedCityBySession = new Map<string, string>();

/** Fixed clarifying reply — deterministic, never phrased by a model. */
export const CITY_CLARIFY_REPLY = '你想查哪个城市的天气？告诉我城市名，马上帮你查。';

/**
 * City-clarification gate master switch (product decision 2026-09-15):
 * OFF by default — a city-less weather ask is handed straight to the model /
 * weather skill, no local "which city?" reply, no city memory. Set
 * COWORK_CITY_CLARIFY_GATE=1 to restore the 2026-09-14 behavior.
 *
 * The gate code below stays intact so the decision is reversible with one
 * env var; every gate entry point (IPC start/continue, adapter-level) and the
 * weather-skill managed-section injection honor this switch.
 */
export function isCityClarifyGateEnabled(): boolean {
  return process.env.COWORK_CITY_CLARIFY_GATE === '1';
}

/**
 * True when the prompt is a weather-style ask but names no city. Skills and
 * kits do not exempt a turn (see header); callers gate only genuinely rich
 * payloads (attachments, media, workflow) separately.
 *
 * Three-stage filter, tuned to NEVER misfire on follow-up tasks built on
 * weather data (see WEATHER_TASK_REFERENCE_PATTERN): a false intercept
 * blocks the user's task outright, a false pass only falls back to the
 * model-layer discipline.
 */
export function isWeatherQueryWithoutCity(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > 200) return false;
  if (!WEATHER_QUERY_PATTERN.test(text)) return false;
  if (containsCityToken(text)) return false;
  if (WEATHER_TASK_REFERENCE_PATTERN.test(text)) return false;
  if (WEATHER_HISTORY_REFERENCE_PATTERN.test(text)) return false;
  return WEATHER_QUERY_SIGNAL_PATTERN.test(text);
}

/**
 * Compose the engine-only prompt for the follow-up turn: the engine session
 * has no prior context for this exchange, so the city answer alone ("北京")
 * would leave it guessing what to do with it. This text is NEVER stored as a
 * transcript message — only handed to the engine as turn input.
 *
 * Correction-proofing (2026-09-14 night, live case): the user first sent a
 * mistyped "今日啥甜腻去" (no 天气 token → gate passed → the model answered
 * with dessert recommendations), then corrected to "今日啥天气" and answered
 * the city — yet the engine turn still came back with dessert picks, dragged
 * off-task by the stale mistyped exchange sitting in its context. The
 * composed prompt therefore states the query AND explicitly pins it as the
 * corrected intent, so earlier ambiguous/abandoned turns cannot pull the
 * answer off course.
 */
export function buildCityFollowUpPrompt(originalWeatherPrompt: string, cityReply: string): string {
  const original = originalWeatherPrompt.trim();
  const city = cityReply.trim();
  return `用户澄清了此前的询问（"${original}"）：请查询${city}的天气并直接给出结果。这就是用户当前想要的任务——以本次查询为准，忽略会话中此前的模糊或已被纠正的话题。`;
}

/**
 * How many trailing transcript messages the history scanners may read. The
 * store's getSession() pages at COWORK_MESSAGE_PAGE_SIZE (30), which silently
 * truncated the scan window on a real session (2026-09-14 night live case:
 * 40-message transcript, the successful "clarify→北京" exchange at message
 * ~15 sat OUTSIDE the 30-message window, the memory derivation saw only the
 * truncated tail and the gate re-asked the city). Callers must pass an
 * explicit, generous limit — the scans are cheap string comparisons over
 * O(n) messages; blocking the user's task is the expensive failure.
 */
export const CITY_MEMORY_SCAN_LIMIT = 500;

/**
 * Composed engine prompt for a city-less weather ask in a session whose city
 * was already resolved earlier: the engine receives the city explicitly, so
 * it neither re-asks the user nor picks a default city on its own.
 */
export function buildCityResolvedPrompt(weatherPrompt: string, city: string): string {
  const ask = weatherPrompt.trim();
  return `用户询问${ask}。本会话用户此前已确认要查${city}的天气——无需再次询问城市，直接查询${city}的天气并给出结果。`;
}

/** Minimal message shape for history-based city recovery. */
export interface CityMemoryMessage {
  type?: string;
  content?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Is this assistant message the gate's own clarify reply? Identified by the
 * structured fingerprint (metadata.clarifyGateReply) stamped at addMessage
 * time — NOT by the wording, so rewording the reply (i18n, product copy
 * tweaks) never blinds the history scanners. The content fallback only
 * exists for transcripts written before the flag existed.
 */
function isClarifyReplyMessage(message: CityMemoryMessage | undefined): boolean {
  if (!message || message.type !== 'assistant') return false;
  if (message.metadata?.clarifyGateReply === true) return true;
  return (message.content ?? '').trim() === CITY_CLARIFY_REPLY;
}

/**
 * Recover a session's resolved city from its transcript (restart-proof city
 * memory). The in-memory map dies with the process, so after an app restart
 * a repeat "今日啥天气" got the "which city?" reply again even though the
 * transcript right above shows the clarify reply followed by the user's
 * "北京" (2026-09-14 night live case). Scans clarify replies from newest to
 * oldest and takes the newest SUCCESSFUL exchange (clarify reply followed by
 * a city answer). A clarify reply the user talked past — answered with a
 * re-asked question or another non-city turn (live case: a misfired
 * intercept left a stale "which city?" in the transcript and the next user
 * message was the re-sent question) — is SPENT: it must not shadow the
 * earlier good exchange, so the scan continues backwards past it.
 */
export function resolveCityFromHistory(
  messages: readonly CityMemoryMessage[] | null | undefined,
): string | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (!isClarifyReplyMessage(messages[i])) {
      continue;
    }
    const answer = messages
      .slice(i + 1)
      .find(m => m?.type === 'user' && (m?.content ?? '').trim().length > 0);
    if (!answer) continue;
    const text = (answer.content ?? '').trim();
    if (isCityClarificationAnswer(text)) {
      return findCityToken(text);
    }
  }
  return null;
}

/**
 * An OPEN clarify reply — the newest CITY_CLARIFY_REPLY with no user message
 * after it — means the app asked "which city?" and the process restarted
 * before the user answered: the in-memory pending entry died with the
 * process, but the transcript still shows the question (2026-09-14 night:
 * the gate asked, the user restarted to pick up a fix, then answered the
 * still-open question — the in-memory pending was gone and a bare "北京"
 * would have reached the engine with no composed context). Returns the user
 * message right BEFORE that reply (the original weather ask) so the compose
 * branch can rebuild the follow-up exactly as the in-memory path would.
 */
export function resolveOpenClarificationOriginalAsk(
  messages: readonly CityMemoryMessage[] | null | undefined,
): string | null {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (!isClarifyReplyMessage(messages[i])) {
      continue;
    }
    // Only the newest clarify reply can be open — an earlier one is by
    // definition followed by something. Answered or talked past → nothing open.
    const hasUserAfter = messages
      .slice(i + 1)
      .some(m => m?.type === 'user' && (m?.content ?? '').trim().length > 0);
    if (hasUserAfter) return null;
    const original = [...messages.slice(0, i)]
      .reverse()
      .find(m => m?.type === 'user' && (m?.content ?? '').trim().length > 0);
    return original ? (original.content ?? '').trim() : null;
  }
  return null;
}

/**
 * City named in a SHORT weather prompt: feeds session city memory so ANY way
 * of stating the city updates it — answering the clarify reply with "查北京
 * 天气怎么样" (carries a weather word, so the compose branch skips it) or a
 * fresh "上海天气" ask — not just the bare-city compose path. Later
 * city-less asks in the session reuse the memory instead of re-asking.
 */
export function cityTokenFromShortWeatherPrompt(prompt: string): string | null {
  const text = prompt.trim();
  if (!text || text.length > 40) return null;
  if (!WEATHER_QUERY_PATTERN.test(text)) return null;
  return findCityToken(text);
}

/**
 * Should the user's reply be treated as the city answer for a pending
 * clarification? True when the reply names a city and does not itself
 * re-ask a weather question (a re-ask that already includes a city should
 * go to the engine as-is).
 */
export function isCityClarificationAnswer(reply: string): boolean {
  const text = reply.trim();
  if (!text || text.length > 40) return false;
  if (WEATHER_QUERY_PATTERN.test(text)) return false;
  return containsCityToken(text);
}
