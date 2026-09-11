import fsSync from "node:fs";
import path from "node:path";
import { normalizeOptionalString as normalizeOptionalStringValue } from "@openclaw/normalization-core/string-coerce";
import { CLAWHUB_SKILLS_SH_REF_PREFIX, CLAWHUB_SKILLS_SH_TRUST_STATE, } from "../../infra/clawhub-skills.js";
import { formatErrorMessage } from "../../infra/errors.js";
import { readJsonIfExists, tryReadJson, writeJson } from "../../infra/json-files.js";
import { normalizeTrackedSkillSlug, validateRequestedSkillSlug } from "./archive-install.js";
export { normalizeOptionalStringValue };
const DOT_DIR = ".clawhub";
const LEGACY_DOT_DIR = ".clawdhub";
const CLAWHUB_OWNER_HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{0,38}[a-z0-9])?$/;
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
function metadataPaths(rootDir, filename) {
    return [path.join(rootDir, DOT_DIR, filename), path.join(rootDir, LEGACY_DOT_DIR, filename)];
}
function normalizeClawHubOwnerHandle(raw) {
    const ownerHandle = raw.trim().toLowerCase();
    if (!CLAWHUB_OWNER_HANDLE_PATTERN.test(ownerHandle)) {
        throw new Error(`Invalid ClawHub owner handle: ${raw}`);
    }
    return ownerHandle;
}
export function parseRequestedClawHubSkillRef(raw) {
    const value = raw.trim();
    if (value.startsWith("skills-sh/")) {
        throw new Error(`Invalid skills.sh skill reference: ${raw}`);
    }
    if (value.startsWith(CLAWHUB_SKILLS_SH_REF_PREFIX)) {
        const parts = value.slice(CLAWHUB_SKILLS_SH_REF_PREFIX.length).split("/");
        if (parts.length !== 3) {
            throw new Error(`Invalid skills.sh skill reference: ${raw}`);
        }
        const [owner, repo, slug] = parts;
        if (!owner ||
            !repo ||
            !slug ||
            !GITHUB_OWNER_PATTERN.test(owner) ||
            !GITHUB_REPO_PATTERN.test(repo) ||
            repo === "." ||
            repo === "..") {
            throw new Error(`Invalid skills.sh skill reference: ${raw}`);
        }
        return {
            slug: validateRequestedSkillSlug(slug),
            requestedReference: value,
            trustState: CLAWHUB_SKILLS_SH_TRUST_STATE,
        };
    }
    if (!value.startsWith("@")) {
        return { slug: validateRequestedSkillSlug(value) };
    }
    const parts = value.slice(1).split("/");
    if (parts.length !== 2) {
        throw new Error(`Invalid ClawHub skill reference: ${raw}`);
    }
    const [owner, slug] = parts;
    if (!owner || !slug) {
        throw new Error(`Invalid ClawHub skill reference: ${raw}`);
    }
    return {
        ownerHandle: normalizeClawHubOwnerHandle(owner),
        slug: validateRequestedSkillSlug(slug),
    };
}
export function formatClawHubSkillRef(ref) {
    return ref.ownerHandle ? `@${ref.ownerHandle}/${ref.slug}` : ref.slug;
}
export function normalizeStoredRegistry(registry) {
    const trimmed = registry.trim();
    return trimmed.replace(/\/+$/, "") || trimmed;
}
export function normalizeGitHubCommitSegment(raw) {
    const commit = normalizeOptionalStringValue(raw);
    return commit && /^[0-9a-f]{40}$/i.test(commit) ? commit : undefined;
}
function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
}
export function normalizeDownloadedArtifactLock(raw) {
    if (!raw || typeof raw !== "object") {
        return undefined;
    }
    const candidate = raw;
    if ((candidate.kind === "archive" || candidate.kind === "clawpack") &&
        isNonEmptyString(candidate.sha256) &&
        isNonEmptyString(candidate.integrity)) {
        return { kind: candidate.kind, sha256: candidate.sha256, integrity: candidate.integrity };
    }
    return undefined;
}
export function normalizeSkillFileLock(raw) {
    if (!raw || typeof raw !== "object") {
        return undefined;
    }
    const candidate = raw;
    return isNonEmptyString(candidate.path) && isNonEmptyString(candidate.sha256)
        ? { path: candidate.path, sha256: candidate.sha256 }
        : undefined;
}
function normalizeClawHubSkillOrigin(raw) {
    if (raw?.version !== 1 ||
        !isNonEmptyString(raw.registry) ||
        !isNonEmptyString(raw.slug) ||
        !isNonEmptyString(raw.installedVersion) ||
        typeof raw.installedAt !== "number") {
        return null;
    }
    const sourceUrl = normalizeOptionalStringValue(raw.sourceUrl);
    const ownerHandleRaw = normalizeOptionalStringValue(raw.ownerHandle);
    let ownerHandle;
    if (ownerHandleRaw) {
        try {
            ownerHandle = normalizeClawHubOwnerHandle(ownerHandleRaw);
        }
        catch {
            return null;
        }
    }
    const requestedReferenceRaw = normalizeOptionalStringValue(raw.requestedReference);
    let requestedReference;
    let trustState;
    if (requestedReferenceRaw) {
        try {
            const parsed = parseRequestedClawHubSkillRef(requestedReferenceRaw);
            if (!parsed.requestedReference || parsed.slug !== raw.slug) {
                return null;
            }
            requestedReference = parsed.requestedReference;
            const rawTrustState = normalizeOptionalStringValue(raw.trustState);
            if (rawTrustState !== CLAWHUB_SKILLS_SH_TRUST_STATE) {
                return null;
            }
            trustState = CLAWHUB_SKILLS_SH_TRUST_STATE;
        }
        catch {
            return null;
        }
    }
    else if (raw.trustState !== undefined) {
        return null;
    }
    const artifact = normalizeDownloadedArtifactLock(raw.artifact);
    const skillFile = normalizeSkillFileLock(raw.skillFile);
    const fileTreeSha256 = normalizeOptionalStringValue(raw.fileTreeSha256);
    return {
        version: 1,
        registry: normalizeStoredRegistry(raw.registry),
        slug: raw.slug,
        ...(ownerHandle ? { ownerHandle } : {}),
        ...(requestedReference ? { requestedReference } : {}),
        ...(trustState ? { trustState } : {}),
        installedVersion: raw.installedVersion,
        installedAt: raw.installedAt,
        ...(sourceUrl ? { sourceUrl } : {}),
        ...(artifact ? { artifact } : {}),
        ...(skillFile ? { skillFile } : {}),
        ...(fileTreeSha256 ? { fileTreeSha256 } : {}),
    };
}
export async function readClawHubSkillsLockfile(workspaceDir) {
    for (const candidate of metadataPaths(workspaceDir, "lock.json")) {
        try {
            const raw = await tryReadJson(candidate);
            if (raw?.version === 1 && raw.skills && typeof raw.skills === "object") {
                return { version: 1, skills: raw.skills };
            }
        }
        catch {
            // ignore
        }
    }
    return { version: 1, skills: {} };
}
export async function writeClawHubSkillsLockfile(workspaceDir, lockfile) {
    await writeJson(path.join(workspaceDir, DOT_DIR, "lock.json"), lockfile, {
        trailingNewline: true,
    });
}
function readJsonIfExistsSync(candidate) {
    try {
        return { exists: true, value: JSON.parse(fsSync.readFileSync(candidate, "utf8")) };
    }
    catch (err) {
        if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") {
            return { exists: false };
        }
        throw err;
    }
}
export function readClawHubSkillsLockfileStatusSync(workspaceDir) {
    for (const candidate of metadataPaths(workspaceDir, "lock.json")) {
        try {
            const read = readJsonIfExistsSync(candidate);
            if (!read.exists) {
                continue;
            }
            const raw = read.value;
            return raw?.version === 1 && raw.skills && typeof raw.skills === "object"
                ? { kind: "found", path: candidate, lock: { version: 1, skills: raw.skills } }
                : {
                    kind: "malformed",
                    path: candidate,
                    error: "expected version 1 lockfile with skills",
                };
        }
        catch (err) {
            return { kind: "malformed", path: candidate, error: formatErrorMessage(err) };
        }
    }
    return { kind: "missing" };
}
function originResult(raw, candidate) {
    const origin = normalizeClawHubSkillOrigin(raw);
    return origin
        ? { kind: "found", origin, path: candidate }
        : {
            kind: "malformed",
            path: candidate,
            error: "expected version 1 origin with registry, slug, installedVersion, and installedAt",
        };
}
export async function readClawHubSkillOrigin(skillDir) {
    for (const candidate of metadataPaths(skillDir, "origin.json")) {
        try {
            const origin = normalizeClawHubSkillOrigin(await tryReadJson(candidate));
            if (origin) {
                return origin;
            }
        }
        catch {
            // ignore
        }
    }
    return null;
}
export function readClawHubSkillOriginStatusSync(skillDir) {
    for (const candidate of metadataPaths(skillDir, "origin.json")) {
        try {
            const read = readJsonIfExistsSync(candidate);
            if (read.exists) {
                return originResult(read.value, candidate);
            }
        }
        catch (err) {
            return { kind: "malformed", path: candidate, error: formatErrorMessage(err) };
        }
    }
    return { kind: "missing" };
}
export async function readClawHubSkillOriginStrict(skillDir) {
    for (const candidate of metadataPaths(skillDir, "origin.json")) {
        try {
            const raw = await readJsonIfExists(candidate);
            if (raw) {
                return originResult(raw, candidate);
            }
        }
        catch (err) {
            return { kind: "malformed", path: candidate, error: formatErrorMessage(err) };
        }
    }
    return { kind: "missing" };
}
export async function writeClawHubSkillOrigin(skillDir, origin) {
    await writeJson(path.join(skillDir, DOT_DIR, "origin.json"), origin, { trailingNewline: true });
}
export async function readTrackedClawHubSkillSlugs(workspaceDir) {
    return Object.keys((await readClawHubSkillsLockfile(workspaceDir)).skills).toSorted();
}
export async function untrackClawHubSkill(workspaceDir, slug) {
    const trackedSlug = normalizeTrackedSkillSlug(slug);
    const lock = await readClawHubSkillsLockfile(workspaceDir);
    const previous = lock.skills[trackedSlug];
    if (!previous) {
        return async () => undefined;
    }
    delete lock.skills[trackedSlug];
    await writeClawHubSkillsLockfile(workspaceDir, lock);
    return async () => {
        const current = await readClawHubSkillsLockfile(workspaceDir);
        if (current.skills[trackedSlug]) {
            throw new Error(`Skill ${JSON.stringify(trackedSlug)} was retracked during rollback.`);
        }
        current.skills[trackedSlug] = previous;
        await writeClawHubSkillsLockfile(workspaceDir, current);
    };
}
