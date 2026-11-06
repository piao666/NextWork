/**
 * 模型接口：对话、向量。
 * - ChatClient、EmbedClient：流程只依赖这两个接口。
 * - OpenAICompatChatClient、OpenAICompatEmbedClient：OpenAI 兼容接口（/chat/completions、/embeddings）的实现，
 *   baseUrl、apiKey、模型名都由调用方传入，这里不写任何地址和密钥。重试规则照原型 common._post（347–367 行）。
 * - ReplayChatClient、ReplayEmbedClient：按原型的缓存键读 原型/cache 里的回复，不联网；没命中就记下来并抛 CacheMissError。
 * - parseJson、chatJson：照原型 common.parse_json（425–440 行）、common.chat_json（443–457 行）。
 * - mapLimit：互不依赖的调用有上限地并发跑，结果按下标放回，和顺序跑的输出一样（原型是顺序跑的）。
 * - 取消：请求和各步骤都可以传 AbortSignal；取消后不再发新请求，正在等的请求和重试等待立刻停，抛 signal.reason。
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { NO_JSON_PREFIX, retrySuffix } from "./prompts";
import { cpSlice, PY_WS, PyError, pyErrStr, pyJsonDumps, pyJsonLoads, pyStrip } from "./pyCompat";

// ---------------------------------------------------------------- 接口
export interface ChatRequest {
  prompt: string;
  system?: string;
  /** 输出上限（含思考）。原型默认 16000；它进了缓存键，回放时要和原型当时用的一致。 */
  maxTokens: number;
  /** 步骤名（m1_refine、m1_sub、m1_top、types、place_b），只用于记录，不进请求。 */
  tag: string;
  /** 取消用，不进请求体，也不进缓存键。 */
  signal?: AbortSignal;
}

export interface ChatClient {
  /** 返回模型回复正文（已去掉 <think>…</think> 并去首尾空白）。 */
  chat(req: ChatRequest): Promise<string>;
}

export interface EmbedOptions {
  signal?: AbortSignal;
  /** 每算完一批回调一次：已算完几条、一共几条。 */
  onProgress?: (done: number, total: number) => void;
}

export interface EmbedClient {
  /** 返回每条文本的原始向量（未归一化），顺序同输入。 */
  embed(texts: string[], opts?: EmbedOptions): Promise<number[][]>;
}

// ---------------------------------------------------------------- 并发
/** 互不依赖的模型调用默认最多同时几个。 */
export const DEFAULT_CONCURRENCY = 4;

/**
 * 有上限地并发跑 fn(items[i], i)，结果按下标放回，所以输出和顺序跑一样。
 * 一个出错后不再启动新的，等已经启动的都结束，再抛下标最小的那个错误（和顺序跑时先碰到的是同一个）；
 * 取消时同样不再启动新的，等已经启动的结束后抛 signal.reason。
 */
export async function mapLimit<T, R>(
  items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>, signal?: AbortSignal,
): Promise<R[]> {
  signal?.throwIfAborted();
  const results = new Array<R>(items.length);
  const errors = new Map<number, unknown>();
  let next = 0;
  const worker = async () => {
    while (errors.size === 0 && !signal?.aborted && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i], i);
      } catch (e) {
        errors.set(i, e);
      }
    }
  };
  const n = Math.max(1, Math.min(Math.floor(limit) || 1, items.length));
  await Promise.all(Array.from({ length: n }, worker));
  signal?.throwIfAborted();
  if (errors.size) throw errors.get(Math.min(...errors.keys()));
  return results;
}

/** 等 ms 毫秒；取消时立刻抛 signal.reason。 */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 回放没命中缓存。 */
export class CacheMissError extends Error {
  readonly kind: "chat" | "embed";
  readonly tag: string;
  readonly key: string;
  constructor(kind: "chat" | "embed", tag: string, key: string) {
    super(`缓存没命中：${kind === "chat" ? "对话" : "向量"} ${tag} ${key}`);
    this.kind = kind;
    this.tag = tag;
    this.key = key;
    this.name = "CacheMissError";
  }
}

// ---------------------------------------------------------------- 请求体和缓存键（common._h、embed、chat）
/** common.chat（403–404 行）的请求体。 */
export function chatPayload(model: string, req: ChatRequest): Record<string, unknown> {
  const messages = (req.system ? [{ role: "system", content: req.system }] : []).concat([{ role: "user", content: req.prompt }]);
  return { model, messages, max_tokens: req.maxTokens, temperature: 0 };
}

/** common._h（370–371 行）：sha256 十六进制前 24 位。 */
export function shortHash(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex").slice(0, 24);
}

/** 对话缓存键：json.dumps(payload, ensure_ascii=False, sort_keys=True) 的哈希（common.chat，407 行）。 */
export function chatCacheKey(payload: Record<string, unknown>): string {
  return shortHash(pyJsonDumps(payload, true));
}

/** 向量缓存键：模型名 + 换行 + 文本（common.embed，380 行）。 */
export function embedCacheKey(model: string, text: string): string {
  return shortHash(model + "\n" + text);
}

// ---------------------------------------------------------------- OpenAI 兼容实现
export interface OpenAICompatConfig {
  /** 例如 https://xxx/v1，不带结尾斜杠也行。 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 单次请求超时，默认 600 秒（原型 _post timeout=600）。 */
  timeoutMs?: number;
  /** 最多试几次，默认 5。 */
  maxAttempts?: number;
  /** 测试用：替换 fetch、sleep。 */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);

async function postJson(cfg: OpenAICompatConfig, urlPath: string, payload: unknown, signal?: AbortSignal): Promise<any> {
  const f = cfg.fetchImpl ?? fetch;
  const sleep = async (ms: number) => {
    if (cfg.sleep) await cfg.sleep(ms);
    else await abortableSleep(ms, signal);
    signal?.throwIfAborted();
  };
  const attempts = cfg.maxAttempts ?? 5;
  const url = cfg.baseUrl.replace(/\/+$/, "") + urlPath;
  const body = JSON.stringify(payload);
  let last = "";
  for (let attempt = 0; attempt < attempts; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(cfg.timeoutMs ?? 600_000);
    let res: Response;
    try {
      res = await f(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.apiKey },
        body,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (e) {
      // 取消了就不再重试
      signal?.throwIfAborted();
      // 网络错误、超时：原型 except (URLError, TimeoutError, ConnectionError) 也是等一会儿重试
      last = `${(e as Error).name}: ${(e as Error).message}`;
      await sleep(8000 * (attempt + 1));
      continue;
    }
    if (res.ok) return await res.json();
    const text = (await res.text()).slice(0, 300);
    last = `HTTP ${res.status}: ${text}`;
    // 网关转发上游失败时会回 400 bad_response_status_code，属于临时错误，也重试（原型 359–362 行）
    if (RETRY_STATUS.has(res.status) || text.includes("bad_response_status_code")) {
      await sleep(8000 * (attempt + 1));
      continue;
    }
    throw new Error(last);
  }
  throw new Error(last);
}

/** common.chat（413–415 行）：去掉 <think>…</think>，去首尾空白。 */
export function cleanChatContent(content: string | null | undefined): string {
  return pyStrip((content || "").replace(/<think>[\s\S]*?<\/think>/g, ""));
}

export class OpenAICompatChatClient implements ChatClient {
  readonly cfg: OpenAICompatConfig;
  constructor(cfg: OpenAICompatConfig) {
    this.cfg = cfg;
  }
  async chat(req: ChatRequest): Promise<string> {
    const r = await postJson(this.cfg, "/chat/completions", chatPayload(this.cfg.model, req), req.signal);
    return cleanChatContent(r?.choices?.[0]?.message?.content);
  }
}

export class OpenAICompatEmbedClient implements EmbedClient {
  readonly cfg: OpenAICompatConfig;
  /** 每次请求最多几条，原型是 10（embed，386 行）。 */
  readonly batchSize: number;
  /** 最多同时发几批（原型顺序发；各批互不依赖，结果按下标放回）。 */
  readonly concurrency: number;
  constructor(cfg: OpenAICompatConfig, batchSize = 10, concurrency = DEFAULT_CONCURRENCY) {
    this.cfg = cfg;
    this.batchSize = batchSize;
    this.concurrency = concurrency;
  }
  async embed(texts: string[], opts: EmbedOptions = {}): Promise<number[][]> {
    const out: number[][] = new Array(texts.length);
    const starts: number[] = [];
    for (let s = 0; s < texts.length; s += this.batchSize) starts.push(s);
    let done = 0;
    await mapLimit(starts, this.concurrency, async (s) => {
      const part = texts.slice(s, s + this.batchSize);
      const r = await postJson(this.cfg, "/embeddings", { model: this.cfg.model, input: part }, opts.signal);
      for (const item of r.data) out[s + item.index] = item.embedding;
      done += part.length;
      opts.onProgress?.(done, texts.length);
    }, opts.signal);
    return out;
  }
}

// ---------------------------------------------------------------- 回放实现
export interface CacheMiss {
  kind: "chat" | "embed";
  tag: string;
  key: string;
  /** 提示词或文本的开头，方便定位是哪一步、哪篇。 */
  head: string;
}

export interface ReplayConfig {
  /** 原型的 cache 目录（里面有 emb/、llm/）。 */
  cacheDir: string;
  model: string;
}

/** 按原型的缓存键读 cache/llm/<键>.json 的 content。没命中记进 misses 并抛 CacheMissError，不联网。 */
export class ReplayChatClient implements ChatClient {
  readonly cfg: ReplayConfig;
  readonly misses: CacheMiss[] = [];
  hits = 0;
  /** 每次命中的（tag, 键），按调用顺序。 */
  readonly log: Array<{ tag: string; key: string; hit: boolean }> = [];
  constructor(cfg: ReplayConfig) {
    this.cfg = cfg;
  }
  async chat(req: ChatRequest): Promise<string> {
    req.signal?.throwIfAborted();
    const key = chatCacheKey(chatPayload(this.cfg.model, req));
    const p = path.join(this.cfg.cacheDir, "llm", key + ".json");
    if (!existsSync(p)) {
      this.misses.push({ kind: "chat", tag: req.tag, key, head: cpSlice(req.prompt, 120) });
      this.log.push({ tag: req.tag, key, hit: false });
      throw new CacheMissError("chat", req.tag, key);
    }
    this.hits++;
    this.log.push({ tag: req.tag, key, hit: true });
    return JSON.parse(readFileSync(p, "utf8")).content as string;
  }
}

/** 按原型的缓存键读 cache/emb/<键>.json。 */
export class ReplayEmbedClient implements EmbedClient {
  readonly cfg: ReplayConfig;
  readonly misses: CacheMiss[] = [];
  hits = 0;
  constructor(cfg: ReplayConfig) {
    this.cfg = cfg;
  }
  async embed(texts: string[], opts: EmbedOptions = {}): Promise<number[][]> {
    opts.signal?.throwIfAborted();
    const out: number[][] = [];
    let firstMiss: CacheMissError | null = null;
    for (const t of texts) {
      const key = embedCacheKey(this.cfg.model, t);
      const p = path.join(this.cfg.cacheDir, "emb", key + ".json");
      if (!existsSync(p)) {
        this.misses.push({ kind: "embed", tag: "embed", key, head: cpSlice(t, 80) });
        firstMiss ??= new CacheMissError("embed", "embed", key);
        out.push([]);
        continue;
      }
      this.hits++;
      out.push(JSON.parse(readFileSync(p, "utf8")));
    }
    if (firstMiss) throw firstMiss;
    opts.onProgress?.(texts.length, texts.length);
    return out;
  }
}

// ---------------------------------------------------------------- 解析和重试
const FENCE_RE = new RegExp("```(?:json)?[" + PY_WS + "]*([\\s\\S]*?)```", "u");
const TRAILING_COMMA_RE = new RegExp(",[" + PY_WS + "]*([}\\]])", "gu");

/** common.parse_json（425–440 行）。出错时抛的异常文本和 Python 的 str(e) 一致。 */
export function parseJson(out: string): unknown {
  let s = pyStrip(out);
  const m = FENCE_RE.exec(s);
  if (m) s = pyStrip(m[1]);
  const starts = [s.indexOf("{"), s.indexOf("[")].filter((i) => i >= 0);
  if (starts.length === 0) throw new PyError("ValueError", NO_JSON_PREFIX + cpSlice(s, 200));
  const st = Math.min(...starts);
  const end = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
  const body = end + 1 > st ? s.slice(st, end + 1) : "";
  try {
    return pyJsonLoads(body);
  } catch (e) {
    if (!(e instanceof PyError) || e.pyType !== "JSONDecodeError") throw e;
    return pyJsonLoads(body.replace(TRAILING_COMMA_RE, "$1"));
  }
}

/** chat_json 三次都失败（common.chat_json，457 行：RuntimeError(f"{tag} 解析失败：{last}")）。 */
export class ChatJsonError extends Error {
  readonly tag: string;
  readonly last: string;
  constructor(tag: string, last: string) {
    super(`${tag} 解析失败：${last}`);
    this.tag = tag;
    this.last = last;
    this.name = "ChatJsonError";
  }
}

export interface ChatJsonArgs {
  chat: ChatClient;
  prompt: string;
  system?: string;
  tag: string;
  maxTokens: number;
  /** 检查不过时抛异常；异常文本会拼进重试提示词，所以要和 Python 的报错原文一致。 */
  check?: (obj: unknown) => void;
  retries?: number;
  signal?: AbortSignal;
}

/**
 * common.chat_json（443–457 行）：调模型并解析 JSON；解析失败或 check 不过时，在原提示词后面加提醒再问，最多 retries+1 次。
 * 网络错误、回放没命中不在这里吞掉，直接往外抛（原型里 chat() 在 try 外面）。
 */
export async function chatJson(a: ChatJsonArgs): Promise<unknown> {
  const retries = a.retries ?? 2;
  let last = "";
  let p = a.prompt;
  for (let attempt = 0; attempt <= retries; attempt++) {
    a.signal?.throwIfAborted();
    const out = await a.chat.chat({ prompt: p, system: a.system, maxTokens: a.maxTokens, tag: a.tag, signal: a.signal });
    try {
      const obj = parseJson(out);
      a.check?.(obj);
      return obj;
    } catch (e) {
      if (!(e instanceof PyError)) throw e; // TS 自身的错误不当模型输出问题处理
      last = pyErrStr(e);
      p = a.prompt + retrySuffix(last, attempt);
    }
  }
  throw new ChatJsonError(a.tag, last);
}
