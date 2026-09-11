// Gateway/device Ed25519 identity API backed by canonical shared SQLite state.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveOpenClawStateDirForDatabasePath } from "../state/openclaw-state-db.paths.js";
import { acquireDeviceIdentityCoordinator } from "./device-identity-coordinator.js";
import { generateStoredDeviceIdentity, insertStoredDeviceIdentityIfAbsent, PRIMARY_DEVICE_IDENTITY_KEY, readStoredDeviceIdentity, readStoredDeviceIdentityReadOnly, resolveDeviceIdentityStore, } from "./device-identity-store.js";
import { normalizeEd25519PublicKeyBase64Url, publicKeyRawBase64UrlFromEd25519Pem, signEd25519Payload, verifyEd25519Signature, } from "./ed25519-signature.js";
import { pruneMapToMaxSize } from "./map-size.js";
import { createSqliteLifecycleAggregateError } from "./sqlite-coordinator.js";
const LEGACY_DEVICE_IDENTITY_RELATIVE_PATH = path.join("identity", "device.json");
const DOCTOR_CLAIM_SUFFIX = ".doctor-importing";
const NATIVE_CLAIM_SUFFIX = ".native-importing";
function toDeviceIdentity(stored) {
    return {
        deviceId: stored.deviceId,
        publicKeyPem: stored.publicKeyPem,
        privateKeyPem: stored.privateKeyPem,
    };
}
function pathMayExist(filePath) {
    try {
        fs.lstatSync(filePath);
        return true;
    }
    catch (error) {
        return error.code !== "ENOENT";
    }
}
/** Exact retired file owned by Doctor migration code. */
function resolveLegacyDeviceIdentityPath(options = {}) {
    const { databasePath } = resolveDeviceIdentityStore(options);
    return path.join(resolveOpenClawStateDirForDatabasePath(databasePath), LEGACY_DEVICE_IDENTITY_RELATIVE_PATH);
}
function assertNoPendingLegacyIdentity(options) {
    const { identityKey } = resolveDeviceIdentityStore(options);
    if (identityKey !== PRIMARY_DEVICE_IDENTITY_KEY) {
        return;
    }
    const legacyPath = resolveLegacyDeviceIdentityPath(options);
    if (
    // Claims first, source last: both migration owners restore claim -> source atomically.
    pathMayExist(`${legacyPath}${DOCTOR_CLAIM_SUFFIX}`) ||
        pathMayExist(`${legacyPath}${NATIVE_CLAIM_SUFFIX}`) ||
        pathMayExist(legacyPath)) {
        throw new Error(`Legacy device identity exists at ${legacyPath}. Run "openclaw doctor --fix" before starting the gateway or connecting this client.`);
    }
}
function withDeviceIdentityCoordinator(options, operation) {
    const resolved = resolveDeviceIdentityStore(options);
    const resolvedOptions = {
        ...options,
        path: resolved.databasePath,
        identityKey: resolved.identityKey,
    };
    const coordinator = acquireDeviceIdentityCoordinator({
        databasePath: resolved.databasePath,
        stateDir: resolveOpenClawStateDirForDatabasePath(resolved.databasePath),
    });
    let result;
    try {
        result = operation(resolved, resolvedOptions);
    }
    catch (operationError) {
        let releaseFailed = false;
        let releaseError;
        try {
            coordinator.release();
        }
        catch (error) {
            releaseFailed = true;
            releaseError = error;
        }
        if (releaseFailed) {
            throw createSqliteLifecycleAggregateError([operationError, releaseError], "device identity operation and coordinator release both failed", operationError);
        }
        throw operationError;
    }
    coordinator.release();
    return result;
}
function loadOrCreateDeviceIdentityOwned(options) {
    const { databasePath } = resolveDeviceIdentityStore(options);
    // A downgrade can recreate retired JSON after SQLite migration. Once this profile has
    // a canonical row, keep it authoritative and leave the retired source for Doctor.
    const existing = pathMayExist(databasePath) ? readStoredDeviceIdentity(options) : null;
    if (existing) {
        return toDeviceIdentity(existing);
    }
    assertNoPendingLegacyIdentity(options);
    // Generate outside the write transaction. The transaction rereads the row
    // before inserting so concurrent runtimes converge on one authoritative key.
    const candidate = generateStoredDeviceIdentity();
    return toDeviceIdentity(insertStoredDeviceIdentityIfAbsent(candidate, options));
}
/** Load a valid canonical identity or atomically create its SQLite row. */
export function loadOrCreateDeviceIdentity(options = {}) {
    return withDeviceIdentityCoordinator(options, (_resolved, resolvedOptions) => loadOrCreateDeviceIdentityOwned(resolvedOptions));
}
const processDeviceIdentities = new Map();
const MAX_PROCESS_DEVICE_IDENTITIES = 32;
/** Keep one authoritative identity stable for the lifetime of a state-dir process. */
export function loadOrCreateProcessDeviceIdentity(options = {}) {
    return withDeviceIdentityCoordinator(options, (resolved, resolvedOptions) => {
        const cacheKey = `${resolved.databasePath}\0${resolved.identityKey}`;
        const cached = processDeviceIdentities.get(cacheKey);
        if (cached) {
            return cached;
        }
        const identity = loadOrCreateDeviceIdentityOwned(resolvedOptions);
        pruneMapToMaxSize(processDeviceIdentities, MAX_PROCESS_DEVICE_IDENTITIES - 1);
        processDeviceIdentities.set(cacheKey, identity);
        return identity;
    });
}
/** Load a valid persisted identity without creating or mutating SQLite state. */
export function loadDeviceIdentityIfPresent(options = {}) {
    const stored = readStoredDeviceIdentityReadOnly(options);
    if (stored) {
        return toDeviceIdentity(stored);
    }
    assertNoPendingLegacyIdentity(options);
    return null;
}
/** Sign a UTF-8 payload with a PEM Ed25519 private key and return base64url bytes. */
export function signDevicePayload(privateKeyPem, payload) {
    return signEd25519Payload(privateKeyPem, payload);
}
/** Normalize PEM or raw base64/base64url public keys to canonical raw base64url bytes. */
export function normalizeDevicePublicKeyBase64Url(publicKey) {
    return normalizeEd25519PublicKeyBase64Url(publicKey);
}
/** Derive the stable device id from PEM or raw base64/base64url public key material. */
export function deriveDeviceIdFromPublicKey(publicKey) {
    try {
        const normalized = normalizeEd25519PublicKeyBase64Url(publicKey);
        if (!normalized) {
            return null;
        }
        const raw = Buffer.from(normalized, "base64url");
        return crypto.createHash("sha256").update(raw).digest("hex");
    }
    catch {
        return null;
    }
}
/** Export a PEM Ed25519 public key as canonical raw base64url bytes. */
export function publicKeyRawBase64UrlFromPem(publicKeyPem) {
    return publicKeyRawBase64UrlFromEd25519Pem(publicKeyPem);
}
/** Verify a UTF-8 payload signature against PEM or raw base64/base64url public key material. */
export function verifyDeviceSignature(publicKey, payload, signatureBase64Url) {
    return verifyEd25519Signature({ publicKey, payload, signatureBase64Url });
}
