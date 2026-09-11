/**
 * Channel setup wizard helper functions.
 *
 * Prompts account ids, credentials, allowlists, and account-scoped setup config updates.
 */
import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import { normalizeStringEntries, uniqueStrings, } from "@openclaw/normalization-core/string-normalization";
import { resolveSecretInputModeForEnvSelection } from "../../plugins/provider-auth-mode.js";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "../../routing/session-key.js";
import { createLazyRuntimeModule } from "../../shared/lazy-runtime.js";
import { moveSingleAccountChannelSectionToDefaultAccount, patchScopedAccountConfig, } from "./setup-helpers.js";
const loadProviderAuthInput = createLazyRuntimeModule(() => import("../../plugins/provider-auth-ref.js"));
export const promptAccountId = async (params) => {
    const existingIds = params.listAccountIds(params.cfg);
    const initial = params.currentId?.trim() || params.defaultAccountId || DEFAULT_ACCOUNT_ID;
    const choice = await params.prompter.select({
        message: `${params.label} account`,
        options: [
            ...existingIds.map((id) => ({
                value: id,
                label: id === DEFAULT_ACCOUNT_ID ? "default (primary)" : id,
            })),
            { value: "__new__", label: "Add a new account" },
        ],
        initialValue: initial,
    });
    if (choice !== "__new__") {
        return normalizeAccountId(choice);
    }
    const entered = await params.prompter.text({
        message: `New ${params.label} account id`,
        validate: (value) => (normalizeOptionalString(value) ? undefined : "Required"),
    });
    const normalized = normalizeAccountId(entered);
    if ((normalizeOptionalString(entered) ?? "") !== normalized) {
        await params.prompter.note(`Normalized account id to "${normalized}".`, `${params.label} account`);
    }
    return normalized;
};
export function addWildcardAllowFrom(allowFrom) {
    const next = normalizeStringEntries(allowFrom ?? []);
    if (!next.includes("*")) {
        next.push("*");
    }
    return next;
}
export function mergeAllowFromEntries(current, additions) {
    const merged = normalizeStringEntries([...(current ?? []), ...additions]);
    return uniqueStrings(merged);
}
export function splitSetupEntries(raw) {
    return normalizeStringEntries(raw.split(/[\n,;]+/g));
}
export function parseSetupEntriesWithParser(raw, parseEntry) {
    const parts = splitSetupEntries(raw);
    const entries = [];
    for (const part of parts) {
        const parsed = parseEntry(part);
        if ("error" in parsed) {
            return { entries: [], error: parsed.error };
        }
        entries.push(parsed.value);
    }
    return { entries: normalizeAllowFromEntries(entries) };
}
export function parseSetupEntriesAllowingWildcard(raw, parseEntry) {
    return parseSetupEntriesWithParser(raw, (entry) => {
        if (entry === "*") {
            return { value: "*" };
        }
        return parseEntry(entry);
    });
}
export function parseMentionOrPrefixedId(params) {
    const trimmed = params.value.trim();
    if (!trimmed) {
        return null;
    }
    const mentionMatch = trimmed.match(params.mentionPattern);
    if (mentionMatch?.[1]) {
        return params.normalizeId ? params.normalizeId(mentionMatch[1]) : mentionMatch[1];
    }
    const stripped = params.prefixPattern ? trimmed.replace(params.prefixPattern, "") : trimmed;
    if (!params.idPattern.test(stripped)) {
        return null;
    }
    return params.normalizeId ? params.normalizeId(stripped) : stripped;
}
export function normalizeAllowFromEntries(entries, normalizeEntry) {
    const normalized = normalizeStringEntries(entries)
        .map((entry) => {
        if (entry === "*") {
            return "*";
        }
        if (!normalizeEntry) {
            return entry;
        }
        return normalizeOptionalString(normalizeEntry(entry)) ?? "";
    })
        .filter(Boolean);
    return uniqueStrings(normalized);
}
export function createStandardChannelSetupStatus(params) {
    const status = {
        configuredLabel: params.configuredLabel,
        unconfiguredLabel: params.unconfiguredLabel,
        resolveConfigured: params.resolveConfigured,
        ...(params.configuredHint ? { configuredHint: params.configuredHint } : {}),
        ...(params.unconfiguredHint ? { unconfiguredHint: params.unconfiguredHint } : {}),
        ...(typeof params.configuredScore === "number"
            ? { configuredScore: params.configuredScore }
            : {}),
        ...(typeof params.unconfiguredScore === "number"
            ? { unconfiguredScore: params.unconfiguredScore }
            : {}),
    };
    if (params.includeStatusLine || params.resolveExtraStatusLines) {
        status.resolveStatusLines = async ({ cfg, accountId, configured }) => {
            const lines = params.includeStatusLine
                ? [
                    `${params.channelLabel}: ${configured ? params.configuredLabel : params.unconfiguredLabel}`,
                ]
                : [];
            const extraLines = (await params.resolveExtraStatusLines?.({ cfg, accountId, configured })) ?? [];
            return [...lines, ...extraLines];
        };
    }
    return status;
}
export function resolveSetupAccountId(params) {
    return params.accountId?.trim() ? normalizeAccountId(params.accountId) : params.defaultAccountId;
}
export async function resolveAccountIdForConfigure(params) {
    const override = params.accountOverride?.trim();
    let accountId = override ? normalizeAccountId(override) : params.defaultAccountId;
    if (params.shouldPromptAccountIds && !override) {
        accountId = await promptAccountId({
            cfg: params.cfg,
            prompter: params.prompter,
            label: params.label,
            currentId: accountId,
            listAccountIds: params.listAccountIds,
            defaultAccountId: params.defaultAccountId,
        });
    }
    return accountId;
}
export function setAccountAllowFromForChannel(params) {
    const { cfg, channel, accountId, allowFrom } = params;
    return patchConfigForScopedAccount({
        cfg,
        channel,
        accountId,
        patch: { allowFrom },
        setupSurface: params.setupSurface,
        ensureEnabled: false,
    });
}
export function patchTopLevelChannelConfigSection(params) {
    const channelConfig = {
        ...params.cfg.channels?.[params.channel],
    };
    for (const field of params.clearFields ?? []) {
        delete channelConfig[field];
    }
    return {
        ...params.cfg,
        channels: {
            ...params.cfg.channels,
            [params.channel]: {
                ...channelConfig,
                ...(params.enabled ? { enabled: true } : {}),
                ...params.patch,
            },
        },
    };
}
function setTopLevelChannelAllowFrom(params) {
    return patchTopLevelChannelConfigSection({
        cfg: params.cfg,
        channel: params.channel,
        enabled: params.enabled,
        patch: { allowFrom: params.allowFrom },
    });
}
export function setTopLevelChannelDmPolicyWithAllowFrom(params) {
    const channelConfig = params.cfg.channels?.[params.channel] ?? {};
    const existingAllowFrom = params.getAllowFrom?.(params.cfg) ??
        channelConfig.allowFrom ??
        undefined;
    const allowFrom = params.dmPolicy === "open" ? addWildcardAllowFrom(existingAllowFrom) : undefined;
    return patchTopLevelChannelConfigSection({
        cfg: params.cfg,
        channel: params.channel,
        patch: {
            dmPolicy: params.dmPolicy,
            ...(allowFrom ? { allowFrom } : {}),
        },
    });
}
function setTopLevelChannelGroupPolicy(params) {
    return patchTopLevelChannelConfigSection({
        cfg: params.cfg,
        channel: params.channel,
        enabled: params.enabled,
        patch: { groupPolicy: params.groupPolicy },
    });
}
export function createTopLevelChannelDmPolicy(params) {
    const setPolicy = createTopLevelChannelDmPolicySetter({
        channel: params.channel,
        getAllowFrom: params.getAllowFrom,
    });
    return {
        label: params.label,
        channel: params.channel,
        policyKey: params.policyKey,
        allowFromKey: params.allowFromKey,
        getCurrent: params.getCurrent,
        setPolicy,
        ...(params.promptAllowFrom ? { promptAllowFrom: params.promptAllowFrom } : {}),
    };
}
export function createTopLevelChannelDmPolicySetter(params) {
    return (cfg, dmPolicy) => setTopLevelChannelDmPolicyWithAllowFrom({
        cfg,
        channel: params.channel,
        dmPolicy,
        getAllowFrom: params.getAllowFrom,
    });
}
export function createTopLevelChannelAllowFromSetter(params) {
    return (cfg, allowFrom) => setTopLevelChannelAllowFrom({
        cfg,
        channel: params.channel,
        allowFrom,
        enabled: params.enabled,
    });
}
export function createTopLevelChannelGroupPolicySetter(params) {
    return (cfg, groupPolicy) => setTopLevelChannelGroupPolicy({
        cfg,
        channel: params.channel,
        groupPolicy,
        enabled: params.enabled,
    });
}
function setAccountGroupPolicyForChannel(params) {
    return patchChannelConfigForAccount({
        cfg: params.cfg,
        channel: params.channel,
        accountId: params.accountId,
        patch: { groupPolicy: params.groupPolicy },
    });
}
function setAccountDmAllowFromForChannel(params) {
    return patchChannelConfigForAccount({
        cfg: params.cfg,
        channel: params.channel,
        accountId: params.accountId,
        patch: { dmPolicy: "allowlist", allowFrom: params.allowFrom },
    });
}
async function resolveGroupAllowlistWithLookupNotes(params) {
    try {
        return await params.resolve();
    }
    catch (error) {
        await noteChannelLookupFailure({
            prompter: params.prompter,
            label: params.label,
            error,
        });
        await noteChannelLookupSummary({
            prompter: params.prompter,
            label: params.label,
            resolvedSections: [],
            unresolved: params.entries,
        });
        return params.fallback;
    }
}
export function createAccountScopedAllowFromSection(params) {
    return {
        ...(params.helpTitle ? { helpTitle: params.helpTitle } : {}),
        ...(params.helpLines ? { helpLines: params.helpLines } : {}),
        ...(params.credentialInputKey ? { credentialInputKey: params.credentialInputKey } : {}),
        message: params.message,
        placeholder: params.placeholder,
        invalidWithoutCredentialNote: params.invalidWithoutCredentialNote,
        parseId: params.parseId,
        resolveEntries: params.resolveEntries,
        apply: ({ cfg, accountId, allowFrom }) => setAccountDmAllowFromForChannel({
            cfg,
            channel: params.channel,
            accountId,
            allowFrom,
        }),
    };
}
export function createAccountScopedGroupAccessSection(params) {
    return {
        label: params.label,
        placeholder: params.placeholder,
        ...(params.helpTitle ? { helpTitle: params.helpTitle } : {}),
        ...(params.helpLines ? { helpLines: params.helpLines } : {}),
        ...(params.skipAllowlistEntries ? { skipAllowlistEntries: true } : {}),
        currentPolicy: params.currentPolicy,
        currentEntries: params.currentEntries,
        updatePrompt: params.updatePrompt,
        setPolicy: ({ cfg, accountId, policy }) => setAccountGroupPolicyForChannel({
            cfg,
            channel: params.channel,
            accountId,
            groupPolicy: policy,
        }),
        ...(params.resolveAllowlist
            ? {
                resolveAllowlist: ({ cfg, accountId, credentialValues, entries, prompter }) => resolveGroupAllowlistWithLookupNotes({
                    label: params.label,
                    prompter,
                    entries,
                    fallback: params.fallbackResolved(entries),
                    resolve: async () => await params.resolveAllowlist({
                        cfg,
                        accountId,
                        credentialValues,
                        entries,
                        prompter,
                    }),
                }),
            }
            : {}),
        applyAllowlist: ({ cfg, accountId, resolved }) => params.applyAllowlist({
            cfg,
            accountId,
            resolved: resolved,
        }),
    };
}
export function setSetupChannelEnabled(cfg, channel, enabled) {
    const channelConfig = cfg.channels?.[channel] ?? {};
    return {
        ...cfg,
        channels: {
            ...cfg.channels,
            [channel]: {
                ...channelConfig,
                enabled,
            },
        },
    };
}
function patchConfigForScopedAccount(params) {
    const { cfg, channel, accountId, patch, ensureEnabled, setupSurface } = params;
    const channelConfig = cfg.channels?.[channel];
    const hasExistingAccounts = Boolean(channelConfig?.accounts && Object.keys(channelConfig.accounts).length > 0);
    const seededCfg = accountId === DEFAULT_ACCOUNT_ID || hasExistingAccounts
        ? cfg
        : moveSingleAccountChannelSectionToDefaultAccount({
            cfg,
            channelKey: channel,
            setupSurface,
        });
    return patchScopedAccountConfig({
        cfg: seededCfg,
        channelKey: channel,
        accountId,
        patch,
        ensureChannelEnabled: ensureEnabled,
        ensureAccountEnabled: ensureEnabled,
    });
}
export function patchChannelConfigForAccount(params) {
    return patchConfigForScopedAccount({
        ...params,
        ensureEnabled: true,
    });
}
export function buildSingleChannelSecretPromptState(params) {
    return {
        accountConfigured: params.accountConfigured,
        hasConfigToken: params.hasConfigToken,
        canUseEnv: params.allowEnv && Boolean(params.envValue?.trim()) && !params.hasConfigToken,
    };
}
async function promptSingleChannelToken(params) {
    const promptToken = async () => (await params.prompter.text({
        message: params.inputPrompt,
        // Credential input: masked in terminal prompts, and the OpenClaw
        // chat bridge relies on this flag to refuse plain-text secret entry.
        sensitive: true,
        validate: (value) => (value?.trim() ? undefined : "Required"),
    })).trim();
    if (params.canUseEnv) {
        const keepEnv = await params.prompter.confirm({
            message: params.envPrompt,
            initialValue: true,
        });
        if (keepEnv) {
            return { useEnv: true, token: null };
        }
        return { useEnv: false, token: await promptToken() };
    }
    if (params.hasConfigToken && params.accountConfigured) {
        const keep = await params.prompter.confirm({
            message: params.keepPrompt,
            initialValue: true,
        });
        if (keep) {
            return { useEnv: false, token: null };
        }
    }
    return { useEnv: false, token: await promptToken() };
}
export async function runSingleChannelSecretStep(params) {
    const promptState = buildSingleChannelSecretPromptState({
        accountConfigured: params.accountConfigured,
        hasConfigToken: params.hasConfigToken,
        allowEnv: params.allowEnv,
        envValue: params.envValue,
    });
    if (!promptState.accountConfigured && params.onMissingConfigured) {
        await params.onMissingConfigured();
    }
    const result = await promptSingleChannelSecretInput({
        cfg: params.cfg,
        prompter: params.prompter,
        providerHint: params.providerHint,
        credentialLabel: params.credentialLabel,
        secretInputMode: params.secretInputMode,
        accountConfigured: promptState.accountConfigured,
        canUseEnv: promptState.canUseEnv,
        hasConfigToken: promptState.hasConfigToken,
        envPrompt: params.envPrompt,
        keepPrompt: params.keepPrompt,
        inputPrompt: params.inputPrompt,
        preferredEnvVar: params.preferredEnvVar,
    });
    if (result.action === "use-env") {
        return {
            cfg: params.applyUseEnv ? await params.applyUseEnv(params.cfg) : params.cfg,
            action: result.action,
            resolvedValue: normalizeOptionalString(params.envValue),
        };
    }
    if (result.action === "set") {
        return {
            cfg: params.applySet
                ? await params.applySet(params.cfg, result.value, result.resolvedValue)
                : params.cfg,
            action: result.action,
            resolvedValue: result.resolvedValue,
        };
    }
    return {
        cfg: params.cfg,
        action: result.action,
    };
}
export async function promptSingleChannelSecretInput(params) {
    const selectedMode = await resolveSecretInputModeForEnvSelection({
        prompter: params.prompter,
        explicitMode: params.secretInputMode,
        copy: {
            modeMessage: `How do you want to provide this ${params.credentialLabel}?`,
            plaintextLabel: `Enter ${params.credentialLabel}`,
            plaintextHint: "Stores the credential directly in OpenClaw config",
            refLabel: "Use external secret provider",
            refHint: "Stores a reference to env or configured external secret providers",
        },
    });
    if (selectedMode === "plaintext") {
        const plainResult = await promptSingleChannelToken({
            prompter: params.prompter,
            accountConfigured: params.accountConfigured,
            canUseEnv: params.canUseEnv,
            hasConfigToken: params.hasConfigToken,
            envPrompt: params.envPrompt,
            keepPrompt: params.keepPrompt,
            inputPrompt: params.inputPrompt,
        });
        if (plainResult.useEnv) {
            return { action: "use-env" };
        }
        if (plainResult.token) {
            return { action: "set", value: plainResult.token, resolvedValue: plainResult.token };
        }
        return { action: "keep" };
    }
    if (params.hasConfigToken && params.accountConfigured) {
        const keep = await params.prompter.confirm({
            message: params.keepPrompt,
            initialValue: true,
        });
        if (keep) {
            return { action: "keep" };
        }
    }
    const { promptSecretRefForSetup } = await loadProviderAuthInput();
    const resolved = await promptSecretRefForSetup({
        provider: params.providerHint,
        config: params.cfg,
        prompter: params.prompter,
        preferredEnvVar: params.preferredEnvVar,
        copy: {
            sourceMessage: `Where is this ${params.credentialLabel} stored?`,
            envVarPlaceholder: params.preferredEnvVar ?? "OPENCLAW_SECRET",
            envVarFormatError: 'Use an env var name like "OPENCLAW_SECRET" (uppercase letters, numbers, underscores).',
            noProvidersMessage: "No file/exec secret providers are configured yet. Add one under secrets.providers, or select Environment variable.",
        },
    });
    return {
        action: "set",
        value: resolved.ref,
        resolvedValue: resolved.resolvedValue,
    };
}
export async function promptParsedAllowFromForAccount(params) {
    const accountId = resolveSetupAccountId({
        accountId: params.accountId,
        defaultAccountId: params.defaultAccountId,
    });
    const existing = params.getExistingAllowFrom({
        cfg: params.cfg,
        accountId,
    });
    if (params.noteTitle && params.noteLines && params.noteLines.length > 0) {
        await params.prompter.note(params.noteLines.join("\n"), params.noteTitle);
    }
    const entry = await params.prompter.text({
        message: params.message,
        placeholder: params.placeholder,
        initialValue: existing[0] ? String(existing[0]) : undefined,
        validate: (value) => {
            const raw = normalizeOptionalString(value) ?? "";
            if (!raw) {
                return "Required";
            }
            return params.parseEntries(raw).error;
        },
    });
    const parsed = params.parseEntries(entry);
    const unique = params.mergeEntries?.({
        existing,
        parsed: parsed.entries,
    }) ?? mergeAllowFromEntries(undefined, parsed.entries);
    return await params.applyAllowFrom({
        cfg: params.cfg,
        accountId,
        allowFrom: unique,
    });
}
export function createPromptParsedAllowFromForAccount(params) {
    return async ({ cfg, prompter, accountId }) => await promptParsedAllowFromForAccount({
        cfg: cfg,
        accountId,
        defaultAccountId: typeof params.defaultAccountId === "function"
            ? params.defaultAccountId(cfg)
            : params.defaultAccountId,
        prompter,
        ...(params.noteTitle ? { noteTitle: params.noteTitle } : {}),
        ...(params.noteLines ? { noteLines: params.noteLines } : {}),
        message: params.message,
        placeholder: params.placeholder,
        parseEntries: params.parseEntries,
        getExistingAllowFrom: params.getExistingAllowFrom,
        ...(params.mergeEntries ? { mergeEntries: params.mergeEntries } : {}),
        applyAllowFrom: params.applyAllowFrom,
    });
}
export function createTopLevelChannelParsedAllowFromPrompt(params) {
    const setAllowFrom = createTopLevelChannelAllowFromSetter({
        channel: params.channel,
        ...(params.enabled ? { enabled: true } : {}),
    });
    const sharedParams = {
        ...(params.noteTitle ? { noteTitle: params.noteTitle } : {}),
        ...(params.noteLines ? { noteLines: params.noteLines } : {}),
        message: params.message,
        placeholder: params.placeholder,
        parseEntries: params.parseEntries,
        getExistingAllowFrom: ({ cfg }) => params.getExistingAllowFrom?.(cfg) ??
            cfg.channels?.[params.channel]
                ?.allowFrom ??
            [],
        ...(params.mergeEntries ? { mergeEntries: params.mergeEntries } : {}),
        applyAllowFrom: ({ cfg, allowFrom }) => setAllowFrom(cfg, allowFrom),
    };
    if (typeof params.defaultAccountId === "function") {
        return createPromptParsedAllowFromForAccount({
            defaultAccountId: params.defaultAccountId,
            ...sharedParams,
        });
    }
    const defaultAccountId = params.defaultAccountId;
    return createPromptParsedAllowFromForAccount({
        defaultAccountId,
        ...sharedParams,
    });
}
function resolveParsedAllowFromEntries(params) {
    return params.entries.map((entry) => {
        const id = params.parseId(entry);
        return {
            input: entry,
            resolved: Boolean(id),
            id,
        };
    });
}
export function createAllowFromSection(params) {
    return {
        ...(params.helpTitle ? { helpTitle: params.helpTitle } : {}),
        ...(params.helpLines ? { helpLines: params.helpLines } : {}),
        ...(params.credentialInputKey ? { credentialInputKey: params.credentialInputKey } : {}),
        message: params.message,
        placeholder: params.placeholder,
        invalidWithoutCredentialNote: params.invalidWithoutCredentialNote,
        ...(params.parseInputs ? { parseInputs: params.parseInputs } : {}),
        parseId: params.parseId,
        resolveEntries: params.resolveEntries ??
            (async ({ entries }) => resolveParsedAllowFromEntries({ entries, parseId: params.parseId })),
        apply: params.apply,
    };
}
export async function noteChannelLookupSummary(params) {
    const lines = [];
    for (const section of params.resolvedSections) {
        if (section.values.length === 0) {
            continue;
        }
        lines.push(`${section.title}: ${section.values.join(", ")}`);
    }
    if (params.unresolved && params.unresolved.length > 0) {
        lines.push(`Unresolved (kept as typed): ${params.unresolved.join(", ")}`);
    }
    if (lines.length > 0) {
        await params.prompter.note(lines.join("\n"), params.label);
    }
}
export async function noteChannelLookupFailure(params) {
    await params.prompter.note(`Channel lookup failed; keeping entries as typed. ${String(params.error)}`, params.label);
}
export async function resolveEntriesWithOptionalToken(params) {
    const token = params.token?.trim();
    if (!token) {
        return params.entries.map(params.buildWithoutToken);
    }
    return await params.resolveEntries({
        token,
        entries: params.entries,
    });
}
export async function promptResolvedAllowFrom(params) {
    while (true) {
        const entry = await params.prompter.text({
            message: params.message,
            placeholder: params.placeholder,
            initialValue: params.existing[0] ? String(params.existing[0]) : undefined,
            validate: (value) => (normalizeOptionalString(value) ? undefined : "Required"),
        });
        const parts = params.parseInputs(entry);
        if (!params.token) {
            const ids = parts.map(params.parseId).filter(Boolean);
            if (ids.length !== parts.length) {
                await params.prompter.note(params.invalidWithoutTokenNote, params.label);
                continue;
            }
            return mergeAllowFromEntries(params.existing, ids);
        }
        const results = await params
            .resolveEntries({
            token: params.token,
            entries: parts,
        })
            .catch(() => null);
        if (!results) {
            await params.prompter.note("Failed to resolve usernames. Try again.", params.label);
            continue;
        }
        const unresolved = results.filter((res) => !res.resolved || !res.id);
        if (unresolved.length > 0) {
            await params.prompter.note(`Could not resolve: ${unresolved.map((res) => res.input).join(", ")}`, params.label);
            continue;
        }
        const ids = results.map((res) => res.id);
        return mergeAllowFromEntries(params.existing, ids);
    }
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
