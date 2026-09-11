// Doctor-only import of legacy channel pairing JSON into shared SQLite state.
import fs from "node:fs";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { CHANNEL_IDS } from "../channels/ids.js";
import { getPairingAdapter } from "../channels/plugins/pairing.js";
import { dedupePreserveOrder, resolveAllowFromAccountId, safeAccountKey, } from "../pairing/pairing-store-keys.js";
import { updateChannelPairingStateSnapshot } from "../pairing/pairing-store-sqlite.js";
import { DEFAULT_ACCOUNT_ID } from "../routing/session-key.js";
const PAIRING_SUFFIX = "-pairing.json";
const ALLOW_FROM_SUFFIX = "-allowFrom.json";
export function detectLegacyChannelPairingState(params) {
    let directoryEntries = [];
    try {
        directoryEntries = fs.readdirSync(params.sourceDir, { withFileTypes: true });
    }
    catch (err) {
        if (err.code !== "ENOENT") {
            throw err;
        }
    }
    const files = directoryEntries
        .filter((entry) => entry.isFile() &&
        (entry.name.endsWith(PAIRING_SUFFIX) || entry.name.endsWith(ALLOW_FROM_SUFFIX)))
        .map((entry) => entry.name)
        .toSorted();
    const pairedChannelIds = files
        .filter((filename) => filename.endsWith(PAIRING_SUFFIX))
        .map((filename) => filename.slice(0, -PAIRING_SUFFIX.length));
    const knownChannelIds = dedupePreserveOrder([
        ...CHANNEL_IDS,
        ...(params.configuredChannelIds ?? []),
        ...pairedChannelIds,
    ]).toSorted((left, right) => right.length - left.length || left.localeCompare(right));
    return {
        sourceDir: params.sourceDir,
        files,
        knownChannelIds,
        defaultAccountIds: { ...params.configuredDefaultAccountIds },
        accountIds: Object.fromEntries(Object.entries(params.configuredAccountIds ?? {}).map(([channel, accountIds]) => [
            channel,
            dedupePreserveOrder(accountIds.map((accountId) => resolveAllowFromAccountId(accountId))),
        ])),
        hasLegacy: files.length > 0,
    };
}
function parsePairingFilename(filename) {
    return filename.endsWith(PAIRING_SUFFIX)
        ? filename.slice(0, -PAIRING_SUFFIX.length)
        : null;
}
function findCaseFoldedAllowFromCollisions(filenames, knownChannelIds) {
    const firstFilenameByKey = new Map();
    const collisions = new Set();
    for (const filename of filenames) {
        if (!filename.endsWith(ALLOW_FROM_SUFFIX)) {
            continue;
        }
        const stem = filename.slice(0, -ALLOW_FROM_SUFFIX.length);
        for (const channel of knownChannelIds) {
            if (!stem.startsWith(`${channel}-`)) {
                continue;
            }
            const accountKey = stem.slice(channel.length + 1).toLowerCase();
            const collisionKey = `${channel}\0${accountKey}`;
            const firstFilename = firstFilenameByKey.get(collisionKey);
            if (firstFilename) {
                collisions.add(firstFilename);
                collisions.add(filename);
            }
            else {
                firstFilenameByKey.set(collisionKey, filename);
            }
        }
    }
    return collisions;
}
function parseAllowFromFilename(filename, knownChannelIds, defaultAccountIds, accountIds) {
    if (!filename.endsWith(ALLOW_FROM_SUFFIX)) {
        return null;
    }
    const stem = filename.slice(0, -ALLOW_FROM_SUFFIX.length);
    const targets = [];
    let hasAccountCollision = false;
    for (const channel of knownChannelIds) {
        if (stem === channel) {
            targets.push({
                channel: channel,
                accountId: normalizeOptionalString(defaultAccountIds[channel]) ?? DEFAULT_ACCOUNT_ID,
            });
            continue;
        }
        if (!stem.startsWith(`${channel}-`)) {
            continue;
        }
        const accountKey = stem.slice(channel.length + 1);
        // Fold case only: either side may contain punctuation that safe-key encoding would conflate.
        const matchingAccountIds = (accountIds[channel] ?? []).filter((accountId) => {
            try {
                safeAccountKey(accountId);
                if (accountId === DEFAULT_ACCOUNT_ID && accountKey !== DEFAULT_ACCOUNT_ID) {
                    return false;
                }
                return accountId.toLowerCase() === accountKey.toLowerCase();
            }
            catch {
                // One invalid configured candidate must not abort every legacy migration.
                // With no valid match, the source remains in place as unresolved below.
                return false;
            }
        });
        if (matchingAccountIds.length === 1 && matchingAccountIds[0]) {
            targets.push({ channel: channel, accountId: matchingAccountIds[0] });
        }
        else if (matchingAccountIds.length > 1) {
            hasAccountCollision = true;
        }
        else if (accountKey === DEFAULT_ACCOUNT_ID && CHANNEL_IDS.includes(channel)) {
            // "default" is canonical, so bundled `<channel>-default` files resolve without config.
            // Keep this on CHANNEL_IDS: knownChannelIds also includes configured and pairing-file ids.
            // After safeAccountKey finds no match, those other channels must remain unresolved.
            targets.push({ channel: channel, accountId: DEFAULT_ACCOUNT_ID });
        }
    }
    if (hasAccountCollision || targets.length > 1) {
        return { target: null, reason: "ambiguous" };
    }
    return targets[0] ? { target: targets[0] } : { target: null, reason: "unresolved" };
}
function normalizeLegacyPairingRequest(value) {
    if (!isRecord(value)) {
        return null;
    }
    const id = normalizeOptionalString(value.id);
    const code = normalizeOptionalString(value.code);
    const createdAt = normalizeOptionalString(value.createdAt);
    const lastSeenAt = normalizeOptionalString(value.lastSeenAt) ?? createdAt;
    if (!id || !code || !createdAt || !lastSeenAt) {
        return null;
    }
    const meta = isRecord(value.meta)
        ? Object.fromEntries(Object.entries(value.meta)
            .map(([key, entry]) => [key, normalizeOptionalString(entry) ?? ""])
            .filter(([, entry]) => Boolean(entry)))
        : undefined;
    return { id, code, createdAt, lastSeenAt, ...(meta && Object.keys(meta).length ? { meta } : {}) };
}
function readLegacyPairingRequests(filePath) {
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        if (!isRecord(parsed) || !Array.isArray(parsed.requests)) {
            return null;
        }
        return parsed.requests.flatMap((entry) => {
            const request = normalizeLegacyPairingRequest(entry);
            return request ? [request] : [];
        });
    }
    catch {
        return null;
    }
}
function normalizeAllowEntry(channel, value) {
    const raw = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
    if (!raw || raw === "*") {
        return "";
    }
    let adapter;
    try {
        adapter = getPairingAdapter(channel);
    }
    catch {
        // Doctor must preserve an unknown/external channel's ids even when its runtime is not loaded.
        adapter = null;
    }
    const normalized = adapter?.normalizeAllowEntry ? adapter.normalizeAllowEntry(raw) : raw;
    const entry = normalizeOptionalString(normalized) ?? "";
    return entry === "*" ? "" : entry;
}
function readLegacyAllowFrom(filePath, channel) {
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
        const values = Array.isArray(parsed)
            ? parsed
            : isRecord(parsed) && Array.isArray(parsed.allowFrom)
                ? parsed.allowFrom
                : null;
        if (!values) {
            return null;
        }
        return dedupePreserveOrder(values.map((value) => normalizeAllowEntry(channel, value)).filter(Boolean));
    }
    catch {
        return null;
    }
}
function mergePairingRequests(current, legacy) {
    const merged = current.slice();
    const keys = new Set(current.map((request) => `${resolveAllowFromAccountId(request.meta?.accountId)}\0${request.id}`));
    for (const request of legacy) {
        const key = `${resolveAllowFromAccountId(request.meta?.accountId)}\0${request.id}`;
        if (!keys.has(key)) {
            keys.add(key);
            merged.push(request);
        }
    }
    return merged;
}
function removeImportedSource(filePath, warnings) {
    try {
        fs.rmSync(filePath, { force: true });
        return true;
    }
    catch (err) {
        warnings.push(`Imported legacy channel pairing state but failed removing ${filePath}: ${String(err)}`);
        return false;
    }
}
export function migrateLegacyChannelPairingState(params) {
    const changes = [];
    const warnings = [];
    const caseFoldedCollisions = findCaseFoldedAllowFromCollisions(params.detected.files, params.detected.knownChannelIds);
    for (const filename of params.detected.files) {
        const filePath = path.join(params.detected.sourceDir, filename);
        const pairingChannel = parsePairingFilename(filename);
        if (pairingChannel) {
            const requests = readLegacyPairingRequests(filePath);
            if (!requests) {
                warnings.push(`Legacy channel pairing file unreadable; left in place at ${filePath}`);
                continue;
            }
            updateChannelPairingStateSnapshot(pairingChannel, params.env, (state) => {
                state.requests = mergePairingRequests(state.requests, requests);
            });
            removeImportedSource(filePath, warnings);
            changes.push(`Migrated ${requests.length} ${pairingChannel} pairing request(s) → shared SQLite state`);
            continue;
        }
        const allowTarget = parseAllowFromFilename(filename, params.detected.knownChannelIds, params.detected.defaultAccountIds, params.detected.accountIds);
        if (!allowTarget) {
            continue;
        }
        const hasCaseFoldedCollision = caseFoldedCollisions.has(filename);
        if (hasCaseFoldedCollision || !allowTarget.target) {
            const reason = hasCaseFoldedCollision || allowTarget.reason === "ambiguous" ? "ambiguous" : "unresolved";
            warnings.push(`Legacy channel allowFrom channel/account is ${reason}; left in place at ${filePath}`);
            continue;
        }
        const entries = readLegacyAllowFrom(filePath, allowTarget.target.channel);
        if (!entries) {
            warnings.push(`Legacy channel allowFrom file unreadable; left in place at ${filePath}`);
            continue;
        }
        const accountId = resolveAllowFromAccountId(allowTarget.target.accountId);
        updateChannelPairingStateSnapshot(allowTarget.target.channel, params.env, (state) => {
            state.allowFrom ??= {};
            state.allowFrom[accountId] = dedupePreserveOrder([
                ...(state.allowFrom[accountId] ?? []),
                ...entries,
            ]);
        });
        removeImportedSource(filePath, warnings);
        changes.push(`Migrated ${entries.length} ${allowTarget.target.channel}/${accountId} allowFrom entr${entries.length === 1 ? "y" : "ies"} → shared SQLite state`);
    }
    return { changes, warnings };
}
