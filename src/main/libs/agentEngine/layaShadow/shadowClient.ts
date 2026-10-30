/**
 * Shadow M1 HTTP adapter. Fire-and-forget from the caller's perspective —
 * returns a structured result (never throws), always settles via timeout
 * race so a hanging fetch cannot pin the Shadow processing loop.
 */
import { getShadowEndpoint, getShadowTimeoutMs } from './shadowConfig';
import type { ShadowM1Answer,ShadowM1CallResult } from './types';

export interface ShadowCallOptions {
  state: string;
  questions: Record<string, unknown>;
  fetchFn?: typeof fetch;
  endpoint?: string;
  timeoutMs?: number;
  apiKey?: string;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('__laya_shadow_timeout__')), ms);
  });
  return Promise.race([promise, guard]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export async function callSystemOneSilent(opts: ShadowCallOptions): Promise<ShadowM1CallResult> {
  const url = opts.endpoint || getShadowEndpoint();
  const timeout = opts.timeoutMs ?? getShadowTimeoutMs();
  const started = Date.now();

  const doFetch = opts.fetchFn ?? fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const body = JSON.stringify({ state: opts.state, questions: opts.questions });

  let res: Response;
  try {
    res = await withTimeout(
      doFetch(url, { method: 'POST', headers, body }),
      timeout,
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const status = msg === '__laya_shadow_timeout__' ? 'timeout' as const : 'http_error' as const;
    return { status, errorClass: msg.slice(0, 60), httpStatus: null, latencyMs: Date.now() - started, answers: null, model: null };
  }

  if (res.status < 200 || res.status >= 300) {
    return { status: 'http_error', errorClass: 'http_status', httpStatus: res.status, latencyMs: Date.now() - started, answers: null, model: null };
  }

  let parsed: Record<string, unknown>;
  try {
    const text = await withTimeout(res.text(), timeout);
    parsed = JSON.parse(text);
  } catch {
    return { status: 'invalid_response', errorClass: 'bad_body', httpStatus: res.status, latencyMs: Date.now() - started, answers: null, model: null };
  }

  const answers = parsed.answers as Record<string, ShadowM1Answer> | undefined;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return { status: 'invalid_response', errorClass: 'missing_answers', httpStatus: res.status, latencyMs: Date.now() - started, answers: null, model: null };
  }

  return {
    status: 'ok',
    errorClass: null,
    httpStatus: res.status,
    latencyMs: Date.now() - started,
    answers,
    model: typeof parsed.model === 'string' ? parsed.model : null,
  };
}
