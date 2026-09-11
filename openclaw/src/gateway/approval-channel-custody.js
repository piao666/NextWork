import { getLoadedChannelPlugin, resolveChannelApprovalCapability, } from "../channels/plugins/index.js";
import { doesApprovalRequestSelectChannelAccount, } from "../infra/approval-request-account-binding.js";
export function prepareApprovalChannelCustody(params) {
    const channel = params.reviewer.channel.trim().toLowerCase();
    const accountId = params.reviewer.accountId.trim();
    const senderId = params.reviewer.senderId.trim();
    if (!channel || !accountId || !senderId) {
        return null;
    }
    const plugin = getLoadedChannelPlugin(channel);
    const capability = resolveChannelApprovalCapability(plugin);
    const authorizeActorAction = capability?.authorizeActorAction;
    if (!plugin || !authorizeActorAction) {
        return null;
    }
    const isActorAuthorized = (candidateAccountId) => authorizeActorAction({
        cfg: params.cfg,
        accountId: candidateAccountId,
        senderId,
        action: "approve",
        approvalKind: params.approvalKind,
    }).authorized;
    if (!isActorAuthorized(accountId)) {
        return null;
    }
    const eligibleAccountIds = plugin.config.listAccountIds(params.cfg).filter(isActorAuthorized);
    if (!eligibleAccountIds.includes(accountId)) {
        return null;
    }
    return {
        resolverId: `${channel}:${accountId}`,
        authorizes: (request) => doesApprovalRequestSelectChannelAccount({
            cfg: params.cfg,
            request,
            channel,
            accountId,
            defaultAccountId: plugin.config.defaultAccountId?.(params.cfg) ?? "",
            eligibleAccountIds,
        }),
    };
}
