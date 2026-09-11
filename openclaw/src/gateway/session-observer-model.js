import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { z } from "zod";
import { SESSION_OBSERVER_HEALTH_VALUES, } from "../../packages/gateway-protocol/src/schema/sessions.js";
import { normalizeAgentRunTerminalReplySnapshot } from "../agents/agent-run-terminal-reply.js";
import { terminalHealthFor, } from "../agents/session-activity-notes.js";
import { loadSessionEntryReadOnly, patchSessionEntryCore, } from "../config/sessions/session-accessor.js";
import { pruneMapToMaxSize } from "../infra/map-size.js";
import { redactToolPayloadText } from "../logging/redact.js";
import { normalizeAgentId, parseAgentSessionKey } from "../routing/session-key.js";
import { resolveSessionSubscriptionKey } from "./session-subscription-keys.js";
const HEADLINE_MAX_CHARS = 120;
const ASSESSMENT_MAX_CHARS = 320;
const MAX_REVISION_FLOORS = 256;
const MAX_SUPERSEDED_RUNS = 256;
const MAX_DORMANT_RUNS = 256;
const MAX_DISABLED_RUNS = 512;
export const SESSION_OBSERVER_MODEL_MAX_TOKENS = 300;
export function sessionObserverScopeKey(sessionKey, agentId) {
    return parseAgentSessionKey(sessionKey)
        ? sessionKey
        : `agent:${normalizeAgentId(agentId)}:${sessionKey}`;
}
export function rememberSessionObserverRevisionFloor(floors, sessionKey, candidate) {
    const current = floors.get(sessionKey);
    if (!current || candidate.revision > current.revision) {
        floors.delete(sessionKey);
        floors.set(sessionKey, candidate);
    }
    pruneMapToMaxSize(floors, MAX_REVISION_FLOORS);
}
export function rememberSessionObserverDormantRun(runs, floors, run) {
    runs.delete(run.runId);
    runs.set(run.runId, run);
    while (runs.size > MAX_DORMANT_RUNS) {
        const oldest = runs.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        const evicted = runs.get(oldest);
        runs.delete(oldest);
        if (evicted) {
            // Evicted dormant runs keep revision continuity through the bounded floor
            // map so a later resume cannot restart below an already broadcast revision.
            rememberSessionObserverRevisionFloor(floors, resolveSessionSubscriptionKey(evicted.sessionKey, evicted.agentId), {
                revision: evicted.revision,
                previousDigest: evicted.previousDigest,
            });
        }
    }
}
export function rememberSessionObserverDisabledRun(runs, runId) {
    runs.delete(runId);
    runs.add(runId);
    while (runs.size > MAX_DISABLED_RUNS) {
        const oldest = runs.values().next().value;
        if (oldest === undefined) {
            break;
        }
        runs.delete(oldest);
    }
}
export function markSessionObserverRunSuperseded(runs, runId, observedAt) {
    runs.delete(runId);
    runs.set(runId, observedAt);
    pruneMapToMaxSize(runs, MAX_SUPERSEDED_RUNS);
}
export function createDormantSessionObserverRun(state) {
    return {
        sessionKey: state.sessionKey,
        sessionId: state.sessionId,
        runId: state.runId,
        agentId: state.agentId,
        ...(state.utilityModelRef ? { utilityModelRef: state.utilityModelRef } : {}),
        startedAt: state.startedAt,
        lastPersistedAt: state.lastPersistedAt,
        revision: state.revision,
        digestCount: state.digestCount,
        consecutiveFailures: state.consecutiveFailures,
        ...(state.lastPublishedPreambleHeadline
            ? { lastPreambleHeadline: state.lastPublishedPreambleHeadline }
            : {}),
        planProgress: state.planProgress,
        previousDigest: state.previousDigest,
    };
}
let completionRuntimePromise;
function loadCompletionRuntime() {
    completionRuntimePromise ??= import("../agents/simple-completion-runtime.js");
    return completionRuntimePromise;
}
export async function defaultPrepareModel(params) {
    return await (await loadCompletionRuntime()).prepareSimpleCompletionModelForAgent(params);
}
export async function defaultCompleteModel(params) {
    return await (await loadCompletionRuntime()).completeWithPreparedSimpleCompletionModel(params);
}
export const SESSION_OBSERVER_SYSTEM_PROMPT = [
    "You judge the trajectory of a running AI agent session for an operator status surface.",
    "Judge whether the agent is progressing, grinding through necessary work, stuck in a repeated failing loop, waiting on the user, wrapping up, done, or failed.",
    "Do not transcribe the activity log. Summarize what it is doing and how it is going.",
    "Use American English and present tense. Do not use markdown in string values.",
    'Set health to exactly one of "on-track", "grinding", "stuck", "waiting-on-user", "wrapping-up", "done", or "failed".',
    'Return strict JSON only, for example: {"headline":"Checking the fix","assessment":"Tests are passing.","health":"on-track","planProgress":{"completed":2,"total":3}}. Omit optional fields instead of setting them to null.',
].join(" ");
const ModelDigestSchema = z
    .strictObject({
    headline: z.string().min(1),
    assessment: z.string().min(1).optional(),
    health: z.enum(SESSION_OBSERVER_HEALTH_VALUES),
    planProgress: z
        .strictObject({
        completed: z.number().int().nonnegative(),
        total: z.number().int().nonnegative(),
    })
        .refine((value) => value.completed <= value.total)
        .optional(),
})
    .strict();
function sanitizeSessionObserverModelText(value, maxChars) {
    const normalized = redactToolPayloadText(value).replace(/\s+/gu, " ").trim();
    return truncateUtf16Safe(normalized, maxChars);
}
export function defaultReadSession(sessionKey, agentId) {
    // Read-only: observation must never materialize agent state (dirs, agent DB
    // registration) for agents that are not configured.
    return loadSessionEntryReadOnly({ sessionKey, agentId });
}
export async function defaultPersistDigest(params) {
    let missingEntry = false;
    const result = await patchSessionEntryCore({ sessionKey: params.sessionKey, agentId: params.agentId }, (entry, context) => {
        if (!context.existingEntry) {
            missingEntry = true;
            return null;
        }
        if (params.stillCurrent?.() === false) {
            return null;
        }
        if (params.sessionId && entry.sessionId !== params.sessionId) {
            return null;
        }
        if ((entry.observerDigest?.revision ?? 0) >= params.digest.revision) {
            return null;
        }
        return { observerDigest: params.digest };
    }, { preserveActivity: true });
    if (result) {
        return true;
    }
    return missingEntry ? null : false;
}
export async function synthesizeSessionObserverTerminalDigest(params) {
    const runId = params.source.event?.runId ?? params.source.state?.runId;
    if (!runId) {
        return undefined;
    }
    const sessionKey = params.source.event?.sessionKey ??
        params.source.state?.sessionKey ??
        params.dormant?.sessionKey;
    const agentId = params.source.event?.agentId ?? params.source.state?.agentId ?? params.dormant?.agentId;
    const health = params.source.event
        ? terminalHealthFor(params.source.event)
        : params.source.state?.terminalHealth;
    if (!sessionKey || !agentId || !health) {
        return undefined;
    }
    const session = params.readSession(sessionKey, agentId);
    const previous = [
        params.source.state?.previousDigest,
        params.dormant?.previousDigest,
        session?.observerDigest,
    ].find((digest) => digest?.runId === runId);
    if (!previous) {
        return undefined;
    }
    const sessionId = params.source.state?.sessionId ?? params.dormant?.sessionId ?? session?.sessionId;
    const terminalReply = params.source.event
        ? normalizeAgentRunTerminalReplySnapshot(params.source.event.data.terminalReply)
        : params.source.state?.terminalReply;
    const terminalHeadline = terminalReply?.disposition === "visible"
        ? sanitizeSessionObserverModelText(terminalReply.text, HEADLINE_MAX_CHARS)
        : undefined;
    const persistBounded = async (candidate) => {
        let lastError;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (params.stillCurrent?.() === false) {
                return false;
            }
            try {
                // null means the store entry is gone (unpersistable session) — treat as
                // a terminal false rather than a retryable failure.
                const persisted = await params.persistDigest({
                    sessionKey,
                    sessionId,
                    agentId,
                    digest: candidate,
                    stillCurrent: params.stillCurrent,
                });
                return persisted === true;
            }
            catch (error) {
                lastError = error;
            }
        }
        throw lastError;
    };
    if (previous.health === health) {
        // The live broadcast already matched the terminal health; only the durable
        // entry can lag behind the persist throttle. Catch it up without rebroadcast.
        if (previous.revision > (session?.observerDigest?.revision ?? 0)) {
            await persistBounded(previous);
        }
        return undefined;
    }
    const digest = {
        ...previous,
        sessionKey,
        agentId,
        runId,
        health,
        ...(terminalHeadline ? { headline: terminalHeadline } : {}),
        revision: previous.revision + 1,
        updatedAt: params.now(),
    };
    // A rejected write (reset session, newer stored revision) must not surface
    // to watchers as a committed terminal status.
    return (await persistBounded(digest)) ? digest : undefined;
}
export function buildSessionObserverPrompt(state, notes) {
    return JSON.stringify({
        previousDigest: state.previousDigest ?? null,
        newNotes: notes,
        planProgress: state.planProgress ?? null,
    });
}
/** Validates strict model JSON and applies the protocol's hard string caps. */
export function normalizeSessionObserverModelOutput(text) {
    let parsed;
    try {
        parsed = JSON.parse(text.trim());
    }
    catch {
        return null;
    }
    const result = ModelDigestSchema.safeParse(parsed);
    if (!result.success) {
        return null;
    }
    const headline = sanitizeSessionObserverModelText(result.data.headline, HEADLINE_MAX_CHARS);
    const assessment = result.data.assessment
        ? sanitizeSessionObserverModelText(result.data.assessment, ASSESSMENT_MAX_CHARS)
        : undefined;
    if (!headline || (result.data.assessment && !assessment)) {
        return null;
    }
    return {
        headline,
        ...(assessment ? { assessment } : {}),
        health: result.data.health,
        ...(result.data.planProgress ? { planProgress: result.data.planProgress } : {}),
    };
}
