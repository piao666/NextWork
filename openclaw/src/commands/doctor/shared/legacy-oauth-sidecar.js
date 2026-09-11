// Legacy OAuth sidecar reader for migrating encrypted auth-profile secret material.
import * as childProcess from "node:child_process";
import { createDecipheriv, hash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { readNonBlankString as readNonEmptyString } from "@openclaw/normalization-core/string-coerce";
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { authProfilesLog } from "../../../agents/auth-profiles/constants.js";
import { LEGACY_OAUTH_REF_PROVIDER } from "../../../agents/auth-profiles/legacy-oauth-ref.js";
import { resolveOAuthDir, resolveStateDir } from "../../../config/paths.js";
import { loadJsonFileThroughSymlink } from "../../../infra/json-file.js";
import { isPathInside } from "../../../infra/path-safety.js";
export { isLegacyOAuthRef } from "../../../agents/auth-profiles/legacy-oauth-ref.js";
const LEGACY_OAUTH_SECRET_DIRNAME = "auth-profiles";
const LEGACY_OAUTH_SECRET_VERSION = 1;
const LEGACY_OAUTH_SECRET_ALGORITHM = "aes-256-gcm";
const LEGACY_OAUTH_SECRET_KEY_ENV = "OPENCLAW_AUTH_PROFILE_SECRET_KEY";
const LEGACY_OAUTH_SECRET_KEYCHAIN_SERVICE = "OpenClaw Auth Profile Secrets";
const LEGACY_OAUTH_SECRET_KEYCHAIN_ACCOUNT = "oauth-profile-master-key";
const LEGACY_OAUTH_SECRET_KEY_FILE_NAME = "auth-profile-secret-key";
/** Resolve the legacy OAuth sidecar JSON path for an auth profile ref. */
export function resolveLegacyOAuthSidecarPath(ref, env = process.env) {
    return path.join(resolveOAuthDir(env), LEGACY_OAUTH_SECRET_DIRNAME, `${ref.id}.json`);
}
function normalizeLegacyOAuthSecretMaterial(raw) {
    if (!isRecord(raw)) {
        return null;
    }
    const material = {
        ...(readNonEmptyString(raw.access) ? { access: readNonEmptyString(raw.access) } : {}),
        ...(readNonEmptyString(raw.refresh) ? { refresh: readNonEmptyString(raw.refresh) } : {}),
        ...(readNonEmptyString(raw.idToken) ? { idToken: readNonEmptyString(raw.idToken) } : {}),
    };
    return Object.keys(material).length > 0 ? material : null;
}
function coerceLegacyOAuthEncryptedPayload(raw) {
    if (!isRecord(raw)) {
        return null;
    }
    return raw.algorithm === LEGACY_OAUTH_SECRET_ALGORITHM &&
        typeof raw.iv === "string" &&
        typeof raw.tag === "string" &&
        typeof raw.ciphertext === "string"
        ? {
            algorithm: raw.algorithm,
            iv: raw.iv,
            tag: raw.tag,
            ciphertext: raw.ciphertext,
        }
        : null;
}
/** Return true when raw JSON has the legacy OAuth sidecar envelope or plaintext token shape. */
export function isLegacyOAuthSidecarPayload(raw) {
    if (!isRecord(raw)) {
        return false;
    }
    if (raw.version !== LEGACY_OAUTH_SECRET_VERSION ||
        readNonEmptyString(raw.profileId) === undefined ||
        raw.provider !== LEGACY_OAUTH_REF_PROVIDER) {
        return false;
    }
    return (coerceLegacyOAuthEncryptedPayload(raw.encrypted) !== null ||
        normalizeLegacyOAuthSecretMaterial(raw) !== null);
}
function buildLegacyOAuthSecretAad(params) {
    return Buffer.from(`${params.ref.id}\0${params.profileId}\0${params.provider}`, "utf8");
}
function buildLegacyOAuthSecretKey(seed) {
    // Legacy #79006 compatibility: existing sidecars were encrypted with this
    // SHA-256 key derivation, so changing it would strand affected users.
    return hash("sha256", `openclaw:auth-profile-oauth:${seed}`, "buffer");
}
function uniquePaths(paths) {
    return uniqueStrings(paths.filter((entry) => Boolean(entry)));
}
function resolveLegacyOAuthSecretKeyFileCandidates(env) {
    if (process.platform === "win32") {
        const home = env.USERPROFILE?.trim() || os.homedir();
        const root = env.APPDATA?.trim() || (home ? path.join(home, "AppData", "Roaming") : undefined);
        return uniquePaths([
            root ? path.join(root, "OpenClaw", LEGACY_OAUTH_SECRET_KEY_FILE_NAME) : undefined,
            home
                ? path.join(home, ".openclaw-auth-profile-secrets", LEGACY_OAUTH_SECRET_KEY_FILE_NAME)
                : undefined,
        ]);
    }
    if (process.platform === "darwin") {
        const home = env.HOME?.trim() || os.homedir();
        return uniquePaths([
            home
                ? path.join(home, "Library", "Application Support", "OpenClaw", LEGACY_OAUTH_SECRET_KEY_FILE_NAME)
                : undefined,
            home
                ? path.join(home, ".openclaw-auth-profile-secrets", LEGACY_OAUTH_SECRET_KEY_FILE_NAME)
                : undefined,
        ]);
    }
    const home = env.HOME?.trim() || os.homedir();
    const root = env.XDG_CONFIG_HOME?.trim() || (home ? path.join(home, ".config") : undefined);
    return uniquePaths([
        root ? path.join(root, "openclaw", LEGACY_OAUTH_SECRET_KEY_FILE_NAME) : undefined,
        home
            ? path.join(home, ".openclaw-auth-profile-secrets", LEGACY_OAUTH_SECRET_KEY_FILE_NAME)
            : undefined,
    ]);
}
function resolveLegacyOAuthSecretKeyFilePath(env) {
    const stateDir = resolveStateDir(env);
    return resolveLegacyOAuthSecretKeyFileCandidates(env).find((candidate) => !isPathInside(stateDir, candidate));
}
function readLegacyOAuthSecretKeyFile(env) {
    const keyPath = resolveLegacyOAuthSecretKeyFilePath(env);
    if (!keyPath) {
        return undefined;
    }
    try {
        const value = fs.readFileSync(keyPath, "utf8").trim();
        return value || undefined;
    }
    catch {
        return undefined;
    }
}
function readLegacyMacOAuthSecretKeychainKey(params) {
    if (process.platform !== "darwin" ||
        params.allowKeychainPrompt === false ||
        params.env.VITEST === "true" ||
        params.env.VITEST_WORKER_ID !== undefined) {
        return undefined;
    }
    try {
        // Read-only compatibility for #79006 sidecar OAuth profiles. Do not add
        // writes, creation, prompts, or new OS-level Keychain integrations here.
        // This exists only to keep affected users working until doctor migrates
        // them back to inline auth-profiles.json OAuth credentials.
        return childProcess
            .execFileSync("security", [
            "find-generic-password",
            "-s",
            LEGACY_OAUTH_SECRET_KEYCHAIN_SERVICE,
            "-a",
            LEGACY_OAUTH_SECRET_KEYCHAIN_ACCOUNT,
            "-w",
        ], { encoding: "utf8", timeout: 5000, stdio: ["pipe", "pipe", "pipe"] })
            .trim();
    }
    catch {
        return undefined;
    }
}
function resolveLegacyOAuthSecretKeySeeds(env) {
    const seeds = [];
    const addSeed = (value) => {
        const trimmed = value?.trim();
        if (trimmed && !seeds.includes(trimmed)) {
            seeds.push(trimmed);
        }
    };
    addSeed(env[LEGACY_OAUTH_SECRET_KEY_ENV]);
    if (env.NODE_ENV === "test" && env.VITEST === "true") {
        addSeed("openclaw-test-oauth-profile-secret-key");
    }
    addSeed(readLegacyOAuthSecretKeyFile(env));
    return seeds;
}
function decryptLegacyOAuthSecretMaterialWithSeed(params, seed) {
    try {
        const decipher = createDecipheriv(LEGACY_OAUTH_SECRET_ALGORITHM, buildLegacyOAuthSecretKey(seed), Buffer.from(params.encrypted.iv, "base64url"));
        decipher.setAAD(buildLegacyOAuthSecretAad({
            ref: params.ref,
            profileId: params.profileId,
            provider: params.provider,
        }));
        decipher.setAuthTag(Buffer.from(params.encrypted.tag, "base64url"));
        const plaintext = Buffer.concat([
            decipher.update(Buffer.from(params.encrypted.ciphertext, "base64url")),
            decipher.final(),
        ]).toString("utf8");
        return normalizeLegacyOAuthSecretMaterial(JSON.parse(plaintext));
    }
    catch {
        return null;
    }
}
function decryptLegacyOAuthSecretMaterial(params) {
    const seeds = resolveLegacyOAuthSecretKeySeeds(params.env);
    for (const seed of seeds) {
        const material = decryptLegacyOAuthSecretMaterialWithSeed(params, seed);
        if (material) {
            return material;
        }
    }
    const keychainSeed = readLegacyMacOAuthSecretKeychainKey({
        allowKeychainPrompt: params.allowKeychainPrompt,
        env: params.env,
    });
    if (keychainSeed && !seeds.includes(keychainSeed)) {
        return decryptLegacyOAuthSecretMaterialWithSeed(params, keychainSeed);
    }
    if (process.platform === "darwin" &&
        params.allowKeychainPrompt === false &&
        params.env.VITEST !== "true" &&
        params.env.VITEST_WORKER_ID === undefined) {
        emitKeychainOnlyMigrationHintOnce(params.profileId);
    }
    return null;
}
let keychainOnlyMigrationHintEmitted = false;
function emitKeychainOnlyMigrationHintOnce(profileId) {
    if (keychainOnlyMigrationHintEmitted) {
        return;
    }
    keychainOnlyMigrationHintEmitted = true;
    authProfilesLog.warn("Legacy Codex OAuth credentials are stored only in macOS Keychain on this host. " +
        "Headless paths cannot prompt for Keychain access; run `openclaw doctor --fix` " +
        "from an interactive terminal to migrate them back to inline auth-profiles.json credentials.", { profileId });
}
export function loadLegacyOAuthSidecarMaterial(params) {
    const env = params.env ?? process.env;
    const raw = loadJsonFileThroughSymlink(resolveLegacyOAuthSidecarPath(params.ref, env));
    if (!isRecord(raw)) {
        return null;
    }
    if (raw.version !== LEGACY_OAUTH_SECRET_VERSION ||
        raw.profileId !== params.profileId ||
        raw.provider !== params.provider) {
        return null;
    }
    const encrypted = coerceLegacyOAuthEncryptedPayload(raw.encrypted);
    if (encrypted) {
        return decryptLegacyOAuthSecretMaterial({
            ref: params.ref,
            profileId: params.profileId,
            provider: params.provider,
            encrypted,
            env,
            allowKeychainPrompt: params.allowKeychainPrompt,
        });
    }
    return normalizeLegacyOAuthSecretMaterial(raw);
}
