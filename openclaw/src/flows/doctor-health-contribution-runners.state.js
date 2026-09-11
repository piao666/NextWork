import { noteBackupDoctorHint } from "../commands/backup-health.js";
import { isLegacyParentWritableUpdateDoctorPass } from "../commands/doctor/shared/update-phase.js";
import { writeConfigMachineState } from "../state/config-machine-state.js";
const loadDoctorStateIntegrityModule = async () => await import("../commands/doctor-state-integrity.js");
export async function runLegacyPluginManifestHealth(ctx) {
    const { maybeRepairLegacyPluginManifestContracts } = await import("../commands/doctor-plugin-manifests.js");
    const pluginInventoryChanged = await maybeRepairLegacyPluginManifestContracts({
        config: ctx.cfg,
        env: process.env,
        runtime: ctx.runtime,
        prompter: ctx.prompter,
    });
    if (pluginInventoryChanged) {
        ctx.invalidatePluginMetadataSnapshot?.();
    }
}
export async function runPluginRegistryHealth(ctx) {
    const { maybeRepairPluginRegistryState } = await import("../commands/doctor-plugin-registry.js");
    const result = await maybeRepairPluginRegistryState({
        config: ctx.cfg,
        env: process.env,
        prompter: ctx.prompter,
    });
    ctx.cfg = result.config;
    if (result.pluginInventoryChanged) {
        ctx.invalidatePluginMetadataSnapshot?.();
    }
}
export async function runReleaseConfiguredPluginInstallsHealth(ctx) {
    if (!ctx.sourceConfigValid || !ctx.prompter.shouldRepair) {
        return;
    }
    const { maybeRunConfiguredPluginInstallReleaseStep } = await import("../commands/doctor/shared/release-configured-plugin-installs.js");
    const { note } = await import("../../packages/terminal-core/src/note.js");
    const { VERSION } = await import("../version.js");
    const result = await maybeRunConfiguredPluginInstallReleaseStep({
        cfg: ctx.cfg,
        env: ctx.env ?? process.env,
        touchedVersion: ctx.configResult.sourceLastTouchedVersion ?? ctx.cfg.meta?.lastTouchedVersion,
    });
    if (result.pluginInventoryChanged) {
        ctx.invalidatePluginMetadataSnapshot?.();
    }
    if (result.postInstallDoctorResult) {
        ctx.postInstallDoctorResult = result.postInstallDoctorResult;
    }
    if (result.changes.length > 0) {
        note(result.changes.join("\n"), "Doctor changes");
    }
    if (result.warnings.length > 0) {
        note(result.warnings.join("\n"), "Doctor warnings");
    }
    if (!result.touchedConfig) {
        return;
    }
    const lastTouchedVersion = isLegacyParentWritableUpdateDoctorPass(ctx.env ?? process.env)
        ? ctx.configResult.sourceLastTouchedVersion?.trim() ||
            ctx.cfg.meta?.lastTouchedVersion ||
            VERSION
        : VERSION;
    ctx.cfg = { ...ctx.cfg, meta: { ...ctx.cfg.meta, lastTouchedVersion } };
    writeConfigMachineState("config.lastTouchedAt", new Date().toISOString());
}
export async function runDiskSpaceHealth(ctx) {
    const { noteDiskSpace } = await import("../commands/doctor-disk-space.js");
    noteDiskSpace(ctx.cfg);
}
export async function runDatabaseBloatHealth(ctx) {
    const { noteSqliteDatabaseBloat } = await import("../commands/doctor-db-bloat.js");
    noteSqliteDatabaseBloat(ctx.cfg);
}
export async function runAgentMemorySchemaHealth(ctx) {
    const { noteDoctorAgentMemorySchemaHealth } = await import("../commands/doctor-agent-memory-schema.js");
    await noteDoctorAgentMemorySchemaHealth({
        env: ctx.env ?? process.env,
        shouldRepair: ctx.prompter.shouldRepair,
    });
}
export async function runChannelIngressDeadLettersHealth() {
    const { noteChannelIngressDeadLetters } = await import("../commands/doctor-channel-ingress.js");
    noteChannelIngressDeadLetters();
}
export async function runStateIntegrityHealth(ctx) {
    const { noteStateIntegrity } = await loadDoctorStateIntegrityModule();
    await noteStateIntegrity(ctx.cfg, ctx.prompter, ctx.configPath, {
        stateDirExistedAtStart: ctx.stateDirExistedAtStart,
    });
    noteBackupDoctorHint(ctx.env ?? process.env);
}
export async function runCodexSessionRouteHealth(ctx) {
    const { maybeRepairCodexSessionRoutes } = await import("../commands/doctor/shared/codex-route-warnings.js");
    const { note } = await import("../../packages/terminal-core/src/note.js");
    const result = await maybeRepairCodexSessionRoutes({
        cfg: ctx.cfg,
        env: ctx.env ?? process.env,
        shouldRepair: ctx.prompter.shouldRepair,
        ...(ctx.configResult.blockedCodexModelIdentities?.length
            ? { blockedModelIdentities: new Set(ctx.configResult.blockedCodexModelIdentities) }
            : {}),
        ...(ctx.configResult.openAICodexAuthProfileIdMap?.size
            ? { authProfileIdMap: ctx.configResult.openAICodexAuthProfileIdMap }
            : {}),
    });
    if (result.changes.length > 0) {
        note(result.changes.join("\n"), "Doctor changes");
    }
    if (result.warnings.length > 0) {
        note(result.warnings.join("\n"), "Doctor warnings");
    }
}
export async function runSessionTranscriptsHealth(ctx) {
    const { noteSessionTranscriptHealth } = await import("../commands/doctor-session-transcripts.js");
    await noteSessionTranscriptHealth({
        cfg: ctx.cfg,
        env: ctx.env ?? process.env,
        shouldRepair: ctx.prompter.shouldRepair,
    });
}
export async function runSessionTranscriptHeadersHealth(ctx) {
    const { noteSessionTranscriptHeaderHealth } = await import("../commands/doctor-session-transcript-headers.js");
    await noteSessionTranscriptHeaderHealth({
        cfg: ctx.cfg,
        env: ctx.env ?? process.env,
        shouldRepair: ctx.prompter.shouldRepair,
    });
}
export async function runSessionTranscriptLabelsHealth(ctx) {
    const { noteSessionTranscriptLabelHealth } = await import("../commands/doctor-session-transcript-labels.js");
    await noteSessionTranscriptLabelHealth({
        cfg: ctx.cfg,
        env: ctx.env ?? process.env,
        shouldRepair: ctx.prompter.shouldRepair,
    });
}
export async function runSessionSnapshotsHealth(ctx) {
    const { noteSessionSnapshotHealth } = await import("../commands/doctor-session-snapshots.js");
    await noteSessionSnapshotHealth({
        cfg: ctx.cfg,
        env: ctx.env ?? process.env,
        shouldRepair: ctx.prompter.shouldRepair,
    });
}
export async function runConfigAuditScrubHealth(ctx) {
    const { maybeRepairLegacyRuntimeFiles } = await import("../commands/doctor-usage-cost-cache.js");
    await maybeRepairLegacyRuntimeFiles(ctx.prompter.shouldRepair, ctx.env);
}
export async function runLegacyCronHealth(ctx) {
    const { maybeRepairLegacyCronStore, noteLegacyWhatsAppCrontabHealthCheck } = await import("../commands/doctor/cron/index.js");
    await noteLegacyWhatsAppCrontabHealthCheck();
    await maybeRepairLegacyCronStore({
        cfg: ctx.cfg,
        options: ctx.options,
        prompter: ctx.prompter,
    });
}
export async function runSandboxHealth(ctx) {
    const { maybeRepairSandboxImages, maybeRepairSandboxRegistryFiles, noteSandboxScopeWarnings } = await import("../commands/doctor-sandbox.js");
    await maybeRepairSandboxRegistryFiles(ctx.prompter);
    ctx.cfg = await maybeRepairSandboxImages(ctx.cfg, ctx.runtime, ctx.prompter);
    noteSandboxScopeWarnings(ctx.cfg);
}
