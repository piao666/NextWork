/**
 * Reads normalized context-token metadata from resolved model definitions.
 */
import { asFiniteNumber } from "@openclaw/normalization-core/number-coercion";
/** Returns finite context-token metadata when a model discovery source provided it. */
/** Prefer contextTokens, then contextWindow, when present on model metadata. */
export function readAgentModelContextTokens(model) {
    const value = model?.contextTokens;
    return asFiniteNumber(value);
}
