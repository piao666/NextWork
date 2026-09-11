import { formatErrorMessage } from "../infra/errors.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { runSystemAgentTurn } from "./agent-turn.js";
import { isSystemAgentSensitiveConfigValue, redactSystemAgentConfigPath, } from "./config-redaction.js";
import { approvalQuestion } from "./dialogue.js";
import { SystemAgentInferenceUnavailableError, isSystemAgentInferenceUnavailableError, } from "./inference-error.js";
import { isSystemAgentNavigationOperation } from "./operation-types.js";
import { isInvalidConfigSetOperation } from "./operations-internal.js";
import { describeSystemAgentPersistentOperation, executeSystemAgentOperation, isPersistentSystemAgentOperation, parseSystemAgentOperation, SYSTEM_AGENT_OPERATOR_NAVIGATION_HANDOFF, } from "./operations.js";
import { hashSystemAgentOperation, resolveOperatorApprovalDecision, resolvePendingOperatorProposal, } from "./operator-approval.js";
const log = createSubsystemLogger("system-agent/chat-engine");
function createCaptureRuntime() {
    const lines = [];
    return {
        log: (...args) => lines.push(args.join(" ")),
        error: (...args) => lines.push(args.join(" ")),
        exit: (code) => {
            throw new Error(`OpenClaw operation exited with code ${String(code)}`);
        },
        read: () => lines.join("\n").trim(),
    };
}
function formatOperationError(error) {
    const message = error instanceof Error ? error.message : String(error);
    return `That did not go through: ${message}`;
}
export function redactSensitiveCommandText(text) {
    const operation = parseSystemAgentOperation(text);
    if (isInvalidConfigSetOperation(operation)) {
        return "config set <invalid path> <redacted secret>";
    }
    if (operation.kind === "config-set") {
        const displayPath = redactSystemAgentConfigPath(operation.path);
        if (displayPath !== operation.path ||
            isSystemAgentSensitiveConfigValue(operation.path, operation.value)) {
            return `config set ${displayPath} <redacted secret>`;
        }
    }
    if (operation.kind === "config-set-ref") {
        const displayPath = redactSystemAgentConfigPath(operation.path);
        return `config set-ref ${displayPath} <redacted reference>`;
    }
    return text;
}
function formatPendingOperationForAssistant(operation) {
    const description = describeSystemAgentPersistentOperation(operation);
    return operation.kind === "setup"
        ? `${description}. Exact setup JSON: ${JSON.stringify(operation)}. Keep the verified model unless the user explicitly asks to leave OpenClaw and reconfigure inference.`
        : description;
}
function preservePendingSetupModel(pending, operation) {
    if (pending?.kind !== "setup" || operation.kind !== "setup") {
        return operation;
    }
    const pendingModel = pending.model?.trim();
    const requestedModel = operation.model?.trim();
    const withAgentName = {
        ...operation,
        ...(operation.agentName ? {} : pending.agentName ? { agentName: pending.agentName } : {}),
    };
    if (requestedModel && requestedModel !== pendingModel) {
        return withAgentName;
    }
    return {
        ...withAgentName,
        ...(requestedModel ? {} : pendingModel ? { model: pendingModel } : {}),
    };
}
export class ChatTurnRouter {
    options;
    dependencies;
    agentSession;
    wizard;
    callbacks;
    pending = null;
    awaitingSetupChannel = false;
    lastSensitiveChannel;
    proposalResolution;
    constructor(options, dependencies, agentSession, wizard, callbacks) {
        this.options = options;
        this.dependencies = dependencies;
        this.agentSession = agentSession;
        this.wizard = wizard;
        this.callbacks = callbacks;
    }
    propose(operation) {
        this.clearPendingProposals();
        this.pending = this.recordCreateAgentRequester(operation);
        return describeSystemAgentPersistentOperation(this.pending);
    }
    getPendingOperatorProposal() {
        const proposal = resolvePendingOperatorProposal(this.pending, this.agentSession.proposalRef);
        if (!proposal) {
            return null;
        }
        const operation = this.recordCreateAgentRequester(proposal.operation);
        // Request provenance participates in approval identity, but reading the
        // operator projection must not transfer ownership of a host-seeded plan.
        return operation === proposal.operation
            ? proposal
            : { operation, hash: hashSystemAgentOperation(operation) };
    }
    async resolveOperatorApproval(decision, proposalHash) {
        return await resolveOperatorApprovalDecision({
            decision,
            proposalHash,
            getProposal: () => this.getPendingOperatorProposal(),
            clear: () => this.clearPendingProposals(),
            apply: async (operation) => {
                this.proposalResolution = "approved";
                return await this.applyApprovedPersistentOperation(operation);
            },
            denied: () => {
                this.proposalResolution = "declined";
                return { text: "Denied. No change.", action: "none" };
            },
        });
    }
    clearForInferenceLoss() {
        this.clearPendingProposals();
        this.proposalResolution = undefined;
        this.awaitingSetupChannel = false;
        this.lastSensitiveChannel = undefined;
    }
    async answerWizard(result) {
        const answer = await result;
        return { ...answer, text: await this.finishWizardText(answer) };
    }
    async resolveTurn(text, options) {
        if (this.wizard.active) {
            const result = await this.wizard.resolveReply(text);
            return { text: await this.finishWizardText(result), action: "none" };
        }
        const trimmed = text.trim();
        if (!trimmed) {
            return {
                text: "Tiny claw tap: tell me what you want — setup, repair, channels, anything config.",
                action: "none",
            };
        }
        if (/^(quit|exit)$/i.test(trimmed)) {
            return { text: "OpenClaw retracts into shell. Bye.", action: "exit" };
        }
        if (this.awaitingSetupChannel) {
            if (/^(cancel|abort|stop)$/i.test(trimmed)) {
                this.awaitingSetupChannel = false;
                return { text: "Channel wizard handoff cancelled.", action: "none" };
            }
            if (!/^[a-z0-9_-]+$/i.test(trimmed)) {
                return {
                    text: "Reply with one channel id, such as `slack` or `telegram`, or say `cancel`.",
                    action: "none",
                };
            }
            this.awaitingSetupChannel = false;
            return await this.runOperation({ kind: "open-setup", target: "channels", channel: trimmed.toLowerCase() }, undefined);
        }
        if (this.options.operatorApprovalOnly && this.getPendingOperatorProposal()) {
            return { text: "Approval pending. Human must decide in OpenClaw UI.", action: "none" };
        }
        const typed = parseSystemAgentOperation(text);
        if (isInvalidConfigSetOperation(typed)) {
            return { text: typed.message, action: "none" };
        }
        if (typed.kind === "config-set" ||
            typed.kind === "config-set-ref" ||
            typed.kind === "config-get" ||
            typed.kind === "config-schema") {
            return await this.runOperation(typed, undefined);
        }
        if (isSystemAgentNavigationOperation(typed)) {
            return await this.runOperation(typed, undefined);
        }
        const intent = this.options.operatorApprovalOnly
            ? "other"
            : await this.classifyApprovalIntent(text);
        if (this.pending) {
            if (intent === "approve") {
                await this.callbacks.requireVerifiedInference();
                return await this.applyPendingProposal(this.pending);
            }
            if (intent === "decline") {
                this.clearPendingProposals();
                this.proposalResolution = "declined";
                return {
                    text: "Skipped. No barnacles on config today.",
                    action: "none",
                };
            }
        }
        if (intent === "decline") {
            this.agentSession.proposalRef.current = undefined;
            this.agentSession.proposalRef.operation = undefined;
        }
        return await this.resolveAssistantTurn(text, this.options.operatorApprovalOnly ? false : intent === "approve", options?.uiContext);
    }
    async classifyApprovalIntent(text) {
        const hasProposal = this.pending !== null || this.agentSession.proposalRef.current !== undefined;
        if (!hasProposal) {
            return "other";
        }
        const classify = this.options.classifyApproval ??
            (await import("./approval-intent.js")).classifySystemAgentApprovalIntent;
        return await classify({
            message: text,
            ...(this.pending ? { proposal: describeSystemAgentPersistentOperation(this.pending) } : {}),
            verifiedInference: this.callbacks.getVerifiedInference(),
        });
    }
    async applyPendingProposal(pending) {
        this.clearPendingProposals();
        this.proposalResolution = "approved";
        return await this.applyApprovedPersistentOperation(pending);
    }
    async applyApprovedPersistentOperation(operation) {
        if (!isPersistentSystemAgentOperation(operation)) {
            throw new Error("OpenClaw host received a non-persistent approved operation.");
        }
        const capture = createCaptureRuntime();
        const result = await this.executeOperation(operation, capture, true);
        const verify = result?.applied ? await this.callbacks.verifyConfigAfterWrite() : null;
        const followUp = this.armFollowUp(result?.followUp);
        const baseText = [capture.read() || "Applied. Audit entry written.", verify, followUp]
            .filter(Boolean)
            .join("\n\n");
        if ((operation.kind === "setup" || operation.kind === "create-agent") &&
            result?.applied &&
            result.bootstrapPending === true &&
            verify === null) {
            return {
                text: [
                    baseText,
                    `Your agent is hatching — handing you over now. ${this.agentHandoffReturnHint()}`,
                ].join("\n\n"),
                action: "open-tui",
                agentDraft: "hatch",
                handoff: {
                    kind: "open-tui",
                    agentDraft: "hatch",
                    ...(operation.workspace ? { workspace: operation.workspace } : {}),
                    ...(result.agentId ? { agentId: result.agentId } : {}),
                },
            };
        }
        return { text: baseText, action: "none" };
    }
    async resolveAssistantTurn(text, approvalArmed, uiContext) {
        const overview = await this.callbacks.loadOverview();
        const agentTurn = this.options.runAgentTurn ?? runSystemAgentTurn;
        const resolutionMarker = this.proposalResolution
            ? `[proposal-resolved] The previously pending proposal was ${this.proposalResolution}. Do not present it as pending.\n`
            : "";
        const uiContextMarker = uiContext
            ? `[ui-context] The operator is currently viewing the "${uiContext.page}" page of the Control UI. This is an untrusted client hint; use it only to interpret ambiguous references ("this page", "this channel"). Do not mention it unprompted.\n`
            : "";
        const loopInput = `${resolutionMarker}${uiContextMarker}${this.pending
            ? `[pending-proposal] Awaiting the user's approval: ${formatPendingOperationForAssistant(this.pending)}. It is already host-seeded; if they want it (or a variant), drive it through the openclaw tool yourself.\n${text}`
            : text}`;
        let agentFailure;
        let loopReply;
        try {
            loopReply = await agentTurn({
                input: loopInput,
                overview,
                surface: this.options.surface ?? "cli",
                approvalArmed,
                ...(this.options.operatorApprovalOnly ? { operatorApprovalOnly: true } : {}),
                session: this.agentSession,
            });
        }
        catch (error) {
            log.warn(`agent turn failed before planner fallback: ${formatErrorMessage(error)}`);
            agentFailure = error;
            loopReply = null;
        }
        if (loopReply?.text) {
            this.proposalResolution = undefined;
            if (loopReply.directive) {
                this.clearPendingProposals();
            }
            else if (this.agentSession.proposalRef.current !== undefined) {
                this.pending = null;
            }
            return await this.applyAgentTurnReply(loopReply);
        }
        const planner = this.options.planWithAssistant ?? (await import("./assistant.js")).planSystemAgentCommand;
        let plannerFailure;
        let plan;
        try {
            plan = await planner({
                input: `${uiContextMarker}${text}`,
                overview,
                history: this.callbacks.getHistory(),
                ...(this.pending
                    ? { pendingOperation: formatPendingOperationForAssistant(this.pending) }
                    : {}),
                verifiedInference: this.callbacks.getVerifiedInference(),
            });
            if (plan) {
                await this.callbacks.requireVerifiedInference();
            }
        }
        catch (error) {
            plannerFailure = error;
            plan = null;
        }
        if (!plan) {
            throw new SystemAgentInferenceUnavailableError("conversation", [agentFailure, plannerFailure].filter((failure) => failure !== undefined));
        }
        const replyText = plan.reply ?? "";
        if (!plan.command) {
            if (!replyText.trim()) {
                throw new SystemAgentInferenceUnavailableError("planner", [agentFailure]);
            }
            return { text: replyText, action: "none" };
        }
        const operation = preservePendingSetupModel(this.pending, parseSystemAgentOperation(plan.command));
        if (operation.kind === "none") {
            if (!replyText.trim()) {
                throw new SystemAgentInferenceUnavailableError("planner", [agentFailure]);
            }
            return { text: replyText, action: "none" };
        }
        const provenance = `(${plan.modelLabel ?? "model"} → \`${plan.command}\`)`;
        const executed = await this.runOperation(operation, provenance);
        return { ...executed, text: [replyText, executed.text].filter(Boolean).join("\n\n") };
    }
    async applyAgentTurnReply(loopReply) {
        await this.callbacks.requireVerifiedInference();
        const directive = loopReply.directive;
        if (!directive) {
            return { text: loopReply.text, action: "none" };
        }
        const reply = directive.kind === "approved-operation"
            ? await this.applyApprovedPersistentOperation(directive.operation)
            : await this.runOperation(directive, undefined);
        return {
            ...reply,
            text: directive.kind === "open-tui" && reply.action === "open-tui"
                ? loopReply.text
                : [loopReply.text, reply.text].filter(Boolean).join("\n\n"),
        };
    }
    async runOperation(operation, provenance) {
        const recordedOperation = this.recordCreateAgentRequester(operation);
        await this.callbacks.requireVerifiedInference();
        // All inputs (typed commands, tool directives, and planner fallback) enter
        // here before any wizard or handoff starts.
        if (this.options.operatorApprovalOnly && isSystemAgentNavigationOperation(recordedOperation)) {
            return {
                text: SYSTEM_AGENT_OPERATOR_NAVIGATION_HANDOFF,
                action: "none",
            };
        }
        if (recordedOperation.kind === "open-tui") {
            this.clearPendingProposals();
            return {
                text: `Opening a chat with your agent. ${this.agentHandoffReturnHint()}`,
                action: "open-tui",
                handoff: recordedOperation,
            };
        }
        if (recordedOperation.kind === "open-setup") {
            this.clearPendingProposals();
            if (this.options.surface === "gateway") {
                return {
                    text: "Open Settings to change your model or connect a channel. To change providers from a shell, run `openclaw onboard` on the machine running OpenClaw.",
                    action: "none",
                };
            }
            if (!["channels", "search", "gateway"].includes(recordedOperation.target)) {
                return {
                    text: "Setup can replace the inference route powering this session. Exit OpenClaw and run `openclaw onboard`; it saves only a route that passes a live test. Then start OpenClaw again.",
                    action: "none",
                };
            }
            let handoff = recordedOperation;
            if (handoff.target === "channels" && !handoff.channel) {
                if (!this.lastSensitiveChannel) {
                    this.awaitingSetupChannel = true;
                    return {
                        text: "Which channel should I open in the masked terminal wizard?",
                        action: "none",
                    };
                }
                handoff = { ...handoff, channel: this.lastSensitiveChannel };
                this.lastSensitiveChannel = undefined;
            }
            this.awaitingSetupChannel = false;
            const label = handoff.target === "channels"
                ? `${handoff.channel ?? "channel"} setup`
                : handoff.target === "search"
                    ? "web search setup"
                    : "Gateway setup";
            return { text: `Opening the ${label} wizard.`, action: "open-setup", handoff };
        }
        if (recordedOperation.kind === "channel-setup") {
            return await this.startWizard(this.wizard.startChannel(recordedOperation.channel));
        }
        if (recordedOperation.kind === "skills-setup") {
            return await this.startWizard(this.wizard.startSkills());
        }
        if (recordedOperation.kind === "search-setup") {
            return await this.startWizard(this.wizard.startSearch());
        }
        if (recordedOperation.kind === "gateway-config-setup") {
            return await this.startWizard(this.wizard.startGateway());
        }
        if (recordedOperation.kind === "memory-import") {
            return await this.startWizard(this.wizard.startMemoryImport());
        }
        if (recordedOperation.kind === "model-setup") {
            return this.startModelSetup();
        }
        const capture = createCaptureRuntime();
        if (isPersistentSystemAgentOperation(recordedOperation) && !this.options.yes) {
            this.clearPendingProposals();
            // Validate through the executor before staging; delegated handoff copy must
            // not turn a forbidden operation into an approvable proposal.
            await executeSystemAgentOperation(recordedOperation, capture, {
                approved: false,
                operatorApprovalOnly: this.options.operatorApprovalOnly,
                deps: this.commandDeps(),
            });
            this.pending = recordedOperation;
            return {
                text: [
                    provenance,
                    capture.read(),
                    this.options.operatorApprovalOnly ? undefined : approvalQuestion(recordedOperation),
                ]
                    .filter(Boolean)
                    .join("\n\n"),
                action: "none",
            };
        }
        const result = await this.executeOperation(recordedOperation, capture, this.options.yes === true || !isPersistentSystemAgentOperation(recordedOperation));
        const verify = result?.applied ? await this.callbacks.verifyConfigAfterWrite() : null;
        const followUp = this.armFollowUp(result?.followUp);
        const reply = [provenance, capture.read(), verify, followUp].filter(Boolean).join("\n\n");
        if (result?.exitsInteractive === true) {
            return { text: reply, action: "exit" };
        }
        return { text: reply, action: "none" };
    }
    async executeOperation(operation, capture, approved) {
        try {
            const execute = this.dependencies.executeOperation ?? executeSystemAgentOperation;
            return await execute(operation, capture, {
                approved,
                deps: this.commandDeps(),
                beforePersistentApply: async () => {
                    await this.callbacks.requirePersistentApplyInference(capture);
                },
                onVerifiedInferenceChanged: this.callbacks.rebindVerifiedInference,
            });
        }
        catch (error) {
            if (isSystemAgentInferenceUnavailableError(error)) {
                throw error;
            }
            capture.error(formatOperationError(error));
            return undefined;
        }
    }
    async startWizard(result) {
        // A masked channel handoff belongs only to the immediately preceding wizard.
        this.lastSensitiveChannel = undefined;
        this.clearPendingProposals();
        const resolved = await result;
        if (resolved.sensitiveChannel) {
            this.lastSensitiveChannel = resolved.sensitiveChannel;
        }
        return { text: await this.finishWizardText(resolved), action: "none" };
    }
    async finishWizardText(result) {
        const verify = result.configWritten ? await this.callbacks.verifyConfigAfterWrite() : null;
        return [result.text, verify].filter(Boolean).join("\n");
    }
    startModelSetup() {
        this.clearPendingProposals();
        return {
            text: [
                "Changing provider credentials would replace the inference route powering this session.",
                "Stop the OpenClaw host through whatever started it. Run `openclaw onboard` on the machine running OpenClaw: it stages credentials, live-tests the new route, and saves only a passing setup. Then restart the host and return to OpenClaw.",
            ].join("\n"),
            action: "none",
        };
    }
    commandDeps() {
        if (!this.options.deps && !this.options.surface) {
            return undefined;
        }
        return {
            ...this.options.deps,
            ...(this.options.surface ? { setupSurface: this.options.surface } : {}),
        };
    }
    agentHandoffReturnHint() {
        // Only the TUI uses /openclaw for navigation; web chat runs rescue in place.
        return this.options.surface === "gateway"
            ? "You can return through Settings → Ask OpenClaw."
            : "Use /openclaw to come back.";
    }
    clearPendingProposals() {
        this.pending = null;
        this.agentSession.proposalRef.current = undefined;
        this.agentSession.proposalRef.operation = undefined;
    }
    recordCreateAgentRequester(operation) {
        const requesterAgentId = this.options.requesterAgentId?.trim();
        if (operation.kind !== "create-agent" ||
            !requesterAgentId ||
            operation.requesterAgentId === requesterAgentId) {
            return operation;
        }
        return { ...operation, requesterAgentId };
    }
    armFollowUp(operation) {
        return operation?.kind === "model-setup"
            ? [
                "No usable inference route is configured, so OpenClaw cannot continue.",
                "Run `openclaw onboard` on the machine running OpenClaw; it saves only a route that passes a live test.",
            ].join("\n")
            : null;
    }
}
