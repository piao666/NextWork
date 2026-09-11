/** CLI command orchestration for migration list, plan, and apply flows. */
import { cancel, confirm, isCancel, log } from "@clack/prompts";
import { stylePromptHint, stylePromptMessage, stylePromptTitle, } from "../../packages/terminal-core/src/prompt-style.js";
import { formatCliCommand } from "../cli/command-format.js";
import { withProgress } from "../cli/progress.js";
import { promptYesNo } from "../cli/prompt.js";
import { getRuntimeConfig } from "../config/config.js";
import { redactMigrationPlan } from "../plugin-sdk/migration.js";
import { ensureStandaloneMigrationProviderRegistryLoaded, resolvePluginMigrationProviders, } from "../plugins/migration-provider-runtime.js";
import { writeRuntimeJson } from "../runtime.js";
import { runMigrationApply } from "./migrate/apply.js";
import { applyMigrationItemSelection } from "./migrate/item-selection.js";
import { formatMigrationPreview } from "./migrate/output.js";
import { createMigrationPlan, resolveMigrationProvider } from "./migrate/providers.js";
import { applyMigrationPluginSelection, applyMigrationSelectedPluginItemIds, applyMigrationSelectedSkillItemIds, applyMigrationSkillSelection, formatMigrationPluginSelectionHint, formatMigrationPluginSelectionLabel, formatMigrationSkillSelectionHint, formatMigrationSkillSelectionLabel, getDefaultMigrationPluginSelectionValues, getDefaultMigrationSkillSelectionValues, getMigrationPluginSelectionValue, getMigrationSkillSelectionValue, getSelectableMigrationPluginItems, getSelectableMigrationSkillItems, MIGRATION_SELECTION_ACCEPT, MIGRATION_SELECTION_TOGGLE_ALL_OFF, MIGRATION_SELECTION_TOGGLE_ALL_ON, resolveInteractiveMigrationPluginSelection, resolveInteractiveMigrationSkillSelection, } from "./migrate/selection.js";
import { promptMigrationSkillSelectionValues } from "./migrate/skill-selection-prompt.js";
function selectMigrationItems(plan, opts) {
    return applyMigrationItemSelection(applyMigrationPluginSelection(applyMigrationSkillSelection(plan, opts.skills), opts.plugins), opts.itemIds);
}
function hasAuthCredentialCandidate(plan) {
    return plan.items.some((item) => item.kind === "auth" || item.kind === "secret" || item.sensitive === true);
}
function hasPlannedAuthCredentialItem(plan) {
    return plan.items.some((item) => item.status === "planned" &&
        (item.kind === "auth" || item.kind === "secret" || item.sensitive === true));
}
function resolveDefaultIncludeSecrets(opts) {
    if (opts.authCredentials === false) {
        return { ...opts, includeSecrets: false };
    }
    if (opts.includeSecrets !== undefined) {
        return opts;
    }
    return opts;
}
function shouldPromptForAuthCredentials(opts) {
    return (opts.includeSecrets === undefined &&
        opts.authCredentials !== false &&
        !opts.yes &&
        !opts.json &&
        process.stdin.isTTY);
}
async function createMigrationPlanWithProgress(runtime, opts) {
    const createPlan = async () => await createMigrationPlan(runtime, opts);
    if (opts.json) {
        return selectMigrationItems(await createPlan(), opts);
    }
    const plan = await withProgress({ label: `Scanning ${opts.provider} migration…`, indeterminate: true }, async (progress) => {
        progress.setLabel("Reading migration source…");
        const planLocal = await createPlan();
        progress.tick();
        return planLocal;
    });
    return selectMigrationItems(plan, opts);
}
async function createInteractiveMigrationPlanWithAuthPrompt(runtime, opts) {
    if (!shouldPromptForAuthCredentials(opts)) {
        return await migratePlanCommand(runtime, resolveDefaultIncludeSecrets(opts));
    }
    const initialPlan = await migratePlanCommand(runtime, {
        ...opts,
        includeSecrets: false,
        suppressPlanLog: true,
    });
    if (!hasAuthCredentialCandidate(initialPlan)) {
        if (!opts.suppressPlanLog) {
            log.message(formatMigrationPreview(initialPlan).join("\n"));
        }
        return initialPlan;
    }
    // Build the first plan without secrets, then only rescan with secrets after
    // explicit consent so credential handling is opt-in for interactive users.
    const includeSecrets = await confirm({
        message: stylePromptMessage("Do you want to migrate your auth credentials as well?"),
        initialValue: true,
    });
    if (isCancel(includeSecrets)) {
        cancel(stylePromptTitle("Migration cancelled.") ?? "Migration cancelled.");
        runtime.exit(0);
        throw new Error("unreachable");
    }
    const finalPlan = includeSecrets
        ? await migratePlanCommand(runtime, {
            ...opts,
            includeSecrets: true,
            suppressPlanLog: true,
        })
        : initialPlan;
    if (!opts.suppressPlanLog) {
        log.message(formatMigrationPreview(finalPlan).join("\n"));
    }
    return finalPlan;
}
function assertVerifyPluginAppsProvider(providerId, opts) {
    if (opts.verifyPluginApps && providerId !== "codex") {
        throw new Error("--verify-plugin-apps is only supported for Codex migrations.");
    }
}
async function promptCodexMigrationSkillSelection(runtime, plan, opts) {
    if (plan.providerId !== "codex" ||
        opts.yes ||
        opts.json ||
        opts.skills !== undefined ||
        !process.stdin.isTTY) {
        return plan;
    }
    const skillItems = getSelectableMigrationSkillItems(plan);
    if (skillItems.length === 0) {
        return plan;
    }
    const selected = await promptMigrationSkillSelectionValues({
        message: stylePromptMessage("Select Codex skills to migrate into this agent"),
        options: [
            {
                value: MIGRATION_SELECTION_ACCEPT,
                label: "Accept recommended",
                hint: "Migrate every recommended skill",
            },
            ...skillItems.map((item) => {
                const hint = formatMigrationSkillSelectionHint(item);
                return {
                    value: getMigrationSkillSelectionValue(item),
                    label: formatMigrationSkillSelectionLabel(item),
                    hint: hint === undefined ? undefined : stylePromptHint(hint),
                };
            }),
            {
                value: MIGRATION_SELECTION_TOGGLE_ALL_ON,
                label: "Toggle all on",
            },
            {
                value: MIGRATION_SELECTION_TOGGLE_ALL_OFF,
                label: "Toggle all off",
            },
        ],
        initialValues: getDefaultMigrationSkillSelectionValues(skillItems),
        selectableValues: skillItems.map(getMigrationSkillSelectionValue),
        cursorAt: MIGRATION_SELECTION_ACCEPT,
    });
    if (isCancel(selected)) {
        cancel(stylePromptTitle("Migration cancelled.") ?? "Migration cancelled.");
        runtime.log("Migration cancelled.");
        return null;
    }
    const selection = resolveInteractiveMigrationSkillSelection(skillItems, selected ?? []);
    const selectedPlan = applyMigrationSelectedSkillItemIds(plan, selection.selectedItemIds);
    runtime.log(`Selected ${selection.selectedItemIds.size} of ${skillItems.length} Codex skills for migration.`);
    return selectedPlan;
}
async function promptCodexMigrationPluginSelection(runtime, plan, opts) {
    if (plan.providerId !== "codex" ||
        opts.yes ||
        opts.json ||
        opts.plugins !== undefined ||
        !process.stdin.isTTY) {
        return plan;
    }
    const pluginItems = getSelectableMigrationPluginItems(plan);
    if (pluginItems.length === 0) {
        return plan;
    }
    const selected = await promptMigrationSkillSelectionValues({
        message: stylePromptMessage("Select native Codex plugins to activate in this agent"),
        options: [
            {
                value: MIGRATION_SELECTION_ACCEPT,
                label: "Accept recommended",
                hint: "Migrate every recommended plugin",
            },
            ...pluginItems.map((item) => {
                const hint = formatMigrationPluginSelectionHint(item);
                return {
                    value: getMigrationPluginSelectionValue(item),
                    label: formatMigrationPluginSelectionLabel(item),
                    hint: hint === undefined ? undefined : stylePromptHint(hint),
                };
            }),
            {
                value: MIGRATION_SELECTION_TOGGLE_ALL_ON,
                label: "Toggle all on",
            },
            {
                value: MIGRATION_SELECTION_TOGGLE_ALL_OFF,
                label: "Toggle all off",
            },
        ],
        initialValues: getDefaultMigrationPluginSelectionValues(pluginItems),
        selectableValues: pluginItems.map(getMigrationPluginSelectionValue),
        cursorAt: MIGRATION_SELECTION_ACCEPT,
    });
    if (isCancel(selected)) {
        cancel(stylePromptTitle("Migration cancelled.") ?? "Migration cancelled.");
        runtime.log("Migration cancelled.");
        return null;
    }
    const selection = resolveInteractiveMigrationPluginSelection(pluginItems, selected ?? []);
    const selectedPlan = applyMigrationSelectedPluginItemIds(plan, selection.selectedItemIds);
    runtime.log(`Selected ${selection.selectedItemIds.size} of ${pluginItems.length} native Codex plugins for activation.`);
    return selectedPlan;
}
async function promptCodexMigrationSelections(runtime, plan, opts) {
    const skillSelectedPlan = await promptCodexMigrationSkillSelection(runtime, plan, opts);
    if (!skillSelectedPlan) {
        return null;
    }
    return await promptCodexMigrationPluginSelection(runtime, skillSelectedPlan, opts);
}
function hasSelectedCodexMigrationWork(plan) {
    return plan.items.some((item) => item.status === "planned" &&
        (item.kind === "auth" ||
            item.kind === "secret" ||
            (item.kind === "skill" && item.action === "copy") ||
            (item.kind === "plugin" && item.action === "install")));
}
function shouldSkipCodexApplyAfterInteractiveSelection(plan) {
    return plan.providerId === "codex" && !hasSelectedCodexMigrationWork(plan);
}
function hasCodexSubscriptionRequiredPlugin(plan) {
    if (plan.providerId !== "codex") {
        return false;
    }
    return plan.items.some((item) => item.reason === "codex_subscription_required");
}
function readCodexSubscriptionWarning(plan) {
    return plan.warnings?.find((warning) => warning.includes("Codex app-backed plugin migration requires"));
}
function logNoCodexSelection(runtime, plan) {
    if (hasCodexSubscriptionRequiredPlugin(plan)) {
        const warning = readCodexSubscriptionWarning(plan);
        if (warning) {
            runtime.log(warning);
        }
        runtime.log("No Codex skills selected; native Codex plugins are not eligible for migration in this run.");
        return;
    }
    runtime.log("No Codex skills or native Codex plugins selected for migration.");
}
/** Lists available migration providers as JSON or terse terminal rows. */
export async function migrateListCommand(runtime, opts = {}) {
    const cfg = getRuntimeConfig();
    ensureStandaloneMigrationProviderRegistryLoaded({ cfg });
    const providers = resolvePluginMigrationProviders({ cfg }).map((provider) => ({
        id: provider.id,
        label: provider.label,
        description: provider.description,
    }));
    if (opts.json) {
        writeRuntimeJson(runtime, { providers });
        return;
    }
    if (providers.length === 0) {
        runtime.log(`No migration providers found. Run ${formatCliCommand("openclaw plugins list")} to verify provider plugins are installed and enabled.`);
        return;
    }
    runtime.log(providers
        .map((provider) => provider.description
        ? `${provider.id}\t${provider.label} - ${provider.description}`
        : `${provider.id}\t${provider.label}`)
        .join("\n"));
}
/** Creates and prints a migration plan without applying it. */
export async function migratePlanCommand(runtime, opts) {
    const providerId = opts.provider?.trim();
    if (!providerId) {
        throw new Error(`Migration provider is required. Run ${formatCliCommand("openclaw migrate list")} to choose one.`);
    }
    const resolvedOpts = resolveDefaultIncludeSecrets(opts);
    assertVerifyPluginAppsProvider(providerId, resolvedOpts);
    const plan = await createMigrationPlanWithProgress(runtime, {
        ...resolvedOpts,
        provider: providerId,
    });
    if (resolvedOpts.json) {
        writeRuntimeJson(runtime, redactMigrationPlan(plan));
    }
    else if (resolvedOpts.suppressPlanLog !== true) {
        log.message(formatMigrationPreview(plan).join("\n"));
    }
    return plan;
}
export async function migrateApplyCommand(runtime, opts) {
    const providerId = opts.provider?.trim();
    if (!providerId) {
        throw new Error(`Migration provider is required. Run ${formatCliCommand("openclaw migrate list")} to choose one.`);
    }
    assertVerifyPluginAppsProvider(providerId, opts);
    if (opts.noBackup && !opts.force) {
        throw new Error("--no-backup requires --force because it skips the automatic rollback copy.");
    }
    if (!opts.yes && !process.stdin.isTTY) {
        throw new Error(`openclaw migrate apply requires --yes in non-interactive mode. Preview first with ${formatCliCommand(`openclaw migrate plan '${providerId.replaceAll("'", "'\\''")}'`)}.`);
    }
    const provider = resolveMigrationProvider(providerId, opts.configOverride);
    if (!opts.yes) {
        const plan = await createInteractiveMigrationPlanWithAuthPrompt(runtime, {
            ...opts,
            provider: providerId,
            json: opts.json,
        });
        if (opts.json) {
            return plan;
        }
        const selectedPlan = await promptCodexMigrationSelections(runtime, plan, opts);
        if (!selectedPlan) {
            return plan;
        }
        if (shouldSkipCodexApplyAfterInteractiveSelection(selectedPlan)) {
            logNoCodexSelection(runtime, selectedPlan);
            return selectedPlan;
        }
        const ok = await promptYesNo("Apply this migration now?", false);
        if (!ok) {
            runtime.log("Migration cancelled.");
            return selectedPlan;
        }
        return await runMigrationApply({
            runtime,
            opts: {
                ...opts,
                provider: providerId,
                yes: true,
                includeSecrets: opts.includeSecrets ?? hasPlannedAuthCredentialItem(selectedPlan),
                preflightPlan: selectedPlan,
            },
            providerId,
            provider,
        });
    }
    return await runMigrationApply({
        runtime,
        opts: resolveDefaultIncludeSecrets(opts),
        providerId,
        provider,
    });
}
/** Default migrate command: list providers, plan, dry-run, or apply based on flags. */
export async function migrateDefaultCommand(runtime, opts) {
    const providerId = opts.provider?.trim();
    if (!providerId) {
        await migrateListCommand(runtime, { json: opts.json });
        return {
            providerId: "list",
            source: "",
            summary: {
                total: 0,
                planned: 0,
                migrated: 0,
                skipped: 0,
                conflicts: 0,
                errors: 0,
                sensitive: 0,
            },
            items: [],
        };
    }
    assertVerifyPluginAppsProvider(providerId, opts);
    const resolvedOpts = resolveDefaultIncludeSecrets(opts);
    const plan = opts.json && opts.yes && !opts.dryRun
        ? selectMigrationItems(await createMigrationPlan(runtime, { ...resolvedOpts, provider: providerId }), resolvedOpts)
        : !opts.yes && process.stdin.isTTY
            ? await createInteractiveMigrationPlanWithAuthPrompt(runtime, {
                ...opts,
                provider: providerId,
                json: opts.json && (opts.dryRun || !opts.yes),
            })
            : await migratePlanCommand(runtime, {
                ...resolvedOpts,
                provider: providerId,
                json: opts.json && (opts.dryRun || !opts.yes),
            });
    if (opts.dryRun) {
        return plan;
    }
    if (opts.json && !opts.yes) {
        return plan;
    }
    if (!opts.yes) {
        if (!process.stdin.isTTY) {
            runtime.log("Re-run with --yes to apply this migration non-interactively.");
            return plan;
        }
        const selectedPlan = await promptCodexMigrationSelections(runtime, plan, opts);
        if (!selectedPlan) {
            return plan;
        }
        if (shouldSkipCodexApplyAfterInteractiveSelection(selectedPlan)) {
            logNoCodexSelection(runtime, selectedPlan);
            return selectedPlan;
        }
        const ok = await promptYesNo("Apply this migration now?", false);
        if (!ok) {
            runtime.log("Migration cancelled.");
            return selectedPlan;
        }
        return await migrateApplyCommand(runtime, {
            ...opts,
            provider: providerId,
            yes: true,
            includeSecrets: opts.includeSecrets ?? hasPlannedAuthCredentialItem(selectedPlan),
            json: opts.json,
            preflightPlan: selectedPlan,
        });
    }
    return await migrateApplyCommand(runtime, {
        ...resolvedOpts,
        provider: providerId,
        yes: true,
        json: opts.json,
        preflightPlan: plan,
    });
}
