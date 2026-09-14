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
 */

const WEATHER_QUERY_PATTERN = /天气|气温|降雨|下雨|下雪|weather|forecast/i;

const CITY_TOKENS = [
  '北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '成都', '武汉',
  '西安', '郑州', '长沙', '青岛', '大连', '厦门', '苏州', '无锡', '宁波', '合肥',
  '福州', '昆明', '贵阳', '兰州', '西宁', '南宁', '海口', '石家庄', '太原', '沈阳',
  '长春', '哈尔滨', '济南', '南昌', '乌鲁木齐', '拉萨', '呼和浩特', '银川', '香港',
  '澳门', '台北', '佛山', '东莞', '珠海', '温州', '绍兴', '嘉兴', '泉州', '洛阳',
  '徐州', '烟台', '威海', '南通', '常州', '扬州', '保定', '邯郸', '大同', '珠海',
] as const;

/** Fixed clarifying reply — deterministic, never phrased by a model. */
export const CITY_CLARIFY_REPLY = '你想查哪个城市的天气？告诉我城市名，马上帮你查。';

/**
 * True when the prompt is a weather-style ask but names no city. Skills and
 * kits do not exempt a turn (see header); callers gate only genuinely rich
 * payloads (attachments, media, workflow) separately.
 */
export function isWeatherQueryWithoutCity(prompt: string): boolean {
  const text = prompt.trim();
  if (!text || text.length > 200) return false;
  if (!WEATHER_QUERY_PATTERN.test(text)) return false;
  return !containsCityToken(text);
}

export function containsCityToken(text: string): boolean {
  return CITY_TOKENS.some(city => text.includes(city));
}

/** The first city named in the text, or null — used to personalize the ack. */
export function findCityToken(text: string): string | null {
  return CITY_TOKENS.find(city => text.includes(city)) ?? null;
}

/**
 * Compose the engine-only prompt for the follow-up turn: the engine session
 * has no prior context for this exchange, so the city answer alone ("北京")
 * would leave it guessing what to do with it. This text is NEVER stored as a
 * transcript message — only handed to the engine as turn input.
 */
export function buildCityFollowUpPrompt(originalWeatherPrompt: string, cityReply: string): string {
  const original = originalWeatherPrompt.trim();
  const city = cityReply.trim();
  return `用户此前询问："${original}"。用户补充：${city}。请据此完成用户想要的天气查询并直接给出结果。`;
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
