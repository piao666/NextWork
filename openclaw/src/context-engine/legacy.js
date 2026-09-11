// Legacy context engine wraps pre-plugin context behavior behind the pluggable interface.
import { delegateCompactionToRuntime } from "./delegate.js";
import { CONTEXT_ENGINE_HOST_PARAMS } from "./registry.js";
/**
 * LegacyContextEngine wraps the existing compaction behavior behind the
 * ContextEngine interface, preserving 100% backward compatibility.
 *
 * - ingest: no-op (SessionManager handles message persistence)
 * - assemble: pass-through (existing sanitize/validate/limit pipeline in attempt.ts handles this)
 * - compact: delegates to the built-in compaction runtime
 */
export class LegacyContextEngine {
    info = {
        id: "legacy",
        name: "Legacy Context Engine",
        version: "1.0.0",
        acceptedHostParams: [...CONTEXT_ENGINE_HOST_PARAMS],
    };
    async ingest(_params) {
        // No-op: SessionManager handles message persistence in the legacy flow
        return { ingested: false };
    }
    async assemble(params) {
        // Pass-through: the existing sanitize -> validate -> limit -> repair pipeline
        // in attempt.ts handles context assembly for the legacy engine.
        // We just return the messages as-is with a rough token estimate.
        return {
            messages: params.messages,
            estimatedTokens: 0, // Caller handles estimation
        };
    }
    // Preserve the canonical delegate identity so the host knows the built-in
    // runtime, rather than this engine wrapper, owns the compaction watchdog.
    compact = delegateCompactionToRuntime;
}
