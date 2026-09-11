// Builds provider-aware auth-choice options and grouped onboarding menus.
import { uniqueStrings } from "@openclaw/normalization-core/string-normalization";
import { resolveProviderSetupFlowContributions } from "../flows/provider-flow.js";
import { compareProviderAuthChoiceGroups, isFeaturedProviderAuthChoiceGroup, } from "../plugins/provider-auth-choice-order.js";
import { CORE_AUTH_CHOICE_OPTIONS, formatStaticAuthChoiceChoicesForCli, } from "./auth-choice-options.static.js";
function compareOptionLabels(a, b) {
    return a.label.localeCompare(b.label);
}
/** Keep the first-tier provider list stable; every other group belongs under More. */
export function isFeaturedAuthChoiceGroup(group) {
    return isFeaturedProviderAuthChoiceGroup(group.value);
}
function compareAssistantOptions(a, b) {
    const priorityA = a.assistantPriority ?? 0;
    const priorityB = b.assistantPriority ?? 0;
    return priorityA - priorityB || compareOptionLabels(a, b);
}
/** Sort auth-choice groups with featured providers first, then stable labels. */
export function compareAuthChoiceGroups(a, b) {
    return compareProviderAuthChoiceGroups({ id: a.value, label: a.label }, { id: b.value, label: b.label });
}
function resolveProviderChoiceOptions(params) {
    return resolveProviderSetupFlowContributions({
        ...params,
        scope: "text-inference",
    }).map((contribution) => Object.assign({}, { value: contribution.option.value, label: contribution.option.label }, { providerId: contribution.providerId }, contribution.option.hint ? { hint: contribution.option.hint } : {}, contribution.option.assistantPriority !== undefined
        ? { assistantPriority: contribution.option.assistantPriority }
        : {}, contribution.option.assistantVisibility
        ? { assistantVisibility: contribution.option.assistantVisibility }
        : {}, contribution.option.group
        ? {
            groupId: contribution.option.group.id,
            groupLabel: contribution.option.group.label,
            ...(contribution.option.group.hint
                ? { groupHint: contribution.option.group.hint }
                : {}),
        }
        : {}, contribution.option.onboardingFeatured ? { onboardingFeatured: true } : {}));
}
/**
 * Format every accepted `--auth-choice` value for CLI help and validation.
 *
 * This is the single owner of that set: help text, onboard preflight, and the
 * non-interactive dispatcher all render it, so an advertised value is always an
 * accepted one. Deprecated aliases stay out; `auth-choice-legacy.ts` normalizes
 * them before any surface sees them.
 */
export function formatAuthChoiceChoicesForCli(params) {
    const values = [
        ...formatStaticAuthChoiceChoicesForCli(params).split("|"),
        ...resolveProviderSetupFlowContributions({ ...params, scope: "all" }).map((contribution) => contribution.option.value),
    ];
    return uniqueStrings(values).join("|");
}
/** Build flat auth-choice options from core choices plus provider setup flows. */
function buildAuthChoiceOptions(params) {
    void params.store;
    const optionByValue = new Map();
    for (const option of CORE_AUTH_CHOICE_OPTIONS) {
        optionByValue.set(option.value, option);
    }
    for (const option of resolveProviderChoiceOptions({
        config: params.config,
        workspaceDir: params.workspaceDir,
        env: params.env,
    })) {
        optionByValue.set(option.value, option);
    }
    const options = Array.from(optionByValue.values())
        .toSorted(compareOptionLabels)
        .filter((option) => params.assistantVisibleOnly ? option.assistantVisibility !== "manual-only" : true);
    if (params.includeSkip) {
        options.push({ value: "skip", label: "Skip for now" });
    }
    return options;
}
/** Build grouped auth choices, filtering manual-only methods by default. */
export function buildAuthChoiceGroups(params) {
    const options = buildAuthChoiceOptions({
        ...params,
        includeSkip: false,
        assistantVisibleOnly: params.assistantVisibleOnly ?? true,
    });
    const groupsById = new Map();
    for (const option of options) {
        if (!option.groupId || !option.groupLabel) {
            continue;
        }
        const existing = groupsById.get(option.groupId);
        if (existing) {
            existing.options.push(option);
            if (option.providerId) {
                existing.providerIds = uniqueStrings([...(existing.providerIds ?? []), option.providerId]);
            }
            continue;
        }
        const providerIds = option.providerId ? [option.providerId] : [];
        groupsById.set(option.groupId, {
            value: option.groupId,
            label: option.groupLabel,
            ...(option.groupHint ? { hint: option.groupHint } : {}),
            ...(providerIds.length > 0 ? { providerIds } : {}),
            options: [option],
        });
    }
    const groups = Array.from(groupsById.values())
        .map((group) => Object.assign({}, group, { options: [...group.options].toSorted(compareAssistantOptions) }))
        .toSorted(compareAuthChoiceGroups);
    const skipOption = params.includeSkip
        ? { value: "skip", label: "Skip for now" }
        : undefined;
    return { groups, skipOption };
}
