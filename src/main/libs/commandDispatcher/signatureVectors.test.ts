import { describe, expect, test } from 'vitest';

import { computeLinkSignature } from './crypto';

/**
 * Offline parity vectors promised by the backend (doc section 11, agreed
 * 2026-09-17). Fill the array once the backend publishes the five payloads
 * and expected signatures; the suite activates automatically when non-empty.
 * If these fail while local crypto tests pass, the first suspect is field
 * ordering: fastjson2 emits Java declaration order, we emit sorted keys.
 */
const SIGNATURE_VECTORS: Array<{
  name: string;
  payload: Record<string, unknown>;
  expectedLinkSignature: string;
}> = [];

describe.skipIf(SIGNATURE_VECTORS.length === 0)('backend signature vectors', () => {
  for (const vector of SIGNATURE_VECTORS) {
    test(vector.name, () => {
      expect(computeLinkSignature(vector.payload as never)).toBe(vector.expectedLinkSignature);
    });
  }
});
