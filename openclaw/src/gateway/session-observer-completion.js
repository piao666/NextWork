import { buildSessionObserverPrompt, normalizeSessionObserverModelOutput, SESSION_OBSERVER_MODEL_MAX_TOKENS, SESSION_OBSERVER_SYSTEM_PROMPT, } from "./session-observer-model.js";
const MODEL_TIMEOUT_MS = 10000;
export function createSessionObserverCompletion(params) {
    const ensurePrepared = async (state) => {
        const modelRef = state.utilityModelRef;
        if (!modelRef) {
            throw new Error("session observer utility model is unavailable");
        }
        const preparedPromise = (state.preparedPromise ??= params.prepareModel({
            cfg: params.getConfig(),
            agentId: state.agentId,
            modelRef,
            useUtilityModel: true,
            allowMissingApiKeyModes: ["aws-sdk"],
        }));
        let failed = true;
        try {
            const prepared = await preparedPromise;
            failed = "error" in prepared;
            return prepared;
        }
        finally {
            // Pending and successful preparation remain shared; settled failures do not.
            if (failed && state.preparedPromise === preparedPromise) {
                state.preparedPromise = undefined;
            }
        }
    };
    return async (state, notes) => {
        const controller = new AbortController();
        state.activeController = controller;
        const timeout = params.setTimeoutFn(() => controller.abort(), MODEL_TIMEOUT_MS);
        const aborted = new Promise((_resolve, reject) => {
            controller.signal.addEventListener("abort", () => reject(new Error("session observer model call timed out or was cancelled")), { once: true });
        });
        try {
            const execute = async () => {
                const prepared = await ensurePrepared(state);
                if (!params.isCurrent(state) || controller.signal.aborted) {
                    throw new Error("session observer state is no longer active");
                }
                if ("error" in prepared) {
                    throw new Error(prepared.error);
                }
                for (let attempt = 0; attempt < 2; attempt += 1) {
                    if (!params.isCurrent(state) || controller.signal.aborted) {
                        throw new Error("session observer state is no longer active");
                    }
                    const result = await params.completeModel({
                        model: prepared.model,
                        auth: prepared.auth,
                        cfg: params.getConfig(),
                        context: {
                            systemPrompt: SESSION_OBSERVER_SYSTEM_PROMPT,
                            messages: [
                                {
                                    role: "user",
                                    content: buildSessionObserverPrompt(state, notes),
                                    timestamp: params.now(),
                                },
                            ],
                        },
                        options: {
                            maxTokens: Math.min(SESSION_OBSERVER_MODEL_MAX_TOKENS, Math.floor(prepared.model.maxTokens)),
                            temperature: 0.2,
                            signal: controller.signal,
                        },
                    });
                    if (result.stopReason === "error") {
                        throw new Error(result.errorMessage?.trim() || "session observer completion failed");
                    }
                    const text = result.content
                        .filter((block) => block.type === "text")
                        .map((block) => block.text)
                        .join("")
                        .trim();
                    const parsed = normalizeSessionObserverModelOutput(text);
                    if (parsed) {
                        return parsed;
                    }
                }
                throw new Error("session observer returned invalid JSON twice");
            };
            return await Promise.race([execute(), aborted]);
        }
        finally {
            params.clearTimeoutFn(timeout);
            if (state.activeController === controller) {
                state.activeController = undefined;
            }
        }
    };
}
