import { EnterpriseLoginNextAction } from '@shared/auth/enterpriseAuth';

export const EnterpriseAuthOperation = {
  PasswordLogin: 'password-login',
  SmsLogin: 'sms-login',
  ConfirmEnterprise: 'confirm-enterprise',
  UpdatePassword: 'password-update',
} as const;
export type EnterpriseAuthOperation = typeof EnterpriseAuthOperation[keyof typeof EnterpriseAuthOperation];

export const EnterpriseAuthStage = {
  Input: 'input-validation',
  Request: 'authentication',
  Response: 'response-validation',
  EnterpriseSelection: 'enterprise-selection',
  Session: 'session-initialization',
  Profile: 'profile',
  Balance: 'enterprise-balance',
  Persistence: 'persistence',
  Models: 'models',
  WebSocket: 'websocket',
  PasswordUpdate: 'password-update',
} as const;
export type EnterpriseAuthStage = typeof EnterpriseAuthStage[keyof typeof EnterpriseAuthStage];

export const EnterpriseAuthOutcome = {
  Started: 'started',
  Succeeded: 'succeeded',
  Failed: 'failed',
  Cancelled: 'cancelled',
  Required: 'required',
} as const;
export type EnterpriseAuthOutcome = typeof EnterpriseAuthOutcome[keyof typeof EnterpriseAuthOutcome];

interface EnterpriseAuthDiagnosticDetails {
  httpStatus?: number;
  code?: number;
  message?: string;
  endpoint?: string;
  response?: unknown;
  invalidFields?: readonly string[];
  userId?: number | string;
  deptId?: number | string;
  error?: unknown;
}

export interface EnterpriseAuthTrace {
  protect: (...values: unknown[]) => void;
  log: (stage: EnterpriseAuthStage, outcome: EnterpriseAuthOutcome, details?: EnterpriseAuthDiagnosticDetails) => void;
}

const REDACTED_VALUE = '[redacted]';
const MAX_MESSAGE_LENGTH = 400;
const DiagnosticLevel = { Info: 'info', Warn: 'warn', Error: 'error' } as const;
const diagnosticFields = ['data', 'userId', 'deptId', 'accessToken', 'refreshToken', 'expiresTime', 'nextAction'] as const;
let traceSequence = 0;

const asRecord = (value: unknown): Record<string, unknown> | undefined => (
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
);
const valueType = (value: unknown): string => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const isPresentString = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0;
const numericId = (value: unknown): number | undefined => {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const safeEndpoint = (value?: string): string | undefined => {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return undefined;
  }
};

function sanitizeDiagnosticMessage(value: string, protectedValues: readonly string[]): string {
  let message = value;
  const variants = protectedValues.flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]);
  for (const secret of [...new Set(variants)].sort((left, right) => right.length - left.length)) {
    if (secret) message = message.split(secret).join(REDACTED_VALUE);
  }
  return message
    .replace(/\bBearer\s+[^\s,;"']+/gi, `Bearer ${REDACTED_VALUE}`)
    .replace(/(["']?(?:oldPassword|newPassword|password|username|mobile|phone|smsCode|verificationCode|api[-_]?key|access[-_]?token|refresh[-_]?token|preLoginToken|token|authorization|cookie|secret)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}\]]+)/gi, `$1${REDACTED_VALUE}`)
    .replace(/https?:\/\/[^\s"'<>]+/gi, match => safeEndpoint(match) ?? '[invalid-url]')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .slice(0, MAX_MESSAGE_LENGTH);
}

function summarizeAuthResponse(response: unknown, operation: EnterpriseAuthOperation) {
  const body = asRecord(response);
  const shape = {
    bodyType: valueType(response),
    codeType: valueType(body?.code),
    dataType: valueType(body?.data),
  };
  if (operation === EnterpriseAuthOperation.UpdatePassword) {
    return { ...shape, dataValue: typeof body?.data === 'boolean' ? body.data : undefined };
  }
  const data = asRecord(body?.data);
  return {
    ...shape,
    userIdType: valueType(data?.userId),
    deptIdType: valueType(data?.deptId),
    expiresTimeType: valueType(data?.expiresTime),
    hasAccessCredential: isPresentString(data?.accessToken),
    hasRefreshCredential: isPresentString(data?.refreshToken),
    nextAction: data?.nextAction === EnterpriseLoginNextAction.DirectLogin
      || data?.nextAction === EnterpriseLoginNextAction.SelectEnterprise ? data.nextAction : valueType(data?.nextAction),
  };
}

export function createEnterpriseAuthTrace(
  operation: EnterpriseAuthOperation,
  initialProtectedValues: readonly string[] = [],
): EnterpriseAuthTrace {
  const startedAt = Date.now();
  const requestId = `${startedAt.toString(36)}-${++traceSequence}`;
  const protectedValues = [...initialProtectedValues];
  const protect = (...values: unknown[]) => {
    for (const value of values) {
      if (typeof value === 'string' && value) protectedValues.push(value);
    }
  };
  return {
    protect,
    log(stage, outcome, details = {}) {
      try {
        const body = asRecord(details.response);
        const data = asRecord(body?.data);
        protect(data?.accessToken, data?.refreshToken, data?.preLoginToken);
        const errorMessage = details.error instanceof Error ? details.error.message : undefined;
        const payload = JSON.stringify({
          requestId,
          operation,
          stage,
          outcome,
          elapsedMs: Date.now() - startedAt,
          endpoint: safeEndpoint(details.endpoint),
          httpStatus: typeof details.httpStatus === 'number' && Number.isFinite(details.httpStatus) ? details.httpStatus : undefined,
          code: typeof details.code === 'number' && Number.isFinite(details.code) ? details.code : undefined,
          message: typeof details.message === 'string' ? sanitizeDiagnosticMessage(details.message, protectedValues) : undefined,
          error: errorMessage ? sanitizeDiagnosticMessage(errorMessage, protectedValues) : undefined,
          userId: numericId(details.userId),
          deptId: numericId(details.deptId),
          invalidFields: details.invalidFields?.filter(field => diagnosticFields.some(allowed => allowed === field)),
          responseShape: details.response === undefined ? undefined : summarizeAuthResponse(details.response, operation),
        });
        const unexpectedFailure = outcome === EnterpriseAuthOutcome.Failed
          && (details.error !== undefined || (stage !== EnterpriseAuthStage.Input && stage !== EnterpriseAuthStage.Request));
        const level = unexpectedFailure ? DiagnosticLevel.Error
          : outcome === EnterpriseAuthOutcome.Failed ? DiagnosticLevel.Warn : DiagnosticLevel.Info;
        const output = `[EnterpriseAuth] ${payload}`;
        if (level === DiagnosticLevel.Error) console.error(output);
        else if (level === DiagnosticLevel.Warn) console.warn(output);
        else console.log(output);
        if (level !== DiagnosticLevel.Error) window.electron?.log?.fromRenderer?.(level, 'EnterpriseAuth', payload);
      } catch {
        return;
      }
    },
  };
}
