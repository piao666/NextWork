// Builds the user-facing `openclaw status --all` channel summary table rows.
// Gateway issues are folded in here so every text/report surface shows the same warning state.
import { groupChannelIssuesByChannel } from "./channel-issues.js";
export const statusChannelsTableColumns = [
    { key: "Channel", header: "Channel", minWidth: 10 },
    { key: "Enabled", header: "Enabled", minWidth: 7 },
    { key: "State", header: "State", minWidth: 8 },
    { key: "Detail", header: "Detail", flex: true, minWidth: 24 },
];
/** Formats channel rows and overlays live gateway issues onto their display state. */
export function buildStatusChannelsTableRows(params) {
    const channelIssuesByChannel = groupChannelIssuesByChannel(params.channelIssues);
    const formatIssueMessage = params.formatIssueMessage ?? ((message) => message);
    return params.rows.map((row) => {
        const issues = channelIssuesByChannel.get(row.id) ?? [];
        // A disabled channel stays disabled even if the gateway still reports stale issues for it.
        const effectiveState = row.state === "off" ? "off" : issues.length > 0 ? "warn" : row.state;
        const issueSuffix = issues.length > 0
            ? ` · ${params.warn(`gateway: ${formatIssueMessage(issues[0]?.message ?? "issue")}`)}`
            : "";
        return {
            Channel: row.label,
            Enabled: row.enabled ? params.ok("ON") : params.muted("OFF"),
            State: effectiveState === "ok"
                ? params.ok("OK")
                : effectiveState === "warn"
                    ? params.warn("WARN")
                    : effectiveState === "off"
                        ? params.muted("OFF")
                        : params.accentDim("SETUP"),
            Detail: `${row.detail}${issueSuffix}`,
        };
    });
}
