import path from "node:path";
import { isPathInside } from "../../infra/path-guards.js";
import { resolveOutboundMediaMaxBytes } from "../../media/configured-max-bytes.js";
import { resolveLocalMediaPath } from "../../media/local-media-path.js";
import { resolveOutboundAttachmentFromUrl } from "../../media/outbound-attachment.js";
export async function stageGatewayWorkspaceMedia(params) {
    const mediaUrls = params.mediaUrls;
    const workspaceRoots = params.workspaceMediaAccess?.localRoots ?? [];
    if (!mediaUrls?.length || workspaceRoots.length === 0) {
        return params.payload;
    }
    const maxBytes = resolveOutboundMediaMaxBytes({
        cfg: params.cfg,
        channel: params.channel,
        accountId: params.accountId,
    });
    const stagedMediaUrls = await Promise.all(mediaUrls.map(async (mediaUrl) => {
        const localPath = resolveLocalMediaPath(mediaUrl);
        if (!localPath ||
            !workspaceRoots.some((root) => isPathInside(path.resolve(root), path.resolve(localPath)))) {
            return mediaUrl;
        }
        return (await resolveOutboundAttachmentFromUrl(mediaUrl, maxBytes, {
            mediaAccess: params.mediaAccess,
        })).path;
    }));
    if (stagedMediaUrls.every((mediaUrl, index) => mediaUrl === mediaUrls[index])) {
        return params.payload;
    }
    const stagedAttachments = params.payload.attachments?.map((attachment, index) => {
        const stagedAttachment = { ...attachment, path: stagedMediaUrls[index] };
        delete stagedAttachment.url;
        delete stagedAttachment.mediaUrl;
        delete stagedAttachment.filePath;
        return stagedAttachment;
    });
    return {
        ...params.payload,
        mediaUrl: stagedMediaUrls[0],
        mediaUrls: stagedMediaUrls,
        ...(stagedAttachments ? { attachments: stagedAttachments } : {}),
    };
}
