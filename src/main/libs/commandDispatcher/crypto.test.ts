import crypto from 'node:crypto';

import { afterEach, describe, expect, test } from 'vitest';

import type { CommandPayload, RemediationScriptParams } from '../../../shared/commandDispatcher/constants';
import {
  computeLinkSignature,
  computeScriptBodySignature,
  constantTimeEqual,
  getCommandSecret,
  verifyLinkSignature,
  verifyScriptBodySignature,
} from './crypto';

const buildPayload = (overrides: Partial<CommandPayload> = {}): CommandPayload => ({
  commandId: 'cmd-1',
  action: 'FORCE_EXIT',
  paramsJson: '{"delaySec":30}',
  signature: '',
  expiresAt: 1_900_000_000_000,
  issuedBy: 'admin',
  mustAck: true,
  ...overrides,
});

const buildScriptParams = (overrides: Partial<RemediationScriptParams> = {}): RemediationScriptParams => ({
  code: 'FIX-001',
  platform: 'windows',
  scriptBody: 'Write-Output ok',
  scriptBodySignature: '',
  timeoutSec: 30,
  ...overrides,
});

describe('getCommandSecret', () => {
  afterEach(() => {
    delete process.env.NEXTCLAW_TEST_SIGN_SECRET;
  });

  test('joins the agreed test secret parts', () => {
    expect(getCommandSecret()).toBe('nextclaw-test-secret-20260917');
  });

  test('prefers the NEXTCLAW_TEST_SIGN_SECRET injection (v3.3 FAQ Q11)', () => {
    process.env.NEXTCLAW_TEST_SIGN_SECRET = 'unit-test-secret-12345';
    expect(getCommandSecret()).toBe('unit-test-secret-12345');
  });
});

describe('constantTimeEqual', () => {
  test('matches identical strings and rejects different ones', () => {
    expect(constantTimeEqual('abcdef', 'abcdef')).toBe(true);
    expect(constantTimeEqual('abcdef', 'abcdeg')).toBe(false);
  });

  test('rejects different lengths', () => {
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('link signature input', () => {
  test('signs action:commandId:paramsJson:expiresAt:issuedBy:mustAck (v3.3: server-issued paramsJson verbatim)', () => {
    const payload = buildPayload();
    const input = `FORCE_EXIT:cmd-1:${payload.paramsJson}:${payload.expiresAt}:admin:true`;
    const expected = crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
    expect(computeLinkSignature(payload)).toBe(expected);
  });
});

describe('verifyLinkSignature', () => {
  test('accepts an authentic payload', () => {
    const payload = buildPayload();
    payload.signature = computeLinkSignature(payload);
    expect(verifyLinkSignature(payload)).toBe(true);
  });

  test('rejects tampered fields', () => {
    const payload = buildPayload();
    payload.signature = computeLinkSignature(payload);

    const tampered = buildPayload({ ...payload, action: 'KICK_OFFLINE' as const });
    expect(verifyLinkSignature(tampered)).toBe(false);

    const tamperedExpiry = buildPayload({ ...payload, expiresAt: payload.expiresAt + 60_000 });
    expect(verifyLinkSignature(tamperedExpiry)).toBe(false);

    const tamperedMustAck = buildPayload({ ...payload, mustAck: false });
    expect(verifyLinkSignature(tamperedMustAck)).toBe(false);

    const tamperedIssuedBy = buildPayload({ ...payload, issuedBy: 'attacker' });
    expect(verifyLinkSignature(tamperedIssuedBy)).toBe(false);

    const tamperedParamsJson = buildPayload({ ...payload, paramsJson: '{"delaySec":60}' });
    expect(verifyLinkSignature(tamperedParamsJson)).toBe(false);
  });

  test('an injected params field is ignored by verification (v3.4: the field is no longer issued)', () => {
    // v3.4 stopped sending `params` (@JsonIgnore). The signature covers
    // paramsJson only, so a forged extra `params` key changes nothing — and
    // handlers execute the parsed paramsJson, never that key.
    const payload = buildPayload();
    payload.signature = computeLinkSignature(payload);
    const tampered = { ...payload, params: { delaySec: 60 } } as CommandPayload;
    expect(verifyLinkSignature(tampered)).toBe(true);
  });

  test('rejects a missing paramsJson or signature (v3.3 §8.1 rule 2)', () => {
    const payload = buildPayload();
    payload.signature = computeLinkSignature(payload);

    const noParamsJson = buildPayload({ ...payload, paramsJson: '' });
    expect(verifyLinkSignature(noParamsJson)).toBe(false);

    const missingParamsJson = { ...payload } as Partial<CommandPayload>;
    delete missingParamsJson.paramsJson;
    expect(verifyLinkSignature(missingParamsJson as CommandPayload)).toBe(false);

    const noSignature = buildPayload({ ...payload, signature: '' });
    expect(verifyLinkSignature(noSignature)).toBe(false);
  });
});

describe('script body signature', () => {
  test('signs script:code:platform:timeoutSec:fromVersion:toVersion:scriptBody (v3.3 §8.2)', () => {
    const params = buildScriptParams({ fromVersion: '0.3.0', toVersion: '0.4.0' });
    const input = `script:FIX-001:windows:30:0.3.0:0.4.0:Write-Output ok`;
    const expected = crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
    expect(computeScriptBodySignature(params)).toBe(expected);
  });

  test('empty strings for missing version bounds', () => {
    const params = buildScriptParams();
    const input = `script:FIX-001:windows:30:::Write-Output ok`;
    const expected = crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
    expect(computeScriptBodySignature(params)).toBe(expected);
  });

  test('verifies authentic params and rejects a swapped script body', () => {
    const params = buildScriptParams();
    params.scriptBodySignature = computeScriptBodySignature(params);
    expect(verifyScriptBodySignature(params)).toBe(true);

    const tampered = buildScriptParams({ ...params, scriptBody: 'Remove-Item C:\\ -Recurse' });
    expect(verifyScriptBodySignature(tampered)).toBe(false);
  });

  test('rejects a tampered timeout', () => {
    const params = buildScriptParams();
    params.scriptBodySignature = computeScriptBodySignature(params);
    const tampered = buildScriptParams({ ...params, timeoutSec: 600 });
    expect(verifyScriptBodySignature(tampered)).toBe(false);
  });
});
