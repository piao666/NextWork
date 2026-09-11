import { shouldHandleTextCommands } from "../commands-text-routing.js";
import { handleApproveCommandFromContext } from "./commands-approve.js";
import { buildCommandContext } from "./commands-context.js";
import { resolveCommandContextText } from "./context-text.js";
/** Resolve /approve before session admission so it can release the active run it reviews. */
export async function tryFastApproveFromMessage(params) {
    const triggerBodyNormalized = resolveCommandContextText(params.ctx);
    if (!/^\/approve(?:@[^\s]+)?(?:\s|$)/i.test(triggerBodyNormalized)) {
        return { handled: false };
    }
    const command = buildCommandContext({
        ctx: params.ctx,
        cfg: params.cfg,
        agentId: params.agentId,
        sessionKey: params.sessionKey,
        isGroup: params.ctx.ChatType === "group" || params.ctx.ChatType === "channel",
        triggerBodyNormalized,
        // Inbound finalization canonicalizes missing authorization to false before
        // constructing FinalizedRuntimeMsgContext, so this remains fail-closed.
        commandAuthorized: params.ctx.CommandAuthorized,
    });
    const result = await handleApproveCommandFromContext({ cfg: params.cfg, ctx: params.ctx, command }, shouldHandleTextCommands({
        cfg: params.cfg,
        surface: command.surface,
        commandSource: params.ctx.CommandSource,
    }));
    return result && !result.shouldContinue
        ? { handled: true, ...(result.reply ? { reply: result.reply } : {}) }
        : { handled: false };
}
