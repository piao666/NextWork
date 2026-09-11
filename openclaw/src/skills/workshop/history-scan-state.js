import { createHash } from "node:crypto";
import path from "node:path";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { resolveSessionStorePathCore } from "../../config/sessions/paths.js";
import { createCorePluginStateSyncKeyedStore, MAX_PLUGIN_STATE_ENTRIES_PER_PLUGIN, } from "../../plugin-state/plugin-state-store.js";
const HISTORY_SCAN_SCHEMA = "openclaw.skill-workshop.history-scan.v1";
export function historyScanStore(env) {
    return createCorePluginStateSyncKeyedStore({
        ownerId: "core:skill-workshop",
        namespace: "history-scan",
        maxEntries: MAX_PLUGIN_STATE_ENTRIES_PER_PLUGIN,
        overflowPolicy: "reject-new",
        ...(env ? { env } : {}),
    });
}
export function historyScanStateKey(agentId, workspaceDir, storePath) {
    const scope = createHash("sha256")
        .update(`${agentId}\0${path.resolve(workspaceDir)}\0${path.resolve(storePath)}`)
        .digest("hex");
    return `${agentId}:${scope}`;
}
export function emptyHistoryScanResult() {
    return {
        schema: HISTORY_SCAN_SCHEMA,
        hasScanned: false,
        reviewedSessions: 0,
        ideasFound: 0,
        hasMore: false,
        lastScanReviewed: 0,
        lastScanIdeas: 0,
    };
}
export function isStoredHistoryScanState(value) {
    return isRecord(value) && value.schema === HISTORY_SCAN_SCHEMA;
}
function loadHistoryScanState(params) {
    const storePath = resolveSessionStorePathCore(params.config.session?.store, {
        agentId: params.agentId,
        ...(params.env ? { env: params.env } : {}),
    });
    const value = historyScanStore(params.env).lookup(historyScanStateKey(params.agentId, params.workspaceDir, storePath));
    return isStoredHistoryScanState(value) ? value : undefined;
}
export function getSkillHistoryScanStatus(params) {
    return toPublicHistoryScanResult(loadHistoryScanState(params) ?? emptyHistoryScanResult());
}
export function toPublicHistoryScanResult(state) {
    const { oldestCursor: _oldestCursor, newestCursor: _newestCursor, pending: _pending, ...result } = state;
    return result;
}
export function withoutPendingHistoryScan(state) {
    const { pending: _pending, ...snapshot } = state;
    return snapshot;
}
export function withHistoryScanIdeas(params) {
    return {
        ...params.next,
        ideasFound: params.previous.ideasFound + params.ideasFound,
        lastScanIdeas: params.ideasFound,
    };
}
