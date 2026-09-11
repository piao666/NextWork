import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { isRecord } from "@openclaw/normalization-core/record-coerce";
import { formatErrorMessage } from "../infra/errors.js";
import { resolveRuntimeWorkerUrl } from "../infra/runtime-worker-url.js";
import { EMPTY_CODE_MODE_OUTPUT } from "./code-mode-json.js";
let quickJsWasmModulePromise;
function getQuickJsWasmModule() {
    quickJsWasmModulePromise ??= Promise.resolve()
        .then(() => createRequire(import.meta.url).resolve("quickjs-wasi/quickjs.wasm"))
        .then((wasmPath) => readFile(wasmPath))
        .then((bytes) => WebAssembly.compile(bytes))
        .catch((error) => {
        // Failed initialization is transient host state, not a process-wide
        // verdict; later runs must retry without bypassing their watchdog.
        quickJsWasmModulePromise = undefined;
        throw error;
    });
    return quickJsWasmModulePromise;
}
function codeModeWorkerUrl() {
    return resolveRuntimeWorkerUrl({
        currentModuleUrl: import.meta.url,
        sourceWorkerName: "code-mode.worker",
        distWorkerPath: "agents/code-mode.worker.js",
    });
}
function failedCodeModeWorkerResult(error, code) {
    return {
        status: "failed",
        error: formatErrorMessage(error),
        code,
        failurePhase: "host",
        bridgeDispatchStarted: false,
        output: EMPTY_CODE_MODE_OUTPUT,
    };
}
export function normalizeCodeModeTimeoutResult(result) {
    if (result.status === "failed" &&
        result.code === "timeout" &&
        !String(result.error).includes("timeout exceeded")) {
        return {
            ...result,
            error: "code mode timeout exceeded",
        };
    }
    return result;
}
export function normalizeCodeModeWorkerResult(result) {
    return normalizeCodeModeTimeoutResult(result);
}
export async function runCodeModeWorker(workerData, timeoutMs, workerUrl, signal) {
    const resolvedWorkerUrl = workerUrl ?? codeModeWorkerUrl();
    const sourceWorkerExecArgv = resolvedWorkerUrl.pathname.endsWith(".ts")
        ? ["--import", "tsx"]
        : undefined;
    let worker;
    let timer;
    let onAbort;
    try {
        return await new Promise((resolve) => {
            let settled = false;
            const finish = (result) => {
                if (settled) {
                    return;
                }
                settled = true;
                resolve(result);
            };
            timer = setTimeout(() => {
                finish({
                    status: "failed",
                    error: "code mode worker timeout exceeded",
                    code: "timeout",
                    failurePhase: "host",
                    bridgeDispatchStarted: false,
                    output: EMPTY_CODE_MODE_OUTPUT,
                });
            }, timeoutMs);
            onAbort = () => {
                const abortReason = signal?.reason;
                finish({
                    status: "failed",
                    error: abortReason instanceof CodeModeHeadlessTimeoutError
                        ? "code mode timeout exceeded"
                        : "code mode execution aborted",
                    code: abortReason instanceof CodeModeHeadlessTimeoutError ? "timeout" : "aborted",
                    failurePhase: "host",
                    bridgeDispatchStarted: false,
                    output: EMPTY_CODE_MODE_OUTPUT,
                });
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            if (signal?.aborted) {
                onAbort();
                return;
            }
            // Compilation is part of the same execution deadline. A timed-out or
            // aborted initialization must never create a worker after settlement.
            void getQuickJsWasmModule().then((wasmModule) => {
                if (settled) {
                    return;
                }
                try {
                    worker = new Worker(resolvedWorkerUrl, {
                        workerData: isRecord(workerData) ? { ...workerData, wasmModule } : workerData,
                        execArgv: sourceWorkerExecArgv,
                    });
                }
                catch (error) {
                    finish(failedCodeModeWorkerResult(error, "runtime_unavailable"));
                    return;
                }
                worker.once("message", (message) => {
                    const result = isRecord(message)
                        ? message
                        : {
                            status: "failed",
                            error: "invalid code mode worker response",
                            code: "internal_error",
                            failurePhase: "host",
                            bridgeDispatchStarted: false,
                            output: EMPTY_CODE_MODE_OUTPUT,
                        };
                    finish(normalizeCodeModeWorkerResult(result));
                });
                worker.once("error", (error) => {
                    finish(failedCodeModeWorkerResult(error, "runtime_unavailable"));
                });
                worker.once("exit", (code) => {
                    // A clean exit without a response is still unavailable; `finish`
                    // prevents normal message-then-exit from replacing a real result.
                    finish(failedCodeModeWorkerResult(new Error(`code mode worker exited with code ${code} before returning a result`), "runtime_unavailable"));
                });
            }, (error) => {
                finish(failedCodeModeWorkerResult(error, "runtime_unavailable"));
            });
        });
    }
    finally {
        if (timer) {
            clearTimeout(timer);
        }
        if (onAbort) {
            signal?.removeEventListener("abort", onAbort);
        }
        await worker?.terminate();
    }
}
export class CodeModeHeadlessAbortError extends Error {
    constructor(message = "code mode execution aborted") {
        super(message);
        this.name = "CodeModeHeadlessAbortError";
    }
}
export class CodeModeHeadlessTimeoutError extends Error {
    constructor(message = "code mode headless wall-clock timeout exceeded") {
        super(message);
        this.name = "CodeModeHeadlessTimeoutError";
    }
}
