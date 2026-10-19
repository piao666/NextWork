import { describe, expect, it } from 'vitest';

import {
  buildCityFollowUpPrompt,
  buildCityResolvedPrompt,
  cityTokenFromShortWeatherPrompt,
  containsCityToken,
  findCityToken,
  isCityClarificationAnswer,
  isWeatherQueryWithoutCity,
  resolveCityFromHistory,
  resolveOpenClarificationOriginalAsk,
} from './clarifyGate';

describe('isWeatherQueryWithoutCity', () => {
  describe("intercepts city-less weather asks (the gate's purpose)", () => {
    const intercepted = [
      '今日啥天气',
      '明天啥天气',
      '明天天气如何',
      '今天天气怎么样',
      '查下天气',
      '帮我看看天气',
      '今天会下雨吗',
      'weather today',
      'weather forecast',
      '明日气温呢',
    ];
    for (const prompt of intercepted) {
      it(`intercepts ${JSON.stringify(prompt)}`, () => {
        expect(isWeatherQueryWithoutCity(prompt)).toBe(true);
      });
    }
  });

  describe('passes follow-up tasks built on weather data (misfire direction, 2026-09-14 night)', () => {
    const passed = [
      // Live misfire: the packaged build intercepted this and replied
      // "which city?" right after the engine had produced a Beijing forecast.
      '根据这个天气做个ppt',
      '把这个天气做成表格',
      '根据上面的天气生成周报',
      '把天气数据整理成excel',
      '帮我画个天气趋势图',
      '对刚才的天气做个总结',
      '把这份天气预报翻译成英文',
      '天气数据保存到文件',
      '根据天气给我穿搭建议',
      '根据天气安排明天的行程',
    ];
    for (const prompt of passed) {
      it(`passes ${JSON.stringify(prompt)}`, () => {
        expect(isWeatherQueryWithoutCity(prompt)).toBe(false);
      });
    }
  });

  describe('passes history-reference asks about weather already discussed (misfire direction, 2026-09-14 night)', () => {
    const passed = [
      // Live misfire: minutes after a Beijing forecast the user asked about
      // the PREVIOUS result — the gate re-asked "which city?" ("驴唇不对马嘴，
      // 我不需要查"). These refer back to the session, engine answers from
      // context.
      '之前的天气是什么',
      '刚才的天气是什么',
      '你刚说的天气怎么样来着',
      '上面提到的天气是多少度',
      '上次查的天气呢',
    ];
    for (const prompt of passed) {
      it(`passes ${JSON.stringify(prompt)}`, () => {
        expect(isWeatherQueryWithoutCity(prompt)).toBe(false);
      });
    }
  });

  describe('passes everything that is not a city-less ask', () => {
    const passed = [
      // City already named → engine handles it.
      '北京天气',
      '查上海的天气',
      '上海明天天气如何',
      '北京 明天天气怎么样',
      // Not weather at all.
      '你好',
      '帮我写段代码',
      '明天冷吗',
      // Long composed promote prompts (direct replay) — guarded by length.
      '明'.repeat(201),
      // Bare noun phrase without an asking signal — model-layer discipline
      // covers the residue; the gate must not block a possible task.
      '今日天气',
    ];
    for (const prompt of passed) {
      it(`passes ${JSON.stringify(prompt.slice(0, 24))}`, () => {
        expect(isWeatherQueryWithoutCity(prompt)).toBe(false);
      });
    }
  });
});

describe('city token helpers', () => {
  it('detects cities anywhere in the text', () => {
    expect(containsCityToken('我要去深圳出差')).toBe(true);
    expect(containsCityToken('随便哪里')).toBe(false);
  });

  it('finds the first named city', () => {
    expect(findCityToken('从北京到上海')).toBe('北京');
    expect(findCityToken('没有城市')).toBeNull();
  });
});

describe('isCityClarificationAnswer', () => {
  it('accepts a short bare city reply', () => {
    expect(isCityClarificationAnswer('北京')).toBe(true);
    expect(isCityClarificationAnswer('查上海')).toBe(true);
  });

  it('rejects replies that re-ask weather or carry no city', () => {
    expect(isCityClarificationAnswer('北京天气怎么样')).toBe(false);
    expect(isCityClarificationAnswer('随便')).toBe(false);
    // Names a city within the short-reply budget — a valid (if chatty) city
    // answer; composition hands "北京和周边" to the engine to resolve.
    expect(isCityClarificationAnswer('我想查一下北京和周边几个城市今天的详细情况')).toBe(true);
  });
});

describe('buildCityFollowUpPrompt', () => {
  it('composes the original ask with the city answer', () => {
    const composed = buildCityFollowUpPrompt('今日啥天气', '北京');
    expect(composed).toContain('今日啥天气');
    expect(composed).toContain('北京');
    // Correction-proofing: the composed prompt must pin the query as the
    // current task so stale mistyped turns in the engine context (e.g. a
    // "今日啥甜腻去" dessert detour) cannot drag the answer off-course.
    expect(composed).toContain('以本次查询为准');
    expect(composed).toContain('忽略');
  });
});

describe('resolveCityFromHistory (restart-proof city memory)', () => {
  const clarify = { type: 'assistant', content: '你想查哪个城市的天气？告诉我城市名，马上帮你查。' };

  it('recovers the city from the most recent clarify exchange', () => {
    // Live case: restart wiped the in-memory map, but the transcript above
    // shows the clarify reply followed by the user's answer.
    const messages = [
      { type: 'user', content: '今日啥天气' },
      clarify,
      { type: 'user', content: '北京' },
      { type: 'assistant', content: '今天的北京天气查到了……' },
    ];
    expect(resolveCityFromHistory(messages)).toBe('北京');
  });

  it('prefers the latest exchange when the city changed mid-session', () => {
    const messages = [
      { type: 'user', content: '今日啥天气' },
      clarify,
      { type: 'user', content: '北京' },
      { type: 'assistant', content: '北京晴。' },
      { type: 'user', content: '再查下天气' },
      clarify,
      { type: 'user', content: '上海' },
    ];
    expect(resolveCityFromHistory(messages)).toBe('上海');
  });

  it('returns null when the user deflected instead of answering the city', () => {
    const messages = [
      { type: 'user', content: '今日啥天气' },
      clarify,
      { type: 'user', content: '算了帮我写段代码' },
    ];
    expect(resolveCityFromHistory(messages)).toBeNull();
  });

  it('returns null with no clarify exchange in the history', () => {
    expect(resolveCityFromHistory([{ type: 'user', content: '你好' }])).toBeNull();
    expect(resolveCityFromHistory([])).toBeNull();
    expect(resolveCityFromHistory(null)).toBeNull();
  });

  it('skips a clarify reply the user talked past and recovers the earlier good exchange', () => {
    // Live case (2026-09-14 night): after a successful 北京 exchange, a
    // misfired intercept left a stale clarify reply in the transcript; the
    // next user message was the re-sent question (not a city), so the newest
    // exchange is spent — the scan must continue backwards to the good one,
    // or "明天天气如何" gets re-asked a city the user already gave.
    const messages = [
      { type: 'user', content: '今日啥天气' },
      clarify,
      { type: 'user', content: '北京' },
      { type: 'assistant', content: '今天的北京天气查到了……' },
      { type: 'user', content: '我之前是不是查过了？天气？' },
      clarify,
      { type: 'user', content: '我之前是不是查过了？天气？' },
      { type: 'assistant', content: '是的，你之前查过了……' },
      { type: 'user', content: '明天天气如何' },
    ];
    expect(resolveCityFromHistory(messages)).toBe('北京');
  });
});

describe('resolveOpenClarificationOriginalAsk (restart-proof pending)', () => {
  const clarify = { type: 'assistant', content: '你想查哪个城市的天气？告诉我城市名，马上帮你查。' };
  // New transcripts carry the structured fingerprint; the wording no longer
  // matters (i18n/product copy changes must not blind the scanners).
  const clarifyFingerprinted = {
    type: 'assistant',
    content: '【改过文案也能认】哪个城市？',
    metadata: { clarifyGateReply: true },
  };

  it('identifies the gate reply by metadata fingerprint, not wording', () => {
    const messages = [
      { type: 'user', content: '明天天气如何' },
      clarifyFingerprinted, // open
    ];
    expect(resolveOpenClarificationOriginalAsk(messages)).toBe('明天天气如何');
    expect(resolveCityFromHistory([
      { type: 'user', content: '今日啥天气' },
      clarifyFingerprinted,
      { type: 'user', content: '北京' },
    ])).toBe('北京');
  });

  it('still recognizes legacy pre-fingerprint transcripts by wording (fallback)', () => {
    const messages = [
      { type: 'user', content: '今日啥天气' },
      clarify,
      { type: 'user', content: '北京' },
      { type: 'assistant', content: '北京晴。' },
      { type: 'user', content: '明天天气如何' },
      clarify, // open — nothing after it
    ];
    expect(resolveOpenClarificationOriginalAsk(messages)).toBe('明天天气如何');
  });

  it('returns null when the newest clarify was already answered or talked past', () => {
    const messages = [
      { type: 'user', content: '今日啥天气' },
      clarify,
      { type: 'user', content: '我之前是不是查过了？天气？' }, // talked past
    ];
    expect(resolveOpenClarificationOriginalAsk(messages)).toBeNull();
    expect(resolveOpenClarificationOriginalAsk([{ type: 'user', content: '你好' }])).toBeNull();
    expect(resolveOpenClarificationOriginalAsk(null)).toBeNull();
  });
});

describe('cityTokenFromShortWeatherPrompt (memory feed for any stated city)', () => {
  it('extracts the city from a short weather prompt in any phrasing', () => {
    expect(cityTokenFromShortWeatherPrompt('上海天气')).toBe('上海');
    // Answering the clarify reply with a full weather ask also feeds memory —
    // the compose branch skips it (weather word), so without this the session
    // forgets the city the user just stated.
    expect(cityTokenFromShortWeatherPrompt('查北京天气怎么样')).toBe('北京');
  });

  it('ignores prompts without a weather word, without a city, or too long', () => {
    expect(cityTokenFromShortWeatherPrompt('北京')).toBeNull();
    expect(cityTokenFromShortWeatherPrompt('今日啥天气')).toBeNull();
    expect(cityTokenFromShortWeatherPrompt('天'.repeat(41))).toBeNull();
  });
});

describe('buildCityResolvedPrompt', () => {
  it('composes a remembered-city weather turn that skips re-asking', () => {
    const composed = buildCityResolvedPrompt('今日啥天气', '北京');
    expect(composed).toContain('今日啥天气');
    expect(composed).toContain('北京');
    // The engine must be told the city is already settled — otherwise the
    // skill discipline (ask when no city) fires and the user gets a
    // "which city?" loop inside one session (2026-09-14 night live case).
    expect(composed).toContain('无需再次询问城市');
  });
});
