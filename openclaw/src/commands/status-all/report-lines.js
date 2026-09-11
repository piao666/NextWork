// Renders `openclaw status --all` report data into terminal lines.
// Styling is applied here so data builders remain color/theme agnostic.
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { getTerminalTableWidth, renderTable } from "../../../packages/terminal-core/src/table.js";
import { isRich, theme } from "../../../packages/terminal-core/src/theme.js";
import { formatStatusConfigDiagnosticEntries } from "../status.format.js";
import { buildStatusChannelsTableRows, statusChannelsTableColumns } from "./channels-table.js";
import { appendStatusAllDiagnosis } from "./diagnosis.js";
import { buildStatusAgentTableRows, buildStatusChannelDetailSections, statusAgentsTableColumns, statusOverviewTableColumns, } from "./report-tables.js";
import { appendStatusReportSections, appendStatusSectionHeading } from "./text-report.js";
/** Builds the complete status-all text report, including overview tables and diagnosis lines. */
export async function buildStatusAllReportLines(params) {
    const rich = isRich();
    const heading = (text) => (rich ? theme.heading(text) : text);
    const ok = (text) => (rich ? theme.success(text) : text);
    const warn = (text) => (rich ? theme.warn(text) : text);
    const fail = (text) => (rich ? theme.error(text) : text);
    const muted = (text) => (rich ? theme.muted(text) : text);
    const tableWidth = getTerminalTableWidth();
    const lines = [];
    if (params.configDiagnostics) {
        lines.push(warn("Config diagnostics:"), ...formatStatusConfigDiagnosticEntries(params.configDiagnostics), "");
    }
    lines.push(heading("OpenClaw status --all"));
    appendStatusReportSections({
        lines,
        heading,
        sections: [
            {
                kind: "table",
                title: "Overview",
                width: tableWidth,
                renderTable,
                columns: [...statusOverviewTableColumns],
                rows: params.overviewRows,
            },
            {
                kind: "table",
                title: "Channels",
                width: tableWidth,
                renderTable,
                // The status-all report has more horizontal space than compact status output.
                columns: statusChannelsTableColumns.map((column) => column.key === "Detail" ? Object.assign({}, column, { minWidth: 28 }) : column),
                rows: buildStatusChannelsTableRows({
                    rows: params.channels.rows,
                    channelIssues: params.channelIssues,
                    ok,
                    warn,
                    muted,
                    accentDim: theme.accentDim,
                    formatIssueMessage: (message) => truncateUtf16Safe(message, 90),
                }),
            },
            ...buildStatusChannelDetailSections({
                details: params.channels.details,
                width: tableWidth,
                renderTable,
                ok,
                warn,
            }),
            {
                kind: "table",
                title: "Agents",
                width: tableWidth,
                renderTable,
                columns: [...statusAgentsTableColumns],
                rows: buildStatusAgentTableRows({
                    agentStatus: params.agentStatus,
                    ok,
                    warn,
                }),
            },
        ],
    });
    appendStatusSectionHeading({
        lines,
        heading,
        title: "Diagnosis (read-only)",
    });
    await appendStatusAllDiagnosis({
        lines,
        progress: params.progress,
        muted,
        ok,
        warn,
        fail,
        connectionDetailsForReport: params.connectionDetailsForReport,
        ...params.diagnosis,
    });
    return lines;
}
