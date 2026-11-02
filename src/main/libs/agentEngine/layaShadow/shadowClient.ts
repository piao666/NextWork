/**
 * Shadow M1 HTTP adapter. Fire-and-forget from the caller's perspective —
 * returns a structured result (never throws).
 *
 * P2 hardening (2026-11-02):
 *   - timeout aborts the underlying fetch via AbortController
 *     (previously Promise.race only: the socket kept running);
 *   - request bytes are reported for egress auditing;
 *   - no Authorization header is added unless an apiKey is explicitly passed.
 */
import { getShadowEndpoint, getShadowTimeoutMs } from './shadowConfig';
import type { ShadowM1Answer, ShadowM1CallResult } from './types';

export interface ShadowCallOptions {
  state: string;
  questions: Record<string, unknown>;
  fetchFn?: typeof fetch;
  endpoint?: string;
  timeoutMs?: number;
  apiKey?: string;
}

export async function callSystemOneSilent(opts: ShadowCallOptions): Promise<ShadowM1CallResult> {
  const url = opts.endpoint || getShadowEndpoint();
  const timeout = opts.timeoutMs ?? getShadowTimeoutMs();
  const started = Date.now();

  const doFetch = opts.fetchFn ?? fetch;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  const body = JSON.stringify({ state: opts.state, questions: opts.questions });
  const requestBytes = Buffer.byteLength(body, 'utf8');

  const controller = new AbortController();
  // Defense in depth: abort the socket AND race a hard deadline. A fetch
  // implementation that ignores `signal` (or a test stub) can still hang,
  // and the shadow loop must never wait on it.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutGate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('__laya_shadow_timeout__'));
    }, timeout);
  });
  const timeoutResult = (): ShadowM1CallResult => ({
    status: 'timeout',
    errorClass: 'timeout',
    httpStatus: null,
    latencyMs: Date.now() - started,
    answers: null,
    model: null,
    requestBytes,
  });

  try {
    let res: Response;
    let text: string;
    try {
      res = await Promise.race([
        doFetch(url, { method: 'POST', headers, body, signal: controller.signal }),
        timeoutGate,
      ]);
      text = await Promise.race([res.text(), timeoutGate]);
    } catch (error) {
      if (controller.signal.aborted) return timeoutResult();
      const msg = error instanceof Error ? error.message : String(error);
      return {
        status: 'http_error',
        errorClass: msg.slice(0, 60),
        httpStatus: null,
        latencyMs: Date.now() - started,
        answers: null,
        model: null,
        requestBytes,
      };
    }

    if (res.status < 200 || res.status >= 300) {
      return {
        status: 'http_error',
        errorClass: 'http_status',
        httpStatus: res.status,
        latencyMs: Date.now() - started,
        answers: null,
        model: null,
        requestBytes,
      };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        status: 'invalid_response',
        errorClass: 'bad_body',
        httpStatus: res.status,
        latencyMs: Date.now() - started,
        answers: null,
        model: null,
        requestBytes,
      };
    }

    const answers = parsed.answers as Record<string, ShadowM1Answer> | undefined;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      return {
        status: 'invalid_response',
        errorClass: 'missing_answers',
        httpStatus: res.status,
        latencyMs: Date.now() - started,
        answers: null,
        model: null,
        requestBytes,
      };
    }

    return {
      status: 'ok',
      errorClass: null,
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      answers,
      model: typeof parsed.model === 'string' ? parsed.model : null,
      requestBytes,
    };
  } finally {
    clearTimeout(timer);
  }
}
