// Provides secure random ids and bounded random numbers.
import { randomBytes, randomInt, randomUUID } from "node:crypto";
/** Generates a cryptographically secure UUID for runtime ids and cache keys. */
export function generateSecureUuid() {
    return randomUUID();
}
/** Generates a URL-safe cryptographic token from the requested byte count. */
export function generateSecureToken(bytes = 16) {
    return randomBytes(bytes).toString("base64url");
}
/** Generates a hex-encoded cryptographic token from the requested byte count. */
export function generateSecureHex(bytes = 16) {
    return randomBytes(bytes).toString("hex");
}
/** Returns a cryptographically secure fraction in the range [0, 1). */
export function generateSecureFraction() {
    return randomBytes(4).readUInt32BE(0) / 4294967296;
}
export function generateSecureInt(a, b) {
    return typeof b === "number" ? randomInt(a, b) : randomInt(a);
}
