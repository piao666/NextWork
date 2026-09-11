/**
 * Channel config-write policy facade.
 *
 * Applies shared config write authorization to concrete OpenClaw channel config.
 */
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { authorizeConfigWriteShared, canBypassConfigWritePolicyShared, formatConfigWriteDeniedMessageShared, resolveConfigWriteTargetFromPathShared, resolveExplicitConfigWriteTargetShared, } from "./config-write-policy-shared.js";
function isInternalConfigWriteMessageChannel(channel) {
    return normalizeLowercaseStringOrEmpty(channel) === "webchat";
}
/**
 * Authorizes a channel config write under origin and target policy.
 */
export function authorizeConfigWrite(params) {
    return authorizeConfigWriteShared(params);
}
/**
 * Resolves an explicit channel/account scope into a config write target.
 */
export function resolveExplicitConfigWriteTarget(scope) {
    return resolveExplicitConfigWriteTargetShared(scope);
}
/**
 * Infers the channel config write target from a config path.
 */
export function resolveConfigWriteTargetFromPath(path) {
    return resolveConfigWriteTargetFromPathShared({
        path,
        normalizeChannelId: (raw) => normalizeLowercaseStringOrEmpty(raw),
    });
}
/**
 * Checks whether a gateway client can bypass channel config write policy.
 */
export function canBypassConfigWritePolicy(params) {
    return canBypassConfigWritePolicyShared({
        ...params,
        isInternalMessageChannel: isInternalConfigWriteMessageChannel,
    });
}
/**
 * Formats the user-facing denial message for a blocked channel config write.
 */
export function formatConfigWriteDeniedMessage(params) {
    return formatConfigWriteDeniedMessageShared(params);
}
