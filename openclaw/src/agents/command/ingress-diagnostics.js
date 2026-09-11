import { getRuntimeConfig } from "../../config/io.js";
import { isDiagnosticsEnabled, emitTrustedDiagnosticEvent } from "../../infra/diagnostic-events.js";
import { estimateUsageCost, resolveModelCostConfig } from "../../utils/usage-format.js";
import { hasNonzeroUsage } from "../usage.js";
/** Resolve the channel label for model.usage diagnostics from ingress run options. */
function ingressDiagnosticChannel(opts) {
    return opts.runContext?.messageChannel ?? opts.messageChannel ?? opts.channel ?? "http";
}
/** Emit the ingress-only model usage diagnostic after a completed agent run. */
export function emitIngressModelUsageDiagnostic(result, opts, agentDir) {
    const cfg = getRuntimeConfig();
    if (!isDiagnosticsEnabled(cfg)) {
        return;
    }
    const agentMeta = result.meta?.agentMeta;
    const usage = agentMeta?.diagnosticUsage ?? agentMeta?.usage;
    if (!agentMeta || !hasNonzeroUsage(usage)) {
        return;
    }
    const providerUsed = agentMeta.provider ?? "";
    const modelUsed = agentMeta.model ?? "";
    const input = usage.input ?? 0;
    const output = usage.output ?? 0;
    const cacheRead = usage.cacheRead ?? 0;
    const cacheWrite = usage.cacheWrite ?? 0;
    const usagePromptTokens = input + cacheRead + cacheWrite;
    const totalTokens = usage.total ?? usagePromptTokens + output;
    const hasBillableUsageBuckets = usage.input !== undefined ||
        usage.output !== undefined ||
        usage.cacheRead !== undefined ||
        usage.cacheWrite !== undefined;
    const costConfig = resolveModelCostConfig({
        provider: providerUsed,
        model: modelUsed,
        config: cfg,
        agentDir,
    });
    const costUsd = hasBillableUsageBuckets
        ? estimateUsageCost({ usage, cost: costConfig })
        : undefined;
    emitTrustedDiagnosticEvent({
        type: "model.usage",
        sessionKey: opts.sessionKey,
        sessionId: agentMeta.sessionId,
        channel: ingressDiagnosticChannel(opts),
        agentId: opts.agentId,
        provider: providerUsed,
        model: modelUsed,
        usage: {
            input,
            output,
            cacheRead,
            cacheWrite,
            promptTokens: usagePromptTokens,
            total: totalTokens,
        },
        lastCallUsage: agentMeta.lastCallUsage,
        context: {
            limit: agentMeta.contextTokens,
            ...(agentMeta.promptTokens !== undefined ? { used: agentMeta.promptTokens } : {}),
        },
        costUsd,
        durationMs: result.meta?.durationMs,
    });
}
