/**
 * translateService 的通道 / 缓存 / 并发闸门 / 模型选择测试。
 *
 * 关键约束：translate.ts 导出的是模块级单例，构造函数立即读 localStorage，
 * 所以每个用例都要「先 stub 全局 → 再动态 import」拿到干净的单例。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// 模块级可控桩：每个用例前重置，translate.ts 内部的 authService / store 桩读取它们。
let currentNewapiConfig: { apiKey: string; apiUrl: string } | null = null;
let currentModels: Array<{ id: string; isServerModel?: boolean; accessible?: boolean; modelType?: number }> = [];
let globalFetchImpl: (input: unknown, init?: unknown) => Promise<unknown>;

const createMemoryStorage = (): Storage => {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
};

/** 重置模块表 → 注册桩 → 动态 import，拿到一份崭新的单例。 */
const loadTranslateService = async () => {
  vi.resetModules();
  vi.doMock('./auth', () => ({
    authService: {
      getNewapiConfig: async () => currentNewapiConfig,
    },
  }));
  vi.doMock('../store', () => ({
    store: { getState: () => ({ model: { availableModels: currentModels } }) },
  }));
  vi.doMock('./modelCallCounter', () => ({
    modelCallCounter: { increment: () => undefined },
  }));
  const module = await import('./translate');
  return module.translateService;
};

const chatOk = (content: string) => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
});

/** 取某次 fetch 调用请求体里的 model。 */
const modelOfCall = (init: unknown): string | undefined => {
  try {
    return JSON.parse((init as { body?: string })?.body ?? '{}').model;
  } catch {
    return undefined;
  }
};

beforeEach(() => {
  currentNewapiConfig = { apiKey: 'test-key', apiUrl: 'https://newapi.example.com' };
  currentModels = [];
  // 默认大模型通道失败，用例按需覆盖。
  globalFetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  vi.stubGlobal('localStorage', createMemoryStorage());
  vi.stubGlobal('fetch', (input: unknown, init?: unknown) => globalFetchImpl(input, init));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('translateService', () => {
  test('已是中文的文本原样返回，不发任何请求', async () => {
    const chatSpy = vi.fn(chatOk('x'));
    globalFetchImpl = chatSpy;
    const service = await loadTranslateService();

    expect(await service.translate('这是一段中文内容，不需要翻译')).toBe('这是一段中文内容，不需要翻译');
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('品牌名不翻译', async () => {
    const chatSpy = vi.fn(chatOk('x'));
    globalFetchImpl = chatSpy;
    const service = await loadTranslateService();

    expect(await service.translate('GitHub')).toBe('GitHub');
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('直连大模型命中时采用译文', async () => {
    globalFetchImpl = chatOk('你好，世界');
    const service = await loadTranslateService();

    expect(await service.translate('Hello world')).toBe('你好，世界');
  });

  test('大模型返回与原文相同时回落原文', async () => {
    globalFetchImpl = chatOk('Echo me back');
    const service = await loadTranslateService();

    expect(await service.translate('Echo me back')).toBe('Echo me back');
  });

  test('大模型通道全失败时回落原文', async () => {
    const service = await loadTranslateService();

    expect(await service.translate('Nothing works here')).toBe('Nothing works here');
  });

  test('没有 newapi 配置时不发请求，直接回落原文', async () => {
    currentNewapiConfig = null;
    const chatSpy = vi.fn(chatOk('不该出现'));
    globalFetchImpl = chatSpy;
    const service = await loadTranslateService();

    expect(await service.translate('No config text')).toBe('No config text');
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('模型取自套餐清单，轻量模型排在最前', async () => {
    currentModels = [
      { id: 'glm-5.2', isServerModel: true },
      { id: 'qwen3.6-flash', isServerModel: true },
      { id: 'qwen3.7-max', isServerModel: true },
    ];
    const calls: unknown[] = [];
    globalFetchImpl = async (_input, init) => {
      calls.push(init);
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '清单译文' } }] }) };
    };
    const service = await loadTranslateService();

    expect(await service.translate('Pick from catalog')).toBe('清单译文');
    expect(modelOfCall(calls[0])).toBe('qwen3.6-flash');
  });

  test('清单里不可用（accessible:false）与图片模型不进候选', async () => {
    currentModels = [
      { id: 'qwen3.6-flash', isServerModel: true, accessible: false },
      { id: 'glm-5.2', isServerModel: true, modelType: 2 },
      { id: 'qwen3.5-plus', isServerModel: true },
    ];
    const calls: unknown[] = [];
    globalFetchImpl = async (_input, init) => {
      calls.push(init);
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '清单译文' } }] }) };
    };
    const service = await loadTranslateService();

    expect(await service.translate('Skip unusable')).toBe('清单译文');
    expect(modelOfCall(calls[0])).toBe('qwen3.5-plus');
  });

  test('清单为空时回落到硬编码候选', async () => {
    const calls: unknown[] = [];
    globalFetchImpl = async (_input, init) => {
      calls.push(init);
      return { ok: false, status: 404, json: async () => ({}) };
    };
    const service = await loadTranslateService();

    expect(await service.translate('No catalog')).toBe('No catalog');
    expect(modelOfCall(calls[0])).toBe('qwen-turbo');
  });

  test('翻译结果写入缓存，第二次不再发请求', async () => {
    const chatSpy = vi.fn(chatOk('缓存我'));
    globalFetchImpl = chatSpy;
    const service = await loadTranslateService();

    expect(await service.translate('Cache me')).toBe('缓存我');
    expect(await service.translate('Cache me')).toBe('缓存我');
    expect(chatSpy).toHaveBeenCalledTimes(1);
  });

  test('并发闸门：同刻在途请求不超过上限', async () => {
    let inFlight = 0;
    let peak = 0;
    globalFetchImpl = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '并发译文' } }] }) };
    };
    const service = await loadTranslateService();

    const texts = Array.from({ length: 10 }, (_, index) => `word ${index}`);
    const results = await service.translateBatch(texts);

    expect(results).toEqual(texts.map(() => '并发译文'));
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(3);
  });
});

describe('containsChinese', () => {
  test('含代码的长译文只要有中文就算翻出来了', async () => {
    const { containsChinese } = await import('./translate');
    const code = `Here is the project:\n\`\`\`python\nclass TenantScheduler:\n    pass\n\`\`\`\n下面是完整实现：`;
    expect(containsChinese(code)).toBe(true);
    expect(containsChinese('pure ascii code only')).toBe(false);
  });
});