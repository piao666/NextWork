import { sha256Base64Url } from "../../infra/crypto-digest.js";
import { generateSecureToken } from "../../infra/secure-random.js";
import { registerSecretValueForRedaction } from "../../logging/secret-redaction-registry.js";
import { serializeWorkerSessionTurnClaim, } from "./placement-record.js";
export const WORKER_CREDENTIAL_TTL_MS = 10 * 60000;
const WORKER_CREDENTIAL_HASH_DOMAIN = "openclaw-worker-credential-v1\0";
const WORKER_TURN_CREDENTIAL_HASH_DOMAIN = "openclaw-worker-turn-credential-v1\0";
const WORKER_CREDENTIAL_BYTES = 32;
/** Hash opaque worker credentials with their exact durable authority before persistence. */
export function hashWorkerCredential(credential, claim) {
    if (!claim) {
        return sha256Base64Url(`${WORKER_CREDENTIAL_HASH_DOMAIN}${credential}`);
    }
    const binding = serializeWorkerSessionTurnClaim(claim);
    return sha256Base64Url(`${WORKER_TURN_CREDENTIAL_HASH_DOMAIN}${binding}\0${credential}`);
}
/** Generate one high-entropy credential. Plaintext is returned only to its delivery owner. */
export function createWorkerCredentialMaterial(generateToken = generateSecureToken, claim) {
    const credential = generateToken(WORKER_CREDENTIAL_BYTES);
    registerSecretValueForRedaction(credential);
    return {
        credential,
        credentialHash: hashWorkerCredential(credential, claim),
    };
}
