import crypto from 'node:crypto';

import type { CommandPayload, RemediationScriptParams } from '../../../shared/commandDispatcher/constants';

/**
 * Test-phase shared secret, split into parts so the whitebox-obfuscated build
 * can replace the array without touching any other code. Backend confirmed
 * value: nextclaw-test-secret-20260917 (agreed 2026-09-17).
 *
 * CLIENT_GUIDE.md v3.3 §11.1 / FAQ Q11: the final shape is the code generated
 * by scripts/obfuscate_key.js (DELIMITER/FRAGS/INDICES + KEY_HASH) — swap this
 * function's body then, nothing else changes. Q11 also defines the test
 * injection env NEXTCLAW_TEST_SIGN_SECRET for automated signature vectors.
 */
const SECRET_PARTS = ['nextclaw', '-test-', 'secret-', '20260917'];

export const getCommandSecret = (): string =>
  process.env.NEXTCLAW_TEST_SIGN_SECRET ?? SECRET_PARTS.join('');

export const constantTimeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
};

/**
 * v3.3: the link signature input is the server-issued `paramsJson` string,
 * never a client-side re-serialization. Serialization compatibility risk
 * moved to the server (CLIENT_GUIDE.md §8.1).
 */
export const computeLinkSignature = (payload: CommandPayload): string => {
  const input = [
    payload.action,
    payload.commandId,
    payload.paramsJson,
    String(payload.expiresAt),
    String(payload.issuedBy),
    String(payload.mustAck),
  ].join(':');
  return crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
};

/**
 * v3.3 §8.2: six fields joined as
 * `code:platform:timeoutSec:fromVersion:toVersion:scriptBody`, and the server
 * prefixes the HMAC input with `script:` — the client must match.
 */
export const computeScriptBodySignature = (params: RemediationScriptParams): string => {
  const input = [
    params.code,
    params.platform,
    String(params.timeoutSec),
    params.fromVersion ?? '',
    params.toVersion ?? '',
    params.scriptBody,
  ].join(':');
  return crypto.createHmac('sha256', getCommandSecret()).update(`script:${input}`).digest('hex');
};

export const verifyLinkSignature = (payload: CommandPayload): boolean => {
  // CLIENT_GUIDE.md §8.1 rule 2: a missing paramsJson or signature means
  // tampering or protocol downgrade — always fail verification.
  if (!payload.paramsJson || !payload.signature) return false;
  const expected = computeLinkSignature(payload);
  return constantTimeEqual(expected, payload.signature);
};

export const verifyScriptBodySignature = (params: RemediationScriptParams): boolean => {
  // CLIENT_GUIDE v3.4 round 4: the server writes the content signature into
  // paramsJson as `scriptBodySignature` — read it directly, no extra API.
  if (!params.scriptBodySignature) return false;
  const expected = computeScriptBodySignature(params);
  return constantTimeEqual(expected, params.scriptBodySignature);
};
