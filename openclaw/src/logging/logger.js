// Logger implementation writes structured log output with redaction and transports.
import fs from "node:fs";
import path from "node:path";
import { expectDefined } from "@openclaw/normalization-core";
import { truncateUtf16Safe } from "@openclaw/normalization-core/utf16-slice";
import { Logger as TsLogger } from "tslog";
import { hasInternalDiagnosticEventInterest } from "../infra/diagnostic-event-listener-presence.js";
import { areDiagnosticsEnabledForProcess, emitDiagnosticEvent, emitDiagnosticEventWithTrustedTraceContext, } from "../infra/diagnostic-events.js";
import { getActiveDiagnosticTraceContext, isValidDiagnosticSpanId, isValidDiagnosticTraceFlags, isValidDiagnosticTraceId, } from "../infra/diagnostic-trace-context.js";
import { expandHomePrefix } from "../infra/home-dir.js";
import { isBlockedObjectKey } from "../infra/prototype-keys.js";
import { DEFAULT_POSIX_TMP_ROOT, resolvePreferredOpenClawTmpDir, } from "../infra/tmp-openclaw-dir.js";
import { invalidateLoggingConfigCache, readLoggingConfig } from "./config.js";
import { resolveEnvLogLevelOverride } from "./env-log-level.js";
import { levelToMinLevel, normalizeLogLevel } from "./levels.js";
import { isLegacyRollingLogFilePath, resolveRollingLogFilePathForDate, resolveDefaultRollingLogFile, } from "./log-file-path.js";
import { canUseNodeFs, formatLocalDate, LOG_PREFIX, LOG_SUFFIX } from "./log-file-shared.js";
import { fileLogTransport } from "./logger-file-transport.js";
import { defaultLoggerHostnameResolver, loggerHostnameState } from "./logger-hostname-state.js";
import { setLoggerFileTargetResolver } from "./logger-settings-internal.js";
import { redactSecrets, redactSensitiveText } from "./redact.js";
import { APPLIED_LOGGING_CONFIG_UNOWNED, loggingState } from "./state.js";
import { formatTimestamp } from "./timestamps.js";
function resolveDefaultLogDir() {
    return canUseNodeFs() ? resolvePreferredOpenClawTmpDir() : DEFAULT_POSIX_TMP_ROOT;
}
function resolveDefaultLogFile(defaultLogDir) {
    return canUseNodeFs()
        ? path.join(defaultLogDir, "openclaw.log")
        : `${DEFAULT_POSIX_TMP_ROOT}/openclaw.log`;
}
export const DEFAULT_LOG_DIR = resolveDefaultLogDir();
export const DEFAULT_LOG_FILE = resolveDefaultLogFile(DEFAULT_LOG_DIR); // legacy single-file path
const MAX_LOG_AGE_MS = 24 * 60 * 60 * 1000; // 24h
const DEFAULT_MAX_LOG_FILE_BYTES = 100 * 1024 * 1024; // 100 MB
const MAX_DIAGNOSTIC_LOG_BINDINGS_JSON_CHARS = 8 * 1024;
const MAX_DIAGNOSTIC_LOG_MESSAGE_CHARS = 4 * 1024;
const loadLoggerConfigDefault = () => readLoggingConfig();
let loadLoggerConfig = loadLoggerConfigDefault;
function invalidateLoggerSettings() {
    loggingState.generation += 1;
    loggingState.cachedLogger = null;
    loggingState.cachedSettings = null;
    loggingState.cachedConsoleSettings = null;
}
/** Publishes authoritative config-derived logging state for the active runtime. */
export function applyLoggingConfig(config) {
    loggingState.appliedConfig = config;
    invalidateLoggingConfigCache();
    invalidateLoggerSettings();
}
export function setLoggerConfigLoaderForTests(loader) {
    loadLoggerConfig = loader ?? loadLoggerConfigDefault;
    invalidateLoggerSettings();
}
export function readLoggerConfig() {
    return loadLoggerConfig();
}
const MAX_DIAGNOSTIC_LOG_ATTRIBUTE_COUNT = 32;
const MAX_DIAGNOSTIC_LOG_ATTRIBUTE_VALUE_CHARS = 2 * 1024;
const MAX_DIAGNOSTIC_LOG_NAME_CHARS = 120;
const MAX_FILE_LOG_MESSAGE_CHARS = 4 * 1024;
const MAX_FILE_LOG_CONTEXT_VALUE_CHARS = 512;
const DIAGNOSTIC_LOG_ATTRIBUTE_KEY_RE = /^[A-Za-z0-9_.:-]{1,64}$/u;
function clampDiagnosticLogText(value, maxChars) {
    return value.length > maxChars ? `${truncateUtf16Safe(value, maxChars)}...(truncated)` : value;
}
function sanitizeDiagnosticLogText(value, maxChars) {
    return clampDiagnosticLogText(redactSensitiveText(clampDiagnosticLogText(value, maxChars)), maxChars);
}
function normalizeDiagnosticLogName(value) {
    if (!value || value.trim().startsWith("{")) {
        return undefined;
    }
    const sanitized = sanitizeDiagnosticLogText(value.trim(), MAX_DIAGNOSTIC_LOG_NAME_CHARS);
    return DIAGNOSTIC_LOG_ATTRIBUTE_KEY_RE.test(sanitized) ? sanitized : undefined;
}
function assignDiagnosticLogAttribute(attributes, state, key, value) {
    if (state.count >= MAX_DIAGNOSTIC_LOG_ATTRIBUTE_COUNT) {
        return;
    }
    const normalizedKey = key.trim();
    if (isBlockedObjectKey(normalizedKey)) {
        return;
    }
    if (redactSensitiveText(normalizedKey) !== normalizedKey) {
        return;
    }
    if (!DIAGNOSTIC_LOG_ATTRIBUTE_KEY_RE.test(normalizedKey)) {
        return;
    }
    if (typeof value === "string") {
        attributes[normalizedKey] = sanitizeDiagnosticLogText(value, MAX_DIAGNOSTIC_LOG_ATTRIBUTE_VALUE_CHARS);
        state.count += 1;
        return;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
        attributes[normalizedKey] = value;
        state.count += 1;
        return;
    }
    if (typeof value === "boolean") {
        attributes[normalizedKey] = value;
        state.count += 1;
    }
}
function addDiagnosticLogAttributesFrom(attributes, state, source) {
    if (!source) {
        return;
    }
    for (const key in source) {
        if (state.count >= MAX_DIAGNOSTIC_LOG_ATTRIBUTE_COUNT) {
            break;
        }
        if (!Object.hasOwn(source, key) || key === "trace") {
            continue;
        }
        assignDiagnosticLogAttribute(attributes, state, key, source[key]);
    }
}
function isPlainLogRecordObject(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}
function normalizeTraceContext(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    const candidate = value;
    if (!isValidDiagnosticTraceId(candidate.traceId)) {
        return undefined;
    }
    if (candidate.spanId !== undefined && !isValidDiagnosticSpanId(candidate.spanId)) {
        return undefined;
    }
    if (candidate.parentSpanId !== undefined && !isValidDiagnosticSpanId(candidate.parentSpanId)) {
        return undefined;
    }
    if (candidate.traceFlags !== undefined && !isValidDiagnosticTraceFlags(candidate.traceFlags)) {
        return undefined;
    }
    return {
        traceId: candidate.traceId,
        ...(candidate.spanId ? { spanId: candidate.spanId } : {}),
        ...(candidate.parentSpanId ? { parentSpanId: candidate.parentSpanId } : {}),
        ...(candidate.traceFlags ? { traceFlags: candidate.traceFlags } : {}),
    };
}
function extractTraceContext(value) {
    const direct = normalizeTraceContext(value);
    if (direct) {
        return direct;
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return undefined;
    }
    return normalizeTraceContext(value.trace);
}
function getSortedNumericLogArgs(logObj) {
    return Object.entries(logObj)
        .filter(([key]) => /^\d+$/.test(key))
        .toSorted((a, b) => Number(a[0]) - Number(b[0]))
        .map(([, value]) => value);
}
function clampFileLogText(value, maxChars) {
    return value.length > maxChars ? `${truncateUtf16Safe(value, maxChars)}...(truncated)` : value;
}
function normalizeFileLogContextValue(value) {
    if (typeof value === "string") {
        const normalized = value.trim();
        return normalized ? clampFileLogText(normalized, MAX_FILE_LOG_CONTEXT_VALUE_CHARS) : undefined;
    }
    if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }
    if (typeof value === "boolean") {
        return String(value);
    }
    return undefined;
}
function readFirstContextString(sources, keys) {
    for (const source of sources) {
        if (!source) {
            continue;
        }
        for (const key of keys) {
            const value = normalizeFileLogContextValue(source[key]);
            if (value) {
                return value;
            }
        }
    }
    return undefined;
}
function stringifyFileLogMessagePart(value) {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
        return String(value);
    }
    if (value instanceof Error) {
        return value.message || value.name;
    }
    if (isPlainLogRecordObject(value) && typeof value.message === "string") {
        return value.message;
    }
    if (value === null || value === undefined) {
        return undefined;
    }
    try {
        return JSON.stringify(value);
    }
    catch {
        return undefined;
    }
}
function buildFileLogMessage(numericArgs) {
    const parts = numericArgs
        .map(stringifyFileLogMessagePart)
        .filter((part) => Boolean(part && part.trim()));
    if (parts.length === 0) {
        return undefined;
    }
    return clampFileLogText(parts.join(" "), MAX_FILE_LOG_MESSAGE_CHARS);
}
function resolveLogHostname() {
    if (loggerHostnameState.cached) {
        return loggerHostnameState.cached;
    }
    const hostname = loggerHostnameState.resolver().trim();
    if (!hostname) {
        return "unknown";
    }
    loggerHostnameState.cached = hostname;
    return hostname;
}
function withResolvedLogMetaHostname(meta, hostname) {
    if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
        return meta;
    }
    return { ...meta, hostname };
}
function extractLogBindingPrefix(numericArgs) {
    if (typeof numericArgs[0] === "string" &&
        numericArgs[0].length <= MAX_DIAGNOSTIC_LOG_BINDINGS_JSON_CHARS &&
        numericArgs[0].trim().startsWith("{")) {
        try {
            const parsed = JSON.parse(numericArgs[0]);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return {
                    bindings: parsed,
                    args: numericArgs.slice(1),
                };
            }
        }
        catch {
            // ignore malformed json bindings
        }
    }
    return { args: numericArgs };
}
function findLogTraceContext(bindings, numericArgs) {
    const fromBindings = extractTraceContext(bindings);
    if (fromBindings) {
        return fromBindings;
    }
    for (const arg of numericArgs) {
        const fromArg = extractTraceContext(arg);
        if (fromArg) {
            return fromArg;
        }
    }
    return undefined;
}
function resolveLogTraceContext(bindings, numericArgs) {
    const explicitTrace = findLogTraceContext(bindings, numericArgs);
    if (explicitTrace) {
        return { trace: explicitTrace, trustedTraceContext: false };
    }
    const activeTrace = getActiveDiagnosticTraceContext();
    return activeTrace
        ? { trace: activeTrace, trustedTraceContext: true }
        : { trustedTraceContext: false };
}
function buildTraceFileLogFields(logObj) {
    const { bindings, args } = extractLogBindingPrefix(getSortedNumericLogArgs(logObj));
    const { trace } = resolveLogTraceContext(bindings, args);
    if (!trace) {
        return undefined;
    }
    return {
        traceId: trace.traceId,
        ...(trace.spanId ? { spanId: trace.spanId } : {}),
        ...(trace.parentSpanId ? { parentSpanId: trace.parentSpanId } : {}),
        ...(trace.traceFlags ? { traceFlags: trace.traceFlags } : {}),
    };
}
function buildStructuredFileLogFields(logObj) {
    const { bindings, args } = extractLogBindingPrefix(getSortedNumericLogArgs(logObj));
    const structuredArg = isPlainLogRecordObject(args[0]) ? args[0] : undefined;
    const sources = [structuredArg, bindings, logObj];
    const messageArgs = structuredArg && typeof structuredArg.message !== "string" ? args.slice(1) : args;
    const message = buildFileLogMessage(messageArgs);
    const agentId = readFirstContextString(sources, ["agent_id", "agentId"]);
    const sessionId = readFirstContextString(sources, ["session_id", "sessionId", "sessionKey"]);
    const channel = readFirstContextString(sources, ["channel", "messageProvider"]);
    return {
        hostname: resolveLogHostname(),
        ...(message ? { message } : {}),
        ...(agentId ? { agent_id: agentId } : {}),
        ...(sessionId ? { session_id: sessionId } : {}),
        ...(channel ? { channel } : {}),
    };
}
function buildDiagnosticLogRecord(logObj) {
    const meta = logObj["_meta"];
    const { bindings, args: numericArgs } = extractLogBindingPrefix(getSortedNumericLogArgs(logObj));
    const { trace, trustedTraceContext } = resolveLogTraceContext(bindings, numericArgs);
    const structuredArg = numericArgs[0];
    const structuredBindings = isPlainLogRecordObject(structuredArg) ? structuredArg : undefined;
    if (structuredBindings) {
        numericArgs.shift();
    }
    let message = "";
    if (numericArgs.length > 0 && typeof numericArgs[numericArgs.length - 1] === "string") {
        message = sanitizeDiagnosticLogText(String(numericArgs.pop()), MAX_DIAGNOSTIC_LOG_MESSAGE_CHARS);
    }
    else if (numericArgs.length === 1 &&
        (typeof numericArgs[0] === "number" || typeof numericArgs[0] === "boolean")) {
        message = String(numericArgs[0]);
        numericArgs.length = 0;
    }
    if (!message) {
        message = "log";
    }
    const attributes = Object.create(null);
    const attributeState = { count: 0 };
    addDiagnosticLogAttributesFrom(attributes, attributeState, bindings);
    addDiagnosticLogAttributesFrom(attributes, attributeState, structuredBindings);
    const code = {};
    if (meta?.path?.fileLine) {
        const line = Number(meta.path.fileLine);
        if (Number.isFinite(line)) {
            code.line = line;
        }
    }
    if (meta?.path?.method) {
        code.functionName = sanitizeDiagnosticLogText(meta.path.method, MAX_DIAGNOSTIC_LOG_NAME_CHARS);
    }
    const loggerName = normalizeDiagnosticLogName(meta?.name);
    const loggerParents = meta?.parentNames
        ?.map(normalizeDiagnosticLogName)
        .filter((name) => Boolean(name));
    return {
        event: {
            type: "log.record",
            level: meta?.logLevelName ?? "INFO",
            message,
            ...(loggerName ? { loggerName } : {}),
            ...(loggerParents?.length ? { loggerParents } : {}),
            ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
            ...(Object.keys(code).length > 0 ? { code } : {}),
            ...(trace ? { trace } : {}),
        },
        trustedTraceContext,
    };
}
function redactLogRecordForTransport(record) {
    return redactSecrets(record);
}
function attachDiagnosticEventTransport(logger) {
    logger.attachTransport((logObj) => {
        if (!areDiagnosticsEnabledForProcess() || !hasInternalDiagnosticEventInterest("log.record")) {
            return;
        }
        try {
            const record = buildDiagnosticLogRecord(redactLogRecordForTransport(logObj));
            const emit = record.trustedTraceContext
                ? emitDiagnosticEventWithTrustedTraceContext
                : emitDiagnosticEvent;
            emit(record.event);
        }
        catch {
            // never block on logging failures
        }
    });
}
function canUseSilentVitestFileLogFastPath(envLevel) {
    return (process.env.VITEST === "true" &&
        process.env.OPENCLAW_TEST_FILE_LOG !== "1" &&
        !envLevel &&
        !loggingState.overrideSettings);
}
function resolveDefaultActiveLogFile() {
    if (process.env.VITEST === "true" && process.env.OPENCLAW_TEST_FILE_LOG === "1") {
        return path.join(process.cwd(), ".artifacts", "test-logs", `${LOG_PREFIX}-vitest-${process.pid}-${formatLocalDate(new Date())}${LOG_SUFFIX}`);
    }
    return resolveDefaultRollingLogFile({ logDir: DEFAULT_LOG_DIR });
}
function resolveSettings() {
    if (!canUseNodeFs()) {
        return {
            level: "silent",
            file: DEFAULT_LOG_FILE,
            maxFileBytes: DEFAULT_MAX_LOG_FILE_BYTES,
            rolling: false,
        };
    }
    const envLevel = resolveEnvLogLevelOverride();
    // Test runs default file logs to silent. Skip config reads and fallback load in the
    // common case to avoid pulling heavy config/schema stacks on startup.
    if (canUseSilentVitestFileLogFastPath(envLevel)) {
        return {
            level: "silent",
            file: resolveDefaultRollingLogFile({ logDir: DEFAULT_LOG_DIR }),
            maxFileBytes: DEFAULT_MAX_LOG_FILE_BYTES,
            rolling: true,
        };
    }
    const cfg = loggingState.overrideSettings ?? loadLoggerConfig();
    const defaultLevel = process.env.VITEST === "true" && process.env.OPENCLAW_TEST_FILE_LOG !== "1" ? "silent" : "info";
    const fromConfig = normalizeLogLevel(cfg?.level, defaultLevel);
    const level = envLevel ?? fromConfig;
    const file = cfg?.file ?? resolveDefaultActiveLogFile();
    const maxFileBytes = resolveMaxLogFileBytes(cfg?.maxFileBytes);
    const rolling = cfg?.file ? isLegacyRollingLogFilePath(cfg.file) : true;
    return { level, file, maxFileBytes, rolling };
}
setLoggerFileTargetResolver(() => {
    const { file, rolling } = resolveSettings();
    return { file, rolling };
});
export function isFileLogLevelEnabled(level) {
    const settings = loggingState.cachedSettings ?? resolveSettings();
    if (!loggingState.cachedSettings) {
        loggingState.cachedSettings = settings;
    }
    if (level === "silent") {
        return false;
    }
    if (settings.level === "silent") {
        return false;
    }
    return levelToMinLevel(level) >= levelToMinLevel(settings.level);
}
function buildLogger(settings) {
    const silent = settings.level === "silent";
    const logger = new TsLogger({
        name: "openclaw",
        maskValuesOfKeys: [],
        // tslog reports Infinity as an out-of-range setting even though its runtime filter supports it.
        minLevel: levelToMinLevel(silent ? "fatal" : settings.level),
        type: "hidden", // no ansi formatting
    });
    // Restore the silent threshold after constructor validation. Keep the diagnostic transport
    // attached exactly as before; tslog filters every level before transport dispatch.
    if (silent) {
        logger.settings.minLevel = levelToMinLevel("silent");
        attachDiagnosticEventTransport(logger);
        return logger;
    }
    const rollingFile = settings.rolling;
    let activeFile = resolveActiveLogFileWithMode(settings.file, rollingFile);
    fs.mkdirSync(path.dirname(activeFile), { recursive: true });
    // Clean up stale rolling logs when using a dated log filename.
    if (rollingFile) {
        pruneOldRollingLogs(path.dirname(activeFile));
    }
    logger.attachTransport((logObj) => {
        try {
            const nextActiveFile = resolveActiveLogFileWithMode(settings.file, rollingFile);
            if (nextActiveFile !== activeFile) {
                activeFile = nextActiveFile;
                fs.mkdirSync(path.dirname(activeFile), { recursive: true });
                if (rollingFile) {
                    pruneOldRollingLogs(path.dirname(activeFile));
                }
            }
            const time = formatTimestamp(logObj.date ?? new Date(), { style: "long" });
            const traceFields = buildTraceFileLogFields(logObj);
            const structuredFields = buildStructuredFileLogFields(logObj);
            const record = {
                ...logObj,
                _meta: withResolvedLogMetaHostname(logObj["_meta"], expectDefined(structuredFields.hostname, "structured log hostname")),
                time,
                ...structuredFields,
                ...traceFields,
            };
            const line = redactSensitiveText(JSON.stringify(redactLogRecordForTransport(record)));
            fileLogTransport.enqueue({
                file: activeFile,
                hostname: expectDefined(structuredFields.hostname, "structured log hostname"),
                maxFileBytes: settings.maxFileBytes,
                payload: `${line}\n`,
            });
        }
        catch {
            // never block on logging failures
        }
    });
    attachDiagnosticEventTransport(logger);
    return logger;
}
function resolveMaxLogFileBytes(raw) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
        return Math.floor(raw);
    }
    return DEFAULT_MAX_LOG_FILE_BYTES;
}
export function getLogger() {
    const cachedLogger = loggingState.cachedLogger;
    const cachedSettings = loggingState.cachedSettings;
    if (cachedLogger && cachedSettings) {
        return cachedLogger;
    }
    const settings = cachedSettings ?? resolveSettings();
    const logger = buildLogger(settings);
    loggingState.cachedLogger = logger;
    loggingState.cachedSettings = settings;
    return loggingState.cachedLogger;
}
function getSubLoggerWithResolvedMinLevel(logger, settings, minLevel) {
    const silent = minLevel === levelToMinLevel("silent");
    const child = logger.getSubLogger({
        ...settings,
        minLevel: silent ? levelToMinLevel("fatal") : minLevel,
    });
    if (silent) {
        child.settings.minLevel = minLevel;
    }
    return child;
}
export function getChildLogger(bindings, opts) {
    const base = getLogger();
    const minLevel = opts?.level ? levelToMinLevel(opts.level) : base.settings.minLevel;
    const name = bindings ? JSON.stringify(bindings) : undefined;
    return getSubLoggerWithResolvedMinLevel(base, {
        name,
        prefix: bindings ? [name ?? ""] : [],
    }, minLevel);
}
// Baileys expects a pino-like logger shape. Provide a lightweight adapter.
export function toPinoLikeLogger(logger, level) {
    const buildChild = (bindings) => toPinoLikeLogger(getSubLoggerWithResolvedMinLevel(logger, { name: bindings ? JSON.stringify(bindings) : undefined }, logger.settings.minLevel), level);
    return {
        level,
        child: buildChild,
        trace: (...args) => logger.trace(...args),
        debug: (...args) => logger.debug(...args),
        info: (...args) => logger.info(...args),
        warn: (...args) => logger.warn(...args),
        error: (...args) => logger.error(...args),
        fatal: (...args) => logger.fatal(...args),
    };
}
export function getResolvedLoggerSettings() {
    const { rolling: _rolling, ...settings } = resolveSettings();
    return settings;
}
/** Flushes queued file logs before a graceful owner exits the process. */
export async function flushLogger() {
    await fileLogTransport.flush();
}
// Test helpers
export function setLoggerOverride(settings) {
    loggingState.overrideSettings = settings;
    invalidateLoggerSettings();
}
export function resetLogger() {
    loggingState.appliedConfig = APPLIED_LOGGING_CONFIG_UNOWNED;
    loggingState.overrideSettings = null;
    invalidateLoggingConfigCache();
    loadLoggerConfig = loadLoggerConfigDefault;
    loggerHostnameState.resolver = defaultLoggerHostnameResolver;
    loggerHostnameState.cached = null;
    invalidateLoggerSettings();
}
function resolveActiveLogFileWithMode(file, rolling) {
    const expandedFile = expandHomePrefix(file);
    return rolling ? resolveRollingLogFilePathForDate(expandedFile, new Date()) : expandedFile;
}
function pruneOldRollingLogs(dir) {
    try {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const cutoff = Date.now() - MAX_LOG_AGE_MS;
        for (const entry of entries) {
            if (!entry.isFile()) {
                continue;
            }
            if (!entry.name.startsWith(`${LOG_PREFIX}-`) || !entry.name.endsWith(LOG_SUFFIX)) {
                continue;
            }
            const fullPath = path.join(dir, entry.name);
            try {
                const stat = fs.statSync(fullPath);
                if (stat.mtimeMs < cutoff) {
                    fs.rmSync(fullPath, { force: true });
                }
            }
            catch {
                // ignore errors during pruning
            }
        }
    }
    catch {
        // ignore missing dir or read errors
    }
}
/* oxlint-disable max-lines -- TODO: split this grandfathered oversized file. */
