// Wizard session helpers track onboarding session ids and state.
import { randomUUID } from "node:crypto";
import { createDeferredCore } from "../shared/deferred.js";
import { DEVICE_CODE_PHISHING_WARNING, WizardCancelledError, } from "./prompts.js";
const WIZARD_STEP_INPUT_REQUIREMENT_BY_TYPE = {
    note: "never",
    select: "always",
    text: "always",
    confirm: "always",
    multiselect: "always",
    progress: "never",
    action: "client-executor",
};
/** Whether a step needs a user answer instead of client or gateway acknowledgement. */
export function wizardStepAwaitsInput(step) {
    const requirement = WIZARD_STEP_INPUT_REQUIREMENT_BY_TYPE[step.type];
    switch (requirement) {
        case "always":
            return true;
        case "never":
            return false;
        case "client-executor":
            return step.executor === "client";
    }
    const unhandledRequirement = requirement;
    return unhandledRequirement;
}
/** Remove secret prefill before a wizard step crosses a client boundary. */
export function sanitizeWizardStepForClient(step) {
    if (step.sensitive !== true || step.initialValue === undefined) {
        return step;
    }
    const safe = { ...step };
    delete safe.initialValue;
    return safe;
}
function normalizeTextAnswer(value) {
    if (value === null || value === undefined) {
        return "";
    }
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
        return String(value);
    }
    return undefined;
}
class WizardSessionPrompter {
    session;
    constructor(session) {
        this.session = session;
    }
    async intro(title) {
        await this.prompt({
            type: "note",
            title,
            message: "",
            executor: "client",
        });
    }
    async outro(message) {
        await this.prompt({
            type: "note",
            title: "Done",
            message,
            executor: "client",
        });
    }
    async note(message, title) {
        await this.prompt({
            type: "note",
            title,
            message,
            executor: "client",
        });
    }
    async deviceCode(params) {
        const fallbackMessage = [
            params.message ?? "Enter this one-time code on the provider's sign-in page.",
            `Code: ${params.code}`,
            ...(params.expiresInMinutes ? [`Code expires in ${params.expiresInMinutes} minutes.`] : []),
            // Device-code phishing works by getting the victim to enter the attacker's
            // code, so the warning has to cover received codes, not just shared ones.
            // Unconditional: codes delivered over a chat channel are the risky case and
            // carry no expiry hint. Matches the Codex CLI prompt.
            DEVICE_CODE_PHISHING_WARNING,
        ].join("\n");
        await this.prompt({
            type: "note",
            title: params.title,
            message: fallbackMessage,
            deviceCode: {
                code: params.code,
                ...(params.expiresInMinutes ? { expiresInMinutes: params.expiresInMinutes } : {}),
                ...(params.message ? { message: params.message } : {}),
            },
            executor: "client",
        });
    }
    async plain(message) {
        await this.prompt({
            type: "note",
            message,
            format: "plain",
            executor: "client",
        });
    }
    async select(params) {
        const res = await this.prompt({
            type: "select",
            message: params.message,
            options: params.options.map((opt) => ({
                value: opt.value,
                label: opt.label,
                hint: opt.hint,
            })),
            initialValue: params.initialValue,
            executor: "client",
        });
        return res;
    }
    async multiselect(params) {
        const res = await this.prompt({
            type: "multiselect",
            message: params.message,
            options: params.options.map((opt) => ({
                value: opt.value,
                label: opt.label,
                hint: opt.hint,
            })),
            initialValue: params.initialValues,
            executor: "client",
        });
        return (Array.isArray(res) ? res : []);
    }
    async text(params) {
        const res = await this.session.awaitAnswer(this.createStep({
            type: "text",
            message: params.message,
            initialValue: params.initialValue,
            placeholder: params.placeholder,
            sensitive: params.sensitive,
            executor: "client",
        }), params.validate);
        const value = res === null || res === undefined
            ? ""
            : typeof res === "string"
                ? res
                : typeof res === "number" || typeof res === "boolean" || typeof res === "bigint"
                    ? String(res)
                    : "";
        return value;
    }
    async confirm(params) {
        const res = await this.prompt({
            type: "confirm",
            message: params.message,
            initialValue: params.initialValue,
            executor: "client",
        });
        // Answers cross the wire as unknown values; truthy strings are not consent.
        return res === true;
    }
    progress(label) {
        let stopped = false;
        this.session.pushProgress(label);
        return {
            update: (message) => {
                if (!stopped) {
                    this.session.pushProgress(message);
                }
            },
            stop: (message) => {
                if (stopped) {
                    return;
                }
                stopped = true;
                if (message) {
                    this.session.pushProgress(message);
                }
            },
        };
    }
    async openUrl(url) {
        this.session.queueExternalUrl(url);
    }
    async prompt(step) {
        return await this.session.awaitAnswer(this.createStep(step));
    }
    createStep(step) {
        // Each emitted step receives an id so remote clients can answer the exact
        // pending prompt and stale answers can be rejected. Explicit browser
        // destinations bind to the very next step regardless of its input type.
        const externalUrl = this.session.consumeExternalUrl();
        return {
            ...step,
            ...(externalUrl ? { externalUrl } : {}),
            id: randomUUID(),
        };
    }
}
export class WizardSession {
    runner;
    abortController = new AbortController();
    expiryTimer;
    runnerPromise;
    currentStep = null;
    progressSteps = [];
    deliveredProgressStepIds = new Set();
    stepDeferred = null;
    pendingTerminalResolution = false;
    cancellationLocked = false;
    settled = false;
    pendingExternalUrl;
    answerDeferred = new Map();
    status = "running";
    error;
    configuredAccounts;
    preparedModelRef;
    modelActivation;
    constructor(runner, options) {
        this.runner = runner;
        const prompter = new WizardSessionPrompter(this);
        if (options?.timeoutMs !== undefined) {
            this.expiryTimer = setTimeout(() => this.cancel(), options.timeoutMs);
            this.expiryTimer.unref?.();
        }
        this.runnerPromise = this.run(prompter);
    }
    async next() {
        const progressStep = this.progressSteps.shift();
        if (progressStep) {
            this.rememberDeliveredProgressStep(progressStep.id);
            return { done: false, step: progressStep, status: this.status };
        }
        if (this.currentStep) {
            return { done: false, step: this.currentStep, status: this.status };
        }
        if (this.pendingTerminalResolution) {
            this.pendingTerminalResolution = false;
            return this.terminalResult();
        }
        if (this.status !== "running") {
            return this.terminalResult();
        }
        if (!this.stepDeferred) {
            this.stepDeferred = createDeferredCore();
        }
        const step = await this.stepDeferred.promise;
        if (step) {
            return { done: false, step, status: this.status };
        }
        return this.terminalResult();
    }
    terminalResult() {
        return {
            done: true,
            status: this.status,
            error: this.error,
            ...(this.configuredAccounts
                ? {
                    channels: [...new Set(this.configuredAccounts.map((entry) => entry.channel))],
                    accounts: this.configuredAccounts.map((entry) => ({ ...entry })),
                }
                : {}),
            ...(this.status === "done" && this.preparedModelRef
                ? { preparedModelRef: this.preparedModelRef }
                : {}),
            ...(this.status === "done" && this.modelActivation
                ? { modelActivation: this.modelActivation }
                : {}),
        };
    }
    /** Record what the channels flow actually configured (channels flow only). */
    setConfiguredAccounts(accounts) {
        this.configuredAccounts = accounts.map((entry) => ({ ...entry }));
    }
    /** Record the exact provider-owned model prepared by a setup flow. */
    setPreparedModelRef(modelRef) {
        this.preparedModelRef = modelRef;
    }
    /** Record the live activation result, distinct from provider preparation. */
    setModelActivation(activation) {
        this.modelActivation = activation;
    }
    async answer(stepId, value) {
        const pending = this.answerDeferred.get(stepId);
        if (!pending) {
            // Gateway-owned progress steps never block the provider run. Older
            // clients still acknowledge every rendered step, so accept that stale
            // acknowledgement while newer clients poll without an answer.
            if (this.deliveredProgressStepIds.delete(stepId)) {
                return undefined;
            }
            throw new Error("wizard: no pending step");
        }
        const normalizedValue = pending.text ? normalizeTextAnswer(value) : value;
        if (pending.text && normalizedValue === undefined) {
            return "wizard: text answer must be a scalar value";
        }
        const validationError = pending.validate?.(normalizedValue) ?? undefined;
        if (validationError) {
            return validationError;
        }
        this.answerDeferred.delete(stepId);
        this.currentStep = null;
        pending.deferred.resolve(normalizedValue);
        return undefined;
    }
    cancel() {
        if (this.status !== "running" || this.cancellationLocked) {
            return false;
        }
        this.status = "cancelled";
        this.error = "cancelled";
        this.abortController.abort(new WizardCancelledError());
        this.currentStep = null;
        for (const [, pending] of this.answerDeferred) {
            // Reject all pending prompt promises so the runner can unwind through its
            // normal cancellation path.
            pending.deferred.reject(new WizardCancelledError());
        }
        this.answerDeferred.clear();
        this.progressSteps = [];
        this.deliveredProgressStepIds.clear();
        this.resolveStep(null);
        return true;
    }
    /** The underlying mutation crossed its durable commit point and must finish. */
    lockCancellation() {
        this.cancellationLocked = true;
    }
    get signal() {
        return this.abortController.signal;
    }
    pushStep(step) {
        this.currentStep = step;
        this.resolveStep(step);
    }
    pushProgress(message) {
        if (this.status !== "running") {
            return;
        }
        const step = {
            id: randomUUID(),
            type: "progress",
            message,
            executor: "gateway",
        };
        if (this.stepDeferred) {
            this.rememberDeliveredProgressStep(step.id);
            this.resolveStep(step);
            return;
        }
        // Keep the oldest unread event and the newest snapshot. This preserves the
        // initial label while bounding bursty pull updates between client polls.
        if (this.progressSteps.length >= 2) {
            this.progressSteps[this.progressSteps.length - 1] = step;
            return;
        }
        this.progressSteps.push(step);
    }
    rememberDeliveredProgressStep(stepId) {
        this.deliveredProgressStepIds.add(stepId);
        if (this.deliveredProgressStepIds.size <= 64) {
            return;
        }
        const oldest = this.deliveredProgressStepIds.values().next().value;
        if (oldest) {
            this.deliveredProgressStepIds.delete(oldest);
        }
    }
    queueExternalUrl(url) {
        this.pendingExternalUrl = url;
    }
    consumeExternalUrl() {
        const url = this.pendingExternalUrl;
        this.pendingExternalUrl = undefined;
        return url;
    }
    async run(prompter) {
        try {
            await this.runner(prompter, this.signal, this);
            if (this.status === "running") {
                this.status = "done";
            }
        }
        catch (err) {
            if (this.status !== "running") {
                return;
            }
            if (err instanceof WizardCancelledError) {
                this.status = "cancelled";
                this.error = err.message;
            }
            else {
                this.status = "error";
                this.error = String(err);
            }
        }
        finally {
            this.settled = true;
            if (this.expiryTimer) {
                clearTimeout(this.expiryTimer);
            }
            this.resolveStep(null);
        }
    }
    async awaitAnswer(step, validate) {
        if (this.status !== "running") {
            throw new Error("wizard: session not running");
        }
        this.pushStep(step);
        const deferred = createDeferredCore();
        this.answerDeferred.set(step.id, { deferred, text: step.type === "text", validate });
        return await deferred.promise;
    }
    resolveStep(step) {
        if (!this.stepDeferred) {
            if (step === null) {
                // The runner can finish immediately after an answer before next() has
                // installed a waiter; remember that terminal state for the next poll.
                this.pendingTerminalResolution = true;
            }
            return;
        }
        const deferred = this.stepDeferred;
        this.stepDeferred = null;
        deferred.resolve(step);
    }
    getStatus() {
        return this.status;
    }
    /** Whether the runner has stopped and can no longer mutate setup state. */
    isSettled() {
        return this.settled;
    }
    /** Resolves after the runner can no longer mutate setup state. */
    whenSettled() {
        return this.runnerPromise;
    }
    getError() {
        return this.error;
    }
}
