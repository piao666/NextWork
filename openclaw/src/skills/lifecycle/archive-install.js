// Archive install helpers extract and validate skill archives during installation.
import path from "node:path";
import { formatErrorMessage } from "../../infra/errors.js";
import { pathExists } from "../../infra/fs-safe.js";
import { withExtractedArchiveRoot } from "../../infra/install-flow.js";
import { installPackageDir } from "../../infra/install-package-dir.js";
import { resolveSafeInstallDir } from "../../infra/install-safe-path.js";
import { evaluateSkillInstallPolicy, } from "../../plugins/install-security-scan.js";
import { dispatchCommittedSkillChangeBestEffort, hasCommittedSkillChangeHooks, resolveCommittedSkillChangeSource, snapshotCommittedSkillArtifactBestEffort, } from "./skill-change-hook.js";
const VALID_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
const DEFAULT_SKILL_ARCHIVE_ROOT_MARKERS = ["SKILL.md"];
/** Accepted root marker names for ClawHub skill archive uploads. */
export const CLAWHUB_SKILL_ARCHIVE_ROOT_MARKERS = [
    "SKILL.md",
    "skill.md",
    "skills.md",
    "SKILL.MD",
];
function hasNonAscii(value) {
    for (const char of value) {
        if (char.charCodeAt(0) > 0x7f) {
            return true;
        }
    }
    return false;
}
/** Normalizes a tracked slug without accepting traversal or path separators. */
export function normalizeTrackedSkillSlug(raw) {
    const slug = raw.trim();
    if (!slug || slug.includes("/") || slug.includes("\\") || slug.includes("..")) {
        throw new Error(`Invalid skill slug: ${raw}`);
    }
    return slug;
}
export function validateRequestedSkillSlug(raw) {
    const slug = normalizeTrackedSkillSlug(raw);
    if (hasNonAscii(slug) || !VALID_SLUG_PATTERN.test(slug)) {
        throw new Error(`Invalid skill slug: ${raw}`);
    }
    return slug;
}
export function resolveWorkspaceSkillInstallDir(workspaceDir, slug) {
    const skillsDir = path.join(path.resolve(workspaceDir), "skills");
    const target = resolveSafeInstallDir({
        baseDir: skillsDir,
        id: slug,
        invalidNameMessage: "invalid skill target path",
    });
    if (!target.ok) {
        throw new Error(target.error);
    }
    return target.path;
}
function installFailure(error, failureKind) {
    return { ok: false, error, failureKind };
}
async function hasSkillArchiveRoot(rootDir, rootMarkers) {
    for (const candidate of rootMarkers) {
        if (await pathExists(path.join(rootDir, candidate))) {
            return true;
        }
    }
    return false;
}
function scanBlockedFailureKind(blocked) {
    return blocked.code === "security_scan_failed" ? "unavailable" : "invalid-request";
}
const TRANSIENT_ARCHIVE_ERROR_PATTERNS = [
    "enoent",
    "enospc",
    "eio",
    "eacces",
    "eperm",
    "ebusy",
    "emfile",
    "enfile",
    "timeout",
    "timed out",
];
function archiveFailureKind(error) {
    const lower = error.toLowerCase();
    if (lower.startsWith("failed to install skill:")) {
        return "unavailable";
    }
    for (const pattern of TRANSIENT_ARCHIVE_ERROR_PATTERNS) {
        if (lower.includes(pattern)) {
            return "unavailable";
        }
    }
    return "invalid-request";
}
export async function installExtractedSkillRoot(params) {
    try {
        if (!(await hasSkillArchiveRoot(params.extractedRoot, params.rootMarkers ?? DEFAULT_SKILL_ARCHIVE_ROOT_MARKERS))) {
            return installFailure("archive is missing SKILL.md", "invalid-request");
        }
        let targetDir;
        try {
            targetDir = resolveWorkspaceSkillInstallDir(params.workspaceDir, params.slug);
        }
        catch (err) {
            return installFailure(formatErrorMessage(err), "invalid-request");
        }
        const targetExists = await pathExists(targetDir);
        const effectiveMode = params.mode === "update" && targetExists ? "update" : "install";
        if (params.mode === "install" && targetExists) {
            return installFailure(`Skill already exists at ${targetDir}. Re-run with force/update.`, "invalid-request");
        }
        const changeSource = resolveCommittedSkillChangeSource(params.policy?.origin.type);
        const sourceVersionValue = params.policy?.origin.version ?? params.policy?.origin.commit ?? undefined;
        const sourceVersion = typeof sourceVersionValue === "string" || typeof sourceVersionValue === "number"
            ? String(sourceVersionValue)
            : undefined;
        const shouldDispatchChange = hasCommittedSkillChangeHooks();
        const before = shouldDispatchChange && effectiveMode === "update"
            ? await snapshotCommittedSkillArtifactBestEffort({
                skillDir: targetDir,
                skillKey: params.slug,
                source: changeSource,
                logger: params.logger,
            })
            : undefined;
        if (params.policy) {
            const scanResult = await evaluateSkillInstallPolicy({
                config: params.policy.config,
                onInstallPolicyWarning: params.policy.onInstallPolicyWarning,
                installId: params.policy.installId ?? "archive",
                logger: params.logger ?? {},
                origin: params.policy.origin,
                requestedSpecifier: params.policy.requestedSpecifier,
                source: params.policy.source,
                mode: effectiveMode,
                skillName: params.slug,
                sourceDir: params.extractedRoot,
            });
            if (scanResult?.blocked) {
                return installFailure(scanResult.blocked.reason, scanBlockedFailureKind(scanResult.blocked));
            }
        }
        const onAfterBackup = params.onAfterBackup;
        let backupBlocked = false;
        const install = await installPackageDir({
            sourceDir: params.extractedRoot,
            targetDir,
            mode: effectiveMode,
            timeoutMs: params.timeoutMs ?? 120000,
            logger: params.logger,
            copyErrorPrefix: "failed to install skill",
            hasDeps: false,
            depsLogMessage: "",
            ...(onAfterBackup
                ? {
                    afterBackup: async (backupDir) => {
                        const blocked = await onAfterBackup(backupDir);
                        backupBlocked = Boolean(blocked);
                        return blocked ? { ok: false, error: blocked } : { ok: true };
                    },
                }
                : {}),
        });
        if (!install.ok) {
            return installFailure(install.error, backupBlocked ? "invalid-request" : "unavailable");
        }
        if (shouldDispatchChange) {
            const after = await snapshotCommittedSkillArtifactBestEffort({
                skillDir: targetDir,
                skillKey: params.slug,
                source: changeSource,
                sourceVersion,
                logger: params.logger,
            });
            await dispatchCommittedSkillChangeBestEffort({
                action: effectiveMode === "update" ? "updated" : "created",
                source: changeSource,
                workspaceDir: params.workspaceDir,
                before,
                after,
                logger: params.logger,
            });
        }
        return { ok: true, targetDir };
    }
    catch (err) {
        return installFailure(formatErrorMessage(err), "unavailable");
    }
}
export async function installSkillArchiveFromPath(params) {
    const result = await withExtractedArchiveRoot({
        archivePath: params.archivePath,
        tempDirPrefix: "openclaw-skill-archive-",
        timeoutMs: params.timeoutMs ?? 120000,
        logger: params.logger,
        rootMarkers: ["SKILL.md"],
        onExtracted: async (rootDir) => await installExtractedSkillRoot({
            workspaceDir: params.workspaceDir,
            slug: params.slug,
            extractedRoot: rootDir,
            mode: params.force ? "update" : "install",
            timeoutMs: params.timeoutMs,
            logger: params.logger,
            policy: params.policy,
        }),
    });
    if (!result.ok) {
        const error = result.error.includes("unexpected archive layout")
            ? "archive is missing SKILL.md"
            : result.error;
        const failureKind = "failureKind" in result &&
            (result.failureKind === "invalid-request" || result.failureKind === "unavailable")
            ? result.failureKind
            : archiveFailureKind(error);
        return installFailure(error, failureKind);
    }
    return result;
}
