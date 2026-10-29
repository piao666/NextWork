import { EnterpriseAuthCode } from './enterpriseAuth';

export const SessionProbeStatus = {
  Valid: 'valid',
  Expired: 'expired',
  Unavailable: 'unavailable',
  Superseded: 'superseded',
} as const;
export type SessionProbeStatus = typeof SessionProbeStatus[keyof typeof SessionProbeStatus];

export interface SessionProbeResult {
  status: SessionProbeStatus;
  accessToken?: string;
}

export const SESSION_TOKEN_ERROR_CODES = new Set<number>([EnterpriseAuthCode.Unauthorized, 40100, 40101]);

export function isSessionRejected(response: { status: number; data?: unknown }): boolean {
  if (response.status === EnterpriseAuthCode.Unauthorized) return true;
  if (response.status < 200 || response.status >= 300) return false;
  const data = response.data;
  return !!data && typeof data === 'object' && 'code' in data
    && typeof data.code === 'number' && SESSION_TOKEN_ERROR_CODES.has(data.code);
}

export const WebSocketRecoveryPolicy = {
  MaxFailures: 5,
  InitialDelayMs: 3000,
  MaxDelayMs: 60000,
  ConnectionTimeoutMs: 15000,
} as const;
