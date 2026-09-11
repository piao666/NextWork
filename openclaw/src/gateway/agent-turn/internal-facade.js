import { validateAgentParams, validateAgentWaitParams, } from "../../../packages/gateway-protocol/src/index.js";
import { throwIfGatewayDispatchAborted, waitForGatewayDispatch, unwrapGatewayMethodDispatchResponse, } from "../server-in-process-dispatch.js";
import { authorizeGatewayRequestPreDispatch, createRequestGatewayMethodRegistry, runWithGatewayRequestEnvelope, } from "../server-methods.js";
import { validateGatewayMethodParams } from "../server-methods/validation.js";
import { prepareAgentRequestPreflight } from "./agent-request-preflight.js";
import { createAgentTurnService } from "./agent-turn-service.js";
import { captureAgentTurnPrincipal, resolveAgentTurnRunObserver } from "./principal.js";
function throwEnvelopeRejection(method, error) {
    return unwrapGatewayMethodDispatchResponse(method, {
        ok: false,
        error,
    });
}
/** Typed, frame-free access to agent turns owned by the running Gateway instance. */
export function createInternalAgentTurnFacade(options) {
    const isWebchatConnect = options.isWebchatConnect ?? (() => false);
    const getMethodRegistry = options.getMethodRegistry ?? createRequestGatewayMethodRegistry;
    const dispatchRaw = async (request, dispatchOptions = {}) => {
        const method = "agent";
        throwIfGatewayDispatchAborted(method, dispatchOptions.signal);
        options.assertContextCurrent?.();
        const context = options.getContext();
        const methodRegistry = getMethodRegistry();
        const authorization = await authorizeGatewayRequestPreDispatch({
            method,
            requestParams: request,
            client: options.client,
            context,
            methodRegistry,
        });
        if (authorization.error) {
            return { ok: false, error: authorization.error };
        }
        const validationError = validateGatewayMethodParams(request, validateAgentParams, method);
        if (validationError) {
            return { ok: false, error: validationError };
        }
        options.assertContextCurrent?.();
        let acceptance;
        let final;
        let resolveAcceptance;
        let rejectAcceptance;
        let resolveFinal;
        let rejectFinal;
        let postAcceptanceError;
        const acceptancePromise = new Promise((resolve, reject) => {
            resolveAcceptance = resolve;
            rejectAcceptance = reject;
        });
        const createFinalPromise = () => new Promise((resolve, reject) => {
            resolveFinal = resolve;
            rejectFinal = reject;
            if (final) {
                resolve(final);
            }
        });
        const io = {
            emitAcceptance: (frame, meta) => {
                if (!acceptance) {
                    acceptance = {
                        ok: frame[0],
                        payload: frame[1],
                        error: frame[2],
                        ...(meta ? { meta } : {}),
                    };
                    resolveAcceptance?.(acceptance);
                    const acceptedRunId = typeof meta?.runId === "string" && meta.runId.trim() ? meta.runId.trim() : undefined;
                    if (meta?.cached === true &&
                        acceptedRunId &&
                        context.chatAbortControllers.get(acceptedRunId)?.executionStarted === true) {
                        dispatchOptions.onExecutionStarted?.();
                    }
                }
            },
            emitFinal: (frame, meta) => {
                if (!final) {
                    final = {
                        ok: frame[0],
                        payload: frame[1],
                        error: frame[2],
                        ...(meta ? { meta } : {}),
                    };
                    resolveFinal?.(final);
                }
            },
            ...(dispatchOptions.onExecutionStarted
                ? { emitExecutionStarted: dispatchOptions.onExecutionStarted }
                : {}),
        };
        const operation = runWithGatewayRequestEnvelope(method, options.client, async () => {
            const principal = captureAgentTurnPrincipal(options.client);
            const preflight = prepareAgentRequestPreflight({
                request,
                context,
                client: principal,
                io,
            });
            if (!preflight) {
                return;
            }
            const onRunObserved = resolveAgentTurnRunObserver({
                principal,
                registerToolEventRecipient: context.registerToolEventRecipient,
            });
            await createAgentTurnService({ context, isWebchatConnect }, options.assertContextCurrent).startTurn({ preflight, principal, io, onRunObserved });
        }, {
            context,
            isWebchatConnect,
            methodRegistry,
            reject: (error) => io.emitAcceptance([false, undefined, error]),
        });
        void operation.then(() => {
            if (!acceptance) {
                rejectAcceptance?.(new Error(`Gateway method "${method}" completed without a response.`));
            }
        }, (error) => {
            const dispatchError = error instanceof Error ? error : new Error(String(error));
            if (acceptance) {
                postAcceptanceError = dispatchError;
                rejectFinal?.(dispatchError);
                return;
            }
            rejectAcceptance?.(dispatchError);
        });
        const response = (async () => {
            const first = acceptance ?? (await acceptancePromise);
            if (dispatchOptions.expectFinal !== true ||
                first.payload?.status !== "accepted") {
                return first;
            }
            dispatchOptions.onAccepted?.(first.payload);
            if (postAcceptanceError) {
                throw postAcceptanceError;
            }
            return final ?? (await createFinalPromise());
        })();
        return await waitForGatewayDispatch(method, response, dispatchOptions.timeoutMs, dispatchOptions.signal, dispatchOptions.onSignalAbort);
    };
    const dispatch = async (request, dispatchOptions = {}) => {
        const normalizedOptions = typeof dispatchOptions === "number" ? { timeoutMs: dispatchOptions } : dispatchOptions;
        return unwrapGatewayMethodDispatchResponse("agent", await dispatchRaw(request, normalizedOptions));
    };
    const wait = async (params, timeoutMs, signal, onSignalAbort) => {
        const method = "agent.wait";
        throwIfGatewayDispatchAborted(method, signal);
        options.assertContextCurrent?.();
        const context = options.getContext();
        const methodRegistry = getMethodRegistry();
        const authorization = await authorizeGatewayRequestPreDispatch({
            method,
            requestParams: params,
            client: options.client,
            context,
            methodRegistry,
        });
        if (authorization.error) {
            return throwEnvelopeRejection(method, authorization.error);
        }
        const validationError = validateGatewayMethodParams(params, validateAgentWaitParams, method);
        if (validationError) {
            return throwEnvelopeRejection(method, validationError);
        }
        options.assertContextCurrent?.();
        const result = runWithGatewayRequestEnvelope(method, options.client, () => createAgentTurnService({ context, isWebchatConnect }).waitForTurn(params), {
            context,
            isWebchatConnect,
            methodRegistry,
            reject: (error) => throwEnvelopeRejection(method, error),
        });
        return (await waitForGatewayDispatch(method, result, timeoutMs, signal, onSignalAbort));
    };
    return { dispatch, dispatchRaw, wait };
}
