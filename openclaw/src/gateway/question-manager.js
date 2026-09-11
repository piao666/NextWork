// Gateway question manager.
// Tracks transient operator questions and short-lived terminal records in memory.
import { randomUUID } from "node:crypto";
import { resolveExpiresAtMsFromDurationMs, resolveTimerTimeoutMs, } from "@openclaw/normalization-core/number-coercion";
import { retainGatewayRootWorkAdmissionContinuationScope, } from "../process/gateway-work-admission.js";
/** Grace period for late question.waitAnswer and question.get calls. */
const QUESTION_RESOLVED_ENTRY_GRACE_MS = 15000;
export const QuestionManagerErrorCodes = {
    NOT_FOUND: "QUESTION_NOT_FOUND",
    ALREADY_TERMINAL: "QUESTION_ALREADY_TERMINAL",
    ID_IN_USE: "QUESTION_ID_IN_USE",
    INVALID_ANSWER: "QUESTION_INVALID_ANSWER",
    REQUESTER_INACTIVE: "QUESTION_REQUESTER_INACTIVE",
};
export class QuestionManagerError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "QuestionManagerError";
    }
}
function unrefTimer(timer) {
    timer.unref?.();
}
function waitResult(record) {
    switch (record.status) {
        case "pending":
            return { status: "pending" };
        case "answered":
            // The manager only sets status "answered" together with validated answers.
            return { status: "answered", answers: record.answers ?? { answers: {} } };
        case "cancelled":
            return { status: "cancelled" };
        case "expired":
            return { status: "expired" };
    }
    return record.status;
}
function resolvedEvent(record) {
    if (record.status === "pending") {
        return null;
    }
    return record.status === "answered"
        ? { id: record.id, status: record.status, answers: record.answers ?? { answers: {} } }
        : { id: record.id, status: record.status };
}
/** Process-local lifecycle owner for pending questions. */
export class QuestionManager {
    entries = new Map();
    request(params) {
        if (params.isRequesterActive && !params.isRequesterActive()) {
            throw new QuestionManagerError(QuestionManagerErrorCodes.REQUESTER_INACTIVE, "the agent run that requested this question is no longer active");
        }
        const createdAtMs = Date.now();
        const timeoutMs = resolveTimerTimeoutMs(params.timeoutMs, 1);
        const expiresAtMs = resolveExpiresAtMsFromDurationMs(timeoutMs, { nowMs: createdAtMs });
        if (expiresAtMs === undefined) {
            throw new Error("question expiry is unavailable");
        }
        const id = params.id ?? randomUUID();
        if (this.entries.has(id)) {
            throw new QuestionManagerError(QuestionManagerErrorCodes.ID_IN_USE, `question '${id}' already exists`);
        }
        const record = {
            id,
            questions: params.questions,
            ...(params.agentId ? { agentId: params.agentId } : {}),
            ...(params.sessionKey ? { sessionKey: params.sessionKey } : {}),
            ...(params.runId ? { runId: params.runId } : {}),
            createdAtMs,
            expiresAtMs,
            status: "pending",
        };
        const expiryTimer = setTimeout(() => this.expire(record.id), timeoutMs);
        const entry = {
            record,
            expiryTimer,
            cleanupTimer: null,
            waiters: new Set(),
            onResolved: params.onResolved,
            isRequesterActive: params.isRequesterActive,
            admissionContinuation: retainGatewayRootWorkAdmissionContinuationScope(),
        };
        this.entries.set(record.id, entry);
        entry.releaseHumanInputWait = params.registerHumanInputWait?.(() => this.get(id)?.status === "pending" && this.entries.get(id) === entry);
        unrefTimer(entry.expiryTimer);
        return record;
    }
    get(id) {
        const entry = this.entries.get(id);
        if (!entry) {
            return null;
        }
        if (entry.record.status === "pending" && entry.record.expiresAtMs <= Date.now()) {
            this.expire(id);
        }
        if (entry.record.status === "pending" && entry.isRequesterActive?.() === false) {
            this.cancelEntry(entry, "requester-inactive");
        }
        return this.entries.get(id)?.record ?? null;
    }
    /** Called by the Gateway's existing authority-close observer. */
    cancelClosedAuthorities() {
        for (const id of this.entries.keys()) {
            this.get(id);
        }
    }
    list() {
        const records = [];
        for (const id of this.entries.keys()) {
            const record = this.get(id);
            if (record?.status === "pending") {
                records.push(record);
            }
        }
        return records.toSorted((left, right) => left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id));
    }
    /** Re-enters only the still-pending question's original admitted root. */
    runPendingContinuation(id, run) {
        this.get(id);
        const entry = this.entries.get(id);
        if (!entry?.admissionContinuation ||
            entry.record.status !== "pending" ||
            entry.record.expiresAtMs <= Date.now()) {
            return null;
        }
        return entry.admissionContinuation.run(run);
    }
    waitAnswer(id, timeoutMs) {
        const record = this.requireRecord(id);
        if (record.status !== "pending") {
            return Promise.resolve(waitResult(record));
        }
        const entry = this.entries.get(id);
        if (!entry) {
            throw this.notFound(id);
        }
        return new Promise((resolve) => {
            const waiter = { resolve, timer: null };
            entry.waiters.add(waiter);
            if (timeoutMs !== undefined) {
                waiter.timer = setTimeout(() => {
                    entry.waiters.delete(waiter);
                    resolve({ status: "pending" });
                }, resolveTimerTimeoutMs(timeoutMs, 1));
                unrefTimer(waiter.timer);
            }
        });
    }
    resolve(id, answers, resolvedBy, commit) {
        const entry = this.requirePendingEntry(id);
        const canonical = this.validateAnswers(entry.record.questions, answers);
        // The durable write and answered transition are one synchronous operation;
        // refresh and observer callbacks must never leave a saved answer pending.
        commit?.();
        entry.record = {
            ...entry.record,
            status: "answered",
            answers: canonical,
            ...(resolvedBy ? { resolvedBy } : {}),
        };
        this.finish(entry);
        return { status: "answered", answers: canonical };
    }
    cancel(id, resolvedBy) {
        const entry = this.requirePendingEntry(id);
        return this.cancelEntry(entry, resolvedBy);
    }
    cancelEntry(entry, resolvedBy) {
        entry.record = {
            ...entry.record,
            status: "cancelled",
            ...(resolvedBy ? { resolvedBy } : {}),
        };
        this.finish(entry);
        return { status: "cancelled" };
    }
    /** Clears all manager-owned timers and releases waiters. */
    reset() {
        for (const entry of this.entries.values()) {
            clearTimeout(entry.expiryTimer);
            entry.releaseHumanInputWait?.(false);
            entry.admissionContinuation?.release();
            entry.admissionContinuation = null;
            if (entry.cleanupTimer) {
                clearTimeout(entry.cleanupTimer);
            }
            for (const waiter of entry.waiters) {
                if (waiter.timer) {
                    clearTimeout(waiter.timer);
                }
                waiter.resolve(waitResult(entry.record));
            }
            entry.waiters.clear();
        }
        this.entries.clear();
    }
    requireRecord(id) {
        const record = this.get(id);
        if (!record) {
            throw this.notFound(id);
        }
        return record;
    }
    requirePendingEntry(id) {
        const record = this.requireRecord(id);
        if (record.status !== "pending") {
            throw new QuestionManagerError(QuestionManagerErrorCodes.ALREADY_TERMINAL, `question '${id}' is already ${record.status}`);
        }
        const entry = this.entries.get(id);
        if (!entry) {
            throw this.notFound(id);
        }
        return entry;
    }
    /** Validates answers against stored questions and returns them in canonical form. */
    validateAnswers(questions, answers) {
        const submittedIds = Object.keys(answers.answers);
        const questionsById = new Map(questions.map((question) => [question.questionId, question]));
        const unknownId = submittedIds.find((id) => !questionsById.has(id));
        if (unknownId) {
            throw this.invalidAnswer(unknownId, "is not part of this request");
        }
        // Canonical rebuilds every key as an own property, so downstream readers of
        // resolved answers can index the record directly without prototype checks.
        const canonical = { answers: {} };
        for (const question of questions) {
            // Object.hasOwn: the id grammar admits "constructor"; a plain index read
            // would return the inherited prototype member instead of undefined.
            const values = Object.hasOwn(answers.answers, question.questionId)
                ? answers.answers[question.questionId]
                : undefined;
            if (!values || values.length === 0) {
                throw this.invalidAnswer(question.questionId, "requires an answer");
            }
            if (values.some((value) => !value.trim())) {
                throw this.invalidAnswer(question.questionId, "contains an empty answer");
            }
            if (!question.multiSelect && values.length > 1) {
                throw this.invalidAnswer(question.questionId, "does not allow multiple answers");
            }
            // Store the declared option label when a value matches trim-insensitively;
            // downstream renderers compare answers to option labels exactly.
            const canonicalValues = values.map((value) => {
                const matched = question.options.find((option) => option.label.trim() === value.trim());
                return matched ? matched.label : value.trim();
            });
            if (question.options.length > 0 &&
                !question.isOther &&
                canonicalValues.some((value) => !question.options.some((option) => option.label === value))) {
                throw this.invalidAnswer(question.questionId, "contains an unknown option");
            }
            canonical.answers[question.questionId] = canonicalValues;
        }
        return canonical;
    }
    invalidAnswer(id, reason) {
        return new QuestionManagerError(QuestionManagerErrorCodes.INVALID_ANSWER, `question '${id}' ${reason}`);
    }
    notFound(id) {
        return new QuestionManagerError(QuestionManagerErrorCodes.NOT_FOUND, `question '${id}' was not found`);
    }
    expire(id) {
        const entry = this.entries.get(id);
        if (!entry || entry.record.status !== "pending") {
            return;
        }
        entry.record = { ...entry.record, status: "expired" };
        this.finish(entry);
    }
    finish(entry) {
        clearTimeout(entry.expiryTimer);
        // Requester-scope loss must not refresh the still-live run's recovery clock.
        entry.releaseHumanInputWait?.(entry.isRequesterActive?.() !== false);
        entry.releaseHumanInputWait = undefined;
        entry.isRequesterActive = undefined;
        entry.admissionContinuation?.release();
        entry.admissionContinuation = null;
        const result = waitResult(entry.record);
        for (const waiter of entry.waiters) {
            if (waiter.timer) {
                clearTimeout(waiter.timer);
            }
            waiter.resolve(result);
        }
        entry.waiters.clear();
        const event = resolvedEvent(entry.record);
        if (event) {
            try {
                entry.onResolved?.(event);
            }
            catch {
                // Broadcast fanout is observational and must not change question truth.
            }
        }
        const cleanupTimer = setTimeout(() => {
            if (entry.cleanupTimer === cleanupTimer && this.entries.get(entry.record.id) === entry) {
                this.entries.delete(entry.record.id);
            }
        }, QUESTION_RESOLVED_ENTRY_GRACE_MS);
        entry.cleanupTimer = cleanupTimer;
        unrefTimer(cleanupTimer);
    }
}
