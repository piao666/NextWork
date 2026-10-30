import {
  ENTERPRISE_AUTH_TIMEOUT_MS,
  EnterpriseAuthCode,
  type EnterpriseAuthFailure,
  EnterpriseLoginNextAction,
  isValidEnterpriseTokenExpiry,
  type PasswordLoginData,
  type PasswordLoginRequest,
  type PasswordLoginResult,
  type UpdateOwnPasswordRequest,
  type UpdateOwnPasswordResult,
} from '@shared/auth/enterpriseAuth';
import { isValidNewPassword, validatePasswordLogin } from '@shared/auth/passwordPolicy';

import { getPasswordLoginUrl, getUpdateOwnPasswordUrl } from './endpoints';
import {
  createEnterpriseAuthTrace,
  EnterpriseAuthOperation,
  EnterpriseAuthOutcome,
  EnterpriseAuthStage,
  type EnterpriseAuthTrace,
} from './enterpriseAuthDiagnostics';
import { i18nService } from './i18n';

interface AuthHttpResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  error?: string;
  data: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> | null => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
);

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const isPositiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function getAuthResponseFailure(
  response: AuthHttpResponse,
  fallbackKey: string,
): EnterpriseAuthFailure | null {
  const body = asRecord(response.data);
  if (response.ok && body?.code === EnterpriseAuthCode.Success) return null;
  const code = !response.ok && response.status > 0
    ? response.status
    : typeof body?.code === 'number' ? body.code : undefined;
  return {
    success: false,
    code,
    message: isNonEmptyString(body?.msg)
      ? body.msg
      : i18nService.t(response.status === 0 ? 'enterpriseAuthNetworkError' : fallbackKey),
  };
}

const transportFailure = (error: unknown, changingPassword: boolean): EnterpriseAuthFailure => {
  const detail = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const timeout = /abort|timeout|timed out/i.test(detail);
  return {
    success: false,
    message: i18nService.t(changingPassword
      ? 'enterpriseAuthPasswordUpdateUnconfirmed'
      : timeout ? 'enterpriseAuthLoginTimeout' : 'enterpriseAuthNetworkError'),
  };
};

export async function requestPasswordLogin(
  request: PasswordLoginRequest,
  trace: EnterpriseAuthTrace = createEnterpriseAuthTrace(EnterpriseAuthOperation.PasswordLogin),
): Promise<PasswordLoginResult> {
  trace.protect(request.username.trim(), request.password);
  const issue = validatePasswordLogin(request.username, request.password);
  if (issue) {
    const failure = { success: false as const, message: i18nService.t(issue) };
    trace.log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, failure);
    return failure;
  }

  try {
    const url = getPasswordLoginUrl();
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started, { endpoint: url });
    const response = await window.electron.api.fetch({
      url,
      method: 'POST',
      noAuth: true,
      timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
      headers: { 'Content-Type': 'application/json', 'tenant-id': '1' },
      body: JSON.stringify({ username: request.username.trim(), password: request.password }),
    });
    const body = asRecord(response.data);
    const diagnostics = { httpStatus: response.status, code: typeof body?.code === 'number' ? body.code : undefined, response: response.data };
    if (response.status === 0) {
      const failure = transportFailure(response.error ?? response.statusText, false);
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message: failure.message });
      return failure;
    }
    const failure = getAuthResponseFailure(response, 'enterpriseAuthLoginFailed');
    if (failure) {
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message: failure.message });
      return failure;
    }

    const data = asRecord(body?.data);
    const checks = {
      userId: isPositiveId(data?.userId),
      deptId: isPositiveId(data?.deptId),
      accessToken: isNonEmptyString(data?.accessToken),
      refreshToken: isNonEmptyString(data?.refreshToken),
      expiresTime: isValidEnterpriseTokenExpiry(data?.expiresTime),
      nextAction: data?.nextAction === EnterpriseLoginNextAction.DirectLogin,
    };
    const invalidFields = data ? Object.entries(checks).filter(([, valid]) => !valid).map(([field]) => field) : ['data'];
    if (invalidFields.length > 0) {
      const invalidResponse = { success: false as const, message: i18nService.t('enterpriseAuthInvalidResponse') };
      trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, { ...diagnostics, invalidFields, message: invalidResponse.message });
      return invalidResponse;
    }
    trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Succeeded, diagnostics);
    return { success: true, data: data as unknown as PasswordLoginData };
  } catch (error) {
    const failure = transportFailure(error, false);
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { message: failure.message, error });
    return failure;
  }
}

export async function requestOwnPasswordUpdate(
  request: UpdateOwnPasswordRequest,
  accessToken: string,
  trace: EnterpriseAuthTrace = createEnterpriseAuthTrace(EnterpriseAuthOperation.UpdatePassword),
): Promise<UpdateOwnPasswordResult> {
  trace.protect(request.oldPassword, request.newPassword, accessToken);
  if (!accessToken) {
    const failure = { success: false as const, code: EnterpriseAuthCode.Unauthorized, message: i18nService.t('enterpriseAuthLoginExpired') };
    trace.log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, failure);
    return failure;
  }
  if (!isValidNewPassword(request.newPassword)) {
    const failure = { success: false as const, message: i18nService.t('enterpriseAuthPasswordRules') };
    trace.log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, failure);
    return failure;
  }
  if (request.newPassword === request.oldPassword) {
    const failure = { success: false as const, message: i18nService.t('enterpriseAuthPasswordUnchanged') };
    trace.log(EnterpriseAuthStage.Input, EnterpriseAuthOutcome.Failed, failure);
    return failure;
  }
  try {
    const url = getUpdateOwnPasswordUrl();
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Started, { endpoint: url });
    const response = await window.electron.api.fetch({
      url,
      method: 'PUT',
      timeoutMs: ENTERPRISE_AUTH_TIMEOUT_MS,
      headers: {
        'Content-Type': 'application/json',
        'tenant-id': '1',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ oldPassword: request.oldPassword ?? '', newPassword: request.newPassword }),
    });
    const body = asRecord(response.data);
    const diagnostics = { httpStatus: response.status, code: typeof body?.code === 'number' ? body.code : undefined, response: response.data };
    if (response.status === 0) {
      const failure = transportFailure(response.error ?? response.statusText, true);
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message: failure.message });
      return failure;
    }
    const failure = getAuthResponseFailure(response, 'enterpriseAuthPasswordUpdateFailed');
    if (failure) {
      trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { ...diagnostics, message: failure.message });
      return failure;
    }
    if (body?.data !== true) {
      const unconfirmed = { success: false as const, message: isNonEmptyString(body?.msg)
        ? body.msg : i18nService.t('enterpriseAuthPasswordUpdateUnconfirmed') };
      trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Failed, { ...diagnostics, invalidFields: ['data'], message: unconfirmed.message });
      return unconfirmed;
    }
    trace.log(EnterpriseAuthStage.Response, EnterpriseAuthOutcome.Succeeded, diagnostics);
    return { success: true };
  } catch (error) {
    const failure = transportFailure(error, true);
    trace.log(EnterpriseAuthStage.Request, EnterpriseAuthOutcome.Failed, { message: failure.message, error });
    return failure;
  }
}
