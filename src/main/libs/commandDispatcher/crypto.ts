import crypto from 'node:crypto';

import type { CommandPayload, RemediationScriptParams } from '../../../shared/commandDispatcher/constants';

/**
 * Test-phase shared secret, split into parts so the whitebox-obfuscated build
 * can replace the array without touching any other code. Backend confirmed
 * value: nextclaw-test-secret-20260917 (agreed 2026-09-17).
 */
const SECRET_PARTS = ['nextclaw', '-test-', 'secret-', '20260917'];

export const getCommandSecret = (): string => SECRET_PARTS.join('');

export const stableStringify = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']';
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify((value as Record<string, unknown>)[k])).join(',') + '}';
};

export const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

export const computeLinkSignature = (payload: CommandPayload): string => {
  const paramsJson = stableStringify(payload.params);
  const input = [
    payload.action,
    payload.commandId,
    paramsJson,
    String(payload.expiresAt),
    String(payload.issuedBy),
    String(payload.mustAck),
  ].join(':');
  return crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
};

/**
 * Field order is our best guess until the backend publishes the updated doc;
 * adjust here once the doc lands.
 */
export const computeScriptBodySignature = (params: RemediationScriptParams): string => {
  const input = [
    params.code,
    params.platform,
    params.scriptBody,
    String(params.timeoutSec),
    params.fromVersion ?? '',
    params.toVersion ?? '',
  ].join(':');
  return crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
};

export const verifyLinkSignature = (payload: CommandPayload): boolean => {
  const expected = computeLinkSignature(payload);
  return constantTimeEqual(expected, payload.signature);
};

export const verifyScriptBodySignature = (params: RemediationScriptParams): boolean => {
  const expected = computeScriptBodySignature(params);
  return constantTimeEqual(expected, params.signature);
};
