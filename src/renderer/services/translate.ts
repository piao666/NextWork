/**
 * 翻译服务 - 使用大模型API自动翻译技能名称
 */

import { authService } from './auth';
import { modelCallCounter } from './modelCallCounter';

class TranslateService {
  private cache: Map<string, string> = new Map();
  private pendingRequests: Map<string, Promise<string>> = new Map();
  private readonly CACHE_KEY = 'SKILL_NAME_TRANSLATIONS';
  
  // 品牌名称白名单 - 这些名称不应该被翻译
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
        // console.log('[Translate] Loaded', this.cache.size, 'valid translations from cache');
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

  /**
   * 强制重新翻译文本（忽略缓存）
   * @param text 要翻译的英文文本
   * @returns 翻译后的中文文本
   */
  async forceTranslate(text: string): Promise<string> {
    if (!text || typeof text !== 'string') {
      return text;
    }

    // 如果是品牌名称，直接返回原文
    if (this.isBrandName(text)) {
      return text;
    }

    // 如果已经是中文，直接返回
    if (this.isChinese(text)) {
      return text;
    }

    // 如果是文件格式，直接返回，不翻译
    if (this.isFileFormat(text)) {
      return text;
    }

    // 删除旧缓存
    this.cache.delete(text);

    // 创建新的翻译请求
    const promise = this.fetchTranslation(text);
    this.pendingRequests.set(text, promise);

    try {
      const result = await promise;
      // 只缓存真正翻译成功的结果（翻译结果和原文不同且包含中文）
      if (result !== text && this.isChinese(result)) {
        this.cache.set(text, result);
        this.saveCache();
      }
      return result;
    } finally {
      this.pendingRequests.delete(text);
    }
  }

  /**
   * 批量强制重新翻译多个文本（忽略缓存）
   * @param texts 要翻译的英文文本数组
   * @returns 翻译后的中文文本数组
   */
  async forceTranslateBatch(texts: string[]): Promise<string[]> {
    // console.log('[Translate] forceTranslateBatch called with', texts.length, 'texts:', texts);
    
    // 删除所有旧缓存
    for (const text of texts) {
      this.cache.delete(text);
      // console.log('[Translate] Deleted cache for:', text);
    }

    // 使用正常的批量翻译逻辑
    const results = await this.translateBatch(texts);
    
    // console.log('[Translate] forceTranslateBatch results:', results);
    
    // 验证翻译结果
    // for (let i = 0; i < texts.length; i++) {
    //   const original = texts[i];
    //   const translated = results[i];
    //   const cached = this.cache.get(original);
    //   console.log('[Translate] Text:', original, '-> Translated:', translated, '-> Cached:', cached);
    // }
    
    return results;
  }

  /**
   * 检查文本是否为品牌名称（不应翻译）
   */
  private isBrandName(text: string): boolean {
    if (!text) return false;
    const trimmed = text.trim();
    // 检查是否在白名单中（不区分大小写）
    for (const brand of this.BRAND_NAMES) {
      if (trimmed.toLowerCase() === brand.toLowerCase()) {
        return true;
      }
    }
    return false;
  }

  /**
   * 翻译单个文本
   * @param text 要翻译的英文文本
   * @returns 翻译后的中文文本
   */
  async translate(text: string): Promise<string> {
    if (!text || typeof text !== 'string') {
      return text;
    }

    // 如果是品牌名称，直接返回原文
    if (this.isBrandName(text)) {
      return text;
    }

    // 如果已经是中文，直接返回
    if (this.isChinese(text)) {
      return text;
    }

    // 如果是文件格式，直接返回，不翻译
    if (this.isFileFormat(text)) {
      return text;
    }

    // 检查缓存
    const cached = this.cache.get(text);
    if (cached) {
      return cached;
    }

    // 检查是否有正在进行的请求
    const pending = this.pendingRequests.get(text);
    if (pending) {
      return pending;
    }

    // 创建新的翻译请求
    const promise = this.fetchTranslation(text);
    this.pendingRequests.set(text, promise);

    try {
      const result = await promise;
      // 只缓存真正翻译成功的结果（翻译结果和原文不同且包含中文）
      if (result !== text && this.isChinese(result)) {
        this.cache.set(text, result);
        this.saveCache();
      }
      return result;
    } finally {
      this.pendingRequests.delete(text);
    }
  }

  /**
   * 批量翻译多个文本
   * @param texts 要翻译的英文文本数组
   * @returns 翻译后的中文文本数组
   */
  async translateBatch(texts: string[]): Promise<string[]> {
    const results: string[] = [];
    const toTranslate: { index: number; text: string }[] = [];

    // 先从缓存中获取，或检查是否为品牌名称
    for (let i = 0; i < texts.length; i++) {
      const text = texts[i];
      if (!text || this.isChinese(text)) {
        results[i] = text;
      } else if (this.isBrandName(text)) {
        // 品牌名称不翻译
        results[i] = text;
      } else {
        const cached = this.cache.get(text);
        if (cached) {
          results[i] = cached;
        } else {
          toTranslate.push({ index: i, text });
        }
      }
    }

    // 如果没有需要翻译的，直接返回
    if (toTranslate.length === 0) {
      return results;
    }

    // 将文本分为短文本和长文本
    const shortTexts: { index: number; text: string }[] = [];
    const longTexts: { index: number; text: string }[] = [];
    
    for (const item of toTranslate) {
      // 超过 100 个字符的视为长文本，单独翻译
      if (item.text.length > 100) {
        longTexts.push(item);
      } else {
        shortTexts.push(item);
      }
    }

    // 批量翻译短文本
    if (shortTexts.length > 0) {
      try {
        const translations = await this.fetchBatchTranslation(shortTexts.map(t => t.text));
        for (let i = 0; i < shortTexts.length; i++) {
          const { index, text } = shortTexts[i];
          const translation = translations[i] || text;
          results[index] = translation;
          // 只缓存真正翻译成功的结果（翻译结果和原文不同且包含中文）
          if (translation !== text && this.isChinese(translation)) {
            this.cache.set(text, translation);
          }
        }
      } catch (error) {
        // console.error('[Translate] Batch translation failed:', error);
        // 失败时使用原文
        for (const { index, text } of shortTexts) {
          results[index] = text;
        }
      }
    }

    // 逐个翻译长文本
    if (longTexts.length > 0) {
      for (let i = 0; i < longTexts.length; i++) {
        const { index, text } = longTexts[i];
        try {
          const translation = await this.fetchTranslation(text);
          results[index] = translation;
          // 只缓存真正翻译成功的结果
          if (translation !== text && this.isChinese(translation)) {
            this.cache.set(text, translation);
          }
        } catch (error) {
          // console.error('[Translate] Long text translation error:', error);
          results[index] = text;
        }
      }
    }

    this.saveCache();
    return results;
  }

  /**
   * 调用大模型API进行翻译（带超时和重试）
   */
  private async fetchTranslation(text: string, retryCount = 0): Promise<string> {
    const timeoutMs = 60000; // 60秒超时（增加到60秒）
    const maxRetries = 2; // 最多重试2次
    
    try {
      // 使用 Promise.race 实现超时
      const result = await Promise.race([
        this.fetchTranslationInternal(text),
        new Promise<string>((_, reject) => 
          setTimeout(() => reject(new Error('Translation timeout')), timeoutMs)
        )
      ]);
      
      // 验证翻译结果：只要不是空字符串就接受
      if (!result || result.trim() === '') {
        throw new Error('Translation returned empty result');
      }
      
      return result;
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error';
      console.warn(`[Translate] Translation failed (attempt ${retryCount + 1}/${maxRetries + 1}): ${errorMsg}`);
      
      // 如果超时且还有重试次数，重试
      if (retryCount < maxRetries) {
        console.warn(`[Translate] Retrying translation...`);
        await new Promise(resolve => setTimeout(resolve, 1000)); // 等待1秒后重试
        return this.fetchTranslation(text, retryCount + 1);
      }
      
      console.error('[Translate] Translation failed after all retries, returning original text');
      return text; // 超时或失败时返回原文
    }
  }

  /**
   * 调用大模型API进行翻译（内部实现）
   */
  private async fetchTranslationInternal(text: string): Promise<string> {
    try {
      // 从 authService 获取 newapi 配置
      const config = await authService.getNewapiConfig();
      if (!config || !config.apiKey || !config.apiUrl || config.apiKey.trim() === '') {
        console.warn('[Translate] No valid API config, returning original text');
        return text;
      }

      // 尝试多个模型名称，按优先级排序（长文本优先速度）
      const modelNames = [
        'qwen-turbo',           // 千问 Turbo - 快速且便宜
        'qwen3.5-flash',        // 千问 3.5 Flash - 快速
        'qwen-plus',            // 千问 Plus
        'qwen3.5-plus',         // 千问 3.5 Plus - 高质量但慢
        'glm-4.7',              // 智谱 GLM-4.7 - 快速
        'deepseek-v3.2',        // DeepSeek V3.2
      ];

      let lastError: any = null;
      
      for (const modelName of modelNames) {
        try {
          console.log(`[Translate] Trying model: ${modelName}`);
          
          const response = await fetch(`${config.apiUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${config.apiKey}`,
            },
            body: JSON.stringify({
              model: modelName,
              messages: [
                {
                  role: 'system',
                  content: '你是一个专业的技术翻译助手。请将用户提供的英文文本完整翻译成简洁、易懂的中文。注意：1) 必须翻译完整，不要遗漏任何内容；2) 品牌名称（如NextPPT、GitHub、WeChat、12306、88char-search等）应保持原文不翻译；3) 连字符连接的普通词组（如time-management、wealth-management-master、web-search等）必须翻译成中文，不要当作技术标识符；4) 只返回翻译结果，不要有任何解释或额外内容。'
                },
                {
                  role: 'user',
                  content: `请将以下文本完整翻译成中文：${text}`
                }
              ],
              temperature: 0.3,
              max_tokens: 2000, // 增加到 2000，确保长文本能完整翻译
            }),
          });

          if (!response.ok) {
            const errorText = await response.text();
            console.warn(`[Translate] Model ${modelName} failed with status ${response.status}: ${errorText}`);
            lastError = new Error(`HTTP ${response.status}: ${errorText}`);
            continue; // 尝试下一个模型
          }

          const data = await response.json();
          const translation = data.choices?.[0]?.message?.content?.trim();
          
          if (translation && translation !== text) {
            console.log(`[Translate] Model ${modelName} succeeded`);
            // 只在成功时记录大模型调用
            modelCallCounter.increment('translate-single');
            return translation;
          } else {
            console.warn(`[Translate] Model ${modelName} returned empty or same text`);
            lastError = new Error('Empty or same translation');
          }
        } catch (error) {
          console.warn(`[Translate] Model ${modelName} threw error:`, error);
          lastError = error;
          continue; // 尝试下一个模型
        }
      }

      // 所有模型都失败了
      console.error('[Translate] All models failed, last error:', lastError);
      return text;
    } catch (error) {
      console.error('[Translate] Translation failed with exception:', error);
      return text;
    }
  }

  /**
   * 批量调用大模型API进行翻译
   */
  private async fetchBatchTranslation(texts: string[]): Promise<string[]> {
    // console.log('[Translate] fetchBatchTranslation called with texts:', texts);
    
    try {
      // 从 authService 获取 newapi 配置
      const config = await authService.getNewapiConfig();
      if (!config || !config.apiKey || !config.apiUrl || config.apiKey.trim() === '') {
        console.warn('[Translate] No valid API config for batch translation');
        return texts;
      }

      // 构建批量翻译的提示词
      const textList = texts.map((t, i) => `${i + 1}. ${t}`).join('\n');
      // console.log('[Translate] Batch translation input:\n', textList);

      // 尝试多个模型名称，按优先级排序（批量翻译优先速度和成本）
      const modelNames = [
        'qwen-turbo',           // 千问 Turbo - 快速且便宜
        'qwen3.5-flash',        // 千问 3.5 Flash - 快速
        'qwen-plus',            // 千问 Plus
        'glm-4.7',              // 智谱 GLM-4.7 - 快速
        'deepseek-v3.2',        // DeepSeek V3.2
        'qwen3.5-plus',         // 千问 3.5 Plus
      ];
      
      // 尝试每个模型，直到成功
      for (const modelName of modelNames) {
        try {
          // console.log('[Translate] Trying batch translation with model:', modelName);
          
          const response = await fetch(`${config.apiUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${config.apiKey}`,
            },
            body: JSON.stringify({
              model: modelName,
              messages: [
                {
                  role: 'system',
                  content: '你是一个专业的技术翻译助手。请将用户提供的英文文本列表翻译成简洁、易懂的中文。注意：1) 必须翻译完整，不要遗漏任何内容；2) 品牌名称（如NextPPT、GitHub、WeChat、12306、88char-search等）应保持原文不翻译；3) 连字符连接的普通词组（如time-management、wealth-management-master、web-search、work-learning-assistant等）必须翻译成中文，不要当作技术标识符；4) 保持相同的编号格式，每行一个翻译结果；5) 只返回翻译结果，不要有任何解释。'
                },
                {
                  role: 'user',
                  content: `请将以下文本完整翻译成中文，保持编号格式：\n${textList}`
                }
              ],
              temperature: 0.3,
              max_tokens: 500,
            }),
          });

          if (!response.ok) {
            const errorText = await response.text();
            console.warn(`[Translate] Batch model ${modelName} failed with status ${response.status}:`, errorText);
            continue; // 尝试下一个模型
          }

          const data = await response.json();
          const content = data.choices?.[0]?.message?.content?.trim();
          
          // console.log('[Translate] Batch translation response from', modelName, ':\n', content);
          
          if (content) {
            // 解析返回的翻译结果
            const lines = content.split('\n').filter((line: string) => line.trim());
            const translations: string[] = [];
            
            for (const line of lines) {
              // 匹配 "1. 翻译结果" 或 "1. 翻译结果" 或 "1、翻译结果" 格式
              const match = line.match(/^\d+[.、]\s*(.+)$/);
              if (match) {
                translations.push(match[1].trim());
              } else if (line.trim() && !line.match(/^\d+[.、]\s*$/)) {
                // 如果没有编号，但有内容，也添加进去
                translations.push(line.trim());
              }
            }


            // 如果解析的数量匹配，返回翻译结果
            if (translations.length === texts.length) {
              console.log('[Translate] Batch translation succeeded with model:', modelName);
              // 只在成功时记录大模型调用
              modelCallCounter.increment('translate-batch');
              return translations;
            } else {
              console.warn('[Translate] Translation count mismatch, trying next model');
            }
          } else {
            console.warn('[Translate] Empty content from model:', modelName);
          }
        } catch (error) {
          console.warn('[Translate] Batch model', modelName, 'threw error:', error);
          continue; // 尝试下一个模型
        }
      }
      
      // 所有模型都失败了，回退到逐个翻译
      console.warn('[Translate] All batch models failed, falling back to individual translation');
      const fallbackTranslations: string[] = [];
      for (const text of texts) {
        try {
          const translated = await this.fetchTranslation(text);
          fallbackTranslations.push(translated);
        } catch (error) {
          fallbackTranslations.push(text);
        }
      }
      console.log('[Translate] Fallback translations:', fallbackTranslations);
      return fallbackTranslations;
    } catch (error) {
      console.error('[Translate] Batch translation failed:', error);
      return texts;
    }
  }

  /**
   * 判断文本是否主要是中文（超过30%的字符是中文）
   */
  private isChinese(text: string): boolean {
    if (!text) return false;
    const chineseChars = text.match(/[\u4e00-\u9fa5]/g);
    if (!chineseChars) return false;
    // 如果中文字符占比超过30%，认为是中文文本
    return chineseChars.length / text.length > 0.3;
  }

  /**
   * 判断是否为常见的文件格式，不需要翻译
   */
  private isFileFormat(text: string): boolean {
    const trimmed = text.trim().toLowerCase();
    // 常见文件格式
    const fileFormats = ['docx', 'pdf', 'xlsx', 'pptx', 'csv', 'json', 'xml', 'html', 'css', 'js', 'ts', 'py', 'java', 'cpp', 'md', 'txt', 'zip', 'rar'];
    return fileFormats.includes(trimmed);
  }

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
