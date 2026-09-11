// Interactive grouped auth-choice prompt used by onboarding and agent setup.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { expectDefined } from "@openclaw/normalization-core";
import { resolveAgentModelPrimaryValue } from "../config/model-input.js";
import { buildAuthChoiceGroups, compareAuthChoiceGroups, isFeaturedAuthChoiceGroup, } from "./auth-choice-options.js";
const BACK_VALUE = "__back";
const MORE_VALUE = "__more";
const KEEP_CURRENT_AUTH_CHOICE = "__keep-current";
export function isKeepCurrentAuthChoice(value) {
    return value === KEEP_CURRENT_AUTH_CHOICE;
}
function resolveConfiguredModelRef(config) {
    return resolveAgentModelPrimaryValue(config?.agents?.defaults?.model);
}
function resolveConfiguredProvider(config) {
    const modelRef = resolveConfiguredModelRef(config);
    const slashIndex = modelRef?.indexOf("/") ?? -1;
    if (!modelRef || slashIndex <= 0) {
        return undefined;
    }
    const provider = normalizeProviderId(modelRef.slice(0, slashIndex));
    return provider || undefined;
}
function groupMatchesProvider(group, provider) {
    if (!provider) {
        return false;
    }
    const candidates = [group.value, ...(group.providerIds ?? [])];
    return candidates.some((candidate) => normalizeProviderId(candidate) === provider);
}
function groupToOption(group, configuredProvider, detectedProviderIds) {
    const configured = groupMatchesProvider(group, configuredProvider);
    const detected = [...(detectedProviderIds ?? [])].some((provider) => groupMatchesProvider(group, provider));
    const statuses = [
        ...(detected ? ["detected"] : []),
        ...(configured ? ["currently configured"] : []),
    ];
    return {
        value: group.value,
        label: statuses.length > 0 ? `${group.label} (${statuses.join(", ")})` : group.label,
        hint: group.hint,
    };
}
export async function promptAuthChoiceGrouped(params) {
    const { groups, skipOption } = buildAuthChoiceGroups(params);
    const filteredGroups = params.allowedChoices
        ? groups.map((group) => ({
            ...group,
            options: group.options.filter((option) => params.allowedChoices?.has(option.value)),
        }))
        : groups;
    const availableBuiltInGroups = filteredGroups.filter((group) => group.options.length > 0);
    const additionalGroups = (params.additionalGroups ?? []).filter((group) => group.options.length > 0);
    const availableGroups = [...availableBuiltInGroups, ...additionalGroups];
    const groupById = new Map(availableGroups.map((group) => [group.value, group]));
    const isDetectedGroup = (group) => [...(params.detectedProviderIds ?? [])].some((provider) => groupMatchesProvider(group, provider));
    const detectedBuiltInGroups = availableBuiltInGroups
        .filter(isDetectedGroup)
        .toSorted(compareAuthChoiceGroups);
    // Caller-supplied groups carry pre-vetted context such as detected onboarding routes.
    // Keep them and reachable local providers ahead of the generic catalog.
    const featuredGroups = [
        ...additionalGroups,
        ...detectedBuiltInGroups,
        ...availableBuiltInGroups
            .filter((group) => !isDetectedGroup(group) && isFeaturedAuthChoiceGroup(group))
            .toSorted(compareAuthChoiceGroups),
    ];
    const moreGroups = availableBuiltInGroups
        .filter((group) => !isDetectedGroup(group) && !isFeaturedAuthChoiceGroup(group))
        .toSorted(compareAuthChoiceGroups);
    const configuredModelRef = resolveConfiguredModelRef(params.config);
    const configuredProvider = params.allowKeepCurrentProvider
        ? resolveConfiguredProvider(params.config)
        : undefined;
    const pickMethod = async (group) => {
        const keepCurrentOption = groupMatchesProvider(group, configuredProvider)
            ? {
                value: KEEP_CURRENT_AUTH_CHOICE,
                label: "Keep current config",
                ...(configuredModelRef ? { hint: `Keep ${configuredModelRef}` } : {}),
            }
            : undefined;
        if (group.options.length === 1 && !keepCurrentOption) {
            return expectDefined(group.options[0], "options entry at 0").value;
        }
        return (await params.prompter.select({
            message: group.methodMessage ?? `${group.label} auth method`,
            options: [
                ...(keepCurrentOption ? [keepCurrentOption] : []),
                ...group.options,
                { value: BACK_VALUE, label: "Back" },
            ],
        }));
    };
    const pickFromMore = async () => {
        while (true) {
            const options = moreGroups.map((group) => groupToOption(group, configuredProvider, params.detectedProviderIds));
            options.push({ value: BACK_VALUE, label: "Back" });
            const selection = await params.prompter.select({
                message: "Model/auth provider",
                options,
                searchable: true,
            });
            if (selection === BACK_VALUE) {
                return BACK_VALUE;
            }
            const group = groupById.get(selection);
            if (!group) {
                continue;
            }
            const method = await pickMethod(group);
            if (method === BACK_VALUE) {
                continue;
            }
            return method;
        }
    };
    // No featured groups available → fall back to the original flat list so we
    // never strand the user behind an empty "More…" indirection.
    const runFlat = async () => {
        while (true) {
            const flatOptions = moreGroups.map((group) => groupToOption(group, configuredProvider, params.detectedProviderIds));
            if (skipOption) {
                flatOptions.push({ value: skipOption.value, label: skipOption.label });
            }
            const selection = await params.prompter.select({
                message: "Model/auth provider",
                options: flatOptions,
                searchable: true,
            });
            if (selection === "skip") {
                return "skip";
            }
            const group = groupById.get(selection);
            if (!group || group.options.length === 0) {
                await params.prompter.note("No auth methods available for that provider.", "Model/auth choice");
                continue;
            }
            const method = await pickMethod(group);
            if (method === BACK_VALUE) {
                continue;
            }
            return method;
        }
    };
    if (featuredGroups.length === 0) {
        return runFlat();
    }
    while (true) {
        const topTier = featuredGroups.map((group) => groupToOption(group, configuredProvider, params.detectedProviderIds));
        if (moreGroups.length > 0) {
            topTier.push({ value: MORE_VALUE, label: "More…" });
        }
        if (skipOption) {
            topTier.push({ value: skipOption.value, label: skipOption.label });
        }
        const topSelection = await params.prompter.select({
            message: "Model/auth provider",
            options: topTier,
        });
        if (topSelection === "skip") {
            return "skip";
        }
        if (topSelection === MORE_VALUE) {
            const more = await pickFromMore();
            if (more === BACK_VALUE) {
                continue;
            }
            return more;
        }
        const group = groupById.get(topSelection);
        if (!group || group.options.length === 0) {
            await params.prompter.note("No auth methods available for that provider.", "Model/auth choice");
            continue;
        }
        const method = await pickMethod(group);
        if (method === BACK_VALUE) {
            continue;
        }
        return method;
    }
}
