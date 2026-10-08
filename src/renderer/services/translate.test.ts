/**
 * translateService 的双通道 / 缓存 / 并发闸门测试。
 *
 * 关键约束：translate.ts 导出的是模块级单例，构造函数立即读 localStorage，
 * 所以每个用例都要「先 stub 全局 → 再动态 import」拿到干净的单例。
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// 模块级可控桩：每个用例前重置，translate.ts 内部的 authService 桩读取它们。
let currentAccessToken: string | null = 'token-123';
let currentNewapiConfig: { apiKey: string; apiUrl: string } | null = null;
let serverFetchImpl: (input: unknown) => Promise<unknown>;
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
      getAccessToken: () => currentAccessToken,
      getNewapiConfig: async () => currentNewapiConfig,
    },
  }));
  vi.doMock('./modelCallCounter', () => ({
    modelCallCounter: { increment: () => undefined },
  }));
  const module = await import('./translate');
  return module.translateService;
};

const serverOk = (data: Record<string, string>) => async () => ({
  ok: true,
  status: 200,
  data: { code: 200, data },
});

const chatOk = (content: string) => async () => ({
  ok: true,
  status: 200,
  json: async () => ({ choices: [{ message: { content } }] }),
});

beforeEach(() => {
  currentAccessToken = 'token-123';
  currentNewapiConfig = { apiKey: 'test-key', apiUrl: 'https://newapi.example.com' };
  // 默认两条通道都失败，用例按需覆盖。
  serverFetchImpl = async () => ({ ok: false, status: 500, data: null });
  globalFetchImpl = async () => ({ ok: false, status: 503, json: async () => ({}) });
  vi.stubGlobal('localStorage', createMemoryStorage());
  vi.stubGlobal('window', {
    electron: { api: { fetch: (input: unknown) => serverFetchImpl(input) } },
  });
  vi.stubGlobal('fetch', (input: unknown, init?: unknown) => globalFetchImpl(input, init));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('translateService', () => {
  test('已是中文的文本原样返回，不发任何请求', async () => {
    const serverSpy = vi.fn(serverOk({}));
    const chatSpy = vi.fn(chatOk('x'));
    serverFetchImpl = serverSpy;
    globalFetchImpl = chatSpy;
    const service = await loadTranslateService();

    expect(await service.translate('这是一段中文内容，不需要翻译')).toBe('这是一段中文内容，不需要翻译');
    expect(serverSpy).not.toHaveBeenCalled();
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('品牌名不翻译', async () => {
    const serverSpy = vi.fn(serverOk({}));
    serverFetchImpl = serverSpy;
    const service = await loadTranslateService();

    expect(await service.translate('GitHub')).toBe('GitHub');
    expect(serverSpy).not.toHaveBeenCalled();
  });

  test('服务端翻译接口命中时直接采用结果，不落 chat 通道', async () => {
    serverFetchImpl = serverOk({ 'Hello world': '你好，世界' });
    const chatSpy = vi.fn(chatOk('不该出现'));
    globalFetchImpl = chatSpy;
    const service = await loadTranslateService();

    expect(await service.translate('Hello world')).toBe('你好，世界');
    expect(chatSpy).not.toHaveBeenCalled();
  });

  test('服务端接口明确失败（code!==200）时回退 chat 通道', async () => {
    serverFetchImpl = async () => ({ ok: true, status: 200, data: { code: 500, data: null } });
    globalFetchImpl = chatOk('回退译文');
    const service = await loadTranslateService();

    expect(await service.translate('Fallback text')).toBe('回退译文');
  });

  test('两条通道都失败时回落原文', async () => {
    const service = await loadTranslateService();

    expect(await service.translate('Nothing works here')).toBe('Nothing works here');
  });

  test('翻译结果写入缓存，第二次不再发请求', async () => {
    const serverSpy = vi.fn(serverOk({ 'Cache me': '缓存我' }));
    serverFetchImpl = serverSpy;
    const service = await loadTranslateService();

    expect(await service.translate('Cache me')).toBe('缓存我');
    expect(await service.translate('Cache me')).toBe('缓存我');
    expect(serverSpy).toHaveBeenCalledTimes(1);
  });

  test('并发闸门：同刻在途请求不超过上限', async () => {
    currentAccessToken = null; // 跳过服务端通道，把压力全压到 chat 兜底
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