/**
 * 翻译服务 —— 会话里那颗「译成中文 / 原文」开关的后端。
 *
 * 只有一条通道：**直连用户套餐的 newapi chat completions**，按候选模型依次试。
 *
 * 不再走服务端 `/api/translate`（2026-10-10 删除）：那个接口单条文本硬限 200 字符，
 * 思考过程和正文动辄几千到几万字符，整批必被 `code:400 单条文本过长` 拒绝 ——
 * 挂在那条链上等于每次点击都先白跑一趟必败的请求，真正出结果的全是这条 chat 通道。
 *
 * 所有请求都过同一个并发闸门（MAX_CONCURRENT_REQUESTS）：翻译请求绝不无限铺开 ——
 * 否则一轮里几十段正文/思考同时发出去，会和 agent 自己的请求互相挤压，就是
 * 「进程堆积、越翻越慢」的成因。
 *
 * 翻不出来时**返回原文**是刻意设计（正文/思考保持可读）；拿不到译文一律不冒充，
 * 由调用方（AssistantTurnBlock）判定「整轮没翻出来」并提示用户。
 *
 * 译文判据：**含中文即可**（`containsChinese`），不要求中文占比过半。
 * 早先用的是「中文占比 > 30%」，对含大量代码/英文标识符的译文必然误判 ——
 * 一段 300 行 Python 正文的译文里中文只有个位数，占比 0.002，就被判成「没翻成功」，
 * 于是思考能切中文、正文纹丝不动（2026-10-10 实证）。原文侧仍用「是否以中文为主」
 * 判断要不要翻，两者判据不同、用途也不同，别合并。
 *
 * 原文侧那个「要不要翻」的判据（`needsChineseTranslation`，住在 utils/textLanguage：
 * 整段英文为主，或整段以中文为主但**某行**英文为主——后者即中英混排的消息，
 * 2026-11-05 前用整段口径 `isMostlyChinese` 会整条跳过，混排 thinking 里的英文
 * 句子点「译成中文」后纹丝不动）同时被 UI 侧那颗「译成中文」按钮的显隐使用，
 * 两边必须同一份口径 —— 各写一份一旦分叉，就会出现「按钮出现、服务层却直接
 * 跳过」的必败组合。
 */

import { store } from '../store';
import {
  findTranslatableEnglishPhrases,
  isMostlyChinese,
  needsChineseTranslation,
} from '../utils/textLanguage';
import { lookupFixedTranslation } from './translateDictionary';
import { authService } from './auth';
import { modelCallCounter } from './modelCallCounter';

/** 同刻在途的翻译请求上限；超出的排队，避免与 agent 请求互相挤压。 */
const MAX_CONCURRENT_REQUESTS = 3;
/**
 * 翻译用模型名里的「轻量」特征：翻译量大、便宜快是首要，能力够用即可。
 * 命中的排在候选队首，没命中的按清单原有顺序跟在后面兜底。
 */
const LIGHTWEIGHT_MODEL_HINTS = ['turbo', 'flash', 'mini', 'lite', 'nano'];
/**
 * 套餐清单拿不到（未登录 / 还没拉到）时的最后回落。
 * ⚠️ 这只是保底：生产网关未必注册这几个名字，正常情况下候选来自清单。
 */
const FALLBACK_TRANSLATE_MODELS = ['qwen-turbo', 'qwen3.5-flash', 'qwen-plus'];
/** 单次请求超时。 */
const REQUEST_TIMEOUT_MS = 60_000;
/** 翻译请求的输出上限。 */
const CHAT_MAX_TOKENS = 4000;
/**
 * 单个文本最多试几个候选模型。
 *
 * 候选清单是账号全部可用模型（几十个），而这段循环原本会**挨个试遍**：一次点击
 * 就要等几十个往返，是「点一下翻译巨慢」的另一半成因（2026-10-19）。
 * 翻译是通用任务、候选又按轻量优先排序，试满这几个都没戏通常意味着通道整体不可用，
 * 再往下试多半是同样的 key、同样的网关，只是把等待拉长。
 */
const MAX_MODEL_ATTEMPTS = 3;

const TRANSLATE_SYSTEM_PROMPT = '你是一个专业的技术翻译助手。请将用户提供的英文文本完整翻译成简洁、易懂的中文。注意：1) 必须翻译完整，不要遗漏任何内容；2) 品牌名称（如NextPPT、GitHub、WeChat、12306、88char-search等）应保持原文不翻译；3) 连字符连接的普通词组（如time-management、web-search等）必须翻译成中文，不要当作技术标识符；4) 代码块、命令行、变量名/函数名等代码内容原样保留，只翻译其中的自然语言（注释、说明文字），不要改写代码；5) 只返回翻译结果，不要有任何解释或额外内容。';

/** 文本里是否含中文字符 —— 译文侧判据的底线（见文件头「译文判据」）。 */
export function containsChinese(text: string): boolean {
  return /[一-龥]/.test(text);
}

/**
 * 翻译候选模型：从当前账号的平台模型清单里取，轻量模型优先。
 *
 * 为什么不再写死名字：清单是服务端下发的、与账号实际可用模型同一份数据
 * （`auth:getModels` → `modelSlice.availableModels`，`Model.id` 就是网关的 modelId）。
 * 写死三个 qwen 名时，生产网关只要没注册其中一个名字，整条翻译就会「翻译失败」——
 * 而清单里本来就有当下真实可用的模型。
 *
 * 只读 Redux 快照，**绝不 force 刷新**：force 会触发引擎 reload、作废正在跑的那一轮
 * （见 auth.ts 里 `refreshServerModels` 的告警段）。
 */
function resolveTranslateModels(): string[] {
  const models = store.getState().model.availableModels ?? [];
  const ids = models
    .filter((model) => (
      model.isServerModel === true
      && model.accessible !== false
      && model.modelType !== 2 // 2 = 图片模型，翻译用不上
      && typeof model.id === 'string'
      && model.id.length > 0
    ))
    .map((model) => model.id);
  if (ids.length === 0) return FALLBACK_TRANSLATE_MODELS;
  const preferred = ids.filter((id) => LIGHTWEIGHT_MODEL_HINTS.some(
    (hint) => id.toLowerCase().includes(hint),
  ));
  return [...preferred, ...ids.filter((id) => !preferred.includes(id))];
}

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
        // 只加载真正翻译成功的缓存（译文含中文且不等于原文）
        for (const [key, value] of Object.entries(data)) {
          if (typeof value === 'string' && value !== key && containsChinese(value)) {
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
    if (this.isBrandName(text) || !needsChineseTranslation(text) || this.isFileFormat(text)) {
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
      // 混合消息（整段以中文为主、但含英文为主的行）也翻：按行拆开只送英文行。
      if (!text || !needsChineseTranslation(text) || this.isBrandName(text) || this.isFileFormat(text)) {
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
        if (value !== text && containsChinese(value)) {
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
    if (this.isBrandName(text) || !needsChineseTranslation(text) || this.isFileFormat(text)) {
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

  // ── 翻译通道 ────────────────────────────────────────────────────────────────

  /**
   * 把一批待翻文本交给大模型，返回与输入等长的数组（翻不出来的回落原文）。
   * 段与段之间并发发出，但同刻在途受并发闸门约束。
   */
  private async translatePendingTexts(texts: string[]): Promise<string[]> {
    const results = await Promise.all(
      texts.map((text) => (
        // 整段以中文为主的必然是混合消息（needsChineseTranslation 已放行）：
        // 按行拆开只送英文行，中文行不经模型、原样保留 —— 整段送过去会让模型
        // 重排/复述中文清单，行级拆分对中文部分是零风险。
        isMostlyChinese(text)
          ? this.translateMixedByLine(text)
          : this.requestChatTranslation(text)
      )),
    );
    return texts.map((text, index) => results[index] ?? text);
  }

  /**
   * 中英混排文本按行翻：英文为主的行送模型，其余行原样回。
   *
   * 到这里的文本都是「整段以中文为主、但至少一行有可翻英文」（2026-11-05 实证：
   * 娱乐新闻推荐轮的 thinking，英文思考句 + 中文已发清单混排，旧口径整条跳过，
   * 点「译成中文」后英文句子纹丝不动）。空行/纯数字行 isMostlyChinese 判 true，
   * 自然留在「其余行」里不动。所有英文行都翻失败时重组结果等于原文，调用方
   * （AssistantTurnBlock）按「译文 === 原文」判成没翻出来，不会拿半截当成功。
   *
   * 中文为主但行内含英文短语的行（2026-11-09 报障「部分翻译不彻底」：
   * `3.于适方发布新增维权说明-This seems fresh`，汉字占比 0.44，旧按行闸整行
   * 跳过、行尾从句原样漏出）下沉到片段级翻译 translateEnglishPhrasesInLine。
   */
  private async translateMixedByLine(text: string): Promise<string> {
    const lines = text.split('\n');
    const lineResults = await Promise.all(
      lines.map((line) => (
        line.trim() === ''
          ? line
          : isMostlyChinese(line)
            ? (findTranslatableEnglishPhrases(line).length > 0
              ? this.translateEnglishPhrasesInLine(line)
              : line)
            : this.requestChatTranslation(line)
      )),
    );
    return lines.map((line, index) => lineResults[index] ?? line).join('\n');
  }

  /**
   * 中文为主的行只翻行内英文短语：短语逐个送模型、译文拼回原行。
   *
   * 粒度哲学与 translateMixedByLine 一致、再下探一层 —— 中文部分不经模型、
   * 零改动：整行送模型会让模型重排/复述中文清单；整行不送则 "This seems
   * fresh" 一类从句漏翻。短语判据见 textLanguage 的 ENGLISH_PHRASE_PATTERN
   * （≥2 个空格相连的拉丁词；人名/品牌单词不匹配）。同一短语多处出现一次
   * 翻译全部替换；单条翻失败只留该短语原文，不拖垮整行。
   */
  private async translateEnglishPhrasesInLine(line: string): Promise<string> {
    const uniquePhrases = [...new Set(findTranslatableEnglishPhrases(line))];
    const translations = await Promise.all(
      uniquePhrases.map((phrase) => this.requestChatTranslation(phrase)),
    );
    let result = line;
    for (let i = 0; i < uniquePhrases.length; i += 1) {
      const phrase = uniquePhrases[i];
      const translated = translations[i];
      if (translated && translated !== phrase && containsChinese(translated)) {
        result = result.split(phrase).join(translated);
      }
    }
    return result;
  }

  /**
   * 直连 newapi chat completions，按候选模型依次试一个。
   *
   * 入口先查本地固定短语词典（translateDictionary，2026-11-09 兜底）：思维链
   * 固定套话（"This seems fresh" 类，cron 轮高频复用）命中即返回、不发网络——
   * 常态省一次模型调用，模型失效/未登录时这类句子也稳翻不漏。词典未命中的
   * 自由文本才走在线模型。
   */
  private async requestChatTranslation(text: string): Promise<string | null> {
    // 词典条目是我们自己维护的固定译文，不需要过 containsChinese 校验。
    const fixed = lookupFixedTranslation(text);
    if (fixed) {
      return fixed;
    }
    let config: Awaited<ReturnType<typeof authService.getNewapiConfig>> = null;
    try {
      config = await authService.getNewapiConfig();
    } catch {
      return null;
    }
    if (!config || !config.apiKey?.trim() || !config.apiUrl) {
      return null;
    }

    for (const modelName of resolveTranslateModels().slice(0, MAX_MODEL_ATTEMPTS)) {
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