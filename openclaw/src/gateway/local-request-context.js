import { withLocalAgentCronJobsRemoved } from "../cron/local-service.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { getPluginRuntimeGatewayRequestScope, withPluginRuntimeGatewayRequestScope, } from "../plugins/runtime/gateway-request-scope.js";
import { loadGatewayConfigRevisionProjector } from "./config-revision-token.js";
import { NodeRegistry } from "./node-registry.js";
import { createChatRunState } from "./server-chat-state.js";
import { registerGatewayModelCatalogPrivateAccess } from "./server-model-catalog-auth.js";
import { loadGatewayModelCatalog, loadGatewayModelCatalogSnapshot, loadPreparedGatewayModelCatalogSnapshot, readPreparedGatewayModelCatalog, readPreparedGatewayModelCatalogOwnerSnapshot, } from "./server-model-catalog.js";
function cronUnavailable() {
    throw new Error("Cron is unavailable in local embedded agent gateway context.");
}
const unavailableCron = {
    start: async () => {
        cronUnavailable();
    },
    stop: () => { },
    pauseScheduling: () => { },
    resumeScheduling: () => { },
    status: async () => cronUnavailable(),
    list: async () => cronUnavailable(),
    listPage: async () => cronUnavailable(),
    add: async () => cronUnavailable(),
    update: async () => cronUnavailable(),
    updateWithPrecondition: async () => cronUnavailable(),
    remove: async () => cronUnavailable(),
    removeStaleJobFamily: async () => cronUnavailable(),
    removeAgentJobsTransactional: async () => cronUnavailable(),
    run: async () => cronUnavailable(),
    enqueueRun: async () => cronUnavailable(),
    getJob: () => undefined,
    readJob: async () => undefined,
    readScratch: async () => cronUnavailable(),
    writeScratch: async () => cronUnavailable(),
    getDefaultAgentId: () => undefined,
    wake: () => ({ ok: false, reason: "unwakeable-session-key" }),
};
/** Creates the minimal gateway context used by embedded local agent execution. */
function createLocalGatewayRequestContext(params) {
    const logGateway = createSubsystemLogger("gateway/local");
    const cron = {
        ...unavailableCron,
        removeAgentJobsTransactional: async (agentId, commit) => await withLocalAgentCronJobsRemoved(agentId, params.getRuntimeConfig, commit),
    };
    const sessionEvents = new Set();
    const chatRunState = createChatRunState();
    const loadCatalogSnapshot = (loadParams) => loadGatewayModelCatalogSnapshot({ ...loadParams, getConfig: params.getRuntimeConfig });
    registerGatewayModelCatalogPrivateAccess(loadCatalogSnapshot, {
        loadDeferred: (loadParams) => loadPreparedGatewayModelCatalogSnapshot({
            ...loadParams,
            getConfig: params.getRuntimeConfig,
        }),
        readPrepared: (loadParams) => readPreparedGatewayModelCatalogOwnerSnapshot({
            ...loadParams,
            getConfig: params.getRuntimeConfig,
        }),
    });
    const context = {
        deps: params.deps,
        configRevisionProjector: loadGatewayConfigRevisionProjector({ env: process.env }),
        cron,
        cronStorePath: "",
        getRuntimeConfig: params.getRuntimeConfig,
        notifyPluginMetadataChanged: () => { },
        resolveTerminalLaunchPolicy: () => ({ ok: false, block: { kind: "disabled" } }),
        isTerminalEnabled: () => false,
        loadGatewayModelCatalog: (loadParams) => loadGatewayModelCatalog({
            ...loadParams,
            getConfig: params.getRuntimeConfig,
        }),
        loadGatewayModelCatalogSnapshot: loadCatalogSnapshot,
        readPreparedGatewayModelCatalog: (loadParams) => readPreparedGatewayModelCatalog({ ...loadParams, getConfig: params.getRuntimeConfig }),
        readChatMetadata: async () => {
            throw new Error("Chat metadata is unavailable in local embedded agent gateway context.");
        },
        getHealthCache: () => null,
        refreshHealthSnapshot: async () => ({}),
        logHealth: { error: (message) => logGateway.error(message) },
        logGateway,
        incrementPresenceVersion: () => 0,
        getHealthVersion: () => 0,
        broadcast: () => { },
        broadcastToConnIds: () => { },
        nodeSendToSession: () => { },
        nodeSendToAllSubscribed: () => { },
        nodeSubscribe: () => { },
        nodeUnsubscribe: () => { },
        nodeUnsubscribeAll: () => { },
        hasConnectedTalkNode: async () => false,
        nodeRegistry: new NodeRegistry(),
        agentRunSeq: new Map(),
        chatAbortControllers: new Map(),
        chatQueuedTurns: new Map(),
        chatRunState,
        addChatRun: chatRunState.registry.add,
        removeChatRun: chatRunState.registry.remove,
        subscribeSessionEvents: (connId) => {
            sessionEvents.add(connId);
        },
        unsubscribeSessionEvents: (connId) => {
            sessionEvents.delete(connId);
        },
        subscribeSessionMessageEvents: () => undefined,
        unsubscribeSessionMessageEvents: () => { },
        unsubscribeAllSessionEvents: (connId) => {
            sessionEvents.delete(connId);
        },
        getSessionEventSubscriberConnIds: () => sessionEvents,
        registerToolEventRecipient: () => { },
        dedupe: new Map(),
        wizardSessions: new Map(),
        systemAgentSessions: new Map(),
        findRunningWizard: () => null,
        purgeWizardSession: () => { },
        getRuntimeSnapshot: () => ({}),
        startChannel: async () => {
            throw new Error("Channel start is unavailable in local embedded agent gateway context.");
        },
        stopChannel: async () => {
            throw new Error("Channel stop is unavailable in local embedded agent gateway context.");
        },
        markChannelLoggedOut: () => { },
        wizardRunner: async () => {
            throw new Error("Onboarding wizard is unavailable in local embedded agent gateway context.");
        },
        channelWizardRunner: async () => {
            throw new Error("Channel setup wizard is unavailable in local embedded agent gateway context.");
        },
        broadcastVoiceWakeChanged: () => { },
        broadcastVoiceWakeRoutingChanged: () => { },
        unavailableGatewayMethods: new Set(),
    };
    context.createAgentTurnFacade = async (principal) => {
        const { createInternalAgentTurnFacade } = await import("./agent-turn/internal-facade.runtime.js");
        return createInternalAgentTurnFacade({ ...principal, getContext: () => context });
    };
    return context;
}
/** Runs code inside a local gateway request scope unless an outer scope already exists. */
export function withLocalGatewayRequestScope(params, run) {
    const existing = getPluginRuntimeGatewayRequestScope();
    if (existing?.context) {
        return run();
    }
    const context = createLocalGatewayRequestContext(params);
    return withPluginRuntimeGatewayRequestScope({
        ...existing,
        context,
        isWebchatConnect: existing?.isWebchatConnect ?? (() => false),
    }, run);
}
