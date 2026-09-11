// Setup migration staging keeps provider writes isolated until verified promotion.
import fs from "node:fs/promises";
import path from "node:path";
import { resolveAgentDir } from "../agents/agent-scope-config.js";
import { resolveDefaultAgentId } from "../agents/agent-scope.js";
import { clearRuntimeAuthProfileStoreSnapshot } from "../agents/auth-profiles/store.js";
import { resolveGatewayLockDir } from "../config/paths.js";
import { isNotFoundPathError } from "../infra/path-guards.js";
import { summarizeMigrationItems } from "../plugin-sdk/migration.js";
import { registerOpenClawAgentDatabase, unregisterOpenClawAgentDatabase, } from "../state/openclaw-agent-db-registry.js";
import { disposeOpenClawAgentDatabaseByPath, openOpenClawAgentDatabase, } from "../state/openclaw-agent-db.js";
import { closeOpenClawStateDatabaseByPath } from "../state/openclaw-state-db.js";
import { resolveOpenClawStateSqlitePath } from "../state/openclaw-state-db.paths.js";
import { hashSetupMigrationConfig } from "./setup.migration-canonical.js";
import { assertDisjointPromotionTargets, assertSupportedStagedStateTree, createPromotionResume, moveRecordedEmptyTarget, PROMOTION_JOURNAL_FILE, PROMOTION_JOURNAL_VERSION, recordPromotionTargetState, rollbackComponents, writePromotionJournal, } from "./setup.migration-promotion.js";
import { SetupMigrationTargetChangedError } from "./setup.migration-snapshot.js";
export { recoverSetupMigrationPromotion } from "./setup.migration-promotion.js";
const DEFERRED_REASON = "deferred until durable onboarding promotion";
async function pathExists(candidate) {
    try {
        await fs.lstat(candidate);
        return true;
    }
    catch (error) {
        if (isNotFoundPathError(error)) {
            return false;
        }
        throw error;
    }
}
async function findExistingAncestor(candidate) {
    let current = path.resolve(candidate);
    while (!(await pathExists(current))) {
        const parent = path.dirname(current);
        if (parent === current) {
            throw new Error(`Could not find an existing parent for migration staging at ${candidate}.`);
        }
        current = parent;
    }
    return current;
}
async function makePrivateStageNear(target, label) {
    const ancestor = await findExistingAncestor(path.dirname(path.resolve(target)));
    const staged = await fs.mkdtemp(path.join(ancestor, `.openclaw-${label}-`));
    await fs.chmod(staged, 0o700);
    return staged;
}
function replacePathPrefix(value, from, to) {
    if (value === from) {
        return to;
    }
    const prefix = `${from}${path.sep}`;
    return value.startsWith(prefix) ? `${to}${value.slice(from.length)}` : value;
}
function projectPath(value, mappings) {
    const mapping = mappings
        .filter(([from]) => value === from || value.startsWith(`${from}${path.sep}`))
        .toSorted(([left], [right]) => right.length - left.length)[0];
    return mapping ? replacePathPrefix(value, mapping[0], mapping[1]) : value;
}
function projectValue(value, mappings) {
    if (typeof value === "string") {
        return projectPath(value, mappings);
    }
    if (Array.isArray(value)) {
        return value.map((entry) => projectValue(entry, mappings));
    }
    if (!value || typeof value !== "object") {
        return value;
    }
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, projectValue(entry, mappings)]));
}
function projectPlanTargets(plan, mappings) {
    return {
        ...plan,
        ...(plan.target ? { target: projectValue(plan.target, mappings) } : {}),
        items: plan.items.map((item) => ({
            ...item,
            ...(item.target ? { target: projectValue(item.target, mappings) } : {}),
        })),
        ...(plan.metadata
            ? { metadata: projectValue(plan.metadata, mappings) }
            : {}),
    };
}
function createInMemoryConfigRuntime(params) {
    let finalConfig = structuredClone(params.finalConfig);
    let stagedConfig = structuredClone(params.stagedConfig);
    const mutateConfigFile = async (mutation) => {
        const stagedDraft = structuredClone(stagedConfig);
        const context = { snapshot: {}, previousHash: null };
        const result = await mutation.mutate(stagedDraft, context);
        // Provider mutations may carry state or generate values. Execute them once,
        // then project the staged result into the publishable config.
        stagedConfig = stagedDraft;
        finalConfig = params.projectToFinal(stagedDraft);
        return {
            nextConfig: stagedConfig,
            result,
            path: "<onboarding-migration-stage>",
            previousHash: null,
            snapshot: {},
            persistedHash: null,
            afterWrite: mutation.afterWrite,
            followUp: { mode: "none", reason: "staged migration config", requiresRestart: false },
        };
    };
    const runtime = {
        current: () => stagedConfig,
        mutateConfigFile: mutateConfigFile,
    };
    return {
        runtime,
        getFinalConfig: () => structuredClone(finalConfig),
        getStagedConfig: () => structuredClone(stagedConfig),
        replaceConfigs(next) {
            finalConfig = structuredClone(next.finalConfig);
            stagedConfig = structuredClone(next.stagedConfig);
        },
    };
}
function phasePlan(plan, phase) {
    const items = plan.items.map((item) => {
        const itemPhase = item.applyPhase ?? "before-promotion";
        if (itemPhase === phase || item.status !== "planned") {
            return item;
        }
        return { ...item, status: "skipped", reason: DEFERRED_REASON };
    });
    return { ...plan, items, summary: summarizeMigrationItems(items) };
}
export function buildSetupMigrationPhasePlan(plan, phase) {
    return phasePlan(plan, phase);
}
function takeMatchingItem(items, item) {
    const index = items.findIndex((candidate) => candidate.id === item.id);
    if (index < 0) {
        return undefined;
    }
    return items.splice(index, 1)[0];
}
export function mergeSetupMigrationPhaseResults(params) {
    const stagedItems = [...params.staged.items];
    const deferredItems = [...(params.deferred?.items ?? [])];
    const items = params.plan.items.map((item) => {
        const source = item.applyPhase === "after-promotion" ? deferredItems : stagedItems;
        return takeMatchingItem(source, item) ?? item;
    });
    const plannedItemIds = new Set(params.plan.items.map((item) => item.id));
    items.push(...stagedItems.filter((item) => !plannedItemIds.has(item.id)), ...deferredItems.filter((item) => !plannedItemIds.has(item.id)));
    return {
        ...params.staged,
        items,
        summary: summarizeMigrationItems(items),
        warnings: [
            ...new Set([...(params.staged.warnings ?? []), ...(params.deferred?.warnings ?? [])]),
        ],
        nextSteps: [
            ...new Set([...(params.staged.nextSteps ?? []), ...(params.deferred?.nextSteps ?? [])]),
        ],
    };
}
export async function createSetupMigrationStage(params) {
    const agentId = resolveDefaultAgentId(params.targetConfig);
    const finalEnv = { ...process.env, OPENCLAW_STATE_DIR: params.stateDir };
    const finalAgentDir = resolveAgentDir(params.targetConfig, agentId, finalEnv);
    const stagedStateDir = await makePrivateStageNear(params.stateDir, "migration-state");
    const stagedWorkspaceDir = await makePrivateStageNear(params.workspaceDir, "migration-workspace");
    const stagedAgentDir = path.join(stagedStateDir, "agents", agentId, "agent");
    const stagedReportDir = path.join(stagedStateDir, "migration", params.providerId, path.basename(params.reportDir));
    const stageEnv = { ...process.env, OPENCLAW_STATE_DIR: stagedStateDir };
    const stagedConfig = {
        ...structuredClone(params.targetConfig),
        agents: {
            ...structuredClone(params.targetConfig.agents),
            defaults: {
                ...structuredClone(params.targetConfig.agents?.defaults),
                workspace: stagedWorkspaceDir,
            },
        },
    };
    const finalPaths = {
        stateDir: params.stateDir,
        workspaceDir: params.workspaceDir,
        agentDir: finalAgentDir,
        reportDir: params.reportDir,
    };
    const stagedPaths = {
        stateDir: stagedStateDir,
        workspaceDir: stagedWorkspaceDir,
        agentDir: stagedAgentDir,
        reportDir: stagedReportDir,
    };
    const toStage = [
        [finalPaths.workspaceDir, stagedPaths.workspaceDir],
        [finalPaths.agentDir, stagedPaths.agentDir],
        [finalPaths.stateDir, stagedPaths.stateDir],
        [finalPaths.reportDir, stagedPaths.reportDir],
    ];
    const toFinal = toStage.map(([finalPath, stagedPath]) => [stagedPath, finalPath]);
    const projectConfigToFinal = (config) => projectValue(config, toFinal);
    const configs = createInMemoryConfigRuntime({
        finalConfig: params.targetConfig,
        stagedConfig,
        projectToFinal: projectConfigToFinal,
    });
    openOpenClawAgentDatabase({ agentId, env: stageEnv });
    let databasesDisposed = false;
    let finalAgentDatabaseRegistered = false;
    let retainForRecovery = false;
    const disposeDatabases = () => {
        if (databasesDisposed) {
            return;
        }
        clearRuntimeAuthProfileStoreSnapshot(stagedAgentDir);
        const stagedAgentDatabasePath = path.join(stagedAgentDir, "openclaw-agent.sqlite");
        disposeOpenClawAgentDatabaseByPath(stagedAgentDatabasePath, { env: stageEnv });
        closeOpenClawStateDatabaseByPath(resolveOpenClawStateSqlitePath(stageEnv));
        databasesDisposed = true;
    };
    return {
        staged: stagedPaths,
        final: finalPaths,
        configRuntime: configs.runtime,
        getFinalConfig: configs.getFinalConfig,
        getStagedConfig: configs.getStagedConfig,
        replaceStagedConfig(config) {
            configs.replaceConfigs({
                stagedConfig: config,
                finalConfig: projectConfigToFinal(config),
            });
        },
        projectPlanToStage: (plan) => projectPlanTargets(plan, toStage),
        projectResultToFinal: (result) => projectValue(result, toFinal),
        async promote({ expectedConfig, continuation, readConfigFile, commitConfigFile }) {
            disposeDatabases();
            // Bootstrap owns this state-local lock tree; it is not provider output and must not be promoted.
            const gatewayLockDir = resolveGatewayLockDir(stagedStateDir);
            await fs.rm(gatewayLockDir, { recursive: true, force: true });
            try {
                await fs.rmdir(path.dirname(gatewayLockDir));
            }
            catch (error) {
                if (!isNotFoundPathError(error) && error.code !== "ENOTEMPTY") {
                    throw error;
                }
            }
            const configBefore = await readConfigFile();
            if (hashSetupMigrationConfig(configBefore) !== hashSetupMigrationConfig(expectedConfig)) {
                throw new SetupMigrationTargetChangedError("Migration config changed before promotion. Review it and retry.");
            }
            const configTarget = configs.getFinalConfig();
            // Shared state is owned by the live runtime. Promote durable import artifacts,
            // then merge the derived agent registry fact instead of replacing its database.
            const components = [
                {
                    name: "workspace",
                    stagedPath: stagedWorkspaceDir,
                    finalPath: params.workspaceDir,
                    status: "staged",
                },
                {
                    name: "agent",
                    stagedPath: stagedAgentDir,
                    finalPath: finalAgentDir,
                    status: "staged",
                },
            ];
            const existingComponents = [];
            for (const component of components) {
                if (component.name === "workspace" || (await pathExists(component.stagedPath))) {
                    existingComponents.push(component);
                }
            }
            await assertSupportedStagedStateTree({
                stagedStateDir,
                agentId,
                providerId: params.providerId,
                reportDirName: path.basename(params.reportDir),
            });
            await assertDisjointPromotionTargets([
                ...existingComponents,
                { finalPath: params.reportDir },
            ]);
            await fs.mkdir(params.reportDir, { recursive: true, mode: 0o700 });
            // Snapshot every permitted pre-existing empty target before the journal
            // becomes recoverable, including components promoted later in this loop.
            for (const component of existingComponents) {
                await recordPromotionTargetState(component);
            }
            const journalPath = path.join(params.reportDir, PROMOTION_JOURNAL_FILE);
            const journal = {
                version: PROMOTION_JOURNAL_VERSION,
                status: "prepared",
                providerId: params.providerId,
                configHashBefore: hashSetupMigrationConfig(configBefore),
                configHashTarget: hashSetupMigrationConfig(configTarget),
                components: existingComponents,
                continuation: {
                    ...continuation,
                    workspaceDir: params.workspaceDir,
                    stagedReportDir,
                    stagedRoots: [stagedStateDir, stagedWorkspaceDir],
                },
                updatedAt: new Date().toISOString(),
            };
            await writePromotionJournal(journalPath, journal);
            journal.status = "promoting";
            await writePromotionJournal(journalPath, journal);
            try {
                for (const component of journal.components) {
                    if (component.targetWasEmptyDirectory) {
                        // The target state was journaled before promotion began. Persist the
                        // current phase before removal so recovery can recreate the directory.
                        await writePromotionJournal(journalPath, journal);
                        await moveRecordedEmptyTarget(component);
                    }
                    await fs.mkdir(path.dirname(component.finalPath), { recursive: true, mode: 0o700 });
                    await fs.rename(component.stagedPath, component.finalPath);
                    if (component.name === "agent") {
                        registerOpenClawAgentDatabase({
                            agentId,
                            path: path.join(finalAgentDir, "openclaw-agent.sqlite"),
                            env: finalEnv,
                        });
                        finalAgentDatabaseRegistered = true;
                    }
                    component.status = "promoted";
                    await writePromotionJournal(journalPath, journal);
                }
                let committed;
                try {
                    committed = await commitConfigFile(configTarget, expectedConfig);
                }
                catch (error) {
                    const current = await readConfigFile().catch(() => undefined);
                    if (current && hashSetupMigrationConfig(current) === journal.configHashTarget) {
                        committed = current;
                    }
                    else if (current && hashSetupMigrationConfig(current) === journal.configHashBefore) {
                        throw error;
                    }
                    else {
                        journal.status = "indeterminate";
                        retainForRecovery = true;
                        await writePromotionJournal(journalPath, journal);
                        throw new Error(`Migration config commit is indeterminate. Review ${journalPath} and run openclaw doctor before retrying.`, { cause: error });
                    }
                }
                journal.configHashTarget = hashSetupMigrationConfig(committed);
                journal.status = "committed";
                retainForRecovery = true;
                await writePromotionJournal(journalPath, journal);
                return { config: committed, resume: createPromotionResume(journalPath, journal) };
            }
            catch (error) {
                if (retainForRecovery) {
                    throw error;
                }
                if (finalAgentDatabaseRegistered) {
                    unregisterOpenClawAgentDatabase({
                        agentId,
                        path: path.join(finalAgentDir, "openclaw-agent.sqlite"),
                        env: finalEnv,
                    });
                    finalAgentDatabaseRegistered = false;
                }
                if (await rollbackComponents(journal.components)) {
                    journal.status = "rolled-back";
                    await writePromotionJournal(journalPath, journal);
                    throw error;
                }
                journal.status = "indeterminate";
                retainForRecovery = true;
                await writePromotionJournal(journalPath, journal);
                throw new Error(`Migration promotion could not be rolled back. Review ${journalPath} and run openclaw doctor before retrying.`, { cause: error });
            }
        },
        async cleanup() {
            if (retainForRecovery) {
                return;
            }
            disposeDatabases();
            await Promise.all([
                fs.rm(stagedStateDir, { recursive: true, force: true }),
                fs.rm(stagedWorkspaceDir, { recursive: true, force: true }),
            ]);
        },
    };
}
