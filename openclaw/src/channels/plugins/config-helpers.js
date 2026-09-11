import { DEFAULT_ACCOUNT_ID } from "../../routing/session-key.js";
function isConfiguredSecretValue(value) {
    if (typeof value === "string") {
        return value.trim().length > 0;
    }
    return Boolean(value);
}
/**
 * Updates an account enabled flag in a channel config section.
 */
export function setAccountEnabledInConfigSection(params) {
    const accountKey = params.accountId || DEFAULT_ACCOUNT_ID;
    const channels = params.cfg.channels;
    const base = channels?.[params.sectionKey];
    const hasAccounts = Boolean(base?.accounts);
    if (params.allowTopLevel && accountKey === DEFAULT_ACCOUNT_ID && !hasAccounts) {
        // Legacy single-account sections store enabled at the channel root until accounts exist.
        return {
            ...params.cfg,
            channels: {
                ...params.cfg.channels,
                [params.sectionKey]: {
                    ...base,
                    enabled: params.enabled,
                },
            },
        };
    }
    const baseAccounts = base?.accounts ?? {};
    const existing = baseAccounts[accountKey] ?? {};
    return {
        ...params.cfg,
        channels: {
            ...params.cfg.channels,
            [params.sectionKey]: {
                ...base,
                accounts: {
                    ...baseAccounts,
                    [accountKey]: {
                        ...existing,
                        enabled: params.enabled,
                    },
                },
            },
        },
    };
}
/**
 * Deletes one account from a channel config section, pruning empty channel/accounts objects.
 */
export function deleteAccountFromConfigSection(params) {
    const accountKey = params.accountId || DEFAULT_ACCOUNT_ID;
    const channels = params.cfg.channels;
    const base = channels?.[params.sectionKey];
    if (!base) {
        return params.cfg;
    }
    const baseAccounts = base.accounts && typeof base.accounts === "object" ? { ...base.accounts } : undefined;
    if (accountKey !== DEFAULT_ACCOUNT_ID) {
        const accounts = baseAccounts ? { ...baseAccounts } : {};
        delete accounts[accountKey];
        return {
            ...params.cfg,
            channels: {
                ...params.cfg.channels,
                [params.sectionKey]: {
                    ...base,
                    accounts: Object.keys(accounts).length ? accounts : undefined,
                },
            },
        };
    }
    if (baseAccounts && Object.keys(baseAccounts).length > 0) {
        delete baseAccounts[accountKey];
        const baseRecord = { ...base };
        // Deleting the default account can also clear root-level credential fields that represented
        // the legacy default account.
        for (const field of params.clearBaseFields ?? []) {
            if (field in baseRecord) {
                baseRecord[field] = undefined;
            }
        }
        return {
            ...params.cfg,
            channels: {
                ...params.cfg.channels,
                [params.sectionKey]: {
                    ...baseRecord,
                    accounts: Object.keys(baseAccounts).length ? baseAccounts : undefined,
                },
            },
        };
    }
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
/**
 * Clears selected fields from one account entry and reports whether configured data was removed.
 */
export function clearAccountEntryFields(params) {
    const accountKey = params.accountId || DEFAULT_ACCOUNT_ID;
    const baseAccounts = params.accounts && typeof params.accounts === "object" ? { ...params.accounts } : undefined;
    if (!baseAccounts || !(accountKey in baseAccounts)) {
        return { nextAccounts: baseAccounts, changed: false, cleared: false };
    }
    const entry = baseAccounts[accountKey];
    if (!entry || typeof entry !== "object") {
        return { nextAccounts: baseAccounts, changed: false, cleared: false };
    }
    const nextEntry = { ...entry };
    const hasAnyField = params.fields.some((field) => field in nextEntry);
    if (!hasAnyField) {
        return { nextAccounts: baseAccounts, changed: false, cleared: false };
    }
    const isValueSet = params.isValueSet ?? isConfiguredSecretValue;
    let cleared = Boolean(params.markClearedOnFieldPresence);
    for (const field of params.fields) {
        if (!(field in nextEntry)) {
            continue;
        }
        if (isValueSet(nextEntry[field])) {
            cleared = true;
        }
        // Preserve unrelated account fields; remove the account entry only if it becomes empty.
        delete nextEntry[field];
    }
    if (Object.keys(nextEntry).length === 0) {
        delete baseAccounts[accountKey];
    }
    else {
        baseAccounts[accountKey] = nextEntry;
    }
    const nextAccounts = Object.keys(baseAccounts).length > 0 ? baseAccounts : undefined;
    return {
        nextAccounts,
        changed: true,
        cleared,
    };
}
/** Clear plugin-selected account fields and prune only the config branches changed by cleanup. */
export function clearAccountFieldsFromConfigSection(params) {
    // SAFETY: Channel sections are config objects; the account helper checks nested entries.
    const section = params.cfg.channels?.[params.sectionKey];
    const nextSection = { ...section };
    // Root fields clear as a group only for the explicit default account and a
    // truthy value. Nested cleanup retains its own empty-id and presence semantics.
    const clearedRoot = params.accountId === DEFAULT_ACCOUNT_ID &&
        params.fields.some((field) => Boolean(nextSection[field]));
    if (clearedRoot) {
        for (const field of params.fields) {
            delete nextSection[field];
        }
    }
    const accountCleanup = clearAccountEntryFields({
        accounts: nextSection.accounts,
        accountId: params.accountId,
        fields: params.fields,
        markClearedOnFieldPresence: params.markClearedOnFieldPresence,
    });
    if (!clearedRoot && !accountCleanup.changed) {
        return { nextConfig: params.cfg, changed: false, cleared: false };
    }
    if (accountCleanup.changed) {
        if (accountCleanup.nextAccounts) {
            nextSection.accounts = accountCleanup.nextAccounts;
        }
        else {
            delete nextSection.accounts;
        }
    }
    const nextChannels = { ...params.cfg.channels };
    if (Object.keys(nextSection).length > 0) {
        nextChannels[params.sectionKey] = nextSection;
    }
    else {
        delete nextChannels[params.sectionKey];
    }
    const nextConfig = { ...params.cfg };
    if (Object.keys(nextChannels).length > 0) {
        nextConfig.channels = nextChannels;
    }
    else {
        delete nextConfig.channels;
    }
    return { nextConfig, changed: true, cleared: clearedRoot || accountCleanup.cleared };
}
