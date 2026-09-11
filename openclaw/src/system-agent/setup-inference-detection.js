import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { DEFAULT_AGENT_WORKSPACE_DIR } from "../agents/workspace-default.js";
import { detectAmbientInferenceBackends } from "../commands/onboard-inference-ambient.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import { listRecommendedToolInstalls } from "../plugins/recommended-tool-installs.js";
import { resolveSetupInferenceCandidateBrandId } from "./setup-inference-brand.js";
const SETUP_INFERENCE_DETECTION_TIMEOUT_MS = 30000;
const log = createSubsystemLogger("system-agent/setup-inference-detection");
class SetupInferenceDetectionTimeoutError extends Error {
    name = "SetupInferenceDetectionTimeoutError";
    constructor(timeoutMs) {
        super(`AI access detection did not finish after ${timeoutMs / 1000}s. ` +
            "This Gateway may still be checking — try again.");
    }
}
let inFlightDetection;
let workerShutdown;
function trackWorkerShutdown(worker) {
    const current = worker.terminate().then(() => undefined, (error) => {
        log.warn(`Setup inference detection worker termination failed: ${String(error)}`);
    });
    workerShutdown = current;
    void current.finally(() => {
        if (workerShutdown === current) {
            workerShutdown = undefined;
        }
    });
}
function resolveDetectionWorkerUrl(currentModuleUrl = import.meta.url) {
    const currentPath = fileURLToPath(currentModuleUrl);
    const normalized = currentPath.replaceAll(path.sep, "/");
    const distMarker = "/dist/";
    const distIndex = normalized.lastIndexOf(distMarker);
    if (distIndex >= 0) {
        const distRoot = currentPath.slice(0, distIndex + distMarker.length);
        return pathToFileURL(path.join(distRoot, "system-agent", "setup-inference-detection.worker.js"));
    }
    const extension = path.extname(currentPath) || ".js";
    return new URL(`./setup-inference-detection.worker${extension}`, currentModuleUrl);
}
function parseDetectionWorkerMessage(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const message = value;
    if ((message.type === "partial" || message.type === "result") &&
        message.detection &&
        typeof message.detection === "object") {
        return message;
    }
    if (message.ok === false && typeof message.error === "string") {
        return message;
    }
    return undefined;
}
function withAmbientCandidates(detection, env) {
    const existing = new Set(detection.candidates.map((candidate) => `${candidate.kind}\0${candidate.modelRef}`));
    const ambient = detectAmbientInferenceBackends(env)
        .filter((candidate) => !existing.has(`${candidate.kind}\0${candidate.modelRef}`))
        .map((candidate) => {
        const brandId = resolveSetupInferenceCandidateBrandId(candidate);
        return Object.assign(candidate, brandId ? { brandId } : {}, { recommended: false });
    });
    if (ambient.length === 0) {
        return detection;
    }
    return { ...detection, candidates: [...detection.candidates, ...ambient] };
}
function createUndetectedFallback() {
    // This fallback must stay independent of the detection/plugin graph. The worker
    // supplies richer partial data when that graph loads before the deadline.
    return {
        candidates: [],
        unavailableCandidates: [],
        manualProviders: [],
        authOptions: [],
        recommendedInstalls: listRecommendedToolInstalls(),
        workspace: DEFAULT_AGENT_WORKSPACE_DIR,
        setupComplete: false,
    };
}
async function runDetectionWorker(options = {}) {
    const workerUrl = options.workerUrl ?? resolveDetectionWorkerUrl();
    const execArgv = workerUrl.pathname.endsWith(".ts") ? ["--import", "tsx"] : undefined;
    const worker = new Worker(workerUrl, {
        execArgv,
        ...(options.workerData === undefined
            ? options.agentId
                ? { workerData: { agentId: options.agentId } }
                : {}
            : { workerData: options.workerData }),
    });
    const timeoutMs = options.timeoutMs ?? SETUP_INFERENCE_DETECTION_TIMEOUT_MS;
    return await new Promise((resolve, reject) => {
        let settled = false;
        let partialDetection;
        const settle = (finish) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            worker.removeAllListeners();
            // terminate() is asynchronous; keep teardown errors from becoming uncaught events.
            worker.on("error", () => undefined);
            trackWorkerShutdown(worker);
            finish();
        };
        worker.on("message", (value) => {
            const message = parseDetectionWorkerMessage(value);
            if (message && "type" in message && message.type === "partial") {
                partialDetection = message.detection;
                return;
            }
            settle(() => {
                if (!message) {
                    reject(new Error("setup inference detection worker returned an invalid result"));
                    return;
                }
                if ("ok" in message) {
                    reject(new Error(message.error));
                    return;
                }
                resolve(message.detection);
            });
        });
        worker.once("error", (error) => settle(() => reject(error instanceof Error ? error : new Error(String(error)))));
        worker.once("exit", (code) => {
            if (code !== 0) {
                settle(() => reject(new Error(`setup inference detection worker exited with code ${code}`)));
            }
            else {
                settle(() => reject(new Error("setup inference detection worker exited without results")));
            }
        });
        const timer = setTimeout(() => {
            settle(() => {
                log.warn(`Setup inference detection timed out after ${timeoutMs}ms; using partial signal if available.`);
                const env = options.fallbackEnv ?? process.env;
                const detection = withAmbientCandidates(partialDetection ?? createUndetectedFallback(), env);
                if (detection.candidates.length > 0 || detection.unavailableCandidates.length > 0) {
                    resolve(detection);
                    return;
                }
                reject(new SetupInferenceDetectionTimeoutError(timeoutMs));
            });
        }, timeoutMs);
        // Installing a message listener references the underlying MessagePort.
        // Unref only after all listeners exist so timed-out workers cannot pin shutdown.
        worker.unref();
    });
}
/** Coalesce read-only detection and isolate native/plugin discovery from Gateway liveness. */
export async function detectSetupInferenceIsolated(options = {}) {
    const agentId = options.agentId?.trim() || undefined;
    if (inFlightDetection) {
        if (inFlightDetection.agentId === agentId) {
            return await inFlightDetection.promise;
        }
        // Native provider discovery is process-global. Serialize different owners,
        // then rerun against the requested owner instead of sharing stale results.
        await inFlightDetection.promise.catch(() => undefined);
        return await detectSetupInferenceIsolated(options);
    }
    // A native provider probe can delay Worker termination. Wait for exit before
    // retrying so repeat UI requests neither stack threads nor reuse stale results.
    if (workerShutdown) {
        await workerShutdown;
        return await detectSetupInferenceIsolated(options);
    }
    const current = runDetectionWorker(options);
    inFlightDetection = { agentId, promise: current };
    try {
        return await current;
    }
    finally {
        if (inFlightDetection?.promise === current) {
            inFlightDetection = undefined;
        }
    }
}
