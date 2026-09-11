/**
 * Exec approval request client.
 * Registers two-phase approval requests with the gateway, waits for decisions,
 * and builds host/node payloads with optional command highlighting.
 */
import { asDateTimestampMs, resolveExpiresAtMsFromDurationMs, } from "@openclaw/normalization-core/number-coercion";
import { normalizeOptionalString as parseString } from "@openclaw/normalization-core/string-coerce";
import { isApprovalNotFoundError } from "../infra/approval-errors.js";
import { normalizeExecutableToken } from "../infra/exec-wrapper-tokens.js";
import { isShellWrapperExecutable, POSIX_PARSEABLE_SHELL_WRAPPERS, resolveShellWrapperTransportArgv, } from "../infra/shell-wrapper-resolution.js";
import { createLazyPromise } from "../shared/lazy-runtime.js";
import { markToolDecisionRecorded } from "./agent-tools.before-tool-call.decision.js";
import { DEFAULT_APPROVAL_REQUEST_TIMEOUT_MS, DEFAULT_APPROVAL_TIMEOUT_MS, } from "./bash-tools.exec-runtime.js";
import { callGatewayTool } from "./tools/gateway.js";
const POSIX_COMMAND_HIGHLIGHT_SHELLS = POSIX_PARSEABLE_SHELL_WRAPPERS;
const loadExecApprovalCommandSpansRuntime = createLazyPromise(() => import("./bash-tools.exec-approval-request.runtime.js"), { cacheRejections: true });
function buildExecApprovalRequestToolParams(params) {
    return {
        id: params.id,
        ...(params.command ? { command: params.command } : {}),
        ...(params.commandArgv ? { commandArgv: params.commandArgv } : {}),
        systemRunPlan: params.systemRunPlan,
        env: params.env,
        cwd: params.cwd,
        nodeId: params.nodeId,
        host: params.host,
        security: params.security,
        ask: params.ask,
        warningText: params.warningText,
        commandSpans: params.commandSpans,
        ...(params.unavailableDecisions?.length
            ? { unavailableDecisions: params.unavailableDecisions }
            : {}),
        agentId: params.agentId,
        resolvedPath: params.resolvedPath,
        sessionKey: params.sessionKey,
        sessionId: params.sessionId,
        runId: params.runId,
        toolCallId: params.toolCallId,
        turnSourceChannel: params.turnSourceChannel,
        turnSourceTo: params.turnSourceTo,
        turnSourceAccountId: params.turnSourceAccountId,
        turnSourceThreadId: params.turnSourceThreadId,
        approvalReviewerDeviceIds: params.approvalReviewerDeviceIds,
        requireDeliveryRoute: params.requireDeliveryRoute,
        suppressDelivery: params.suppressDelivery,
        deliverToApprovalClientsOnly: params.deliverToApprovalClientsOnly,
        timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
        twoPhase: true,
    };
}
function parseDecision(value) {
    if (!value || typeof value !== "object") {
        return { present: false, value: null };
    }
    // Distinguish "field missing" from "field present but null/invalid".
    // Registration responses intentionally omit `decision`; decision waits can include it.
    if (!Object.hasOwn(value, "decision")) {
        return { present: false, value: null };
    }
    const decision = value.decision;
    return { present: true, value: typeof decision === "string" ? decision : null };
}
function parseExpiresAtMs(value) {
    return asDateTimestampMs(value);
}
function resolveDefaultExecApprovalExpiresAtMs() {
    return resolveExpiresAtMsFromDurationMs(DEFAULT_APPROVAL_TIMEOUT_MS) ?? 0;
}
class ExecApprovalRunAbortedError extends Error {
    constructor() {
        super("Exec approval cancelled because its run was aborted");
        this.name = "ExecApprovalRunAbortedError";
    }
}
export function isExecApprovalRunAbortedError(error) {
    return error instanceof ExecApprovalRunAbortedError;
}
/** Registers a two-phase exec approval request with the gateway. */
async function registerExecApprovalRequest(params) {
    // Two-phase registration is critical: the ID must be registered server-side
    // before exec returns `approval-pending`, otherwise `/approve` can race and orphan.
    const registrationResult = await callGatewayTool("exec.approval.request", { timeoutMs: DEFAULT_APPROVAL_REQUEST_TIMEOUT_MS }, buildExecApprovalRequestToolParams(params), { expectFinal: false });
    markToolDecisionRecorded();
    const decision = parseDecision(registrationResult);
    const id = parseString(registrationResult?.id) ?? params.id;
    const expiresAtMs = parseExpiresAtMs(registrationResult?.expiresAtMs) ?? resolveDefaultExecApprovalExpiresAtMs();
    if (decision.present) {
        return { id, expiresAtMs, finalDecision: decision.value };
    }
    return { id, expiresAtMs };
}
/** Uses a pre-resolved decision or waits for the registered approval id. */
export async function resolveRegisteredExecApprovalDecision(params) {
    if (params.preResolvedDecision !== undefined) {
        return params.preResolvedDecision ?? null;
    }
    try {
        const decisionResult = await callGatewayTool("exec.approval.waitDecision", { timeoutMs: DEFAULT_APPROVAL_REQUEST_TIMEOUT_MS }, { id: params.approvalId });
        if (decisionResult &&
            typeof decisionResult === "object" &&
            decisionResult.terminalReason === "run-aborted") {
            throw new ExecApprovalRunAbortedError();
        }
        return parseDecision(decisionResult).value;
    }
    catch (err) {
        // Timeout/cleanup path: treat missing/expired as no decision so askFallback applies.
        if (isApprovalNotFoundError(err)) {
            return null;
        }
        throw err;
    }
}
/** Builds requester identity context for an approval payload. */
export function buildExecApprovalRequesterContext(params) {
    return {
        agentId: params.agentId,
        sessionKey: params.sessionKey,
    };
}
/** Builds originating channel context for approval delivery/routing. */
export function buildExecApprovalTurnSourceContext(params) {
    return {
        turnSourceChannel: params.turnSourceChannel,
        turnSourceTo: params.turnSourceTo,
        turnSourceAccountId: params.turnSourceAccountId,
        turnSourceThreadId: params.turnSourceThreadId,
    };
}
async function resolveCommandSpans(command) {
    if (!command) {
        return undefined;
    }
    try {
        const { resolveExecApprovalCommandSpans } = await loadExecApprovalCommandSpansRuntime();
        return await resolveExecApprovalCommandSpans(command);
    }
    catch {
        return undefined;
    }
}
function hasUnsupportedShellArgv(argv) {
    if (!argv?.length) {
        return false;
    }
    const shellWrapperArgv = resolveShellWrapperTransportArgv([...argv]) ?? argv;
    const executable = shellWrapperArgv[0];
    if (!executable) {
        return false;
    }
    const normalizedExecutable = normalizeExecutableToken(executable);
    return (isShellWrapperExecutable(normalizedExecutable) &&
        !POSIX_COMMAND_HIGHLIGHT_SHELLS.has(normalizedExecutable));
}
function shouldSkipGeneratedCommandSpans(params) {
    if (params.host === "gateway" && process.platform === "win32") {
        return true;
    }
    const argv = params.commandArgv?.length ? params.commandArgv : params.systemRunPlan?.argv;
    return hasUnsupportedShellArgv(argv);
}
async function buildHostApprovalDecisionParams(params) {
    const commandSpans = params.commandHighlighting === true
        ? (params.commandSpans ??
            (shouldSkipGeneratedCommandSpans(params)
                ? undefined
                : await resolveCommandSpans(params.command ?? params.systemRunPlan?.commandText)))
        : undefined;
    return {
        id: params.approvalId,
        command: params.command,
        commandArgv: params.commandArgv,
        systemRunPlan: params.systemRunPlan,
        env: params.env,
        cwd: params.workdir,
        nodeId: params.nodeId,
        host: params.host,
        security: params.security,
        ask: params.ask,
        warningText: params.warningText,
        commandSpans,
        unavailableDecisions: params.unavailableDecisions,
        ...buildExecApprovalRequesterContext({
            agentId: params.agentId,
            sessionKey: params.sessionKey,
        }),
        resolvedPath: params.resolvedPath,
        sessionId: params.sessionId,
        runId: params.runId,
        toolCallId: params.toolCallId,
        requireDeliveryRoute: params.requireDeliveryRoute,
        // Gateway-host cron cards go only to connected exec approval clients
        // (Control UI, macOS/iOS/Android apps, `approvals`/`exec-approvals` cap
        // holders — not the TUI); allow-always there mints a standing grant that
        // ends the recurrence. With no client connected, the request still registers and
        // expires no-route into the headless denial (#128031). Node-host cron has
        // no grant mint/consume path yet, so it keeps the fully suppressed
        // headless policy instead of raising cards whose allow-always could not
        // stick as a scoped grant.
        suppressDelivery: params.suppressDelivery === true || (params.trigger === "cron" && params.host !== "gateway")
            ? true
            : undefined,
        deliverToApprovalClientsOnly: params.trigger === "cron" && params.host === "gateway" ? true : undefined,
        approvalReviewerDeviceIds: params.approvalReviewerDeviceIds,
        ...buildExecApprovalTurnSourceContext(params),
    };
}
/** Registers a host/node approval request without waiting for a decision. */
async function registerExecApprovalRequestForHost(params) {
    return await registerExecApprovalRequest(await buildHostApprovalDecisionParams(params));
}
/** Registers a host/node approval request and wraps failures for exec callers. */
export async function registerExecApprovalRequestForHostOrThrow(params) {
    try {
        return await registerExecApprovalRequestForHost(params);
    }
    catch (err) {
        throw new Error(`Exec approval registration failed: ${String(err)}`, { cause: err });
    }
}
