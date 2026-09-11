import { buildEmbeddedSystemPrompt } from "../system-prompt.js";
/**
 * Builds the embedded system prompt and applies provider-specific transforms
 * unless this is a raw model run. Raw runs still keep `baseSystemPrompt` for
 * diagnostics/cache boundaries, but submit an empty provider prompt.
 */
export function buildAttemptSystemPrompt(params) {
    const baseSystemPrompt = buildEmbeddedSystemPrompt(params.embeddedSystemPrompt);
    const systemPrompt = params.isRawModelRun
        ? ""
        : params.transformProviderSystemPrompt({
            provider: params.providerTransform.provider,
            config: params.providerTransform.config,
            workspaceDir: params.providerTransform.workspaceDir,
            context: {
                ...params.providerTransform.context,
                systemPrompt: baseSystemPrompt,
            },
        });
    return {
        baseSystemPrompt,
        systemPrompt,
    };
}
