// Link-understanding apply step runs configured link processors and folds their output into inbound context.
import { finalizeInboundContext } from "../auto-reply/reply/inbound-context.js";
import { formatLinkUnderstandingBody } from "./format.js";
import { runLinkUnderstanding } from "./runner.js";
/** Runs link understanding and folds successful outputs into the inbound context. */
export async function applyLinkUnderstanding(params) {
    const result = await runLinkUnderstanding({
        cfg: params.cfg,
        ctx: params.ctx,
    });
    if (result.outputs.length === 0) {
        return result;
    }
    params.ctx.LinkUnderstanding = [...(params.ctx.LinkUnderstanding ?? []), ...result.outputs];
    const enrich = (body) => formatLinkUnderstandingBody({ body, outputs: result.outputs });
    // Preserve channel/media preparation independently from the transport body.
    params.ctx.agentText = enrich(params.ctx.agentText ?? params.ctx.BodyForAgent ?? params.ctx.Body);
    params.ctx.Body = enrich(params.ctx.Body);
    finalizeInboundContext(params.ctx, { forceBodyForCommands: true });
    return result;
}
