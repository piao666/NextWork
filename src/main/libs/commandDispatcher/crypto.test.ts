import crypto from 'node:crypto';

import { describe, expect, test } from 'vitest';

import type { CommandPayload, RemediationScriptParams } from '../../../shared/commandDispatcher/constants';
import {
  computeLinkSignature,
  computeScriptBodySignature,
  constantTimeEqual,
  getCommandSecret,
  stableStringify,
  verifyLinkSignature,
  verifyScriptBodySignature,
} from './crypto';

const buildPayload = (overrides: Partial<CommandPayload> = {}): CommandPayload => ({
  commandId: 'cmd-1',
  action: 'FORCE_EXIT',
  params: { delaySec: 30 },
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
  signature: '',
  timeoutSec: 30,
  ...overrides,
});

describe('getCommandSecret', () => {
  test('joins the agreed test secret parts', () => {
    expect(getCommandSecret()).toBe('nextclaw-test-secret-20260917');
  });
});

describe('stableStringify', () => {
  test('sorts object keys alphabetically regardless of insertion order', () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(stableStringify({ a: 2, b: 1 })).toBe('{"a":2,"b":1}');
  });

  test('handles nested objects and arrays recursively', () => {
    expect(stableStringify({ z: { y: 1, x: 2 }, a: [3, { c: 1, b: 2 }] })).toBe(
      '{"a":[3,{"b":2,"c":1}],"z":{"x":2,"y":1}}',
    );
  });

  test('serializes primitives and null/undefined', () => {
    expect(stableStringify(42)).toBe('42');
    expect(stableStringify(true)).toBe('true');
    expect(stableStringify('x')).toBe('"x"');
    expect(stableStringify(null)).toBe('');
    expect(stableStringify(undefined)).toBe('');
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
  test('signs action:commandId:paramsJson:expiresAt:issuedBy:mustAck', () => {
    const payload = buildPayload();
    const input = `FORCE_EXIT:cmd-1:${stableStringify(payload.params)}:${payload.expiresAt}:admin:true`;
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

    const tamperedParams = buildPayload({ ...payload, params: { delaySec: 60 } });
    expect(verifyLinkSignature(tamperedParams)).toBe(false);
  });
});

describe('script body signature', () => {
  test('signs code:platform:scriptBody:timeoutSec:fromVersion:toVersion', () => {
    const params = buildScriptParams({ fromVersion: '0.3.0', toVersion: '0.4.0' });
    const input = `FIX-001:windows:Write-Output ok:30:0.3.0:0.4.0`;
    const expected = crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
    expect(computeScriptBodySignature(params)).toBe(expected);
  });

  test('empty strings for missing version bounds', () => {
    const params = buildScriptParams();
    const input = `FIX-001:windows:Write-Output ok:30::`;
    const expected = crypto.createHmac('sha256', getCommandSecret()).update(input).digest('hex');
    expect(computeScriptBodySignature(params)).toBe(expected);
  });

  test('verifies authentic params and rejects a swapped script body', () => {
    const params = buildScriptParams();
    params.signature = computeScriptBodySignature(params);
    expect(verifyScriptBodySignature(params)).toBe(true);

    const tampered = buildScriptParams({ ...params, scriptBody: 'Remove-Item C:\\ -Recurse' });
    expect(verifyScriptBodySignature(tampered)).toBe(false);
  });

  test('rejects a tampered timeout', () => {
    const params = buildScriptParams();
    params.signature = computeScriptBodySignature(params);
    const tampered = buildScriptParams({ ...params, timeoutSec: 600 });
    expect(verifyScriptBodySignature(tampered)).toBe(false);
  });
});
