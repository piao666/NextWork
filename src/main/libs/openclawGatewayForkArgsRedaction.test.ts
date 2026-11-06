import { describe, expect, test } from 'vitest';

import { redactGatewayForkArgs } from './openclawGatewayForkArgsRedaction';

describe('redactGatewayForkArgs', () => {
  test('redacts the value token after a sensitive flag', () => {
    const args = ['gateway', '--bind', 'loopback', '--port', '47915', '--token', 'live-secret-token'];
    const out = redactGatewayForkArgs(args);
    expect(out).toEqual([
      'gateway', '--bind', 'loopback', '--port', '47915', '--token', '<redacted>',
    ]);
    // Pre-fix behavior printed this array verbatim via JSON.stringify.
    expect(JSON.stringify(out)).not.toContain('live-secret-token');
  });

  test('redacts inline --flag=value form', () => {
    const out = redactGatewayForkArgs(['gateway', '--token=abc123', '--port', '1']);
    expect(out[1]).toBe('--token=<redacted>');
    expect(JSON.stringify(out)).not.toContain('abc123');
  });

  test('keeps non-sensitive flags and values untouched', () => {
    const args = ['gateway', '--bind', 'loopback', '--port', '47915'];
    expect(redactGatewayForkArgs(args)).toEqual(args);
  });

  test('never mutates the input array', () => {
    const args = ['--token', 'secret-value'];
    const snapshot = [...args];
    redactGatewayForkArgs(args);
    expect(args).toEqual(snapshot);
  });

  test('redacts across multiple sensitive flags and case variants', () => {
    const out = redactGatewayForkArgs(['gateway', '--TOKEN', 'v1', '--api-key', 'k1']);
    expect(out[2]).toBe('<redacted>');
    expect(out[4]).toBe('<redacted>');
  });

  test('does not redact a negative-number-looking value after an unrelated flag', () => {
    const out = redactGatewayForkArgs(['--port', '-1']);
    expect(out).toEqual(['--port', '-1']);
  });
});
