import { executionIdentitySpawnAdmission } from "../audit/execution-identity-spawn-admission.js";
import { withPostAdmissionExecutionOwnerBinding } from "../audit/execution-owner-binding.js";
import { formatErrorMessage } from "../infra/errors.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { createOperationalRunInstanceRef, getAdmittedRunDelegatedAuthority, prepareAgentRunAdmission, } from "./admitted-run-context.js";
import { attachAgentCommandAdmissionFacts, getAgentCommandAdmissionFacts, } from "./agent-command-admission-facts.js";
import { readAgentCommandExecutionIdentitySpawnFacts, withoutAgentCommandExecutionIdentitySpawnFacts, } from "./agent-command-execution-identity-spawn.js";
import { commitMainSessionRecovery } from "./main-session-recovery/main-session-recovery-store.js";
const log = createSubsystemLogger("agents/agent-command");
const LOCAL_CLI_ADMISSION_INGRESS = {
    kind: "local-cli",
    boundary: "agent-command.local",
    state: "present",
};
function systemIngress(boundary) {
    return { kind: "system", boundary, state: "present" };
}
function prepareAgentCommandRunAdmission(params) {
    return prepareAgentCommandRunAdmissionWithSpawnFacts(params);
}
function prepareAgentCommandRunAdmissionWithSpawnFacts(params, spawnFacts) {
    const admissionFacts = getAgentCommandAdmissionFacts(params.operationalRunInstance) ?? {
        ingress: params.ingress,
    };
    const applicableGrants = spawnFacts?.applicableGrants;
    const assurance = spawnFacts?.assurance ?? admissionFacts.assurance;
    return prepareAgentRunAdmission({
        cfg: params.cfg,
        operationalRunInstance: params.operationalRunInstance,
        facts: executionIdentitySpawnAdmission({
            operation: "attach",
            value: {
                runId: params.runId,
                agentId: params.agentId,
                ingress: spawnFacts?.ingress ?? admissionFacts.ingress,
                ...((spawnFacts?.invoker ?? admissionFacts.invoker)
                    ? { invoker: spawnFacts?.invoker ?? admissionFacts.invoker }
                    : {}),
                ...(applicableGrants ? { applicableGrants } : {}),
                ...(assurance ? { assurance } : {}),
            },
            extra: spawnFacts?.spawnAdmission,
        }),
        ...(params.admission ? { recovery: params.admission } : {}),
        ...(params.onAdmitted ? { onAdmitted: params.onAdmitted } : {}),
    });
}
async function commitAgentCommandRecoveryState(params) {
    try {
        const bound = await commitMainSessionRecovery({
            command: params.command,
            expectedSessionId: params.command.sessionId,
            requireWriteSuccess: true,
            shouldContinue: params.isActive,
            target: { sessionKey: params.sessionKey, storePath: params.storePath },
        });
        if (bound.transition.kind === "rejected") {
            log.warn(`failed to ${params.command.kind}: ${bound.transition.reason}`);
        }
    }
    catch (error) {
        log.warn(`failed to ${params.command.kind}: ${formatErrorMessage(error)}`);
    }
}
export function prepareAgentCommandExecutionIdentity(params) {
    const { opts, prepared } = params;
    const operationalRunInstance = opts.operationalRunInstance ?? createOperationalRunInstanceRef(prepared.runId);
    const admissionFacts = getAgentCommandAdmissionFacts(params.opts.runContext ?? params.opts);
    if (admissionFacts) {
        attachAgentCommandAdmissionFacts(operationalRunInstance, admissionFacts);
    }
    const cycleId = prepared.sessionEntry?.mainRestartRecovery?.cycleId;
    const recovery = opts.mainRestartRecoveryAdmitted === true &&
        opts.mainRestartRecoveryAttempt !== undefined &&
        cycleId &&
        prepared.sessionKey &&
        prepared.storePath
        ? {
            owner: {
                attempt: opts.mainRestartRecoveryAttempt,
                cycleId,
                lifecycleGeneration: params.lifecycleGeneration,
                runId: prepared.runId,
                sessionId: prepared.sessionId,
            },
            sessionKey: prepared.sessionKey,
            storePath: prepared.storePath,
        }
        : undefined;
    let admittedContext;
    let turnRegistration;
    const isActive = () => admittedContext !== undefined &&
        !opts.abortSignal?.aborted &&
        getAdmittedRunDelegatedAuthority(admittedContext) !== undefined;
    const admissionParams = {
        admission: opts.executionIdentityAdmission,
        agentId: prepared.sessionAgentId,
        cfg: prepared.cfg,
        ingress: params.ingress,
        operationalRunInstance,
        runId: prepared.runId,
        onAdmitted: async (admittedRunContext) => {
            await opts.onAdmittedRunContext?.(admittedRunContext);
            admittedContext = admittedRunContext;
            if (!recovery || !admittedRunContext.executionIdentityToken) {
                return;
            }
            await commitAgentCommandRecoveryState({
                ...recovery,
                command: {
                    kind: "bind_admitted_execution_identity",
                    ...recovery.owner,
                    token: admittedRunContext.executionIdentityToken,
                },
                isActive,
            });
        },
    };
    const spawnFacts = readAgentCommandExecutionIdentitySpawnFacts(opts);
    const preparedAdmission = spawnFacts
        ? prepareAgentCommandRunAdmissionWithSpawnFacts(admissionParams, spawnFacts)
        : executionIdentity.prepare(admissionParams);
    const admission = opts.onPostAdmittedRunContext
        ? withPostAdmissionExecutionOwnerBinding(preparedAdmission, opts.onPostAdmittedRunContext)
        : preparedAdmission;
    return Object.freeze({
        ...admission,
        // Observational events do not await consumers. Finish their recovery write
        // before releasing the admission; explicit close remains immediate.
        finish: () => Promise.resolve(turnRegistration).finally(admission.close),
        onRuntimeTurnStarted: () => {
            if (!recovery || !isActive()) {
                return undefined;
            }
            // Auth/runtime preparation is not backend acceptance. This closure is
            // invoked only by the admitted turn's lifecycle or observed CLI activity.
            return (turnRegistration ??= commitAgentCommandRecoveryState({
                ...recovery,
                command: { kind: "register_recovery_turn", ...recovery.owner },
                isActive,
            }));
        },
    });
}
export function sanitizePublicAgentCommandIngressOpts(opts) {
    return withoutAgentCommandExecutionIdentitySpawnFacts({
        ...opts,
        senderIsOwner: false,
        mainRestartRecoveryOwnerLease: undefined,
        mainRestartRecoveryAdmitted: undefined,
        mainRestartRecoveryAttempt: undefined,
        executionIdentityAdmission: undefined,
        operationalRunInstance: undefined,
        cronCreatorAuthorityCapability: undefined,
        onAdmittedRunContext: undefined,
        onPostAdmittedRunContext: undefined,
    });
}
export const executionIdentity = {
    localIngress: LOCAL_CLI_ADMISSION_INGRESS,
    prepare: prepareAgentCommandRunAdmission,
    systemIngress,
};
