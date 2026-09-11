import { randomBytes } from "node:crypto";
import { resolveGlobalMap } from "../../shared/global-singleton.js";
import { buildAgentHarnessUserInputAnswers, deliverAgentHarnessQuestionPrompt, deliverAgentHarnessUserInputPrompt, } from "./user-input-bridge.js";
const QUESTION_RPC_GRACE_MS = 10000;
const TERMINAL_QUESTION_ERROR_REASONS = new Set([
    "QUESTION_ALREADY_TERMINAL",
    "QUESTION_NOT_FOUND",
]);
const pendingAgentQuestions = resolveGlobalMap(Symbol.for("openclaw.pendingAgentQuestions"), (questions) => {
    const error = new Error("gateway lifecycle ended before question registration completed");
    for (const state of questions.values()) {
        if (state.kind === "gateway") {
            state.rejectRegistration(error);
        }
        else {
            state.settle();
        }
    }
    questions.clear();
});
function readQuestionErrorReason(error) {
    if (!error || typeof error !== "object") {
        return undefined;
    }
    const requestError = error;
    if (requestError.name !== "GatewayClientRequestError") {
        return undefined;
    }
    const details = requestError.details;
    if (!details || typeof details !== "object" || Array.isArray(details)) {
        return undefined;
    }
    const reason = details.reason;
    return typeof reason === "string" ? reason : undefined;
}
function isTerminalAgentQuestionError(error) {
    const reason = readQuestionErrorReason(error);
    return reason !== undefined && TERMINAL_QUESTION_ERROR_REASONS.has(reason);
}
async function observeCommittedAnswer(answer) {
    if (!answer) {
        return false;
    }
    let timer;
    try {
        const result = await Promise.race([
            answer,
            new Promise((resolve) => {
                timer = setTimeout(() => resolve(undefined), 1000);
                timer.unref?.();
            }),
        ]);
        return result?.status === "answered";
    }
    catch {
        return false;
    }
    finally {
        if (timer) {
            clearTimeout(timer);
        }
    }
}
async function resolvePendingAgentQuestionAnswers(state, answers) {
    const gatewayAnswers = {
        answers: Object.fromEntries(Object.entries(answers.answers).map(([questionId, answer]) => [questionId, answer.answers])),
    };
    try {
        await state.gatewayCall("question.resolve", {}, { id: state.questionId, answers: gatewayAnswers, resolvedBy: "plain-text" });
        return true;
    }
    catch (error) {
        if (isTerminalAgentQuestionError(error)) {
            return false;
        }
        // The wait observes a committed resolve even if the resolve response was lost.
        if (await observeCommittedAnswer(state.answer)) {
            return true;
        }
        state.resolving = false;
        throw error;
    }
}
/** Registers one gateway question as the next plain-text claim target for its session. */
export function registerPendingAgentQuestion(params) {
    const sessionKey = params.sessionKey.trim();
    const existing = pendingAgentQuestions.get(sessionKey);
    if (existing) {
        throw new Error(`session already has a pending agent input request: ${sessionKey}`);
    }
    let resolveRegistration;
    let rejectRegistration;
    const registration = new Promise((resolve, reject) => {
        resolveRegistration = resolve;
        rejectRegistration = reject;
    });
    void registration.catch(() => undefined);
    let registrationAttached = false;
    const state = {
        kind: "gateway",
        ...params,
        sessionKey,
        registration,
        rejectRegistration,
        attachRegistration: (promise) => {
            if (registrationAttached) {
                throw new Error("gateway question registration already attached");
            }
            registrationAttached = true;
            promise.then(resolveRegistration, rejectRegistration);
        },
        cancelRequested: false,
        resolving: false,
    };
    pendingAgentQuestions.set(sessionKey, state);
    return {
        attachRegistration: state.attachRegistration,
        setAnswer: async (answer) => {
            if (pendingAgentQuestions.get(sessionKey) !== state) {
                return false;
            }
            state.answer = answer;
            if (!state.bufferedAnswers) {
                return false;
            }
            const resolved = await resolvePendingAgentQuestionAnswers(state, state.bufferedAnswers);
            if (resolved) {
                delete state.bufferedAnswers;
            }
            return resolved;
        },
        isCancellationRequested: () => state.cancelRequested,
        isResolving: () => state.cancelRequested || state.resolving,
        dispose: () => {
            if (pendingAgentQuestions.get(sessionKey) === state) {
                pendingAgentQuestions.delete(sessionKey);
            }
            if (!registrationAttached) {
                rejectRegistration(new Error("gateway question registration disposed before attachment"));
            }
        },
    };
}
/** Claims the next queued plain-text message for the session's gateway question. */
export async function claimPendingAgentQuestionAnswer(params) {
    const sessionKey = params.sessionKey?.trim();
    const state = sessionKey ? pendingAgentQuestions.get(sessionKey) : undefined;
    if (!state || state.resolving || (state.kind === "gateway" && state.cancelRequested)) {
        return false;
    }
    if (state.kind === "secret") {
        state.resolving = true;
        return state.settle(params.text);
    }
    state.resolving = true;
    const answers = buildAgentHarnessUserInputAnswers(state.questions, params.text);
    if (!state.answer) {
        // A consumed claim must be backed by a registered gateway question; if
        // registration fails the message returns false so normal steering runs.
        try {
            await state.registration;
        }
        catch {
            state.resolving = false;
            return false;
        }
        if (pendingAgentQuestions.get(state.sessionKey) !== state) {
            state.resolving = false;
            return false;
        }
    }
    // Persist only once this claim is committed to consuming the message;
    // persisting earlier double-records the turn when the claim falls through.
    try {
        await params.persist?.();
    }
    catch (error) {
        state.resolving = false;
        throw error;
    }
    if (!state.answer) {
        // Accepted tradeoff: the claim acknowledges once registration commits. If
        // the later buffered resolve fails non-terminally the question is still
        // live on every surface, so the user can re-answer; replaying the text
        // into steering would double-process it in the common path.
        state.bufferedAnswers = answers;
        return true;
    }
    return await resolvePendingAgentQuestionAnswers(state, answers);
}
/** Cancels a question before the same inbound message takes another route. */
export async function cancelPendingAgentQuestionForSession(params) {
    const sessionKey = params.sessionKey?.trim();
    const state = sessionKey ? pendingAgentQuestions.get(sessionKey) : undefined;
    if (!state || state.resolving) {
        return false;
    }
    if (state.kind === "secret") {
        state.resolving = true;
        return state.settle();
    }
    state.cancelRequested = true;
    state.resolving = true;
    try {
        await state.gatewayCall("question.resolve", { timeoutMs: QUESTION_RPC_GRACE_MS }, { id: state.questionId, cancel: true, resolvedBy: params.resolvedBy });
        state.onCancel?.(params.resolvedBy);
        return true;
    }
    catch (error) {
        if (isTerminalAgentQuestionError(error)) {
            state.onCancel?.(params.resolvedBy);
            return true;
        }
        state.cancelRequested = false;
        state.resolving = false;
        throw error;
    }
}
/** Presents one warned secret prompt and keeps its answer out of durable question records. */
function runAgentHarnessSecretInput(params) {
    params.signal?.throwIfAborted();
    const sessionKey = params.sessionKey.trim();
    if (!sessionKey) {
        throw new Error("secret input requires a session key");
    }
    if (pendingAgentQuestions.has(sessionKey)) {
        throw new Error(`session already has a pending agent input request: ${sessionKey}`);
    }
    return new Promise((resolve) => {
        let settled = false;
        const finish = (text) => {
            if (settled || pendingAgentQuestions.get(sessionKey) !== state) {
                return false;
            }
            settled = true;
            pendingAgentQuestions.delete(sessionKey);
            clearTimeout(timeout);
            params.signal?.removeEventListener("abort", onAbort);
            resolve(text);
            return true;
        };
        const onAbort = () => finish();
        const timeout = setTimeout(onAbort, params.timeoutMs);
        timeout.unref?.();
        const state = {
            kind: "secret",
            sessionKey,
            resolving: false,
            settle: finish,
        };
        pendingAgentQuestions.set(sessionKey, state);
        params.signal?.addEventListener("abort", onAbort, { once: true });
        if (params.signal?.aborted) {
            onAbort();
            return;
        }
        void deliverAgentHarnessUserInputPrompt(params.delivery, params.questions, params.promptOptions).catch(() => finish());
    });
}
/** Registers, presents, and waits for one harness-owned gateway question record. */
export async function runAgentHarnessGatewayQuestion(params) {
    if (params.questions.some((question) => question.isSecret)) {
        const text = await runAgentHarnessSecretInput({
            questions: params.questions,
            sessionKey: params.sessionKey,
            timeoutMs: params.timeoutMs,
            delivery: params.delivery,
            promptOptions: params.promptOptions,
            signal: params.signal,
        });
        if (text === undefined) {
            return { status: "cancelled" };
        }
        const parsed = buildAgentHarnessUserInputAnswers(params.questions, text);
        return {
            status: "answered",
            answers: {
                answers: Object.fromEntries(Object.entries(parsed.answers).map(([id, answer]) => [id, answer.answers])),
            },
        };
    }
    const questionId = params.questionId ?? `ask_${randomBytes(16).toString("hex")}`;
    const questions = params.questions.map(({ id, ...question }) => ({
        ...question,
        questionId: id,
        options: [...(question.options ?? [])],
    }));
    let aborted = false;
    params.signal?.throwIfAborted();
    const claim = registerPendingAgentQuestion({
        questionId,
        sessionKey: params.sessionKey,
        questions: params.questions,
        gatewayCall: params.gatewayCall,
    });
    const registration = Promise.resolve().then(() => params.gatewayCall("question.request", {}, {
        id: questionId,
        questions,
        sessionKey: params.sessionKey,
        ...(params.agentId ? { agentId: params.agentId } : {}),
        ...(params.runId ? { runId: params.runId } : {}),
        timeoutMs: params.timeoutMs,
    }, params.signal ? { signal: params.signal } : undefined));
    claim.attachRegistration(registration);
    const cancel = async (resolvedBy) => {
        try {
            return (await params.gatewayCall("question.resolve", { timeoutMs: QUESTION_RPC_GRACE_MS }, { id: questionId, cancel: true, resolvedBy }));
        }
        catch (error) {
            if (!isTerminalAgentQuestionError(error)) {
                throw error;
            }
            try {
                const result = (await params.gatewayCall("question.waitAnswer", { timeoutMs: QUESTION_RPC_GRACE_MS }, { id: questionId, timeoutMs: 1000 }));
                return result.status === "answered" ? result : undefined;
            }
            catch {
                return undefined;
            }
        }
    };
    const onAbort = () => {
        aborted = true;
        // Release the session slot synchronously so a replacement request can register
        // while the best-effort gateway cancellation finishes.
        claim.dispose();
        void cancel("run-abort").catch(() => undefined);
    };
    try {
        params.signal?.addEventListener("abort", onAbort, { once: true });
        if (params.signal?.aborted) {
            onAbort();
            params.signal.throwIfAborted();
        }
        const request = await registration;
        if (request.id !== questionId) {
            throw new Error("question.request returned an unexpected question id");
        }
        // Cancellation can race registration. Retry against the committed ID and
        // never present a stale prompt after the inbound message took another route.
        if (aborted || claim.isCancellationRequested() || params.signal?.aborted) {
            const terminal = await cancel(aborted || params.signal?.aborted ? "run-abort" : "superseded-input");
            if (terminal?.status === "answered") {
                return terminal;
            }
            return { status: "cancelled" };
        }
        const answer = params.gatewayCall("question.waitAnswer", { timeoutMs: params.timeoutMs + QUESTION_RPC_GRACE_MS }, { id: questionId, timeoutMs: params.timeoutMs }, params.signal ? { signal: params.signal } : undefined);
        const bufferedAnswer = await claim.setAnswer(answer);
        const answerOutcome = answer.then((result) => ({ kind: "answer", result }), (error) => ({ kind: "answer-error", error }));
        const finishAnswer = async (result) => {
            if (result.status !== "pending") {
                return result;
            }
            return (await cancel("wait-timeout")) ?? { status: "cancelled" };
        };
        if (bufferedAnswer) {
            const terminal = await answerOutcome;
            if (terminal.kind === "answer-error") {
                throw terminal.error;
            }
            return await finishAnswer(terminal.result);
        }
        const beforeDelivery = await Promise.race([
            answerOutcome,
            new Promise((resolve) => {
                setTimeout(() => resolve({ kind: "delivery-ready" }), 0);
            }),
        ]);
        if (beforeDelivery.kind === "answer") {
            return await finishAnswer(beforeDelivery.result);
        }
        if (beforeDelivery.kind === "answer-error") {
            throw beforeDelivery.error;
        }
        if (claim.isResolving()) {
            // A registration-time text claim is already answering this question; a
            // prompt delivered now would be stale before it renders.
            const outcome = await answerOutcome;
            if (outcome.kind === "answer-error") {
                throw outcome.error;
            }
            return await finishAnswer(outcome.result);
        }
        const deliveryAbort = new AbortController();
        const delivery = deliverAgentHarnessQuestionPrompt(params.delivery, questionId, params.questions, params.promptOptions, deliveryAbort.signal);
        const deliveryOutcome = delivery.then(() => ({ kind: "delivery" }), (error) => ({ kind: "delivery-error", error }));
        const first = await Promise.race([answerOutcome, deliveryOutcome]);
        if (first.kind === "answer") {
            deliveryAbort.abort(new Error("gateway question resolved before prompt delivery"));
            return await finishAnswer(first.result);
        }
        if (first.kind === "answer-error") {
            deliveryAbort.abort(first.error);
            throw first.error;
        }
        if (first.kind === "delivery-error") {
            const terminal = await cancel("prompt-delivery-failed");
            if (terminal?.status === "answered") {
                return terminal;
            }
            throw new Error("harness question prompt delivery failed", { cause: first.error });
        }
        const terminal = await answerOutcome;
        if (terminal.kind === "answer-error") {
            throw terminal.error;
        }
        return await finishAnswer(terminal.result);
    }
    catch (error) {
        try {
            const terminal = await cancel(params.signal?.aborted ? "run-abort" : "harness-error");
            if (terminal?.status === "answered") {
                return terminal;
            }
        }
        catch {
            // Preserve the original bridge failure.
        }
        if (params.signal?.aborted) {
            return { status: "cancelled" };
        }
        throw error;
    }
    finally {
        params.signal?.removeEventListener("abort", onAbort);
        claim.dispose();
    }
}
