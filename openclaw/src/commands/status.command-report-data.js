// Builds the data model for the standard `openclaw status` text report.
// It converts scan/runtime state into table rows and section lines before rendering.
import { timestampMsToIsoString } from "@openclaw/normalization-core/number-coercion";
import { buildStatusChannelsTableRows, statusChannelsTableColumns, } from "./status-all/channels-table.js";
import { buildStatusCommandOverviewRows } from "./status-overview-rows.ts";
import { buildStatusFooterLines, buildStatusHealthRows, buildStatusModelSelectionLines, buildStatusPairingRecoveryLines, buildStatusPluginCompatibilityLines, buildStatusSecurityAuditLines, buildStatusSessionsRows, buildStatusSystemEventsRows, buildStatusSystemEventsTrailer, statusHealthColumns, } from "./status.command-sections.js";
/** Builds all table rows, section lines, and footer data needed by the status report renderer. */
export async function buildStatusCommandReportData(params) {
    const overviewRows = buildStatusCommandOverviewRows({
        env: params.env,
        opts: params.opts,
        surface: params.surface,
        osLabel: params.osSummary.label,
        summary: params.summary,
        health: params.health,
        lastHeartbeat: params.lastHeartbeat,
        agentStatus: params.agentStatus,
        memory: params.memory,
        memoryPlugin: params.memoryPlugin,
        pluginCompatibility: params.pluginCompatibility,
        ok: params.ok,
        warn: params.warn,
        muted: params.muted,
        formatTimeAgo: params.formatTimeAgo,
        formatKTokens: params.formatKTokens,
        resolveMemoryVectorState: params.resolveMemoryVectorState,
        resolveMemoryFtsState: params.resolveMemoryFtsState,
        resolveMemoryCacheSummary: params.resolveMemoryCacheSummary,
        updateValue: params.updateValue,
        updateRestartValue: params.updateRestartValue,
    });
    const sessionsColumns = [
        { key: "Key", header: "Key", minWidth: 20, flex: true },
        { key: "Kind", header: "Kind", minWidth: 6 },
        { key: "Age", header: "Age", minWidth: 9 },
        { key: "Model", header: "Model", minWidth: 14 },
        { key: "Runtime", header: "Runtime", minWidth: 14 },
        { key: "Tokens", header: "Tokens", minWidth: 16 },
        // Verbose mode exposes prompt-cache details because it can widen rows substantially.
        ...(params.opts.verbose ? [{ key: "Cache", header: "Cache", minWidth: 16, flex: true }] : []),
    ];
    const securityAuditLines = params.securityAudit
        ? buildStatusSecurityAuditLines({
            securityAudit: params.securityAudit,
            theme: params.theme,
            shortenText: params.shortenText,
            formatCliCommand: params.formatCliCommand,
        })
        : [
            params.theme.muted(`Skipped in fast status. Full report: ${params.formatCliCommand("openclaw security audit")}`),
            params.theme.muted(`Deep probe: ${params.formatCliCommand("openclaw status --deep")}`),
        ];
    const retainedLost = params.summary.taskAuditRetainedLost;
    // Lost task retention is operational noise unless the user requested deep/verbose status.
    const retainedLostLine = (params.opts.deep || params.opts.verbose) && retainedLost && retainedLost.count > 0
        ? params.theme.muted(`${retainedLost.count} lost task${retainedLost.count === 1 ? "" : "s"} retained until ${timestampMsToIsoString(retainedLost.nextCleanupAfter) ?? "cleanupAfter"}`)
        : null;
    return {
        heading: params.theme.heading,
        muted: params.theme.muted,
        renderTable: params.renderTable,
        width: params.tableWidth,
        overviewRows,
        showTaskMaintenanceHint: params.summary.taskAudit.errors > 0,
        taskMaintenanceHint: `Task maintenance: ${params.formatCliCommand("openclaw tasks maintenance --apply")}`,
        taskRegistryMigrationHint: params.summary.tasks.warning
            ? params.theme.warn(params.summary.tasks.warning)
            : null,
        retainedLostTaskLine: retainedLostLine,
        pluginCompatibilityLines: buildStatusPluginCompatibilityLines({
            notices: params.pluginCompatibility,
            formatNotice: params.formatPluginCompatibilityNotice,
            warn: params.theme.warn,
            muted: params.theme.muted,
        }),
        pairingRecoveryLines: buildStatusPairingRecoveryLines({
            pairingRecovery: params.pairingRecovery,
            warn: params.theme.warn,
            muted: params.theme.muted,
            formatCliCommand: params.formatCliCommand,
        }),
        modelSelectionLines: buildStatusModelSelectionLines({
            recent: params.summary.sessions.recent,
            shortenText: params.shortenText,
            warn: params.theme.warn,
            muted: params.theme.muted,
        }),
        securityAuditLines,
        channelsColumns: statusChannelsTableColumns,
        channelsRows: buildStatusChannelsTableRows({
            rows: params.channels.rows,
            channelIssues: params.channelIssues,
            ok: params.ok,
            warn: params.warn,
            muted: params.muted,
            accentDim: params.accentDim,
            formatIssueMessage: (message) => params.shortenText(message, 84),
        }),
        sessionsColumns,
        sessionsRows: buildStatusSessionsRows({
            recent: params.summary.sessions.recent,
            verbose: params.opts.verbose,
            shortenText: params.shortenText,
            formatTimeAgo: params.formatTimeAgo,
            formatTokensCompact: params.formatTokensCompact,
            formatPromptCacheCompact: params.formatPromptCacheCompact,
            muted: params.muted,
        }),
        systemEventsRows: buildStatusSystemEventsRows({
            queuedSystemEvents: params.summary.queuedSystemEvents,
        }),
        systemEventsTrailer: buildStatusSystemEventsTrailer({
            queuedSystemEvents: params.summary.queuedSystemEvents,
            muted: params.muted,
        }),
        healthColumns: params.health ? statusHealthColumns : undefined,
        healthRows: params.health
            ? buildStatusHealthRows({
                health: params.health,
                formatHealthChannelLines: params.formatHealthChannelLines,
                ok: params.ok,
                warn: params.warn,
                muted: params.muted,
            })
            : undefined,
        usageLines: params.usageLines,
        footerLines: buildStatusFooterLines({
            updateHint: params.formatUpdateAvailableHint(params.surface.update),
            warn: params.theme.warn,
            formatCliCommand: params.formatCliCommand,
            nodeOnlyGateway: params.surface.nodeOnlyGateway,
            gatewayReachable: params.surface.gatewayReachable,
        }),
    };
}
