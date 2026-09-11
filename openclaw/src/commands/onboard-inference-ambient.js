import os from "node:os";
import { readCodexCliCredentialsCached, resolveCodexCliHomePath, } from "../agents/cli-credentials.js";
import { resolveOsHomeDir } from "../infra/home-dir.js";
export const OPENAI_API_DEFAULT_MODEL_REF = "openai/gpt-5.6-sol";
export const ANTHROPIC_API_DEFAULT_MODEL_REF = "anthropic/claude-opus-5";
export const CLAUDE_CLI_DEFAULT_MODEL_REF = "claude-cli/claude-opus-5";
export const CODEX_APP_SERVER_DEFAULT_MODEL_REF = "openai/gpt-5.6-sol";
export const GEMINI_CLI_DEFAULT_MODEL_REF = "google-gemini-cli/gemini-3.1-pro-preview";
export function detectAmbientInferenceBackends(env = process.env) {
    const candidates = [];
    if (env.OPENAI_API_KEY?.trim()) {
        candidates.push({
            kind: "openai-api-key",
            modelRef: OPENAI_API_DEFAULT_MODEL_REF,
            label: "OpenAI API key",
            detail: "OPENAI_API_KEY set",
            credentials: true,
        });
    }
    if (env.ANTHROPIC_API_KEY?.trim()) {
        candidates.push({
            kind: "anthropic-api-key",
            modelRef: ANTHROPIC_API_DEFAULT_MODEL_REF,
            label: "Anthropic API key",
            detail: "ANTHROPIC_API_KEY set",
            credentials: true,
        });
    }
    // An injected environment is authoritative; isolated detection must not
    // fall through to another process user's home or prompt a keychain.
    const homedir = env === process.env ? os.homedir : () => "";
    const homeDir = resolveOsHomeDir(env, homedir);
    try {
        const codexHome = homeDir || env.CODEX_HOME?.trim() ? resolveCodexCliHomePath(undefined, env) : undefined;
        if (codexHome &&
            readCodexCliCredentialsCached({ codexHome, allowKeychainPrompt: false, ttlMs: 0 })) {
            candidates.push({
                kind: "codex-cli",
                modelRef: CODEX_APP_SERVER_DEFAULT_MODEL_REF,
                label: "Codex",
                detail: "credential file found",
                credentials: true,
            });
        }
    }
    catch {
        // No usable OS home means there is no prompt-free file credential to report.
    }
    return candidates;
}
