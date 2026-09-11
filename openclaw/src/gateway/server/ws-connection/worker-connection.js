import { rawDataToString } from "@openclaw/gateway-client/websocket-data";
import { ErrorCodes, PROTOCOL_VERSION, WORKER_PROTOCOL_MAX_FRAME_ID_LENGTH, WORKER_PROTOCOL_MAX_METHOD_LENGTH, WORKER_PROTOCOL_MAX_PAYLOAD_BYTES, WORKER_PROTOCOL_METHODS, validateRequestFrame, validateWorkerConnectRequestFrame, validateWorkerTranscriptCommitParams, } from "../../../../packages/gateway-protocol/src/index.js";
import { WORKER_INFERENCE_METHODS } from "../../../../packages/gateway-protocol/src/schema/worker-inference.js";
import { GATEWAY_STARTUP_RETRY_AFTER_MS } from "../../../../packages/gateway-protocol/src/startup-unavailable.js";
import { isWorkerTranscriptFrameWithinBudget } from "../../../../packages/gateway-protocol/src/worker-transcript-budget.js";
import { rawDataByteLength } from "../../../infra/ws.js";
import { getGatewaySuspendAdmissionPhase, isGatewayRestartDraining, runWithGatewayIndependentRootWorkContinuation, tryBeginGatewayRootWorkAdmission, } from "../../../process/gateway-work-admission.js";
import { AUTH_RATE_LIMIT_SCOPE_WORKER_ADMISSION } from "../../auth-rate-limit.js";
import { MAX_RUNNING_WORKER_SESSION_TOOL_OPERATIONS } from "../../worker-environments/placement-session-tool-operations.js";
import { runWorkerTurnAdmissionContinuation } from "../../worker-environments/placement-turn-claim-events.js";
import { runWorkerAdmissionBoundary } from "./worker-admission-boundary.js";
import { dispatchWorkerRequest, } from "./worker-connection-dispatch.js";
import { buildWorkerHello, workerMaxPayload, workerProtocolError, } from "./worker-connection-frames.js";
const MAX_QUEUED_WORKER_FRAMES = 16;
const MAX_QUEUED_WORKER_BYTES = 32 * 1024 * 1024;
function setSocketMaxPayload(socket, maxPayload) {
    const receiver = socket["_receiver"];
    if (receiver) {
        receiver["_maxPayload"] = maxPayload;
    }
}
/** Dedicated ingress handler: worker frames never enter the generic message handler. */
export function attachWorkerWsMessageHandler(params) {
    let expiryTimer;
    let disposed = false;
    const sessionOperations = new Set();
    const computerLifetime = new AbortController();
    const cleanup = () => {
        if (disposed) {
            return;
        }
        disposed = true;
        computerLifetime.abort(new Error("Worker computer connection closed"));
        clearTimeout(expiryTimer);
        sessionOperations.clear();
        params.socket.off("message", onMessage);
    };
    const closeWorker = (code, reason) => {
        cleanup();
        params.close(code, reason);
    };
    const failHandshake = (code, reason) => {
        params.publicAdmission?.rateLimiter?.recordFailure(params.publicAdmission.clientIp, AUTH_RATE_LIMIT_SCOPE_WORKER_ADMISSION);
        params.setHandshakeState("failed");
        params.setCloseCause(reason);
        params.logWsControl.warn(`worker admission rejected reason=${reason}`);
        closeWorker(code, reason);
    };
    const failFrame = (code, reason) => {
        params.setCloseCause(reason);
        params.logGateway.warn(`worker protocol request rejected reason=${reason}`);
        closeWorker(code, reason);
    };
    const sendError = (id, reason, error = workerProtocolError(reason), code = 1008) => {
        params.send({ type: "res", id, ok: false, error });
        queueMicrotask(() => closeWorker(code, reason));
    };
    const rejectAdmission = (rejection) => {
        const internalReason = rejection.internalReason ?? rejection.reason;
        const wireReason = rejection.opaqueOnPublicIngress || rejection.reason === "rate-limited"
            ? "invalid-handshake"
            : rejection.reason;
        const wireError = rejection.error ?? workerProtocolError(wireReason, { message: "worker admission rejected" });
        params.setHandshakeState("failed");
        params.setCloseCause(internalReason);
        params.logWsControl.warn(`worker admission rejected reason=${internalReason}`);
        sendError(rejection.id, wireReason, wireError, rejection.code ?? 1008);
    };
    const handleConnect = async (connect, id, admissionOpen) => {
        if (!admissionOpen || params.isStartupPending?.()) {
            rejectAdmission({
                id,
                reason: "gateway-unavailable",
                error: workerProtocolError("gateway-unavailable", {
                    code: ErrorCodes.UNAVAILABLE,
                    message: "worker gateway unavailable",
                    retryable: true,
                    retryAfterMs: GATEWAY_STARTUP_RETRY_AFTER_MS,
                }),
                code: 1013,
            });
            return;
        }
        if (!params.publicAdmission) {
            rejectAdmission({
                id,
                reason: "invalid-handshake",
                internalReason: "public-ingress-context-missing",
            });
            return;
        }
        if (connect.minProtocol > PROTOCOL_VERSION || connect.maxProtocol < PROTOCOL_VERSION) {
            rejectAdmission({ id, reason: "protocol-mismatch" });
            return;
        }
        const admission = await runWorkerAdmissionBoundary({
            service: params.service,
            admission: connect.admission,
            publicAdmission: params.publicAdmission,
            claim: (identity) => {
                const client = {
                    socket: params.socket,
                    connect: {
                        minProtocol: connect.minProtocol,
                        maxProtocol: connect.maxProtocol,
                        client: connect.client,
                        role: "worker",
                        scopes: [],
                    },
                    connId: params.connId,
                    connectionKind: "worker",
                    worker: identity,
                    usesSharedGatewayAuth: false,
                };
                params.clearHandshakeTimer();
                params.advanceHandshakePhase("auth_validated");
                if (!params.setClient(client)) {
                    params.setHandshakeState("failed");
                    return false;
                }
                return true;
            },
        });
        if (!admission.ok) {
            if (admission.reason === "claim-rejected") {
                return;
            }
            rejectAdmission({ id, reason: admission.reason, opaqueOnPublicIngress: true });
            return;
        }
        params.setHandshakeState("connected");
        params.advanceHandshakePhase("session_attached");
        setSocketMaxPayload(params.socket, workerMaxPayload(admission.identity));
        params.advanceHandshakePhase("hello_payload_prepared");
        params.send({ type: "res", id, ok: true, payload: buildWorkerHello(admission.identity) });
        if (disposed || params.isClosed()) {
            return;
        }
        params.advanceHandshakePhase("ready");
        expiryTimer = setTimeout(() => {
            // Credential TTL fences unattached workers. An exact durable turn may
            // remain connected (and reconnect with the same claim-bound secret)
            // until terminal ACK releases its placement claim.
            const failure = params.service?.validateWorkerConnection(admission.identity);
            if (failure) {
                closeWorker(1008, failure);
            }
            else if (!params.service) {
                closeWorker(1008, "credential-expired");
            }
        }, Math.max(0, admission.identity.credentialExpiresAtMs - Date.now()));
        expiryTimer.unref?.();
    };
    const handleMessage = async (data, admissionOpen) => {
        const client = params.getClient();
        if (client?.invalidated) {
            failFrame(1008, "credential-replaced");
            return;
        }
        if (client && !admissionOpen) {
            failFrame(1013, "gateway-unavailable");
            return;
        }
        const frameBytes = rawDataByteLength(data);
        const maxFrameBytes = client?.worker
            ? workerMaxPayload(client.worker)
            : WORKER_PROTOCOL_MAX_PAYLOAD_BYTES;
        if (frameBytes > maxFrameBytes) {
            if (client) {
                failFrame(1009, "invalid-frame");
            }
            else {
                failHandshake(1009, "invalid-handshake");
            }
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(rawDataToString(data));
        }
        catch {
            if (client) {
                failFrame(1008, "invalid-frame");
            }
            else {
                failHandshake(1008, "invalid-handshake");
            }
            return;
        }
        if (!client) {
            if (!validateWorkerConnectRequestFrame(parsed)) {
                failHandshake(1008, "invalid-handshake");
                return;
            }
            params.setLastFrameMeta({ type: "req", method: "connect" });
            await handleConnect(parsed.params, parsed.id, admissionOpen);
            return;
        }
        if (!validateRequestFrame(parsed) ||
            parsed.id.length > WORKER_PROTOCOL_MAX_FRAME_ID_LENGTH ||
            parsed.method.length > WORKER_PROTOCOL_MAX_METHOD_LENGTH) {
            params.logGateway.warn("worker protocol request rejected reason=invalid-frame");
            closeWorker(1008, "invalid-frame");
            return;
        }
        const mediaTranscript = parsed.method === "worker.transcript.commit" &&
            validateWorkerTranscriptCommitParams(parsed.params) &&
            isWorkerTranscriptFrameWithinBudget({
                ...parsed,
                method: "worker.transcript.commit",
                params: parsed.params,
            });
        if (frameBytes > WORKER_PROTOCOL_MAX_PAYLOAD_BYTES &&
            parsed.method !== WORKER_INFERENCE_METHODS[0] &&
            !mediaTranscript) {
            failFrame(1009, "invalid-frame");
            return;
        }
        if (parsed.method === WORKER_PROTOCOL_METHODS[0] ||
            parsed.method === WORKER_PROTOCOL_METHODS[1] ||
            parsed.method === WORKER_PROTOCOL_METHODS[2] ||
            parsed.method === WORKER_PROTOCOL_METHODS[3] ||
            parsed.method === WORKER_PROTOCOL_METHODS[4] ||
            parsed.method === WORKER_PROTOCOL_METHODS[5] ||
            parsed.method === WORKER_PROTOCOL_METHODS[6] ||
            parsed.method === "worker.computer" ||
            parsed.method === WORKER_INFERENCE_METHODS[0] ||
            parsed.method === WORKER_INFERENCE_METHODS[1]) {
            params.setLastFrameMeta({ type: "req", method: parsed.method });
        }
        if (!client.worker) {
            closeWorker(1008, "environment-unavailable");
            return;
        }
        const respond = (ok, payload, error) => {
            if (disposed || params.isClosed() || params.getClient() !== client || client.invalidated) {
                return;
            }
            params.send(ok
                ? { type: "res", id: parsed.id, ok, payload }
                : { type: "res", id: parsed.id, ok, error });
        };
        const dispatch = (signal) => dispatchWorkerRequest({
            request: parsed,
            identity: client.worker,
            connectionId: params.connId,
            service: params.service,
            send: (frame) => params.send(frame),
            respond,
            close: closeWorker,
            warn: (message) => params.logGateway.warn(message),
            ...(signal ? { signal } : {}),
        });
        const isLongSessionOperation = parsed.method === WORKER_PROTOCOL_METHODS[3] ||
            parsed.method === WORKER_PROTOCOL_METHODS[4] ||
            parsed.method === WORKER_PROTOCOL_METHODS[5] ||
            parsed.method === WORKER_PROTOCOL_METHODS[6] ||
            parsed.method === "worker.computer";
        if (isLongSessionOperation) {
            if (sessionOperations.has(parsed.id)) {
                failFrame(1008, "invalid-frame");
                return;
            }
            if (sessionOperations.size >= MAX_RUNNING_WORKER_SESSION_TOOL_OPERATIONS) {
                respond(false, undefined, workerProtocolError("gateway-unavailable"));
                return;
            }
            sessionOperations.add(parsed.id);
            // Release the frame queue while retaining shutdown admission. Desktop input
            // belongs to this socket; durable session work survives response-transport loss.
            void runWithGatewayIndependentRootWorkContinuation(() => dispatch(parsed.method === "worker.computer" ? computerLifetime.signal : undefined))
                .catch(() => {
                respond(false, undefined, workerProtocolError("gateway-unavailable"));
            })
                .finally(() => {
                sessionOperations.delete(parsed.id);
            });
            return;
        }
        await dispatch();
    };
    let queue = Promise.resolve();
    let pendingFrames = 0;
    let pendingBytes = 0;
    function onMessage(data) {
        if (disposed) {
            return;
        }
        const frameBytes = rawDataByteLength(data);
        if (pendingFrames >= MAX_QUEUED_WORKER_FRAMES ||
            pendingBytes + frameBytes > MAX_QUEUED_WORKER_BYTES) {
            if (params.getClient()) {
                failFrame(1008, "invalid-frame");
            }
            else {
                failHandshake(1008, "invalid-handshake");
            }
            return;
        }
        pendingFrames += 1;
        pendingBytes += frameBytes;
        queue = queue
            .then(async () => {
            if (disposed || params.isClosed()) {
                return;
            }
            const admission = tryBeginGatewayRootWorkAdmission();
            if (!admission) {
                const client = params.getClient();
                const identity = client?.worker;
                if (client &&
                    getGatewaySuspendAdmissionPhase() === "draining" &&
                    !isGatewayRestartDraining() &&
                    identity?.turnClaim &&
                    !client.invalidated &&
                    params.service?.validateWorkerConnection(identity) === null) {
                    const continuation = runWorkerTurnAdmissionContinuation(identity, () => handleMessage(data, true));
                    if (continuation) {
                        await continuation;
                        return;
                    }
                }
                await handleMessage(data, false);
                return;
            }
            try {
                await admission.run(() => handleMessage(data, true));
            }
            finally {
                admission.release();
            }
        })
            .catch(() => {
            if (disposed) {
                return;
            }
            if (params.getClient()) {
                failFrame(1011, "gateway-unavailable");
            }
            else {
                failHandshake(1011, "gateway-unavailable");
            }
        })
            .finally(() => {
            pendingFrames -= 1;
            pendingBytes -= frameBytes;
        });
    }
    params.socket.on("message", onMessage);
    return cleanup;
}
