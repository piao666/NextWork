/**
 * Forced-consult dedupe coordinator for realtime voice sessions.
 *
 * The relay may synthesize an OpenClaw consult when the model hesitates, but a
 * native provider tool call can still arrive later. This coordinator prevents
 * duplicate consults and keeps late native calls correlated to forced handles.
 */
import { resolveTimerTimeoutMs } from "@openclaw/normalization-core/number-coercion";
import { matchRealtimeVoiceConsultQuestions, readRealtimeVoiceConsultQuestion, } from "./consult-question.js";
const DEFAULT_REALTIME_VOICE_FORCED_CONSULT_NATIVE_DEDUPE_MS = 2000;
const DEFAULT_REALTIME_VOICE_FORCED_CONSULT_LIMIT = 12;
/** Create an in-memory forced-consult coordinator for one realtime session. */
export function createRealtimeVoiceForcedConsultCoordinator(options = {}) {
    const state = new Map();
    const recentNativeConsults = [];
    let nextId = 0;
    const now = options.now ?? Date.now;
    const limit = options.limit ?? DEFAULT_REALTIME_VOICE_FORCED_CONSULT_LIMIT;
    const nativeDedupeMs = options.nativeDedupeMs ?? DEFAULT_REALTIME_VOICE_FORCED_CONSULT_NATIVE_DEDUPE_MS;
    const setTimer = options.setTimer ??
        ((fn, ms) => {
            const timer = setTimeout(fn, ms);
            timer.unref?.();
            return { clear: () => clearTimeout(timer) };
        });
    const questionsMatch = options.questionsMatch ?? matchRealtimeVoiceConsultQuestions;
    const clearTimer = (stored) => {
        stored.timer?.clear();
        stored.timer = undefined;
    };
    const scheduleCleanup = (stored) => {
        stored.cleanupTimer?.clear();
        // Delivered/cancelled handles remain visible briefly so late provider tool
        // calls can be matched and suppressed instead of spoken twice.
        stored.cleanupTimer = setTimer(() => {
            if (state.get(stored.handle.id) === stored) {
                state.delete(stored.handle.id);
            }
        }, nativeDedupeMs);
    };
    const prune = () => {
        const earliestRecentNative = now() - nativeDedupeMs;
        for (let index = recentNativeConsults.length - 1; index >= 0; index -= 1) {
            const recent = recentNativeConsults[index];
            if (recent && recent.at < earliestRecentNative) {
                recentNativeConsults.splice(index, 1);
            }
        }
        while (recentNativeConsults.length > limit) {
            recentNativeConsults.shift();
        }
        while (state.size > limit) {
            const first = state.values().next().value;
            if (!first) {
                return;
            }
            // Bound memory/timer use for long calls with repeated forced consults.
            first.timer?.clear();
            first.cleanupTimer?.clear();
            state.delete(first.handle.id);
        }
    };
    const findMatching = (question) => {
        if (!question) {
            return undefined;
        }
        const stored = [...state.values()]
            .toReversed()
            .find((candidate) => candidate.questions.some((candidateQuestion) => questionsMatch(candidateQuestion, question)));
        return stored;
    };
    const rememberStoredQuestion = (stored, question) => {
        const trimmed = question?.trim();
        if (!trimmed) {
            return;
        }
        if (stored.questions.some((candidate) => questionsMatch(candidate, trimmed))) {
            return;
        }
        // Provider rewrites can use prompt/query aliases; remembering all observed
        // question variants improves later dedupe matching.
        stored.questions.push(trimmed);
    };
    const recordRecentNativeConsult = (question) => {
        recentNativeConsults.push({ question, at: now() });
        prune();
    };
    const hasRecentNativeConsult = (question, recentOptions = {}) => {
        prune();
        return recentNativeConsults
            .toReversed()
            .some((recent) => recent.question
            ? questionsMatch(recent.question, question)
            : recentOptions.allowUnknownQuestion === true);
    };
    const getStored = (handle) => state.get(handle.id);
    return {
        prepare(question, prepareOptions) {
            const trimmed = question.trim();
            if (!trimmed) {
                return undefined;
            }
            const id = prepareOptions?.id ?? `forced-consult:${now()}:${++nextId}`;
            const existing = state.get(id);
            if (existing) {
                existing.timer?.clear();
                existing.cleanupTimer?.clear();
            }
            const handle = {
                id,
                question: trimmed,
                ...(prepareOptions && "context" in prepareOptions
                    ? { context: prepareOptions.context }
                    : {}),
            };
            state.set(handle.id, {
                handle,
                createdAt: now(),
                nativeCallIds: new Set(),
                questions: [trimmed],
                pending: true,
                started: false,
                delivered: false,
                cancelled: false,
            });
            prune();
            return handle;
        },
        schedule(handle, delayMs, run) {
            const stored = getStored(handle);
            if (!stored || !stored.pending || stored.timer) {
                return;
            }
            stored.timer = setTimer(() => {
                stored.timer = undefined;
                if (state.get(handle.id) === stored && stored.pending && !stored.cancelled) {
                    run(handle);
                }
            }, 
            // Clamp pathological delays before they reach Node timer APIs.
            resolveTimerTimeoutMs(delayMs, 0, 0));
        },
        clearPending() {
            for (const stored of state.values()) {
                if (stored.pending) {
                    clearTimer(stored);
                    state.delete(stored.handle.id);
                }
            }
        },
        consumePending(question) {
            const pendingCandidates = [...state.values()].filter((candidate) => candidate.pending);
            // If there is exactly one pending forced consult, allow callers that do
            // not have readable question text to consume it unambiguously.
            const stored = !question && pendingCandidates.length === 1
                ? pendingCandidates[0]
                : pendingCandidates
                    .toReversed()
                    .find((candidate) => candidate.questions.some((candidateQuestion) => questionsMatch(candidateQuestion, question)));
            if (!stored?.pending) {
                return undefined;
            }
            clearTimer(stored);
            stored.pending = false;
            return stored.handle;
        },
        cancelPending(handle) {
            const stored = getStored(handle);
            if (!stored?.pending) {
                return;
            }
            clearTimer(stored);
            stored.pending = false;
            state.delete(handle.id);
        },
        recordNativeConsult(args, nativeCallId) {
            const question = readRealtimeVoiceConsultQuestion(args);
            recordRecentNativeConsult(question);
            // Native calls win over scheduled forced calls when they match a pending
            // question; the pending timer is cleared and the handle remains for dedupe.
            const pending = [...state.values()]
                .toReversed()
                .find((candidate) => candidate.pending &&
                candidate.questions.some((candidateQuestion) => questionsMatch(candidateQuestion, question)));
            if (pending) {
                clearTimer(pending);
                rememberStoredQuestion(pending, question);
                if (nativeCallId) {
                    pending.nativeCallIds.add(nativeCallId);
                }
                pending.pending = false;
                scheduleCleanup(pending);
                return { kind: "pending", question, handle: pending.handle };
            }
            const stored = findMatching(question);
            if (!stored) {
                return { kind: "none", question };
            }
            if (nativeCallId) {
                stored.nativeCallIds.add(nativeCallId);
            }
            rememberStoredQuestion(stored, question);
            if (stored.cancelled) {
                return { kind: "already_delivered", question, handle: stored.handle };
            }
            if (stored.delivered) {
                return { kind: "already_delivered", question, handle: stored.handle };
            }
            if (stored.started) {
                return { kind: "in_flight", question, handle: stored.handle };
            }
            return { kind: "none", question };
        },
        markStarted(handle) {
            const stored = getStored(handle);
            if (!stored) {
                return;
            }
            clearTimer(stored);
            stored.pending = false;
            stored.started = true;
        },
        markDelivered(handle) {
            const stored = getStored(handle);
            if (!stored) {
                return;
            }
            clearTimer(stored);
            stored.pending = false;
            stored.started = true;
            stored.delivered = true;
            scheduleCleanup(stored);
        },
        markCancelled(handle) {
            const stored = getStored(handle);
            if (!stored || stored.delivered) {
                return;
            }
            clearTimer(stored);
            stored.pending = false;
            stored.cancelled = true;
            scheduleCleanup(stored);
        },
        isCancelled(handle) {
            return getStored(handle)?.cancelled === true;
        },
        nativeCallIds(handle) {
            return [...(getStored(handle)?.nativeCallIds ?? [])];
        },
        handles() {
            return [...state.values()].map((stored) => stored.handle);
        },
        rememberQuestion(handle, question) {
            const stored = getStored(handle);
            if (stored) {
                rememberStoredQuestion(stored, question);
            }
        },
        findRecent(question) {
            prune();
            return findMatching(question)?.handle;
        },
        hasRecent(question) {
            return Boolean(findMatching(question));
        },
        hasRecentNativeConsult,
        remove(handle) {
            const stored = getStored(handle);
            stored?.timer?.clear();
            stored?.cleanupTimer?.clear();
            state.delete(handle.id);
        },
        clear() {
            for (const stored of state.values()) {
                stored.timer?.clear();
                stored.cleanupTimer?.clear();
            }
            state.clear();
            recentNativeConsults.length = 0;
        },
    };
}
