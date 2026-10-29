import { describe, expect, test } from 'vitest';

import { EnterpriseAuthEndpoint } from '../../shared/auth/enterpriseAuth';
import {
  sanitizeLogArguments,
  sanitizeTextForLog,
  sanitizeUrlForLog,
  SENSITIVE_LOG_KEY_PATTERN,
  serializeApiPayloadForLog,
  serializeForLog,
} from './sanitizeForLog';

describe('API authentication payload logging', () => {
  test.each(Object.values(EnterpriseAuthEndpoint))('omits request and response payloads for %s', endpoint => {
    const payload = {
      username: 'private-username',
      password: 'secret-password',
      oldPassword: 'old-password',
      newPassword: 'new-password',
      accessToken: 'access-token-value',
      refreshToken: 'refresh-token-value',
      code: '1234',
      apiKey: 'model-key',
    };
    const url = 'https://auth.example.test' + endpoint;
    expect(serializeApiPayloadForLog(url, payload)).toBe('[redacted]');
    expect(serializeApiPayloadForLog(url, JSON.stringify(payload))).toBe('[redacted]');
    expect(serializeApiPayloadForLog(url, '{broken password body')).toBe('[redacted]');
  });

  test('sanitizes JSON bodies structurally without leaking escaped or nested credentials', () => {
    const result = serializeApiPayloadForLog('https://example.test/other', JSON.stringify({
      status: 'ok',
      config: { oldPassword: 'old-secret', newPassword: 'new-"secret', accessToken: 'access-secret' },
    }));
    expect(result).toContain('ok');
    expect(result).not.toContain('old-secret');
    expect(result).not.toContain('new-');
    expect(result).not.toContain('access-secret');
    expect(serializeApiPayloadForLog('invalid url', 'sensitive text')).toBe('[redacted]');
  });
});

// ---------------------------------------------------------------------------
// SENSITIVE_LOG_KEY_PATTERN — make sure every expected key variant matches
// ---------------------------------------------------------------------------
describe('SENSITIVE_LOG_KEY_PATTERN', () => {
  const shouldMatch = [
    'apiKey',
    'api_key',
    'api-key',
    'x-api-key',
    'ApiKey',
    'API_KEY',
    'token',
    'accessToken',
    'access_token',
    'access-token',
    'refreshToken',
    'refresh_token',
    'refresh-token',
    'secret',
    'password',
    'authorization',
    'Authorization',
    'cookie',
    'Cookie',
    'session',
    'sessionId',
  ];

  const shouldNotMatch = [
    'model',
    'Content-Type',
    'url',
    'method',
    'query',
    'name',
    'description',
    'anthropic-version',
    'status',
  ];

  // Known false positives: keys containing "token"/"session" substrings that
  // are not actually sensitive (e.g. "max_tokens"). Documenting so we can
  // tighten the regex later without breaking expectations.
  const knownFalsePositives = [
    'max_tokens',
  ];

  test.each(shouldMatch)('matches sensitive key: %s', (key) => {
    expect(SENSITIVE_LOG_KEY_PATTERN.test(key)).toBe(true);
  });

  test.each(shouldNotMatch)('does not match safe key: %s', (key) => {
    expect(SENSITIVE_LOG_KEY_PATTERN.test(key)).toBe(false);
  });

  test.each(knownFalsePositives)('known false positive (matches but not truly sensitive): %s', (key) => {
    expect(SENSITIVE_LOG_KEY_PATTERN.test(key)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// serializeForLog — redaction in realistic structures
// ---------------------------------------------------------------------------
describe('serializeForLog', () => {
  test('redacts x-api-key in HTTP-style headers object', () => {
    const result = serializeForLog({
      'x-api-key': 'sk-ant-1234567890abcdef',
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    });

    expect(result).toContain('[redacted]');
    expect(result).not.toContain('sk-ant-1234567890abcdef');
    expect(result).toContain('2023-06-01');
    expect(result).toContain('application/json');
  });

  test('redacts authorization header', () => {
    const result = serializeForLog({
      Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret',
    });

    expect(result).toContain('[redacted]');
    expect(result).not.toContain('eyJhbGciOiJIUzI1NiJ9');
  });

  test('redacts multiple sensitive keys in one object', () => {
    const result = serializeForLog({
      apiKey: 'key-123',
      password: 'p@ss',
      secret: 'shh',
      model: 'glm-5',
    });

    expect(result).not.toContain('key-123');
    expect(result).not.toContain('p@ss');
    expect(result).not.toContain('shh');
    expect(result).toContain('glm-5');
  });

  test('redacts sensitive values in deeply nested objects', () => {
    const result = serializeForLog({
      provider: {
        config: {
          api_key: 'deep-secret-key',
          endpoint: 'https://api.example.com',
        },
      },
    });

    expect(result).not.toContain('deep-secret-key');
    expect(result).toContain('https://api.example.com');
  });

  test('handles circular references without throwing', () => {
    const obj: Record<string, unknown> = { name: 'test' };
    obj.self = obj;

    const result = serializeForLog(obj);

    expect(result).toContain('[circular]');
    expect(result).toContain('test');
  });

  test('preserves non-sensitive primitive values', () => {
    const result = serializeForLog({
      count: 42,
      enabled: true,
      label: null,
    });

    expect(result).toContain('42');
    expect(result).toContain('true');
    expect(result).toContain('null');
  });
});

describe('sanitizeUrlForLog', () => {
  test('removes query values and fragments from valid URLs', () => {
    const result = sanitizeUrlForLog(
      'https://example.com/api/report?token=secret-value&userId=user-1#result',
    );

    expect(result).toBe('https://example.com/api/report?[redacted]#[redacted]');
    expect(result).not.toContain('user-1');
    expect(result).not.toContain('secret-value');
  });

  test('returns a safe marker for invalid URLs', () => {
    expect(sanitizeUrlForLog('not a URL')).toBe('[invalid-url]');
  });
});

describe('sanitizeTextForLog', () => {
  test('redacts bearer credentials embedded in plain text', () => {
    const result = sanitizeTextForLog('Authorization: Bearer secret-token-value\nstatus=200');

    expect(result).toBe('Authorization: [redacted]\nstatus=200');
    expect(result).not.toContain('secret-token-value');
  });

  test('removes query parameters and fragments from URLs embedded in text', () => {
    const result = sanitizeTextForLog(
      'media=https://cdn.example.com/output/video.mp4?X-Amz-Signature=secret&expires=60#preview',
    );

    expect(result).toContain('https://cdn.example.com/output/video.mp4?[redacted]#[redacted]');
    expect(result).not.toContain('X-Amz-Signature');
    expect(result).not.toContain('secret');
  });

  test('redacts inline secret assignments while preserving diagnostic fields', () => {
    const result = sanitizeTextForLog('taskId=task-123 apiKey=key-123 status=running');

    expect(result).toBe('taskId=task-123 apiKey=[redacted] status=running');
  });
});

describe('sanitizeLogArguments', () => {
  test('redacts nested secrets and Error messages without discarding stack context', () => {
    const error = new Error('request failed with Bearer secret-token-value');
    const [payload, safeError] = sanitizeLogArguments([
      { headers: { Authorization: 'Bearer another-secret' }, status: 401 },
      error,
    ]) as [Record<string, unknown>, Record<string, unknown>];

    expect(payload).toEqual({ headers: { Authorization: '[redacted]' }, status: 401 });
    expect(safeError.message).toBe('request failed with Bearer [redacted]');
    expect(safeError.stack).toContain('Error: request failed with Bearer [redacted]');
    expect(JSON.stringify([payload, safeError])).not.toContain('secret-token-value');
    expect(JSON.stringify([payload, safeError])).not.toContain('another-secret');
  });
});
