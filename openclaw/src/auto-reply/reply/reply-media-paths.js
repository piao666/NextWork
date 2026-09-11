// Resolves media paths from reply payloads into runtime attachment metadata.
import path from "node:path";
import { mediaKindFromMime } from "@openclaw/media-core/constants";
import { basenameFromAnyPath } from "@openclaw/media-core/file-name";
import { isPassThroughRemoteMediaSource } from "@openclaw/media-core/media-source-url";
import { mimeTypeFromFilePath } from "@openclaw/media-core/mime";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { resolveSendableOutboundReplyParts } from "openclaw/plugin-sdk/reply-payload";
import { resolveSessionAgentId } from "../../agents/agent-scope.js";
import { resolvePathFromInput, toRelativeWorkspacePath } from "../../agents/path-policy.js";
import { assertMediaNotDataUrl, resolveAllowedManagedMediaPath, resolveSandboxedMediaSource, } from "../../agents/sandbox-paths.js";
import { ensureSandboxWorkspaceForSession } from "../../agents/sandbox.js";
import { logVerbose } from "../../globals.js";
import { sanitizeUntrustedFileName } from "../../infra/fs-safe-advanced.js";
import { FsSafeError } from "../../infra/fs-safe.js";
import { resolveOutboundMediaMaxBytes } from "../../media/configured-max-bytes.js";
import { HostReadMediaTypeError, LocalMediaAccessError } from "../../media/local-media-access.js";
import { resolveOutboundAttachmentFromUrl } from "../../media/outbound-attachment.js";
import { resolveAgentScopedOutboundMediaAccess } from "../../media/read-capability.js";
import { appendReplyMediaFailures, copyReplyPayloadMetadata, getReplyPayloadMetadata, setReplyPayloadMetadata, } from "../reply-payload.js";
const FILE_URL_RE = /^file:/i;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HAS_FILE_EXT_RE = /\.\w{1,10}$/;
const MAX_FAILURE_LABEL_LENGTH = 180;
function resolveReplyMediaFailureLabel(media, index) {
    const trimmed = media.trim();
    let source = trimmed;
    if (SCHEME_RE.test(trimmed)) {
        try {
            source = new URL(trimmed).pathname;
        }
        catch {
            // Fall through to path-style basename handling for malformed sources.
        }
    }
    const basename = basenameFromAnyPath(source).trim();
    const fallback = `Attachment ${index + 1}`;
    return truncateUtf16Safe(sanitizeUntrustedFileName(basename, fallback) || fallback, MAX_FAILURE_LABEL_LENGTH);
}
function resolveReplyMediaFailureKind(media) {
    const kind = mediaKindFromMime(mimeTypeFromFilePath(media));
    return kind === "image" || kind === "audio" || kind === "video" ? kind : "document";
}
function resolveReplyMediaFailureCode(error) {
    let current = error;
    // Media loaders wrap filesystem/policy errors; bound cause traversal so malformed cycles fail safe.
    for (let depth = 0; current instanceof Error && depth < 4; depth += 1) {
        if ((current instanceof LocalMediaAccessError && current.code === "not-found") ||
            (current instanceof FsSafeError && current.code === "not-found")) {
            return "file-not-found";
        }
        if (current instanceof HostReadMediaTypeError ||
            (current instanceof LocalMediaAccessError && current.code === "unsupported-media-type")) {
            return "unsupported-format";
        }
        current = current.cause;
    }
    return "delivery-failed";
}
function createReplyMediaFailure(media, index, error) {
    const mimeType = mimeTypeFromFilePath(media);
    return {
        code: resolveReplyMediaFailureCode(error),
        kind: resolveReplyMediaFailureKind(media),
        label: resolveReplyMediaFailureLabel(media, index),
        ...(mimeType ? { mimeType } : {}),
    };
}
function isLikelyLocalMediaSource(media) {
    return (FILE_URL_RE.test(media) ||
        media.startsWith("/") ||
        media.startsWith("./") ||
        media.startsWith("../") ||
        media.startsWith("~") ||
        WINDOWS_DRIVE_RE.test(media) ||
        media.startsWith("\\\\") ||
        (!SCHEME_RE.test(media) &&
            (media.includes("/") || media.includes("\\") || HAS_FILE_EXT_RE.test(media))));
}
function getPayloadMediaList(payload) {
    return resolveSendableOutboundReplyParts(payload).mediaUrls;
}
export function createReplyMediaPathNormalizer(params) {
    // Prefer an explicit agentId so callers without a resolved sessionKey (e.g.
    // `openclaw agent --deliver` with `--reply-channel/--reply-to`) still get
    // the stricter agent-scoped file-read policy applied during staging.
    const agentId = params.agentId ??
        (params.sessionKey
            ? resolveSessionAgentId({ sessionKey: params.sessionKey, config: params.cfg })
            : undefined);
    const maxBytes = resolveOutboundMediaMaxBytes({
        cfg: params.cfg,
        channel: params.messageProvider,
        accountId: params.accountId,
    });
    const explicitSandboxRoot = params.sandboxRoot?.trim();
    let sandboxWorkspacePromise = explicitSandboxRoot
        ? Promise.resolve({
            root: explicitSandboxRoot,
            containerWorkdir: params.sandboxContainerWorkdir,
        })
        : undefined;
    const persistedMediaBySource = new Map();
    const resolveSandboxWorkspace = async () => {
        if (!sandboxWorkspacePromise) {
            sandboxWorkspacePromise = ensureSandboxWorkspaceForSession({
                config: params.cfg,
                sessionKey: params.sessionKey,
                workspaceDir: params.workspaceDir,
            }).then((sandbox) => sandbox
                ? { root: sandbox.workspaceDir, containerWorkdir: sandbox.containerWorkdir }
                : undefined);
        }
        return await sandboxWorkspacePromise;
    };
    const resolveMediaAccessForSource = (media) => resolveAgentScopedOutboundMediaAccess({
        cfg: params.cfg,
        agentId,
        workspaceDir: params.workspaceDir,
        mediaSources: [media],
        mediaAccess: params.mediaAccess,
        workspaceMediaAccess: params.workspaceMediaAccess,
        sessionKey: params.sessionKey,
        messageProvider: params.sessionKey ? undefined : params.messageProvider,
        accountId: params.accountId,
        requesterSenderId: params.requesterSenderId,
        requesterSenderName: params.requesterSenderName,
        requesterSenderUsername: params.requesterSenderUsername,
        requesterSenderE164: params.requesterSenderE164,
        groupId: params.groupId,
        groupChannel: params.groupChannel,
        groupSpace: params.groupSpace,
    });
    const persistLocalReplyMedia = async (media) => {
        if (!isLikelyLocalMediaSource(media)) {
            return { path: media };
        }
        const managedMediaPath = await resolveAllowedManagedMediaPath(media);
        if (managedMediaPath) {
            return {
                path: managedMediaPath,
                contentType: mimeTypeFromFilePath(managedMediaPath),
            };
        }
        const cached = persistedMediaBySource.get(media);
        if (cached) {
            return await cached;
        }
        const persistPromise = resolveOutboundAttachmentFromUrl(media, maxBytes, {
            mediaAccess: resolveMediaAccessForSource(media),
        })
            .then((saved) => ({
            ...saved,
            contentType: saved.contentType ?? mimeTypeFromFilePath(media) ?? "application/octet-stream",
        }))
            .catch((err) => {
            persistedMediaBySource.delete(media);
            throw err;
        });
        persistedMediaBySource.set(media, persistPromise);
        return await persistPromise;
    };
    const resolveWorkspaceRelativeMedia = (media) => {
        const relativeWorkspacePath = toRelativeWorkspacePath(params.workspaceDir, media, {
            cwd: params.workspaceDir,
        });
        return resolvePathFromInput(relativeWorkspacePath, params.workspaceDir);
    };
    const resolveAbsoluteWorkspaceMedia = (media) => {
        if (FILE_URL_RE.test(media) || (!path.isAbsolute(media) && !WINDOWS_DRIVE_RE.test(media))) {
            return undefined;
        }
        try {
            return resolveWorkspaceRelativeMedia(media);
        }
        catch {
            return undefined;
        }
    };
    const normalizeMediaSource = async (raw) => {
        const media = raw.trim();
        if (!media) {
            return { mediaUrl: media, trustedLocalMedia: false };
        }
        assertMediaNotDataUrl(media);
        if (isPassThroughRemoteMediaSource(media)) {
            return { mediaUrl: media, trustedLocalMedia: false };
        }
        const absoluteWorkspaceMedia = resolveAbsoluteWorkspaceMedia(media);
        if (absoluteWorkspaceMedia) {
            const persisted = await persistLocalReplyMedia(absoluteWorkspaceMedia);
            return {
                mediaUrl: persisted.path,
                trustedLocalMedia: true,
                fileName: path.basename(absoluteWorkspaceMedia),
                ...(persisted.contentType ? { mimeType: persisted.contentType } : {}),
            };
        }
        const isRelativeLocalMedia = isLikelyLocalMediaSource(media) &&
            !FILE_URL_RE.test(media) &&
            !media.startsWith("~") &&
            !path.isAbsolute(media) &&
            !WINDOWS_DRIVE_RE.test(media);
        const sandboxWorkspace = await resolveSandboxWorkspace();
        if (sandboxWorkspace) {
            let sandboxResolvedMedia;
            try {
                sandboxResolvedMedia = await resolveSandboxedMediaSource({
                    media,
                    sandboxRoot: sandboxWorkspace.root,
                    containerWorkdir: sandboxWorkspace.containerWorkdir,
                });
            }
            catch (err) {
                if (FILE_URL_RE.test(media)) {
                    throw new Error("Host-local MEDIA file URLs are blocked in normal replies. Use a safe path or the message tool.", { cause: err });
                }
                throw err;
            }
            const persisted = await persistLocalReplyMedia(sandboxResolvedMedia);
            return {
                mediaUrl: persisted.path,
                trustedLocalMedia: true,
                fileName: path.basename(sandboxResolvedMedia),
                ...(persisted.contentType ? { mimeType: persisted.contentType } : {}),
            };
        }
        if (isRelativeLocalMedia) {
            const workspaceMedia = resolveWorkspaceRelativeMedia(media);
            const persisted = await persistLocalReplyMedia(workspaceMedia);
            return {
                mediaUrl: persisted.path,
                trustedLocalMedia: true,
                fileName: path.basename(workspaceMedia),
                ...(persisted.contentType ? { mimeType: persisted.contentType } : {}),
            };
        }
        if (!isLikelyLocalMediaSource(media)) {
            return { mediaUrl: media, trustedLocalMedia: false };
        }
        if (FILE_URL_RE.test(media)) {
            throw new Error("Host-local MEDIA file URLs are blocked in normal replies. Use a safe path or the message tool.");
        }
        const persisted = await persistLocalReplyMedia(media);
        return {
            mediaUrl: persisted.path,
            trustedLocalMedia: true,
            fileName: path.basename(media),
            ...(persisted.contentType ? { mimeType: persisted.contentType } : {}),
        };
    };
    return async (payload) => {
        const mediaList = getPayloadMediaList(payload);
        if (mediaList.length === 0) {
            return payload;
        }
        const normalizedMedia = [];
        const normalizedAttachments = [];
        const seen = new Set();
        let hasTrustedLocalMedia = payload.trustedLocalMedia === true;
        const mediaFailures = [];
        for (const [mediaIndex, media] of mediaList.entries()) {
            let normalized;
            try {
                normalized = await normalizeMediaSource(media);
            }
            catch (err) {
                mediaFailures.push(createReplyMediaFailure(media, mediaIndex, err));
                logVerbose(`dropping blocked reply media ${media}: ${String(err)}`);
                continue;
            }
            if (!normalized.mediaUrl || seen.has(normalized.mediaUrl)) {
                continue;
            }
            seen.add(normalized.mediaUrl);
            normalizedMedia.push(normalized.mediaUrl);
            hasTrustedLocalMedia ||= normalized.trustedLocalMedia;
            const existingAttachment = payload.attachments?.[mediaIndex] ?? {};
            normalizedAttachments.push({
                ...existingAttachment,
                ...(normalized.fileName && !existingAttachment.name ? { name: normalized.fileName } : {}),
                ...(normalized.mimeType && !existingAttachment.mimeType
                    ? { mimeType: normalized.mimeType }
                    : {}),
                ...(normalized.trustedLocalMedia ? { trustedLocalMedia: true } : {}),
            });
        }
        const text = appendReplyMediaFailures(payload.text, mediaFailures);
        const previousMediaFailures = getReplyPayloadMetadata(payload)?.assistantMediaFailures ?? [];
        const assistantMediaFailures = [...previousMediaFailures, ...mediaFailures];
        if (normalizedMedia.length === 0) {
            const normalized = copyReplyPayloadMetadata(payload, {
                ...payload,
                text,
                mediaUrl: undefined,
                mediaUrls: undefined,
            });
            return mediaFailures.length === 0
                ? normalized
                : setReplyPayloadMetadata(normalized, { assistantMediaFailures });
        }
        const normalized = copyReplyPayloadMetadata(payload, {
            ...payload,
            text,
            mediaUrl: normalizedMedia[0],
            mediaUrls: normalizedMedia,
            ...(normalizedAttachments.some((attachment) => Object.keys(attachment).length > 0)
                ? { attachments: normalizedAttachments }
                : {}),
            ...(hasTrustedLocalMedia ? { trustedLocalMedia: true } : {}),
        });
        return mediaFailures.length === 0
            ? normalized
            : setReplyPayloadMetadata(normalized, { assistantMediaFailures });
    };
}
export function createReplyMediaContext(params) {
    return {
        normalizePayload: createReplyMediaPathNormalizer(params),
    };
}
