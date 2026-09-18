import { describe, expect, test } from 'vitest';

import { computeLinkSignature } from './crypto';

/**
 * Offline parity vectors promised by the backend. Fill the array once the
 * backend publishes the payloads and expected signatures; the suite
 * activates automatically when non-empty.
 *
 * v3.3 changed the risk profile: the server now issues `paramsJson` verbatim
 * (CLIENT_GUIDE.md §8.1), so field-ordering parity is the server's own
 * concern. What these vectors still pin down is the shared input format —
 * the 6-segment `action:commandId:paramsJson:expiresAt:issuedBy:mustAck`
 * join, the `script:` prefix, and the secret value itself.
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
