// Doctor scanner for empty allowlist policies across configured channels and accounts.
import { asNullableRecord } from "@openclaw/normalization-core/record-coerce";
import { getDoctorChannelCapabilities, resolveDoctorChannelAccountIds, } from "../channel-capabilities.js";
import { hasAllowFromEntries } from "./allowlist.js";
import { collectEmptyAllowlistPolicyWarningsForAccount } from "./empty-allowlist-policy.js";
function isDisabledRecord(value) {
    return (Boolean(value && typeof value === "object" && !Array.isArray(value)) &&
        value.enabled === false);
}
/** Scan all configured channels/accounts for empty allowlist policy warnings. */
export function scanEmptyAllowlistPolicyWarnings(cfg, params) {
    const channels = cfg.channels;
    if (!channels || typeof channels !== "object") {
        return [];
    }
    const warnings = [];
    const checkAccount = (account, prefix, channelName, parent, options = {}) => {
        const accountDm = asNullableRecord(account.dm);
        const parentDm = asNullableRecord(parent?.dm);
        const dmPolicy = account.dmPolicy ??
            accountDm?.policy ??
            parent?.dmPolicy ??
            parentDm?.policy ??
            undefined;
        const effectiveAllowFrom = account.allowFrom ??
            parent?.allowFrom ??
            accountDm?.allowFrom ??
            parentDm?.allowFrom ??
            undefined;
        warnings.push(...collectEmptyAllowlistPolicyWarningsForAccount({
            account,
            channelName,
            cfg,
            doctorFixCommand: params.doctorFixCommand,
            parent,
            prefix,
            shouldSkipDefaultEmptyGroupAllowlistWarning: (context) => options.suppressGroupAllowlistWarning ||
                Boolean(params.shouldSkipDefaultEmptyGroupAllowlistWarning?.(context)),
        }));
        if (params.extraWarningsForAccount) {
            warnings.push(...params.extraWarningsForAccount({
                account,
                channelName,
                dmPolicy,
                effectiveAllowFrom,
                parent,
                prefix,
            }));
        }
    };
    for (const [channelName, channelConfig] of Object.entries(channels)) {
        if (!channelConfig || typeof channelConfig !== "object") {
            continue;
        }
        if (isDisabledRecord(channelConfig)) {
            continue;
        }
        const accounts = asNullableRecord(channelConfig.accounts);
        const activeAccounts = accounts
            ? Object.values(accounts).filter((account) => Boolean(account && typeof account === "object" && !isDisabledRecord(account)))
            : [];
        const accountIds = resolveDoctorChannelAccountIds(channelName, cfg, Object.keys(accounts ?? {}));
        const configuredAccountIds = new Set(accountIds?.configured);
        const hasImplicitActiveAccount = accountIds === undefined ||
            accountIds.runtime.some((accountId) => !configuredAccountIds.has(accountId));
        const suppressParentGroupAllowlistWarning = activeAccounts.length > 0 &&
            !hasImplicitActiveAccount &&
            channelConfig.groupPolicy === "allowlist" &&
            activeAccounts.every((account) => {
                const rawGroupAllowFrom = account.groupAllowFrom ??
                    channelConfig.groupAllowFrom;
                const groupAllowFrom = hasAllowFromEntries(rawGroupAllowFrom)
                    ? rawGroupAllowFrom
                    : undefined;
                if (hasAllowFromEntries(groupAllowFrom)) {
                    return true;
                }
                if (!getDoctorChannelCapabilities(channelName).groupAllowFromFallbackToAllowFrom) {
                    return false;
                }
                const accountDm = asNullableRecord(account.dm);
                const parentDm = asNullableRecord(channelConfig.dm);
                const effectiveAllowFrom = account.allowFrom ??
                    channelConfig.allowFrom ??
                    accountDm?.allowFrom ??
                    parentDm?.allowFrom ??
                    undefined;
                return hasAllowFromEntries(effectiveAllowFrom);
            });
        checkAccount(channelConfig, `channels.${channelName}`, channelName, undefined, {
            suppressGroupAllowlistWarning: suppressParentGroupAllowlistWarning,
        });
        if (!accounts) {
            continue;
        }
        for (const [accountId, account] of Object.entries(accounts)) {
            if (!account || typeof account !== "object") {
                continue;
            }
            if (isDisabledRecord(account)) {
                continue;
            }
            checkAccount(account, `channels.${channelName}.accounts.${accountId}`, channelName, channelConfig);
        }
    }
    return warnings;
}
