import { stableStringify } from "@openclaw/normalization-core";
import { listAgentEntries } from "../agents/agent-scope.js";
import { getRuntimeConfig } from "../config/config.js";
import { normalizeConfiguredMcpServers } from "../config/mcp-config-normalize.js";
import { listConfiguredMcpServers } from "../config/mcp-config.js";
import { inspectBundlePluginArtifact, inspectNativePluginArtifact, PLUGIN_ARTIFACT_ADAPTER_IDENTITY, } from "../plugins/install-artifact-inspection.js";
import { readClawCronRefs } from "./cron.js";
import { digestClawAgentConfig } from "./lifecycle-config-removal.js";
import { ClawRemoveError, inspectClawBootstrap, inspectClawWorkspaceFile, readAllClawWorkspaceFiles, synthesizeOrphanInstall, } from "./lifecycle-delete-support.js";
import { digestClawMcpServer, readClawMcpServerRefs, reconcileClawMcpServerRefs, } from "./mcp.js";
import { inspectClawPackage, } from "./package-remove.js";
import { readClawInstallRecords, readClawPackageRefs, } from "./provenance.js";
import { CLAW_OUTPUT_STABILITY } from "./types.js";
import { readClawWorkspaceFiles } from "./workspace.js";
const CLAW_STATUS_SCHEMA_VERSION = "openclaw.clawStatus.v1";
async function inspectClawPackageCompatibility(params) {
    const inspected = await inspectClawPackage(params.install, params.packageRef, params.packageDeps);
    if (!params.packageRef.extension || inspected.state !== "present") {
        return inspected;
    }
    let current;
    if (params.packagePreflight) {
        const preflight = await params.packagePreflight(params.packageRef, params.install.workspace);
        if (!preflight.ok) {
            inspected.extensionCompatibility = {
                state: "unavailable",
                mapped: [],
                unavailable: [],
                message: preflight.message ?? "Canonical extension inspection is unavailable.",
            };
            return inspected;
        }
        current = {
            detectedFormat: preflight.detectedFormat,
            mapped: preflight.mapped ?? [],
            unavailable: preflight.unavailable ?? [],
            adapterIdentity: preflight.adapterIdentity,
        };
    }
    else {
        // Status and doctor stay offline. Artifact identity was verified above, so the
        // current adapter can recompute compatibility from persisted capability inventory.
        // Update planning supplies packagePreflight and reports unavailable inspection.
        const recorded = params.packageRef.extension;
        const artifact = recorded.detectedFormat === "openclaw"
            ? inspectNativePluginArtifact()
            : inspectBundlePluginArtifact({
                format: recorded.detectedFormat,
                capabilities: [...recorded.mapped, ...recorded.unavailable],
            });
        current = {
            detectedFormat: recorded.detectedFormat,
            mapped: artifact.mapped,
            unavailable: artifact.unavailable,
            adapterIdentity: PLUGIN_ARTIFACT_ADAPTER_IDENTITY,
        };
    }
    const recorded = {
        detectedFormat: params.packageRef.extension.detectedFormat,
        mapped: params.packageRef.extension.mapped,
        unavailable: params.packageRef.extension.unavailable,
        adapterIdentity: params.packageRef.extension.adapterIdentity,
    };
    inspected.extensionCompatibility = {
        state: stableStringify(current) === stableStringify(recorded) ? "compatible" : "drifted",
        detectedFormat: current.detectedFormat,
        mapped: current.mapped,
        unavailable: current.unavailable,
        adapterIdentity: current.adapterIdentity,
    };
    return inspected;
}
function inspectMcpServer(ref, configuredServers) {
    if (ref.status === "pending" || ref.status === "failed") {
        return { ...ref, state: ref.status };
    }
    const server = configuredServers[ref.name];
    if (!server) {
        return { ...ref, state: "missing" };
    }
    return {
        ...ref,
        state: digestClawMcpServer(server) === ref.configDigest ? "present" : "modified",
    };
}
export async function readClawStatus(target, options = {}) {
    const config = options.config ?? getRuntimeConfig();
    const listedMcp = options.sourceMcpServers
        ? undefined
        : options.listMcpServers
            ? await options.listMcpServers()
            : options.config
                ? undefined
                : await listConfiguredMcpServers();
    if (listedMcp && !listedMcp.ok) {
        throw new ClawRemoveError("mcp_config_unavailable", listedMcp.error);
    }
    const sourceConfig = listedMcp?.ok ? listedMcp.config : config;
    const configuredMcpServers = normalizeConfiguredMcpServers(options.sourceMcpServers ?? sourceConfig.mcp?.servers);
    const allInstalls = readClawInstallRecords(options);
    const installAgentIds = new Set(allInstalls.map((install) => install.agentId));
    const allPackageRefs = readClawPackageRefs(options);
    const allWorkspaceFiles = readAllClawWorkspaceFiles(options);
    const orphanAgentIds = new Set();
    for (const packageRef of allPackageRefs) {
        if (!installAgentIds.has(packageRef.agentId)) {
            orphanAgentIds.add(packageRef.agentId);
        }
    }
    for (const file of allWorkspaceFiles) {
        if (!installAgentIds.has(file.agentId)) {
            orphanAgentIds.add(file.agentId);
        }
    }
    const orphanInstalls = [...orphanAgentIds].map((agentId) => {
        const packageRef = allPackageRefs.find((candidate) => candidate.agentId === agentId);
        const file = allWorkspaceFiles.find((candidate) => candidate.agentId === agentId);
        return synthesizeOrphanInstall({
            agentId,
            clawName: packageRef?.clawName,
            workspace: file?.workspace,
            updatedAtMs: Math.max(packageRef?.updatedAtMs ?? 0, file?.updatedAtMs ?? 0),
        });
    });
    const installs = [...allInstalls, ...orphanInstalls].filter((install) => !target || install.agentId === target || install.claw.name === target);
    const records = [];
    const packagePreflight = options.packagePreflight;
    for (const install of installs) {
        const agent = listAgentEntries(config).find((candidate) => candidate.id === install.agentId);
        const packageRefs = allPackageRefs.filter((packageRef) => packageRef.agentId === install.agentId);
        const workspaceFiles = installAgentIds.has(install.agentId)
            ? readClawWorkspaceFiles(install.agentId, options)
            : allWorkspaceFiles.filter((file) => file.agentId === install.agentId);
        const bootstrap = installAgentIds.has(install.agentId)
            ? await inspectClawBootstrap(install, options)
            : {
                state: "unknown",
                workspace: install.workspace,
                path: "BOOTSTRAP.md",
            };
        records.push({
            install,
            ...(installAgentIds.has(install.agentId) ? {} : { orphaned: true }),
            agentState: !agent
                ? "missing"
                : digestClawAgentConfig(agent) === install.agentConfigDigest
                    ? "present"
                    : "modified",
            bootstrapState: bootstrap.state,
            bootstrap,
            workspaceFiles: await Promise.all(workspaceFiles.map(inspectClawWorkspaceFile)),
            packages: await Promise.all(packageRefs.map(async (packageRef) => await inspectClawPackageCompatibility({
                install,
                packageRef,
                packageDeps: options.packageDeps,
                packagePreflight,
            }))),
            mcpServers: (options.readOnly
                ? readClawMcpServerRefs(install.agentId, options)
                : reconcileClawMcpServerRefs(install.agentId, configuredMcpServers, options)).map((ref) => inspectMcpServer(ref, configuredMcpServers)),
            cronJobs: readClawCronRefs(install.agentId, options),
        });
    }
    return {
        schemaVersion: CLAW_STATUS_SCHEMA_VERSION,
        stability: CLAW_OUTPUT_STABILITY,
        ...(target ? { target } : {}),
        records,
        summary: {
            claws: records.length,
            partial: records.filter((record) => record.install.status !== "complete").length,
            pendingBootstrap: records.filter((record) => record.bootstrapState === "pending").length,
            missingAgents: records.filter((record) => record.agentState === "missing").length,
            driftedFiles: records
                .flatMap((record) => record.workspaceFiles)
                .filter((file) => file.state !== "unchanged").length,
            packageRefs: records.flatMap((record) => record.packages).length,
            missingPackages: records
                .flatMap((record) => record.packages)
                .filter((pkg) => pkg.state === "missing").length,
            driftedPackages: records
                .flatMap((record) => record.packages)
                .filter((pkg) => pkg.state === "modified" ||
                pkg.state === "ambiguous" ||
                pkg.extensionCompatibility?.state === "drifted").length,
            unavailableExtensions: records
                .flatMap((record) => record.packages)
                .filter((pkg) => pkg.extensionCompatibility?.state === "unavailable").length,
            incompletePackages: records
                .flatMap((record) => record.packages)
                .filter((pkg) => pkg.state === "incomplete").length,
            mcpServerRefs: records.flatMap((record) => record.mcpServers).length,
            driftedMcpServers: records
                .flatMap((record) => record.mcpServers)
                .filter((server) => server.state === "modified" || server.state === "missing").length,
            unresolvedMcpServerRefs: records
                .flatMap((record) => record.mcpServers)
                .filter((server) => server.state === "pending" || server.state === "failed").length,
            cronRefs: records.flatMap((record) => record.cronJobs).length,
            unresolvedCronRefs: records
                .flatMap((record) => record.cronJobs)
                .filter((cron) => cron.status !== "complete" || !cron.schedulerJobId).length,
        },
    };
}
