// Stages inbound media into sandbox workspaces before agent execution.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isInboundPathAllowed } from "@openclaw/media-core/inbound-path-policy";
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { sliceUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { assertSandboxPath } from "../../agents/sandbox-paths.js";
import { ensureSandboxWorkspaceForSession } from "../../agents/sandbox.js";
import { slugifySessionKey } from "../../agents/sandbox/shared.js";
import { logVerbose } from "../../globals.js";
import { root as fsRoot, FsSafeError, readLocalFileSafely } from "../../infra/fs-safe.js";
import { safeFileURLToPath } from "../../infra/local-file-access.js";
import { normalizeScpRemoteHost, normalizeScpRemotePath } from "../../infra/scp-host.js";
import { resolvePreferredOpenClawTmpDir } from "../../infra/tmp-openclaw-dir.js";
import { resolveChannelRemoteInboundAttachmentRoots } from "../../media/channel-inbound-roots.js";
import { normalizeMediaFacts } from "../../media/media-facts.js";
import { resolveInboundMediaReference } from "../../media/media-reference.js";
import { ensureStagedInputDirectory, stagedInputDirectory, stagedInputFileName, } from "../../media/staged-inputs.js";
import { getMediaDir } from "../../media/store.js";
import { runCommandWithTimeout } from "../../process/exec.js";
import { CONFIG_DIR } from "../../utils.js";
/** Maximum size of one file copied into an agent sandbox or staging workspace. */
export const SANDBOX_MEDIA_MAX_BYTES = 50 * 1024 * 1024;
const SCP_STDERR_TAIL_CHARS = 16384;
const EMPTY_STAGE_RESULT = { staged: new Map() };
export async function stageSandboxMedia(params) {
    const { ctx, sessionCtx, cfg, sessionKey, workspaceDir } = params;
    const media = normalizeMediaFacts(ctx.media);
    const pathEntries = media.flatMap((fact, index) => {
        const mediaPath = normalizeOptionalString(fact.path);
        return mediaPath ? [{ index, path: mediaPath }] : [];
    });
    if (pathEntries.length === 0 || !sessionKey) {
        return EMPTY_STAGE_RESULT;
    }
    const forceRemoteCache = ctx.MediaRemoteHost && params.remoteMediaMode === "cache";
    const sandbox = forceRemoteCache
        ? null
        : await ensureSandboxWorkspaceForSession({
            config: cfg,
            sessionKey,
            workspaceDir,
        });
    // For remote attachments without sandbox, use ~/.openclaw/media (not agent workspace for privacy).
    // Managed local inbound refs are already in OpenClaw's media store; when no sandbox is
    // active, copy them into the runner workspace so host-mode shell/doc readers get a path.
    const remoteMediaCacheDir = ctx.MediaRemoteHost
        ? path.join(CONFIG_DIR, "media", "remote-cache", slugifySessionKey(sessionKey))
        : null;
    const effectiveWorkspaceDir = sandbox?.workspaceDir ?? remoteMediaCacheDir ?? workspaceDir;
    if (!effectiveWorkspaceDir) {
        return EMPTY_STAGE_RESULT;
    }
    await fs.mkdir(effectiveWorkspaceDir, { recursive: true });
    const remoteAttachmentRoots = ctx.MediaRemoteHost
        ? (resolveChannelRemoteInboundAttachmentRoots({ cfg, ctx }) ?? [])
        : [];
    const usedNames = new Set();
    const staged = new Map();
    const stagedUrlAliases = new Set();
    const inputDirectory = stagedInputDirectory(crypto.randomUUID());
    let stagingReady = false;
    for (const entry of pathEntries) {
        const source = await resolveStageableMediaSource(entry.path);
        if (!source) {
            continue;
        }
        const allowed = await isAllowedSourcePath({
            source: source.physicalPath,
            mediaRemoteHost: ctx.MediaRemoteHost,
            remoteAttachmentRoots,
        });
        if (!allowed) {
            continue;
        }
        const fileName = allocateStagedFileName(source.pathForFileName, usedNames);
        const stageIntoSandboxMediaDir = Boolean(sandbox);
        const relativeDest = path.join(inputDirectory, fileName);
        const dest = path.join(effectiveWorkspaceDir, relativeDest);
        try {
            if (!stagingReady) {
                await ensureStagedInputDirectory(effectiveWorkspaceDir, inputDirectory);
                stagingReady = true;
            }
            if (ctx.MediaRemoteHost) {
                await stageRemoteFileIntoRoot({
                    remoteHost: ctx.MediaRemoteHost,
                    remotePath: source.physicalPath,
                    rootDir: effectiveWorkspaceDir,
                    relativeDestPath: relativeDest,
                    maxBytes: SANDBOX_MEDIA_MAX_BYTES,
                });
            }
            else {
                const copySource = await fs.realpath(source.physicalPath).catch(() => source.physicalPath);
                await stageLocalFileIntoRoot({
                    sourcePath: copySource,
                    rootDir: effectiveWorkspaceDir,
                    relativeDestPath: relativeDest,
                    maxBytes: SANDBOX_MEDIA_MAX_BYTES,
                });
            }
        }
        catch (err) {
            if (err instanceof FsSafeError && err.code === "too-large") {
                console.warn(`Inbound media staging skipped for ${fileName}: ${err.message}`);
            }
            else {
                logVerbose(`Failed to stage inbound media path ${source.physicalPath}: ${String(err)}`);
            }
            continue;
        }
        // For sandbox use relative path, for remote cache use absolute path
        const stagedPath = stageIntoSandboxMediaDir ? toPosixRelativePath(relativeDest) : dest;
        staged.set(entry.index, stagedPath);
        if (await isUrlAliasForStagedSource({
            url: media[entry.index]?.url,
            sourcePath: entry.path,
            source,
            mediaRemoteHost: ctx.MediaRemoteHost,
        })) {
            stagedUrlAliases.add(entry.index);
        }
    }
    if (staged.size === 0) {
        return { staged };
    }
    const nextMedia = [...media];
    for (const [index, stagedPath] of staged) {
        const fact = nextMedia[index];
        if (fact) {
            nextMedia[index] = {
                ...fact,
                path: stagedPath,
                ...(stagedUrlAliases.has(index) ? { url: stagedPath } : {}),
                workspaceDir: effectiveWorkspaceDir,
                staged: true,
            };
        }
    }
    applyStagedMediaContext(ctx, nextMedia);
    if (sessionCtx !== ctx) {
        applyStagedMediaContext(sessionCtx, nextMedia);
    }
    return { staged };
}
async function isUrlAliasForStagedSource(params) {
    const url = normalizeOptionalString(params.url);
    if (!url) {
        return false;
    }
    if (url === params.sourcePath) {
        return true;
    }
    const sourceAbsolutePath = resolveAbsolutePath(params.sourcePath);
    const urlAbsolutePath = resolveAbsolutePath(url);
    if (sourceAbsolutePath &&
        urlAbsolutePath &&
        path.normalize(sourceAbsolutePath) === path.normalize(urlAbsolutePath)) {
        return true;
    }
    // Non-identical remote references belong to the remote host; resolving them
    // against local storage could rewrite an unrelated local file by accident.
    if (params.mediaRemoteHost) {
        return false;
    }
    const urlSource = await resolveStageableMediaSource(url);
    if (!urlSource) {
        return false;
    }
    const [sourceIdentity, urlIdentity] = await Promise.all([
        resolveLocalSourceIdentity(params.source.physicalPath),
        resolveLocalSourceIdentity(urlSource.physicalPath),
    ]);
    return sourceIdentity === urlIdentity;
}
async function resolveLocalSourceIdentity(sourcePath) {
    return await fs.realpath(sourcePath).catch(() => path.resolve(sourcePath));
}
function applyStagedMediaContext(ctx, media) {
    ctx.media = media;
}
function toPosixRelativePath(filePath) {
    return filePath.split(path.sep).join(path.posix.sep);
}
async function resolveStageableMediaSource(value) {
    const raw = value.trim();
    if (!raw) {
        return null;
    }
    const inboundReference = await resolveInboundMediaReference(raw).catch(() => null);
    if (inboundReference) {
        return {
            pathForFileName: inboundReference.physicalPath,
            physicalPath: inboundReference.physicalPath,
        };
    }
    const source = resolveAbsolutePath(raw);
    return source
        ? {
            pathForFileName: source,
            physicalPath: source,
        }
        : null;
}
async function stageLocalFileIntoRoot(params) {
    const root = await fsRoot(params.rootDir);
    const source = await readLocalFileSafely({
        filePath: params.sourcePath,
        maxBytes: params.maxBytes,
    });
    await root.create(params.relativeDestPath, source.buffer);
}
async function stageRemoteFileIntoRoot(params) {
    const tmpRoot = resolvePreferredOpenClawTmpDir();
    await fs.mkdir(tmpRoot, { recursive: true });
    const tmpDir = await fs.mkdtemp(path.join(tmpRoot, "stage-sandbox-media-"));
    const tmpPath = path.join(tmpDir, "download");
    try {
        await scpFile(params.remoteHost, params.remotePath, tmpPath);
        await stageLocalFileIntoRoot({
            sourcePath: tmpPath,
            rootDir: params.rootDir,
            relativeDestPath: params.relativeDestPath,
            maxBytes: params.maxBytes,
        });
    }
    finally {
        await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => { });
    }
}
function resolveAbsolutePath(value) {
    let resolved = value.trim();
    if (!resolved) {
        return null;
    }
    if (/^file:/iu.test(resolved)) {
        try {
            resolved = safeFileURLToPath(resolved);
        }
        catch {
            return null;
        }
    }
    if (!path.isAbsolute(resolved)) {
        return null;
    }
    return resolved;
}
async function isAllowedSourcePath(params) {
    if (params.mediaRemoteHost) {
        if (!isInboundPathAllowed({
            filePath: params.source,
            roots: params.remoteAttachmentRoots,
        })) {
            logVerbose(`Blocking remote media staging from disallowed attachment path: ${params.source}`);
            return false;
        }
        return true;
    }
    const inboundReference = await resolveInboundMediaReference(params.source).catch(() => null);
    if (inboundReference) {
        return true;
    }
    const mediaDir = getMediaDir();
    const canonicalMediaDir = await fs.realpath(mediaDir).catch(() => mediaDir);
    if (!isInboundPathAllowed({
        filePath: params.source,
        roots: [mediaDir, canonicalMediaDir],
    })) {
        logVerbose(`Blocking attempt to stage media from outside media directory: ${params.source}`);
        return false;
    }
    try {
        const canonicalSource = await fs.realpath(params.source).catch(() => params.source);
        await assertSandboxPath({
            filePath: canonicalSource,
            cwd: canonicalMediaDir,
            root: canonicalMediaDir,
        });
        return true;
    }
    catch {
        logVerbose(`Blocking attempt to stage media from outside media directory: ${params.source}`);
        return false;
    }
}
function allocateStagedFileName(source, usedNames) {
    const baseName = stagedInputFileName(path.basename(source));
    const parsed = path.parse(baseName);
    let fileName = baseName;
    let suffix = 1;
    while (usedNames.has(fileName)) {
        fileName = `${parsed.name}-${suffix}${parsed.ext}`;
        suffix += 1;
    }
    usedNames.add(fileName);
    return fileName;
}
async function scpFile(remoteHost, remotePath, localPath) {
    const safeRemoteHost = normalizeScpRemoteHost(remoteHost);
    if (!safeRemoteHost) {
        throw new Error("invalid remote host for SCP");
    }
    const safeRemotePath = normalizeScpRemotePath(remotePath);
    if (!safeRemotePath) {
        throw new Error("invalid remote path for SCP");
    }
    const result = await runCommandWithTimeout([
        "scp",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "--",
        `${safeRemoteHost}:${safeRemotePath}`,
        localPath,
    ], {
        // Four UTF-8 bytes per code point preserves enough data for the existing
        // UTF-16 diagnostic tail contract without retaining unbounded stderr.
        maxOutputBytes: { stdout: 1, stderr: SCP_STDERR_TAIL_CHARS * 4 },
    });
    if (result.code !== 0) {
        const stderr = appendScpStderrTail("", result.stderr).trim();
        throw new Error(`scp failed (${result.code}): ${stderr}`);
    }
}
function appendScpStderrTail(current, chunk, maxChars = SCP_STDERR_TAIL_CHARS) {
    const combined = `${current}${chunk}`;
    if (combined.length <= maxChars) {
        return combined;
    }
    return sliceUtf16Safe(combined, Math.max(0, combined.length - maxChars));
}
if (process.env.VITEST || process.env.NODE_ENV === "test") {
    globalThis[Symbol.for("openclaw.stageSandboxMediaTestApi")] = {
        scpFile,
    };
}
