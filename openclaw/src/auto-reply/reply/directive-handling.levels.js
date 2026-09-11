// Parses directive level values for reasoning, verbosity, and elevated mode.
import { normalizeFastMode, } from "../thinking.js";
/** Resolves current directive levels from session, agent, and config defaults. */
export async function resolveCurrentDirectiveLevels(params) {
    const resolvedDefaultThinkLevel = params.sessionEntry?.thinkingLevel ??
        (await params.resolveDefaultThinkingLevel()) ??
        params.agentCfg?.thinkingDefault;
    const currentThinkLevel = resolvedDefaultThinkLevel;
    const currentFastMode = normalizeFastMode(params.sessionEntry?.fastMode) ??
        normalizeFastMode(params.agentEntry?.fastModeDefault);
    const currentVerboseLevel = params.sessionEntry?.verboseLevel ??
        params.agentCfg?.verboseDefault;
    const currentReasoningLevel = params.sessionEntry?.reasoningLevel ??
        params.agentEntry?.reasoningDefault ??
        params.agentCfg?.reasoningDefault ??
        "off";
    const currentElevatedLevel = params.sessionEntry?.elevatedLevel ??
        params.agentCfg?.elevatedDefault;
    return {
        currentThinkLevel,
        currentFastMode,
        currentVerboseLevel,
        currentReasoningLevel,
        currentElevatedLevel,
    };
}
