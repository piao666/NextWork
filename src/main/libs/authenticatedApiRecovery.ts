import { AuthRefreshOutcome, AuthRefreshReason } from '../../shared/auth/constants';
import { isSessionRejected } from '../../shared/auth/sessionRecovery';
import type { AuthTokens } from './authSessionManager';

interface ApiOptions {
  url: string;
  headers: Record<string, string>;
  noAuth?: boolean;
}

interface ApiResult {
  ok: boolean;
  status: number;
  statusText: string;
  headers: Record<string, string>;
  data: unknown;
}

interface RecoveryDependencies {
  getTokens: () => AuthTokens | null;
  getSessionKey: () => string;
  getRendererToken: () => string | undefined;
  trustedOrigins: string[];
  refresh: (reason: AuthRefreshReason) => Promise<{ outcome: AuthRefreshOutcome; accessToken?: string }>;
  expire: () => void;
}

const unavailable = (): ApiResult => ({
  ok: false, status: 503, statusText: 'Service Unavailable', headers: {}, data: null,
});

export async function fetchWithSessionRecovery(
  options: ApiOptions,
  fetch: (headers: Record<string, string>) => Promise<ApiResult>,
  dependencies: RecoveryDependencies,
): Promise<ApiResult> {
  const headers = new Headers(options.headers);
  const authorization = headers.get('Authorization');
  const tokens = dependencies.getTokens();
  const sessionKey = dependencies.getSessionKey();
  const trusted = dependencies.trustedOrigins.includes(new URL(options.url).origin);
  const rendererToken = dependencies.getRendererToken();
  const owned = !!tokens && (authorization === `Bearer ${tokens.accessToken}`
    || (!!rendererToken && authorization === `Bearer ${rendererToken}`));
  if (options.noAuth || !trusted || !owned || !tokens) return fetch(options.headers);

  const current = () => dependencies.getSessionKey() === sessionKey && !!dependencies.getTokens();
  const request = async (accessToken: string) => {
    headers.set('Authorization', `Bearer ${accessToken}`);
    return fetch(Object.fromEntries(headers.entries()));
  };
  const result = await request(tokens.accessToken);
  if (!current()) return unavailable();
  if (!isSessionRejected(result)) return result;
  console.warn(`[AuthRecovery] API rejected session; origin=${new URL(options.url).origin}; status=${result.status}`);

  const latest = dependencies.getTokens();
  if (latest && latest.accessToken !== tokens.accessToken) {
    const retry = await request(latest.accessToken);
    return current() ? (isSessionRejected(retry) ? unavailable() : retry) : unavailable();
  }
  if (!tokens.refreshToken) {
    dependencies.expire();
    return result;
  }
  const refreshed = await dependencies.refresh(AuthRefreshReason.Passive);
  if (!current()) return unavailable();
  if (refreshed.outcome === AuthRefreshOutcome.Success && refreshed.accessToken) {
    const retry = await request(refreshed.accessToken);
    if (!current()) return unavailable();
    if (isSessionRejected(retry)) dependencies.expire();
    return retry;
  }
  if (refreshed.outcome === AuthRefreshOutcome.TerminalFailure || refreshed.outcome === AuthRefreshOutcome.NoTokens) {
    dependencies.expire();
    return result;
  }
  return unavailable();
}
