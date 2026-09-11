import { runAgentHarnessBeforeMessageWriteHook } from "../../agents/harness/hook-helpers.js";
import { measureDiagnosticsTimelineSpan } from "../../infra/diagnostics-timeline.js";
import { buildRunUserTurnIdempotencyKey, createUserTurnTranscriptRecorder, } from "../../sessions/user-turn-transcript.js";
import { loadSessionEntry } from "../session-utils.js";
import { formatForLog } from "../ws-log.js";
import { hasGatewayAdminScope } from "./chat-origin-routing.js";
import { buildRestartSafeChatTranscriptState } from "./chat-restart-recovery.js";
import { resolveChatSendReplyContext, } from "./chat-send-reply-context.js";
import { gatewayClientSenderFields } from "./gateway-client-identity.js";
export function createGatewayChatUserTurnController(params) {
    const { admission, request, session } = params;
    const sender = request.goalOperation?.action === "resume"
        ? undefined
        : gatewayClientSenderFields(params.client).sender;
    const baseInput = {
        ...(request.goalOperation?.action === "resume" ? { display: false } : {}),
        text: request.rawMessage,
        timestamp: session.now,
        idempotencyKey: buildRunUserTurnIdempotencyKey(session.clientRunId),
        ...(request.p.replyToId ? { replyToId: request.p.replyToId } : {}),
        ...(sender ? { sender } : {}),
        ...(hasGatewayAdminScope(params.client) ? { senderIsOwner: true } : {}),
        ...(request.systemInputProvenance ? { provenance: request.systemInputProvenance } : {}),
    };
    const replyContextFieldsPromise = request.p.replyToId
        ? resolveChatSendReplyContext({
            replyToId: request.p.replyToId,
            cfg: session.cfg,
            agentId: session.agentId,
            sessionKey: session.sessionKey,
            sessionEntry: session.entry,
            storePath: session.storePath,
            userSenderLabel: request.clientInfo?.displayName,
            warn: params.warn,
        })
        : undefined;
    let inputPromise = replyContextFieldsPromise
        ? replyContextFieldsPromise.then((fields) => ({
            ...baseInput,
            ...(fields.ReplyToBody
                ? {
                    replyToPreview: {
                        text: fields.ReplyToBody,
                        ...(fields.ReplyToSender ? { senderLabel: fields.ReplyToSender } : {}),
                    },
                }
                : {}),
        }))
        : Promise.resolve(baseInput);
    let acceptedSessionId = admission.admittedSessionId;
    const recorder = createUserTurnTranscriptRecorder({
        ...(request.goalOperation
            ? {
                sessionTurnMutation: {
                    kind: "goal",
                    operation: request.goalOperation,
                    runId: session.clientRunId,
                    assertCurrent: params.assertGoalCurrent,
                },
            }
            : {}),
        input: baseInput,
        resolveInput: () => inputPromise,
        target: () => {
            const { storePath, store, entry } = loadSessionEntry(session.sessionKey, session.sessionLoadOptions);
            const targetEntry = entry ?? admission.initialSessionEntry;
            if (!targetEntry?.sessionId || targetEntry.sessionId !== acceptedSessionId) {
                return undefined;
            }
            return {
                sessionId: targetEntry.sessionId,
                expectedSessionId: targetEntry.sessionId,
                initialSessionEntry: admission.initialSessionEntry,
                sessionKey: session.sessionKey,
                sessionEntry: targetEntry,
                sessionStore: store,
                storePath,
                agentId: session.agentId,
                config: session.cfg,
            };
        },
        ...(admission.restartSafeAdmission
            ? buildRestartSafeChatTranscriptState({
                admission: admission.restartSafeAdmission,
                clientRunId: session.clientRunId,
                startedAt: params.startedAt,
            })
            : {}),
        errorContext: "gateway chat user turn transcript",
        beforeMessageWrite: runAgentHarnessBeforeMessageWriteHook,
        onPersistenceError: (error) => params.warn(`gateway user transcript persistence failed: ${formatForLog(error)}`),
    });
    const persist = async () => await measureDiagnosticsTimelineSpan("gateway.chat_send.persist_user_transcript", () => recorder.persistFallback(), {
        phase: "agent-turn",
        config: session.cfg,
        attributes: admission.chatSendTraceAttributes,
    });
    return {
        baseInput,
        persist,
        persistBestEffort: async () => {
            await persist().catch(() => undefined);
        },
        recorder,
        replyContextFieldsPromise,
        setAcceptedSessionId: (sessionId) => {
            acceptedSessionId = sessionId;
        },
        setInputPromise: (input) => {
            const previousInputPromise = inputPromise;
            inputPromise = Promise.all([previousInputPromise, input]).then(([previous, next]) => ({
                ...previous,
                ...next,
            }));
        },
    };
}
