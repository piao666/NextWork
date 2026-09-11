/**
 * Channel config adapter and DM-access helpers for plugin setup.
 *
 * Not part of the config-schema facade trio despite the similar name: those
 * export Zod schema builders, while this subpath owns config CRUD adapters,
 * config-write authorization, and DM access/policy resolution for accounts.
 */
import { normalizeStringEntries } from "../../packages/normalization-core/src/string-normalization.js";
import { deleteAccountFromConfigSection as deleteAccountFromConfigSectionInSection, setAccountEnabledInConfigSection as setAccountEnabledInConfigSectionInSection, } from "../channels/plugins/config-helpers.js";
import { resolveChannelConfigWritesShared, } from "../channels/plugins/config-write-policy-shared.js";
import { buildAccountScopedDmSecurityPolicy } from "../channels/plugins/helpers.js";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "../routing/session-key.js";
export { clearAccountFieldsFromConfigSection } from "../channels/plugins/config-helpers.js";
export { ensureOpenDmPolicyAllowFromWildcard, normalizeChannelDmPolicy, normalizeLegacyDmAliases, resolveChannelDmAccess, resolveChannelDmAllowFrom, resolveChannelDmPolicy, setCanonicalDmAllowFrom, } from "../channels/plugins/dm-access.js";
/** Returns whether config writes are enabled for a channel/account target. */
export function resolveChannelConfigWrites(params) {
    return resolveChannelConfigWritesShared(params);
}
export { authorizeConfigWrite, canBypassConfigWritePolicy, formatConfigWriteDeniedMessage, } from "../channels/plugins/config-writes.js";
/** Coerce mixed allowlist config values into plain strings without trimming or deduping. */
export function mapAllowFromEntries(allowFrom) {
    return (allowFrom ?? []).map((entry) => String(entry));
}
/** Normalize user-facing allowlist entries the same way config and doctor flows expect. */
export function formatTrimmedAllowFromEntries(allowFrom) {
    return normalizeStringEntries(allowFrom);
}
/** Collapse nullable config scalars into a trimmed optional string. */
export function resolveOptionalConfigString(value) {
    if (value == null) {
        return undefined;
    }
    const normalized = String(value).trim();
    return normalized || undefined;
}
/** Adapt `{ cfg, accountId }` accessors to callback sites that pass positional args. */
export function adaptScopedAccountAccessor(accessor) {
    return (cfg, accountId) => accessor({ cfg, accountId });
}
/** Build the shared allowlist/default target adapter surface for account-scoped channel configs. */
export function createScopedAccountConfigAccessors(params) {
    const base = {
        resolveAllowFrom({ cfg, accountId }) {
            return mapAllowFromEntries(params.resolveAllowFrom(params.resolveAccount({ cfg: cfg, accountId })));
        },
        formatAllowFrom({ allowFrom }) {
            return params.formatAllowFrom(allowFrom);
        },
    };
    if (!params.resolveDefaultTo) {
        return base;
    }
    return {
        ...base,
        resolveDefaultTo({ cfg, accountId }) {
            return resolveOptionalConfigString(params.resolveDefaultTo?.(params.resolveAccount({ cfg: cfg, accountId })));
        },
    };
}
function createNamedAccountConfigBase(params) {
    return {
        listAccountIds(cfg) {
            return params.listAccountIds(cfg);
        },
        resolveAccount(cfg, accountId) {
            return params.resolveAccount(cfg, accountId);
        },
        inspectAccount: params.inspectAccount
            ? (cfg, accountId) => params.inspectAccount?.(cfg, accountId)
            : undefined,
        defaultAccountId(cfg) {
            return params.defaultAccountId(cfg);
        },
        setAccountEnabled({ cfg, accountId, enabled }) {
            return params.setAccountEnabled({
                cfg,
                accountId: normalizeAccountId(accountId),
                enabled,
            });
        },
        deleteAccount({ cfg, accountId }) {
            return params.deleteAccount({
                cfg,
                accountId: normalizeAccountId(accountId),
            });
        },
    };
}
function createChannelConfigAdapterFromBase(params) {
    return {
        ...params.base,
        ...createScopedAccountConfigAccessors({
            // Read-only accessors prefer a lighter projection over runtime account setup.
            resolveAccount: params.resolveAccessorAccount ?? params.resolveAccountForAccessors,
            resolveAllowFrom: params.resolveAllowFrom,
            formatAllowFrom: params.formatAllowFrom,
            resolveDefaultTo: params.resolveDefaultTo,
        }),
    };
}
/** Build the common CRUD/config helpers for channels that store multiple named accounts. */
export function createScopedChannelConfigBase(params) {
    return createNamedAccountConfigBase({
        listAccountIds: params.listAccountIds,
        resolveAccount: params.resolveAccount,
        inspectAccount: params.inspectAccount,
        defaultAccountId: params.defaultAccountId,
        setAccountEnabled({ cfg, accountId, enabled }) {
            return setAccountEnabledInConfigSectionInSection({
                cfg,
                sectionKey: params.sectionKey,
                accountId,
                enabled,
                allowTopLevel: params.allowTopLevel ?? true,
            });
        },
        deleteAccount({ cfg, accountId }) {
            return deleteAccountFromConfigSectionInSection({
                cfg,
                sectionKey: params.sectionKey,
                accountId,
                clearBaseFields: params.clearBaseFields,
            });
        },
    });
}
/** Build the full shared config adapter for account-scoped channels with allowlist/default target accessors. */
export function createScopedChannelConfigAdapter(params) {
    return createChannelConfigAdapterFromBase({
        base: createScopedChannelConfigBase({
            sectionKey: params.sectionKey,
            listAccountIds: params.listAccountIds,
            resolveAccount: params.resolveAccount,
            inspectAccount: params.inspectAccount,
            defaultAccountId: params.defaultAccountId,
            clearBaseFields: params.clearBaseFields,
            allowTopLevel: params.allowTopLevel,
        }),
        resolveAccessorAccount: params.resolveAccessorAccount,
        resolveAccountForAccessors({ cfg, accountId }) {
            return params.resolveAccount(cfg, accountId);
        },
        resolveAllowFrom: params.resolveAllowFrom,
        formatAllowFrom: params.formatAllowFrom,
        resolveDefaultTo: params.resolveDefaultTo,
    });
}
function setTopLevelChannelEnabledInConfigSection(params) {
    const section = params.cfg.channels?.[params.sectionKey];
    return {
        ...params.cfg,
        channels: {
            ...params.cfg.channels,
            [params.sectionKey]: {
                ...section,
                enabled: params.enabled,
            },
        },
    };
}
function removeTopLevelChannelConfigSection(params) {
    const nextChannels = { ...params.cfg.channels };
    delete nextChannels[params.sectionKey];
    const nextCfg = { ...params.cfg };
    if (Object.keys(nextChannels).length > 0) {
        nextCfg.channels = nextChannels;
    }
    else {
        delete nextCfg.channels;
    }
    return nextCfg;
}
function clearTopLevelChannelConfigFields(params) {
    const section = params.cfg.channels?.[params.sectionKey];
    if (!section) {
        return params.cfg;
    }
    const nextSection = { ...section };
    for (const field of params.clearBaseFields) {
        delete nextSection[field];
    }
    return {
        ...params.cfg,
        channels: {
            ...params.cfg.channels,
            [params.sectionKey]: nextSection,
        },
    };
}
/** Build CRUD/config helpers for top-level single-account channels. */
export function createTopLevelChannelConfigBase(params) {
    return {
        listAccountIds(cfg) {
            return params.listAccountIds?.(cfg) ?? [DEFAULT_ACCOUNT_ID];
        },
        resolveAccount(cfg) {
            return params.resolveAccount(cfg);
        },
        inspectAccount: params.inspectAccount
            ? (cfg) => params.inspectAccount?.(cfg)
            : undefined,
        defaultAccountId(cfg) {
            return params.defaultAccountId?.(cfg) ?? DEFAULT_ACCOUNT_ID;
        },
        setAccountEnabled({ cfg, enabled }) {
            return setTopLevelChannelEnabledInConfigSection({
                cfg: cfg,
                sectionKey: params.sectionKey,
                enabled,
            });
        },
        deleteAccount({ cfg }) {
            return params.deleteMode === "clear-fields"
                ? clearTopLevelChannelConfigFields({
                    cfg: cfg,
                    sectionKey: params.sectionKey,
                    clearBaseFields: params.clearBaseFields ?? [],
                })
                : removeTopLevelChannelConfigSection({
                    cfg: cfg,
                    sectionKey: params.sectionKey,
                });
        },
    };
}
/** Build the full shared config adapter for top-level single-account channels with allowlist/default target accessors. */
export function createTopLevelChannelConfigAdapter(params) {
    return createChannelConfigAdapterFromBase({
        base: createTopLevelChannelConfigBase({
            sectionKey: params.sectionKey,
            resolveAccount: params.resolveAccount,
            listAccountIds: params.listAccountIds,
            defaultAccountId: params.defaultAccountId,
            inspectAccount: params.inspectAccount,
            deleteMode: params.deleteMode,
            clearBaseFields: params.clearBaseFields,
        }),
        resolveAccessorAccount: params.resolveAccessorAccount,
        resolveAccountForAccessors({ cfg }) {
            return params.resolveAccount(cfg);
        },
        resolveAllowFrom: params.resolveAllowFrom,
        formatAllowFrom: params.formatAllowFrom,
        resolveDefaultTo: params.resolveDefaultTo,
    });
}
/** Build CRUD/config helpers for channels where the default account lives at channel root and named accounts live under `accounts`. */
export function createHybridChannelConfigBase(params) {
    return createNamedAccountConfigBase({
        listAccountIds: params.listAccountIds,
        resolveAccount: params.resolveAccount,
        inspectAccount: params.inspectAccount,
        defaultAccountId: params.defaultAccountId,
        setAccountEnabled({ cfg, accountId, enabled }) {
            if (normalizeAccountId(accountId) === DEFAULT_ACCOUNT_ID) {
                return setTopLevelChannelEnabledInConfigSection({
                    cfg,
                    sectionKey: params.sectionKey,
                    enabled,
                });
            }
            return setAccountEnabledInConfigSectionInSection({
                cfg,
                sectionKey: params.sectionKey,
                accountId,
                enabled,
            });
        },
        deleteAccount({ cfg, accountId }) {
            if (normalizeAccountId(accountId) === DEFAULT_ACCOUNT_ID &&
                params.preserveSectionOnDefaultDelete) {
                // Some hybrid channels keep non-account config at the root, so deleting
                // default account credentials must clear only account-owned fields.
                return clearTopLevelChannelConfigFields({
                    cfg,
                    sectionKey: params.sectionKey,
                    clearBaseFields: params.clearBaseFields,
                });
            }
            return deleteAccountFromConfigSectionInSection({
                cfg,
                sectionKey: params.sectionKey,
                accountId,
                clearBaseFields: params.clearBaseFields,
            });
        },
    });
}
/** Build the full shared config adapter for hybrid channels with allowlist/default target accessors. */
export function createHybridChannelConfigAdapter(params) {
    return createChannelConfigAdapterFromBase({
        base: createHybridChannelConfigBase({
            sectionKey: params.sectionKey,
            listAccountIds: params.listAccountIds,
            resolveAccount: params.resolveAccount,
            inspectAccount: params.inspectAccount,
            defaultAccountId: params.defaultAccountId,
            clearBaseFields: params.clearBaseFields,
            preserveSectionOnDefaultDelete: params.preserveSectionOnDefaultDelete,
        }),
        resolveAccessorAccount: params.resolveAccessorAccount,
        resolveAccountForAccessors({ cfg, accountId }) {
            return params.resolveAccount(cfg, accountId);
        },
        resolveAllowFrom: params.resolveAllowFrom,
        formatAllowFrom: params.formatAllowFrom,
        resolveDefaultTo: params.resolveDefaultTo,
    });
}
/** Convert account-specific DM security fields into the shared runtime policy resolver shape. */
export function createScopedDmSecurityResolver(params) {
    return ({ cfg, accountId, account, }) => {
        const access = params.resolveAccess?.({ cfg, accountId, account });
        return buildAccountScopedDmSecurityPolicy({
            cfg,
            channelKey: params.channelKey,
            accountId,
            fallbackAccountId: params.resolveFallbackAccountId?.(account) ?? account.accountId,
            policy: access?.dmPolicy ?? params.resolvePolicy(account),
            allowFrom: access?.allowFrom ?? params.resolveAllowFrom(account) ?? [],
            defaultPolicy: params.defaultPolicy,
            allowFromPathSuffix: params.allowFromPathSuffix,
            policyPathSuffix: params.policyPathSuffix,
            approveChannelId: params.approveChannelId,
            approveHint: params.approveHint,
            normalizeEntry: params.normalizeEntry,
            classifyEntryAuthentication: params.classifyEntryAuthentication,
            inheritSharedDefaultsFromDefaultAccount: params.inheritSharedDefaultsFromDefaultAccount,
        });
    };
}
export { buildAccountScopedDmSecurityPolicy };
