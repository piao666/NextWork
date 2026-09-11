/**
 * Optional JSONL diagnostics for agent cache/session/prompt tracing.
 */
import crypto from "node:crypto";
import path from "node:path";
import { sanitizeSurrogates } from "@openclaw/ai/internal/shared";
import { stableStringify } from "@openclaw/normalization-core";
import { resolveStateDir } from "../config/paths.js";
import { resolveUserPath } from "../utils.js";
import { parseBooleanValue } from "../utils/boolean.js";
import { safeJsonStringify } from "../utils/safe-json.js";
import { redactAgentDiagnosticPayload } from "./diagnostic-redaction.js";
import { getQueuedFileWriter } from "./queued-file-writer.js";
import { buildAgentTraceBase } from "./trace-base.js";
const writers = new Map();
function resolveCacheTraceConfig(params) {
    const env = params.env ?? process.env;
    const config = params.cfg?.diagnostics?.cacheTrace;
    const envEnabled = parseBooleanValue(env.OPENCLAW_CACHE_TRACE);
    const enabled = envEnabled ?? config?.enabled ?? false;
    const fileOverride = env.OPENCLAW_CACHE_TRACE_FILE?.trim();
    const filePath = fileOverride
        ? resolveUserPath(fileOverride)
        : path.join(resolveStateDir(env), "logs", "cache-trace.jsonl");
    const includeMessages = parseBooleanValue(env.OPENCLAW_CACHE_TRACE_MESSAGES);
    const includePrompt = parseBooleanValue(env.OPENCLAW_CACHE_TRACE_PROMPT);
    const includeSystem = parseBooleanValue(env.OPENCLAW_CACHE_TRACE_SYSTEM);
    return {
        enabled,
        filePath,
        includeMessages: includeMessages ?? true,
        includePrompt: includePrompt ?? true,
        includeSystem: includeSystem ?? true,
    };
}
function getWriter(filePath) {
    return getQueuedFileWriter(writers, filePath);
}
function digest(value) {
    const serialized = stableStringify(value, sanitizeSurrogates);
    return crypto.createHash("sha256").update(serialized).digest("hex");
}
function summarizeMessages(messages) {
    // Hash each message and then the ordered fingerprint list so traces can detect
    // prompt drift without writing full messages when disabled.
    const messageFingerprints = messages.map((msg) => digest(msg));
    return {
        messageCount: messages.length,
        messageRoles: messages.map((msg) => msg.role),
        messageFingerprints,
        messagesDigest: digest(messageFingerprints.join("|")),
    };
}
/** Create a cache trace recorder when diagnostics config/env enables it. */
export function createCacheTrace(params) {
    const cfg = resolveCacheTraceConfig(params);
    if (!cfg.enabled) {
        return null;
    }
    const writer = params.writer ?? getWriter(cfg.filePath);
    let seq = 0;
    const base = buildAgentTraceBase(params);
    const recordStage = (stage, payload = {}) => {
        const event = {
            ...base,
            ts: new Date().toISOString(),
            seq: (seq += 1),
            stage,
        };
        if (payload.prompt !== undefined && cfg.includePrompt) {
            event.prompt = redactAgentDiagnosticPayload(payload.prompt);
        }
        if (payload.system !== undefined && cfg.includeSystem) {
            event.system = redactAgentDiagnosticPayload(payload.system);
            event.systemDigest = digest(payload.system);
        }
        if (payload.options) {
            event.options = redactAgentDiagnosticPayload(payload.options);
        }
        if (payload.model) {
            event.model = redactAgentDiagnosticPayload(payload.model);
        }
        const messages = payload.messages;
        if (Array.isArray(messages)) {
            const summary = summarizeMessages(messages);
            event.messageCount = summary.messageCount;
            event.messageRoles = summary.messageRoles;
            event.messageFingerprints = summary.messageFingerprints;
            event.messagesDigest = summary.messagesDigest;
            if (cfg.includeMessages) {
                // Full messages are optional; summaries/digests are always recorded when
                // message payloads are supplied.
                event.messages = redactAgentDiagnosticPayload(messages);
            }
        }
        if (payload.note) {
            event.note = redactAgentDiagnosticPayload(payload.note);
        }
        if (payload.error) {
            event.error = redactAgentDiagnosticPayload(payload.error);
        }
        const line = safeJsonStringify(event);
        if (!line) {
            return;
        }
        writer.write(`${line}\n`);
    };
    const wrapStreamFn = (streamFn) => {
        const wrapped = (model, context, options) => {
            const traceContext = context;
            recordStage("stream:context", {
                model: {
                    id: model?.id,
                    provider: model?.provider,
                    api: model?.api,
                },
                system: traceContext.systemPrompt ?? traceContext.system,
                messages: traceContext.messages ?? [],
                options: (options ?? {}),
            });
            return streamFn(model, context, options);
        };
        return wrapped;
    };
    return {
        enabled: true,
        filePath: cfg.filePath,
        recordStage,
        wrapStreamFn,
    };
}
