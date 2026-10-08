/**
 * 翻译服务 —— 会话里那颗「译成中文 / 原文」开关的后端。
 *
 * 两条通道按优先级回退：
 *  1. **服务端通用翻译接口** `/api/translate`（endpoints.getGeneralTranslateUrl）：
 *     专为翻译设计、走服务端 LLM，不与 agent 抢用户套餐的 newapi chat 通道 ——
 *     复杂任务把 chat 通道占满时，这条照样能出结果。一次最多 20 条。
 *  2. **兜底：newapi chat completions**（用户套餐网关）。服务端通道拿不到结果
 *     （未登录 / 后端 code!==200 / 网络失败）时才落这条，按候选模型依次试。
 *
 * 两条通道的所有请求都过同一个并发闸门（MAX_CONCURRENT_REQUESTS）：翻译请求绝不
 * 无限铺开 —— 否则一轮里几十段正文/思考同时发出去，会和 agent 自己的请求互相
 * 挤压，就是「进程堆积、越翻越慢」的成因。
 *
 * 翻不出来时**返回原文**是刻意设计（正文/思考保持可读），但只发生在两条通道都
 * 明确拿不到译文时；后端 `code !== 200` 一律**不当成译文**（沿用 skill.ts 的判据，
 * 不拿原文冒充译文）。
 */

import { authService } from './auth';
import { getGeneralTranslateUrl } from './endpoints';
import { modelCallCounter } from './modelCallCounter';

/** 同刻在途的翻译请求上限；超出的排队，避免与 agent 请求互相挤压。 */
const MAX_CONCURRENT_REQUESTS = 3;
/** 服务端翻译接口单次最多 20 条（后端限制，见 skill.ts 的 runLlmFallbackTranslations）。 */
const SERVER_BATCH_SIZE = 20;
/** 兜底 chat 通道的候选模型：只在服务端通道整批失败后才落到这里，不必铺开太多。 */
const FALLBACK_CHAT_MODELS = ['qwen-turbo', 'qwen3.5-flash', 'qwen-plus'];
/** 单次请求超时。 */
const REQUEST_TIMEOUT_MS = 60_000;
/** 兜底 chat 通道的输出上限。 */
const CHAT_MAX_TOKENS = 4000;

const TRANSLATE_SYSTEM_PROMPT = '你是一个专业的技术翻译助手。请将用户提供的英文文本完整翻译成简洁、易懂的中文。注意：1) 必须翻译完整，不要遗漏任何内容；2) 品牌名称（如NextPPT、GitHub、WeChat、12306、88char-search等）应保持原文不翻译；3) 连字符连接的普通词组（如time-management、web-search等）必须翻译成中文，不要当作技术标识符；4) 只返回翻译结果，不要有任何解释或额外内容。';

/** 带超时且能清掉定时器的 Promise.race —— 裸 setTimeout 会让测试进程挂住。 */
async function withTimeout<T>(task: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class TranslateService {
  private cache: Map<string, string> = new Map();
  private pendingRequests: Map<string, Promise<string>> = new Map();
  private readonly CACHE_KEY = 'SKILL_NAME_TRANSLATIONS';

  // ── 并发闸门 ────────────────────────────────────────────────────────────────
  private inFlight = 0;
  private slotWaiters: Array<() => void> = [];

  /** 品牌名称白名单 - 这些名称不应该被翻译 */
  private readonly BRAND_NAMES = new Set([
    'nextppt',
    'NextPPT',
    'NEXTPPT',
    '88char-search',
    'GitHub',
    'WeChat',
    '12306',
  ]);

  constructor() {
    this.loadCache();
  }

  // ── 并发闸门实现 ────────────────────────────────────────────────────────────

  private async acquireSlot(): Promise<void> {
    if (this.inFlight < MAX_CONCURRENT_REQUESTS) {
      this.inFlight += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.slotWaiters.push(resolve);
    });
    // 被唤醒时名额已由 releaseSlot 直接转让，这里不再自增。
  }

  private releaseSlot(): void {
    const next = this.slotWaiters.shift();
    if (next) {
      next(); // 名额转让：inFlight 不变，等于这个 waiter 顶上。
      return;
    }
    this.inFlight -= 1;
  }

  private async withSlot<T>(task: () => Promise<T>): Promise<T> {
    await this.acquireSlot();
    try {
      return await task();
    } finally {
      this.releaseSlot();
    }
  }

  // ── 缓存 ────────────────────────────────────────────────────────────────────

  /**
   * 从 localStorage 加载缓存的翻译
   */
  private loadCache(): void {
    try {
      const cached = localStorage.getItem(this.CACHE_KEY);
      if (cached) {
        const data = JSON.parse(cached);
        // 只加载真正翻译成功的缓存（翻译结果包含中文且不等于原文）
        for (const [key, value] of Object.entries(data)) {
          if (typeof value === 'string' && value !== key && this.isChinese(value)) {
            this.cache.set(key, value);
          }
        }
      }
    } catch (error) {
      console.error('[Translate] Failed to load cache:', error);
    }
  }

  /**
   * 保存翻译缓存到 localStorage
   */
  private saveCache(): void {
    try {
      const data = Object.fromEntries(this.cache);
      localStorage.setItem(this.CACHE_KEY, JSON.stringify(data));
    } catch (error) {
      console.error('[Translate] Failed to save cache:', error);
    }
  }

  // ── 对外 API ────────────────────────────────────────────────────────────────

  /**
   * 翻译单个文本
   * @param text 要翻译的英文文本
   * @returns 翻译后的中文文本（翻不出来时回落原文）
   */
  async translate(text: string): Promise<string> {
    if (!text || typeof text !== 'string') {
      return text;
    }
    if (this.isBrandName(text) || this.isChinese(text) || this.isFileFormat(text)) {
      return text;
    }

    const cached = this.cache.get(text);
    if (cached) {
      return cached;
    }

    // 同一文本的并发请求合并成一次。
    const pending = this.pendingRequests.get(text);
    if (pending) {
      return pending;
    }

    const promise = this.translateSingle(text);
    this.pendingRequests.set(text, promise);
    try {
      return await promise;
    } finally {
      this.pendingRequests.delete(text);
    }
  }

  /**
   * 批量翻译多个文本
   * @param texts 要翻译的英文文本数组
   * @returns 翻译后的中文文本数组（逐项回落原文）
   */
  async translateBatch(texts: string[]): Promise<string[]> {
    const results: string[] = new Array(texts.length);
    const pending: { index: number; text: string }[] = [];

    for (let i = 0; i < texts.length; i += 1) {
      const text = texts[i];
      if (!text || this.isChinese(text) || this.isBrandName(text) || this.isFileFormat(text)) {
        results[i] = text;
        continue;
      }
      const cached = this.cache.get(text);
      if (cached) {
        results[i] = cached;
        continue;
      }
      pending.push({ index: i, text });
    }

    if (pending.length > 0) {
      const translated = await this.translatePendingTexts(pending.map((item) => item.text));
      for (let i = 0; i < pending.length; i += 1) {
        const { index, text } = pending[i];
        const value = translated[i] ?? text;
        results[index] = value;
        // 只缓存真正翻译成功的结果（不等于原文且含中文）。
        if (value !== text && this.isChinese(value)) {
          this.cache.set(text, value);
        }
      }
      this.saveCache();
    }

    return results;
  }

  /**
   * 强制重新翻译文本（忽略缓存）
   */
  async forceTranslate(text: string): Promise<string> {
    if (!text || typeof text !== 'string') {
      return text;
    }
    if (this.isBrandName(text) || this.isChinese(text) || this.isFileFormat(text)) {
      return text;
    }
    this.cache.delete(text);
    return this.translate(text);
  }

  /**
   * 批量强制重新翻译多个文本（忽略缓存）
   */
  async forceTranslateBatch(texts: string[]): Promise<string[]> {
    for (const text of texts) {
      this.cache.delete(text);
    }
    return this.translateBatch(texts);
  }

  private async translateSingle(text: string): Promise<string> {
    const [value] = await this.translateBatch([text]);
    return value ?? text;
  }

  // ── 双通道翻译 ──────────────────────────────────────────────────────────────

  /**
   * 把一批待翻文本依次送两条通道，返回与输入等长的数组（翻不出来的回落原文）。
   * 先整批走服务端接口（20 条一批、批间受并发闸门约束），没拿到的再走 chat 兜底。
   */
  private async translatePendingTexts(texts: string[]): Promise<string[]> {
    const output: string[] = [...texts];
    const missing = new Set<number>(texts.map((_, index) => index));

    // 通道 1：服务端通用翻译接口
    const batches: { indexes: number[]; texts: string[] }[] = [];
    for (let start = 0; start < texts.length; start += SERVER_BATCH_SIZE) {
      const indexes: number[] = [];
      const batchTexts: string[] = [];
      for (let i = start; i < Math.min(start + SERVER_BATCH_SIZE, texts.length); i += 1) {
        indexes.push(i);
        batchTexts.push(texts[i]);
      }
      batches.push({ indexes, texts: batchTexts });
    }

    const serverResults = await Promise.all(
      batches.map((batch) => this.requestServerBatch(batch.texts)),
    );
    for (let b = 0; b < batches.length; b += 1) {
      const mapping = serverResults[b];
      if (!mapping) continue;
      const { indexes, texts: batchTexts } = batches[b];
      for (let i = 0; i < indexes.length; i += 1) {
        const source = batchTexts[i];
        const translation = mapping[source];
        if (typeof translation === 'string' && translation.trim() && translation !== source) {
          output[indexes[i]] = translation.trim();
          missing.delete(indexes[i]);
        }
      }
    }

    // 通道 2：chat completions 兜底 —— 只处理上面没拿到的，且并发受同一闸门约束。
    const fallbackIndexes = [...missing];
    if (fallbackIndexes.length > 0) {
      const fallbackResults = await Promise.all(
        fallbackIndexes.map((index) => this.requestChatTranslation(texts[index])),
      );
      for (let i = 0; i < fallbackIndexes.length; i += 1) {
        const value = fallbackResults[i];
        if (value) {
          output[fallbackIndexes[i]] = value;
        }
      }
    }

    return output;
  }

  /**
   * 走服务端通用翻译接口。返回「原文 → 译文」映射；任一环节不成立都返回 null，
   * 让调用方回退到 chat 通道 —— **绝不返回原文冒充译文**。
   */
  private async requestServerBatch(texts: string[]): Promise<Record<string, string> | null> {
    const accessToken = authService.getAccessToken();
    if (!accessToken) {
      return null;
    }
    try {
      const response = await this.withSlot(() => withTimeout(
        window.electron.api.fetch({
          url: getGeneralTranslateUrl(),
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ texts, targetLang: 'zh' }),
        }),
        REQUEST_TIMEOUT_MS,
        'server translate',
      ));
      if (!response.ok) {
        console.warn('[Translate] server batch failed with status', response.status);
        return null;
      }
      const data = response.data as { code?: number; data?: Record<string, string> } | undefined;
      // 后端明确失败（code !== 200，如 LLM 全挂）→ 不静默回原文冒充译文。
      if (data?.code !== 200 || !data.data) {
        return null;
      }
      modelCallCounter.increment('translate-server');
      return data.data;
    } catch (error) {
      console.warn('[Translate] server batch threw:', error);
      return null;
    }
  }

  /**
   * 兜底：直连 newapi chat completions，按候选模型依次试一个。
   * 只在服务端通道拿不到结果时才会被调用。
   */
  private async requestChatTranslation(text: string): Promise<string | null> {
    let config: Awaited<ReturnType<typeof authService.getNewapiConfig>> = null;
    try {
      config = await authService.getNewapiConfig();
    } catch {
      return null;
    }
    if (!config || !config.apiKey?.trim() || !config.apiUrl) {
      return null;
    }

    for (const modelName of FALLBACK_CHAT_MODELS) {
      try {
        const response = await this.withSlot(() => withTimeout(
          fetch(`${config!.apiUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${config!.apiKey}`,
            },
            body: JSON.stringify({
              model: modelName,
              messages: [
                { role: 'system', content: TRANSLATE_SYSTEM_PROMPT },
                { role: 'user', content: `请将以下文本完整翻译成中文：${text}` },
              ],
              temperature: 0.3,
              max_tokens: CHAT_MAX_TOKENS,
            }),
          }),
          REQUEST_TIMEOUT_MS,
          `chat translate (${modelName})`,
        ));

        if (!response.ok) {
          console.warn(`[Translate] chat model ${modelName} failed with status ${response.status}`);
          continue;
        }

        const data = await response.json();
        const translation = data.choices?.[0]?.message?.content?.trim();
        if (translation && translation !== text) {
          modelCallCounter.increment('translate-chat');
          return translation;
        }
        console.warn(`[Translate] chat model ${modelName} returned empty or same text`);
      } catch (error) {
        console.warn(`[Translate] chat model ${modelName} threw:`, error);
      }
    }
    return null;
  }

  // ── 判据 ────────────────────────────────────────────────────────────────────

  /**
   * 检查文本是否为品牌名称（不应翻译）
   */
  private isBrandName(text: string): boolean {
    if (!text) return false;
    const trimmed = text.trim();
    for (const brand of this.BRAND_NAMES) {
      if (trimmed.toLowerCase() === brand.toLowerCase()) {
        return true;
      }
    }
    return false;
  }

  /**
   * 判断文本是否主要是中文（超过30%的字符是中文）
   */
  private isChinese(text: string): boolean {
    if (!text) return false;
    const chineseChars = text.match(/[一-龥]/g);
    if (!chineseChars) return false;
    return chineseChars.length / text.length > 0.3;
  }

  /**
   * 判断是否为常见的文件格式，不需要翻译
   */
  private isFileFormat(text: string): boolean {
    const trimmed = text.trim().toLowerCase();
    const fileFormats = ['docx', 'pdf', 'xlsx', 'pptx', 'csv', 'json', 'xml', 'html', 'css', 'js', 'ts', 'py', 'java', 'cpp', 'md', 'txt', 'zip', 'rar'];
    return fileFormats.includes(trimmed);
  }

  // ── 缓存维护 ────────────────────────────────────────────────────────────────

  /**
   * 清除翻译缓存
   */
  clearCache(): void {
    this.cache.clear();
    localStorage.removeItem(this.CACHE_KEY);
  }

  /**
   * 删除特定文本的缓存
   * @param text 要删除缓存的文本
   */
  removeCached(text: string): void {
    this.cache.delete(text);
    this.saveCache();
  }

  /**
   * 从缓存中获取翻译（同步方法）
   * @param text 原文
   * @returns 翻译结果，如果未缓存则返回 undefined
   */
  getCached(text: string): string | undefined {
    return this.cache.get(text);
  }
}

export const translateService = new TranslateService();