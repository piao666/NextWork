// Channel bot-pair loop guard shared by turn adapters.
import { createPairLoopGuard, resolvePairLoopGuardSettings, } from "../../plugin-sdk/pair-loop-guard-runtime.js";
const channelBotPairLoopGuard = createPairLoopGuard({ pruneIntervalMs: 60000 });
/** Records a bot pair interaction and returns whether the loop guard should suppress it. */
export function recordChannelBotPairLoopAndCheckSuppression(params) {
    return channelBotPairLoopGuard.recordAndCheck({
        scopeId: params.scopeId,
        conversationId: params.conversationId,
        senderId: params.senderId,
        receiverId: params.receiverId,
        eventId: params.eventId,
        settings: resolvePairLoopGuardSettings({
            config: params.config,
            defaultsConfig: params.defaultsConfig,
            defaultEnabled: params.defaultEnabled,
        }),
        nowMs: params.nowMs,
    });
}
