// Channel inbound root helpers resolve media roots for channel-delivered files.
import { normalizeOptionalLowercaseString } from "@openclaw/normalization-core/string-coerce";
import { loadBundledPluginPublicArtifactModuleSync } from "../plugins/public-surface-loader.js";
function loadChannelMediaContractApi(channelId, resolver) {
    try {
        // Media-root resolution must stay a narrow artifact load, not full channel bootstrap.
        const loaded = loadBundledPluginPublicArtifactModuleSync({
            dirName: channelId,
            artifactBasename: "media-contract-api.js",
        });
        if (typeof loaded[resolver] === "function") {
            return loaded;
        }
        return undefined;
    }
    catch (error) {
        if (!(error instanceof Error &&
            error.message.startsWith("Unable to resolve bundled plugin public surface "))) {
            throw error;
        }
    }
    return undefined;
}
function findChannelMediaContractApi(channelId, resolver) {
    const normalized = normalizeOptionalLowercaseString(channelId);
    if (!normalized) {
        return undefined;
    }
    return loadChannelMediaContractApi(normalized, resolver);
}
/** Resolves local inbound attachment roots from the channel named in a message context. */
export function resolveChannelInboundAttachmentRoots(params) {
    return resolveChannelInboundAttachmentRootsForChannel({
        cfg: params.cfg,
        channelId: params.ctx.Surface ?? params.ctx.Provider,
        accountId: params.ctx.AccountId,
    });
}
/** Resolves local inbound attachment roots for callers that already know the channel id. */
export function resolveChannelInboundAttachmentRootsForChannel(params) {
    const contractApi = findChannelMediaContractApi(params.channelId, "resolveInboundAttachmentRoots");
    if (contractApi?.resolveInboundAttachmentRoots) {
        return contractApi.resolveInboundAttachmentRoots({
            cfg: params.cfg,
            accountId: params.accountId ?? undefined,
        });
    }
    return undefined;
}
/** Resolves remote staging roots for inbound channel attachments without loading full channel code. */
export function resolveChannelRemoteInboundAttachmentRoots(params) {
    const contractApi = findChannelMediaContractApi(params.ctx.Surface ?? params.ctx.Provider, "resolveRemoteInboundAttachmentRoots");
    if (contractApi?.resolveRemoteInboundAttachmentRoots) {
        return contractApi.resolveRemoteInboundAttachmentRoots({
            cfg: params.cfg,
            accountId: params.ctx.AccountId,
        });
    }
    return undefined;
}
