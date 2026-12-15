import { describe, expect, test } from 'vitest';

import { isByteRejection, isRetryableExtractionFailure } from './parseFailure';

describe('byte rejection classification', () => {
  test('pdf.js parser rejection classes stop retries', () => {
    const invalid = Object.assign(new Error('bad'), { name: 'InvalidPDFException' });
    const password = Object.assign(new Error('encrypted'), { name: 'PasswordException' });
    expect(isByteRejection(invalid)).toBe(true);
    expect(isByteRejection(password)).toBe(true);
    expect(isRetryableExtractionFailure(invalid)).toBe(false);
  });

  test('pdf.js wrapped internal errors and corruption messages', () => {
    expect(isByteRejection(Object.assign(new Error('bad'), { name: 'FormatError' }))).toBe(false);
    expect(isByteRejection(Object.assign(new Error('bad'), { name: 'UnknownErrorException' }))).toBe(false);
    expect(isByteRejection(new Error('Corrupted zip: missing EOCD'))).toBe(true);
    expect(isByteRejection(new Error('Bug or corrupted zip data'))).toBe(true);
    expect(isByteRejection(new Error('Could not find main document part'))).toBe(true);
  });

  test('environment failures win even when a parser link is present', () => {
    const env = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
    const wrapped = new Error('killed', { cause: env });
    Object.assign(wrapped, { name: 'InvalidPDFException' });
    expect(isByteRejection(wrapped)).toBe(false);
    expect(isRetryableExtractionFailure(wrapped)).toBe(true);
    expect(isByteRejection(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBe(false);
    expect(isByteRejection(Object.assign(new Error('raised'), { kind: 'conversion.failed' }))).toBe(false);
  });

  test('unknown failures keep retries', () => {
    expect(isByteRejection(null)).toBe(false);
    expect(isByteRejection(new Error('network ECONNREFUSED'))).toBe(false);
    expect(isRetryableExtractionFailure(new Error('mystery'))).toBe(true);
  });
});
