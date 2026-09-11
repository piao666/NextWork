import { cleanupSystemAgentSession, createSystemAgentSession, } from "./agent-turn.js";
import { ChatTurnRouter, redactSensitiveCommandText, } from "./chat-turn-router.js";
import { ChatWizardHost, } from "./chat-wizard-host.js";
import { SystemAgentInferenceUnavailableError, isSystemAgentInferenceUnavailableError, } from "./inference-error.js";
import { loadSystemAgentOverview } from "./overview.js";
import { verifyConfigAfterSystemAgentWrite } from "./post-write-verification.js";
import { resolveSystemAgentVerifiedInferenceRoute, } from "./verified-inference.js";
export { SystemAgentWizardAnswerError } from "./chat-wizard-host.js";
/**
 * One conversation with OpenClaw, independent of transport. The facade owns
 * serialization, history, and the verified inference session; concept owners
 * route turns and host setup wizards behind the stable public entrypoint.
 */
export class SystemAgentChatEngine {
    options;
    history = [];
    agentSession;
    wizard;
    router;
    verifiedInference;
    turnQueue = Promise.resolve();
    constructor(options, internals = {}) {
        this.options = options;
        const binding = options?.verifiedInference;
        if (!binding) {
            throw new SystemAgentInferenceUnavailableError("conversation");
        }
        this.verifiedInference = binding;
        this.agentSession = createSystemAgentSession(binding);
        this.wizard = new ChatWizardHost({
            surface: options.surface,
            beforePersistentApply: async (runtime) => {
                await this.requirePersistentApplyInference(runtime);
            },
            dependencies: internals.wizardDependencies,
        });
        this.router = new ChatTurnRouter(options, { executeOperation: internals.executeOperation }, this.agentSession, this.wizard, {
            requireVerifiedInference: async () => await this.requireVerifiedInference(),
            requirePersistentApplyInference: async (runtime) => await this.requirePersistentApplyInference(runtime),
            rebindVerifiedInference: (next) => this.rebindVerifiedInference(next),
            getVerifiedInference: () => this.verifiedInference,
            loadOverview: async () => await this.loadOverview(),
            getHistory: () => this.history,
            verifyConfigAfterWrite: async () => await this.verifyConfigAfterWrite(),
        });
    }
    propose(operation) {
        return this.router.propose(operation);
    }
    getPendingOperatorProposal() {
        return this.router.getPendingOperatorProposal();
    }
    async resolveOperatorApproval(decision, proposalHash) {
        const turn = this.turnQueue.then(async () => {
            const reply = await this.router.resolveOperatorApproval(decision, proposalHash);
            if (reply?.text) {
                this.history.push({ role: "assistant", text: reply.text });
            }
            return reply;
        });
        this.turnQueue = turn.catch(() => undefined);
        return await turn;
    }
    noteAssistantMessage(text) {
        this.history.push({ role: "assistant", text });
    }
    seedHistory(turns) {
        this.history.push(...turns.map((turn) => ({
            ...turn,
            text: turn.role === "user" ? redactSensitiveCommandText(turn.text) : turn.text,
        })));
    }
    historyLength() {
        return this.history.length;
    }
    historySince(index) {
        return this.history.slice(index).map((turn) => ({ role: turn.role, text: turn.text }));
    }
    async dispose() {
        this.wizard.dispose();
        await cleanupSystemAgentSession(this.agentSession);
    }
    /**
     * Project the live hosted-wizard interaction onto a rejoin reply so a
     * reconnecting client re-renders the answer controls this session still
     * awaits; a no-op when no wizard is active.
     */
    decorateRejoinReply(reply) {
        return this.wizard.decorateReply(reply);
    }
    async handle(text, options) {
        const turn = this.turnQueue.then(async () => {
            await this.requireVerifiedInference();
            const sensitiveTurn = this.wizard.sensitiveInputPending;
            const reply = await this.router.resolveTurn(text, options);
            return this.completeTurn(reply, sensitiveTurn ? "<redacted secret>" : redactSensitiveCommandText(text));
        });
        this.turnQueue = turn.catch(() => undefined);
        return await turn;
    }
    async answerWizard(answer) {
        const turn = this.turnQueue.then(async () => {
            await this.requireVerifiedInference();
            const result = await this.router.answerWizard(this.wizard.answer(answer));
            return this.completeTurn({ text: result.text, action: "none" }, result.userHistoryText);
        });
        this.turnQueue = turn.catch(() => undefined);
        return await turn;
    }
    async cancelWizard(cancel) {
        const turn = this.turnQueue.then(async () => {
            const result = await this.router.answerWizard(this.wizard.cancel(cancel));
            return this.completeTurn({ text: result.text, action: "none" }, result.userHistoryText);
        });
        this.turnQueue = turn.catch(() => undefined);
        return await turn;
    }
    completeTurn(reply, userHistoryText) {
        const completed = this.wizard.decorateReply(reply);
        this.history.push({ role: "user", text: userHistoryText });
        if (completed.text) {
            this.history.push({ role: "assistant", text: completed.text });
        }
        return completed;
    }
    async loadOverview() {
        const route = await this.requireVerifiedInference();
        const overview = this.options.deps?.loadOverview
            ? await this.options.deps.loadOverview()
            : await loadSystemAgentOverview();
        return { ...overview, defaultModel: route.modelLabel };
    }
    async planGreeting(params) {
        const planner = this.options.planGreeting;
        const plan = planner
            ? await planner(params)
            : await import("./assistant.js").then(({ planSystemAgentGreetingWithConfiguredModel }) => planSystemAgentGreetingWithConfiguredModel({
                ...params,
                verifiedInference: this.verifiedInference,
                deps: this.options.deps,
            }));
        if (plan) {
            await this.requireVerifiedInference();
        }
        return plan;
    }
    async requireVerifiedInference() {
        const binding = this.verifiedInference;
        if (this.agentSession.verifiedInference !== binding) {
            return this.throwInferenceUnavailable();
        }
        try {
            const route = await resolveSystemAgentVerifiedInferenceRoute(binding, this.options.deps);
            if (route) {
                return route;
            }
        }
        catch (error) {
            return this.throwInferenceUnavailable([error]);
        }
        return this.throwInferenceUnavailable();
    }
    async requirePersistentApplyInference(runtime) {
        const binding = this.verifiedInference;
        if (this.agentSession.verifiedInference !== binding) {
            return this.throwInferenceUnavailable();
        }
        try {
            const { resolvePersistentApplyInference } = await import("./setup-inference.js");
            const route = await resolvePersistentApplyInference({
                binding,
                runtime,
                deps: this.options.deps,
            });
            if (route) {
                return route;
            }
        }
        catch (error) {
            if (isSystemAgentInferenceUnavailableError(error)) {
                return this.throwInferenceUnavailable(error.failures, false);
            }
            return this.throwInferenceUnavailable([error], false);
        }
        return this.throwInferenceUnavailable([], false);
    }
    rebindVerifiedInference(binding) {
        if (binding.execution.agentId !== this.verifiedInference.execution.agentId) {
            return;
        }
        delete this.agentSession.cliSession;
        this.verifiedInference = binding;
        this.agentSession.verifiedInference = binding;
    }
    throwInferenceUnavailable(failures = [], cancelWizard = true) {
        this.router.clearForInferenceLoss();
        delete this.agentSession.cliSession;
        if (cancelWizard) {
            this.wizard.dispose();
        }
        this.history.splice(0);
        throw new SystemAgentInferenceUnavailableError("conversation", failures);
    }
    async verifyConfigAfterWrite() {
        return await verifyConfigAfterSystemAgentWrite((message) => this.router.resolveAssistantTurn(message, false));
    }
}
