// Presents plugin approvals that belong to the active TUI session.
import { SelectList, Text, } from "@earendil-works/pi-tui";
import { asOptionalObjectRecord } from "@openclaw/normalization-core/record-coerce";
import { isApprovalStaleError } from "../infra/approval-errors.js";
import { formatErrorMessage } from "../infra/errors.js";
import { createTuiRefreshCoalescer } from "./coalesced-refresh.js";
import { selectListTheme, tuiTheme as theme } from "./theme/theme.js";
import { sanitizeRenderableText } from "./tui-formatters.js";
import { matchesOwnedTuiSession } from "./tui-session-events.js";
const APPROVAL_BIDI_CONTROL_RE = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
function sanitizeApprovalText(text) {
    const flattened = text.replace(APPROVAL_BIDI_CONTROL_RE, "").replace(/\s+/g, " ").trim();
    return sanitizeRenderableText(flattened);
}
class PluginApprovalPrompt {
    selector;
    title;
    metadata;
    description;
    confirmation = new Text();
    constructor(surfaceLabel, approval, selector) {
        this.selector = selector;
        const title = sanitizeApprovalText(approval.request.title);
        const description = sanitizeApprovalText(approval.request.description ?? "");
        const severity = approval.request.severity ?? "warning";
        const metadata = [
            `Severity: ${severity === "critical" ? "Critical" : severity === "info" ? "Info" : "Warning"}`,
            ...(approval.request.toolName
                ? [`Tool: ${sanitizeApprovalText(approval.request.toolName)}`]
                : []),
            ...(approval.request.pluginId
                ? [`Plugin: ${sanitizeApprovalText(approval.request.pluginId)}`]
                : []),
        ];
        this.title = new Text(theme.header(`${surfaceLabel}: ${title}`));
        this.metadata = new Text(theme.dim(metadata.join("\n")));
        this.description = new Text(theme.system(description ? `Request: ${description}` : ""));
    }
    setConfirmation(text) {
        this.confirmation.setText(theme.accent(text));
    }
    invalidate() {
        this.title.invalidate();
        this.metadata.invalidate();
        this.description.invalidate();
        this.confirmation.invalidate();
        this.selector.invalidate();
    }
    render(width) {
        const description = this.description.render(width);
        const confirmation = this.confirmation.render(width);
        return [
            ...this.title.render(width),
            ...this.metadata.render(width),
            ...(description.some((line) => line.trim()) ? description : []),
            ...(confirmation.some((line) => line.trim()) ? ["", ...confirmation] : []),
            "",
            ...this.selector.render(width),
        ];
    }
    handleInput(data) {
        this.selector.handleInput?.(data);
    }
}
const DEFAULT_DECISIONS = ["allow-once", "allow-always", "deny"];
const DECISION_ITEMS = {
    "allow-once": {
        value: "allow-once",
        label: "Allow once",
        description: "Approve this change",
    },
    "allow-always": {
        value: "allow-always",
        label: "Always allow",
        description: "Approve matching future changes",
    },
    deny: {
        value: "deny",
        label: "Deny",
        description: "Do not apply this change",
    },
};
function parseDecision(value) {
    return value === "allow-once" || value === "allow-always" || value === "deny" ? value : null;
}
function parseAllowedDecisions(value) {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const decisions = [];
    for (const candidate of value) {
        const decision = parseDecision(candidate);
        if (decision && !decisions.includes(decision)) {
            decisions.push(decision);
        }
    }
    return decisions.length > 0 ? decisions : undefined;
}
function parseSeverity(value) {
    return value === "info" || value === "warning" || value === "critical" ? value : null;
}
/** Parses the gateway event/list shape used for pending plugin approvals. */
function parseTuiPluginApproval(payload) {
    const record = asOptionalObjectRecord(payload);
    const request = asOptionalObjectRecord(record?.request);
    if (!record || !request) {
        return null;
    }
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const title = typeof request.title === "string" ? request.title.trim() : "";
    const createdAtMs = typeof record.createdAtMs === "number" ? record.createdAtMs : 0;
    const expiresAtMs = typeof record.expiresAtMs === "number" ? record.expiresAtMs : 0;
    if (!id || !title || !createdAtMs || !expiresAtMs) {
        return null;
    }
    return {
        id,
        request: {
            title,
            description: typeof request.description === "string" ? request.description : null,
            pluginId: typeof request.pluginId === "string" ? request.pluginId : null,
            severity: parseSeverity(request.severity),
            toolName: typeof request.toolName === "string" ? request.toolName : null,
            allowedDecisions: parseAllowedDecisions(request.allowedDecisions),
            agentId: typeof request.agentId === "string" ? request.agentId : null,
            sessionKey: typeof request.sessionKey === "string" ? request.sessionKey : null,
        },
        createdAtMs,
        expiresAtMs,
    };
}
function parseResolvedApprovalId(payload) {
    const id = asOptionalObjectRecord(payload)?.id;
    if (typeof id !== "string") {
        return null;
    }
    return id.trim() || null;
}
function decisionLabel(decision) {
    if (decision === "allow-once") {
        return "allowed once";
    }
    if (decision === "allow-always") {
        return "always allowed";
    }
    return "denied";
}
function approvalSurfaceLabel(approval) {
    return approval.request.toolName === "skill_workshop"
        ? "workspace skill approval"
        : "plugin approval";
}
/** Coordinates pending plugin approval events with the active TUI overlay. */
export function createTuiPluginApprovalController(deps) {
    const createSelector = deps.createSelector ??
        ((items) => new SelectList(items, items.length, selectListTheme));
    const nowMs = deps.nowMs ?? Date.now;
    const setTimeoutFn = deps.setTimeoutFn ?? setTimeout;
    const clearTimeoutFn = deps.clearTimeoutFn ?? clearTimeout;
    let queue = [];
    let activeId = null;
    let activeOverlay = null;
    let expiryTimer = null;
    let disposed = false;
    let mutationVersion = 0;
    const refreshRunner = createTuiRefreshCoalescer(async () => await refreshOnce());
    const mutations = new Map();
    const resolvingIds = new Set();
    const dismissedIds = new Set();
    const clearExpiryTimer = () => {
        if (expiryTimer !== null) {
            clearTimeoutFn(expiryTimer);
            expiryTimer = null;
        }
    };
    const closeActiveOverlay = () => {
        const handle = activeOverlay;
        activeOverlay = null;
        if (handle) {
            deps.closeOverlay(handle);
        }
    };
    const recordMutation = (id, approval) => {
        if (!refreshRunner.isRunning()) {
            return;
        }
        mutationVersion += 1;
        mutations.set(id, { version: mutationVersion, approval });
    };
    const remove = (id, record = true) => {
        queue = queue.filter((approval) => approval.id !== id);
        dismissedIds.delete(id);
        if (record) {
            recordMutation(id, null);
        }
    };
    const add = (approval, record = true) => {
        queue = queue.filter((entry) => entry.id !== approval.id);
        queue.push(approval);
        queue.sort((left, right) => left.createdAtMs - right.createdAtMs);
        if (record) {
            recordMutation(approval.id, approval);
        }
    };
    const matchesActiveSession = (approval) => matchesOwnedTuiSession(deps.getSessionKey(), deps.getAgentId(), approval.request);
    const prune = () => {
        const now = nowMs();
        for (const approval of queue.filter((entry) => entry.expiresAtMs <= now)) {
            remove(approval.id);
        }
    };
    const presentNext = () => {
        if (disposed || activeId) {
            return;
        }
        prune();
        const approval = queue.find((candidate) => !resolvingIds.has(candidate.id) &&
            !dismissedIds.has(candidate.id) &&
            matchesActiveSession(candidate));
        if (!approval) {
            return;
        }
        activeId = approval.id;
        const surfaceLabel = approvalSurfaceLabel(approval);
        const decisions = approval.request.allowedDecisions ?? DEFAULT_DECISIONS;
        const selector = createSelector(decisions.map((decision) => DECISION_ITEMS[decision]));
        let allowDecisionArmed = false;
        let prompt = null;
        const denyIndex = decisions.indexOf("deny");
        let selectedDecision = denyIndex >= 0 ? decisions[denyIndex] : decisions[0];
        if (denyIndex >= 0) {
            selector.setSelectedIndex?.(denyIndex);
        }
        selector.onSelectionChange = (item) => {
            const decision = parseDecision(item.value);
            if (!decision || decision === selectedDecision) {
                return;
            }
            selectedDecision = decision;
            allowDecisionArmed = decision !== "deny";
            prompt?.setConfirmation("");
        };
        const resolve = async (decision) => {
            if (activeId !== approval.id) {
                return;
            }
            clearExpiryTimer();
            activeId = null;
            resolvingIds.add(approval.id);
            closeActiveOverlay();
            deps.requestRender();
            let stale = false;
            try {
                if (!deps.client.resolvePluginApproval) {
                    throw new Error("plugin approval resolution is unavailable");
                }
                const result = await deps.client.resolvePluginApproval(approval.id, decision);
                if (result?.ok === false) {
                    stale = true;
                }
                else {
                    remove(approval.id);
                    deps.chatLog.addSystem(`${surfaceLabel}: ${decisionLabel(decision)}`);
                }
            }
            catch (error) {
                if (isApprovalStaleError(error)) {
                    stale = true;
                }
                else {
                    deps.chatLog.addSystem(`${surfaceLabel} failed: ${formatErrorMessage(error)}`);
                }
            }
            if (stale) {
                remove(approval.id);
                deps.chatLog.addSystem(`${surfaceLabel}: no longer pending`);
                try {
                    await refreshApprovals();
                }
                catch (error) {
                    deps.chatLog.addSystem(`${surfaceLabel} refresh failed: ${formatErrorMessage(error)}`);
                }
            }
            resolvingIds.delete(approval.id);
            presentNext();
            if (!disposed) {
                deps.requestRender();
            }
        };
        selector.onSelect = (item) => {
            const decision = parseDecision(item.value);
            if (!decision) {
                return;
            }
            if (decision !== "deny" && !allowDecisionArmed) {
                allowDecisionArmed = true;
                prompt?.setConfirmation(`Press Enter again to confirm ${item.label}.`);
                deps.requestRender();
                return;
            }
            void resolve(decision);
        };
        selector.onCancel = () => {
            const deny = decisions.includes("deny") ? "deny" : null;
            if (deny) {
                void resolve(deny);
                return;
            }
            clearExpiryTimer();
            dismissedIds.add(approval.id);
            activeId = null;
            closeActiveOverlay();
            deps.chatLog.addSystem(`${surfaceLabel}: dismissed; request remains pending`);
            presentNext();
            deps.requestRender();
        };
        const timer = setTimeoutFn(() => {
            if (activeId !== approval.id) {
                return;
            }
            expiryTimer = null;
            activeId = null;
            remove(approval.id);
            closeActiveOverlay();
            deps.chatLog.addSystem(`${surfaceLabel}: expired`);
            presentNext();
            deps.requestRender();
        }, Math.max(1, approval.expiresAtMs - nowMs()));
        expiryTimer = timer;
        if (typeof timer !== "number") {
            timer.unref?.();
        }
        prompt = new PluginApprovalPrompt(surfaceLabel, approval, selector);
        activeOverlay = deps.openOverlay(prompt);
        deps.requestRender();
    };
    const applySnapshot = (approvals, startedAtVersion) => {
        const next = new Map(approvals.map((approval) => [approval.id, approval]));
        for (const [id, mutation] of mutations) {
            if (mutation.version <= startedAtVersion) {
                mutations.delete(id);
                continue;
            }
            if (mutation.approval) {
                next.set(id, mutation.approval);
            }
            else {
                next.delete(id);
            }
        }
        for (const id of dismissedIds) {
            if (!next.has(id)) {
                dismissedIds.delete(id);
            }
        }
        queue = [...next.values()].toSorted((left, right) => left.createdAtMs - right.createdAtMs);
    };
    async function refreshOnce() {
        if (disposed || !deps.client.listPluginApprovals) {
            return;
        }
        const startedAtVersion = mutationVersion;
        const payload = await deps.client.listPluginApprovals();
        if (disposed || !Array.isArray(payload)) {
            return;
        }
        const approvals = [];
        for (const entry of payload) {
            const approval = parseTuiPluginApproval(entry);
            if (approval) {
                approvals.push(approval);
            }
        }
        applySnapshot(approvals, startedAtVersion);
        if (activeId && !queue.some((approval) => approval.id === activeId)) {
            clearExpiryTimer();
            activeId = null;
            closeActiveOverlay();
        }
        presentNext();
        deps.requestRender();
    }
    const refreshApprovals = async () => {
        if (disposed || !deps.client.listPluginApprovals) {
            return;
        }
        await refreshRunner.run();
    };
    return {
        handleEvent(event, payload) {
            if (disposed) {
                return;
            }
            if (event === "plugin.approval.requested") {
                const approval = parseTuiPluginApproval(payload);
                if (approval) {
                    add(approval);
                    presentNext();
                }
                return;
            }
            if (event !== "plugin.approval.resolved" && event !== "plugin.approval.removed") {
                return;
            }
            const id = parseResolvedApprovalId(payload);
            if (!id) {
                return;
            }
            remove(id);
            resolvingIds.delete(id);
            if (activeId === id) {
                clearExpiryTimer();
                activeId = null;
                closeActiveOverlay();
            }
            presentNext();
            deps.requestRender();
        },
        refresh: refreshApprovals,
        sessionChanged() {
            if (disposed) {
                return;
            }
            const activeApproval = activeId
                ? queue.find((approval) => approval.id === activeId)
                : undefined;
            if (activeApproval && !matchesActiveSession(activeApproval)) {
                clearExpiryTimer();
                activeId = null;
                closeActiveOverlay();
                deps.requestRender();
            }
            presentNext();
        },
        dispose() {
            if (disposed) {
                return;
            }
            disposed = true;
            clearExpiryTimer();
            queue = [];
            dismissedIds.clear();
            mutations.clear();
            resolvingIds.clear();
            if (activeId) {
                activeId = null;
                closeActiveOverlay();
                deps.requestRender();
            }
        },
    };
}
