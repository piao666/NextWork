// Ambient trusted caller context for model-mediated Gateway tool calls.
import { AsyncLocalStorage } from "node:async_hooks";
import { getGatewayContextResolver } from "../../plugins/runtime/gateway-request-scope.js";
import { getAdmittedRunDelegatedAuthority, } from "../admitted-run-context.js";
import { copyAgentToolMetadata } from "../agent-tool-metadata.js";
import { attachInternalToolExecutionPreparer, getInternalToolExecutionPreparer, } from "../runtime/internal-hooks.js";
const gatewayToolCallerStorage = new AsyncLocalStorage();
// Freeze the admitted instance: a later resolver result is a replacement,
// which retires this caller's routing authority instead of transferring it.
function bindGatewayToolContextResolver(resolveGatewayContext) {
    if (!resolveGatewayContext) {
        return undefined;
    }
    let admittedContext;
    try {
        admittedContext = resolveGatewayContext();
    }
    catch {
        return () => undefined;
    }
    if (!admittedContext) {
        return () => undefined;
    }
    return () => {
        try {
            return resolveGatewayContext() === admittedContext ? admittedContext : undefined;
        }
        catch {
            return undefined;
        }
    };
}
function composeReceiptAuthority(...predicates) {
    const checks = predicates.filter((predicate, index) => predicate !== undefined && predicates.indexOf(predicate) === index);
    return checks.length === 0
        ? undefined
        : () => {
            let active = true;
            for (const check of checks) {
                try {
                    active = check() !== false && active;
                }
                catch {
                    active = false;
                }
            }
            return active;
        };
}
/** Builds host-owned Gateway authority from the exact admitted execution. */
export function createAdmittedGatewayToolCallerIdentity(params) {
    const agentId = params.agentId?.trim();
    const sessionKey = params.sessionKey?.trim();
    if (!agentId || !sessionKey) {
        return undefined;
    }
    const delegatedAuthority = getAdmittedRunDelegatedAuthority(params.admittedRunContext);
    return {
        agentId,
        sessionKey,
        operationalRunInstance: params.admittedRunContext.operationalRunInstance,
        executionIdentityToken: params.admittedRunContext.executionIdentityToken,
        gatewayContextResolver: bindGatewayToolContextResolver(getGatewayContextResolver(params.admittedRunContext)),
        receiptAuthority: composeReceiptAuthority(() => delegatedAuthority !== undefined &&
            getAdmittedRunDelegatedAuthority(params.admittedRunContext) === delegatedAuthority, params.receiptAuthority),
        turnSourceChannel: params.turnSourceChannel,
        turnSourceLocal: params.turnSourceLocal,
        turnSourceTo: params.turnSourceTo,
        turnSourceAccountId: params.turnSourceAccountId,
        turnSourceThreadId: params.turnSourceThreadId,
    };
}
export function getGatewayToolCallerIdentity() {
    return gatewayToolCallerStorage.getStore();
}
/** Process-owned work must not retain the turn that authorized its launch. */
export function withoutGatewayToolCallerIdentity(run) {
    return gatewayToolCallerStorage.exit(run);
}
export async function withGatewayToolCallerIdentity(identity, run) {
    if (!identity?.agentId?.trim() || !identity.sessionKey?.trim()) {
        return await run();
    }
    const inherited = gatewayToolCallerStorage.getStore();
    const suppliedRun = identity.operationalRunInstance;
    const inheritedRun = inherited?.operationalRunInstance;
    // Wrappers without a run inherit the admitted owner. A distinct admitted run
    // starts a new root; retaining the outer run would let child work outlive its owner.
    const inheritedOwner = !suppliedRun ||
        (inheritedRun?.instanceId === suppliedRun.instanceId &&
            inheritedRun.runId === suppliedRun.runId)
        ? inherited
        : undefined;
    const operationalRunInstance = inheritedOwner?.operationalRunInstance ?? identity.operationalRunInstance;
    const signedAgentRuntimeIdentityToken = inheritedOwner?.signedAgentRuntimeIdentityToken ??
        identity.signedAgentRuntimeIdentityToken?.trim();
    const executionIdentityToken = inheritedOwner?.executionIdentityToken ?? identity.executionIdentityToken;
    const receiptAuthority = composeReceiptAuthority(inheritedOwner?.receiptAuthority, identity.receiptAuthority);
    const workerTurnClaim = inheritedOwner?.workerTurnClaim ?? identity.workerTurnClaim;
    const workerTurnExecutionIdentityCapability = inheritedOwner?.workerTurnExecutionIdentityCapability ??
        identity.workerTurnExecutionIdentityCapability;
    const gatewayContextResolver = inheritedOwner?.gatewayContextResolver ??
        bindGatewayToolContextResolver(identity.gatewayContextResolver);
    const cronSelfManagementJobId = identity.cronSelfManagementJobId?.trim() ?? inheritedOwner?.cronSelfManagementJobId;
    const cronToolsAllowCapture = identity.cronToolsAllowCapture ?? inheritedOwner?.cronToolsAllowCapture;
    const cronExecToolTarget = identity.cronExecToolTarget ?? inheritedOwner?.cronExecToolTarget;
    const cronCreatorAuthorityGrant = identity.cronCreatorAuthorityGrant ?? inheritedOwner?.cronCreatorAuthorityGrant;
    const turnSourceChannel = inheritedOwner?.turnSourceChannel ?? identity.turnSourceChannel?.trim();
    const turnSourceLocal = inheritedOwner?.turnSourceLocal ?? identity.turnSourceLocal;
    const turnSourceTo = inheritedOwner?.turnSourceTo ?? identity.turnSourceTo?.trim();
    const turnSourceAccountId = inheritedOwner?.turnSourceAccountId ?? identity.turnSourceAccountId?.trim();
    const turnSourceThreadId = inheritedOwner?.turnSourceThreadId ?? identity.turnSourceThreadId;
    return await gatewayToolCallerStorage.run({
        agentId: inheritedOwner?.agentId ?? identity.agentId.trim(),
        sessionKey: inheritedOwner?.sessionKey ?? identity.sessionKey.trim(),
        ...(operationalRunInstance ? { operationalRunInstance } : {}),
        ...(identity.approvalOwnerPluginId?.trim()
            ? { approvalOwnerPluginId: identity.approvalOwnerPluginId.trim() }
            : inheritedOwner?.approvalOwnerPluginId
                ? { approvalOwnerPluginId: inheritedOwner.approvalOwnerPluginId }
                : {}),
        ...(signedAgentRuntimeIdentityToken ? { signedAgentRuntimeIdentityToken } : {}),
        ...(cronSelfManagementJobId ? { cronSelfManagementJobId } : {}),
        ...(cronToolsAllowCapture ? { cronToolsAllowCapture } : {}),
        ...(cronExecToolTarget ? { cronExecToolTarget } : {}),
        ...(cronCreatorAuthorityGrant ? { cronCreatorAuthorityGrant } : {}),
        ...(executionIdentityToken ? { executionIdentityToken } : {}),
        ...(receiptAuthority ? { receiptAuthority } : {}),
        ...(workerTurnClaim ? { workerTurnClaim } : {}),
        ...(workerTurnExecutionIdentityCapability ? { workerTurnExecutionIdentityCapability } : {}),
        ...(gatewayContextResolver ? { gatewayContextResolver } : {}),
        ...(turnSourceChannel ? { turnSourceChannel } : {}),
        ...(turnSourceLocal === true ? { turnSourceLocal: true } : {}),
        ...(turnSourceTo ? { turnSourceTo } : {}),
        ...(turnSourceAccountId ? { turnSourceAccountId } : {}),
        ...(turnSourceThreadId !== undefined ? { turnSourceThreadId } : {}),
    }, run);
}
/** Narrows one host-owned approval call to the exact registered policy/harness owner. */
export async function withGatewayToolApprovalOwner(pluginId, run) {
    const identity = gatewayToolCallerStorage.getStore();
    const approvalOwnerPluginId = pluginId?.trim();
    if (!identity || !approvalOwnerPluginId) {
        return await run();
    }
    return await withGatewayToolCallerIdentity({ ...identity, approvalOwnerPluginId }, run);
}
export function wrapToolWithGatewayCallerIdentity(tool, identity) {
    if (!identity?.agentId?.trim() || !identity.sessionKey?.trim() || !tool.execute) {
        return tool;
    }
    const wrapped = {
        ...tool,
        execute: async (...args) => await withGatewayToolCallerIdentity(identity, async () => await tool.execute?.(...args)),
    };
    copyAgentToolMetadata(tool, wrapped);
    const sourcePreparer = getInternalToolExecutionPreparer(tool);
    if (sourcePreparer) {
        attachInternalToolExecutionPreparer(wrapped, async (params) => {
            const prepared = await withGatewayToolCallerIdentity(identity, () => sourcePreparer(params));
            return prepared.kind === "ready"
                ? {
                    ...prepared,
                    execute: (start) => withGatewayToolCallerIdentity(identity, () => prepared.execute(start)),
                }
                : prepared;
        });
    }
    return wrapped;
}
export function createGatewayToolCallerWrapper(agentId, source) {
    const identity = agentId && source?.agentSessionKey?.trim()
        ? {
            agentId,
            sessionKey: source.agentSessionKey.trim(),
            turnSourceChannel: source.agentChannel,
            turnSourceTo: source.currentMessagingTarget ?? source.currentChannelId ?? source.agentTo,
            turnSourceAccountId: source.agentAccountId,
            turnSourceThreadId: source.currentThreadTs ?? source.agentThreadId,
        }
        : undefined;
    return (tool) => wrapToolWithGatewayCallerIdentity(tool, identity);
}
