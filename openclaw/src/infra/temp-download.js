// Creates private temporary workspaces for downloads.
import "./fs-safe-defaults.js";
import crypto from "node:crypto";
import path from "node:path";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { tempWorkspace } from "./private-temp-workspace.js";
import { resolvePreferredOpenClawTmpDir } from "./tmp-openclaw-dir.js";
const logger = createSubsystemLogger("infra:temp-download");
export { resolvePreferredOpenClawTmpDir } from "./tmp-openclaw-dir.js";
function resolveTempRoot(tmpDir) {
    return tmpDir ?? resolvePreferredOpenClawTmpDir();
}
function sanitizeTempPrefix(prefix) {
    const normalized = prefix.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return normalized || "tmp";
}
function sanitizeTempExtension(extension) {
    if (!extension) {
        return "";
    }
    const normalized = extension.startsWith(".") ? extension : `.${extension}`;
    const suffix = normalized.match(/[a-zA-Z0-9._-]+$/)?.[0] ?? "";
    const token = suffix.replace(/^[._-]+/, "");
    return token ? `.${token}` : "";
}
export function sanitizeTempFileName(fileName) {
    const base = path.basename(fileName).replace(/[^a-zA-Z0-9._-]+/g, "-");
    const normalized = base.replace(/^-+|-+$/g, "");
    return normalized || "download.bin";
}
/** Build a stable temp path shape while keeping caller-controlled text filename-safe. */
export function buildRandomTempFilePath(params) {
    const nowCandidate = params.now;
    const now = typeof nowCandidate === "number" && Number.isFinite(nowCandidate)
        ? Math.trunc(nowCandidate)
        : Date.now();
    const uuid = params.uuid?.trim() || crypto.randomUUID();
    return path.join(resolveTempRoot(params.tmpDir), `${sanitizeTempPrefix(params.prefix)}-${now}-${uuid}${sanitizeTempExtension(params.extension)}`);
}
function buildTempDownloadTarget(workspace, fileName) {
    const file = (nextName) => workspace.path(sanitizeTempFileName(nextName ?? fileName ?? "download.bin"));
    return {
        dir: workspace.dir,
        path: file(),
        file,
        cleanup: async () => {
            await workspace.cleanup();
        },
        [Symbol.asyncDispose]: workspace[Symbol.asyncDispose].bind(workspace),
    };
}
export async function createTempDownloadTarget(params) {
    const workspace = await tempWorkspace({
        rootDir: resolveTempRoot(params.tmpDir),
        prefix: sanitizeTempPrefix(params.prefix),
    });
    const target = buildTempDownloadTarget(workspace, params.fileName);
    const cleanup = async () => {
        try {
            await workspace.cleanup();
        }
        catch (err) {
            logger.warn(`temp-path cleanup failed: ${String(err)}`, { error: err });
        }
    };
    return {
        ...target,
        cleanup,
        [Symbol.asyncDispose]: cleanup,
    };
}
/** Run with a private temp download path and always attempt workspace cleanup. */
export async function withTempDownloadPath(params, fn) {
    const target = await createTempDownloadTarget(params);
    try {
        return await fn(target.path);
    }
    finally {
        await target.cleanup();
    }
}
