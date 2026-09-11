// Creates and propagates lightweight W3C diagnostic trace contexts.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { expectDefined } from "@openclaw/normalization-core";
const TRACEPARENT_VERSION = "00";
const DEFAULT_TRACE_FLAGS = "01";
const MAX_TRACEPARENT_LENGTH = 128;
const TRACE_ID_RE = /^[0-9a-f]{32}$/;
const SPAN_ID_RE = /^[0-9a-f]{16}$/;
const TRACE_FLAGS_RE = /^[0-9a-f]{2}$/;
const TRACEPARENT_VERSION_RE = /^[0-9a-f]{2}$/;
const DIAGNOSTIC_TRACE_SCOPE_STATE_KEY = Symbol.for("openclaw.diagnosticTraceScope.state.v1");
function randomHex(bytes) {
    return randomBytes(bytes).toString("hex");
}
function isNonZeroHex(value) {
    return !/^0+$/.test(value);
}
function randomTraceId() {
    let traceId = randomHex(16);
    while (!isNonZeroHex(traceId)) {
        traceId = randomHex(16);
    }
    return traceId;
}
function randomSpanId() {
    let spanId = randomHex(8);
    while (!isNonZeroHex(spanId)) {
        spanId = randomHex(8);
    }
    return spanId;
}
function createDiagnosticTraceScopeState() {
    return {
        marker: DIAGNOSTIC_TRACE_SCOPE_STATE_KEY,
        storage: new AsyncLocalStorage(),
    };
}
function isDiagnosticTraceScopeState(value) {
    if (!value || typeof value !== "object") {
        return false;
    }
    const candidate = value;
    return (candidate.marker === DIAGNOSTIC_TRACE_SCOPE_STATE_KEY &&
        candidate.storage instanceof AsyncLocalStorage);
}
function getDiagnosticTraceScopeState() {
    const globalRecord = globalThis;
    const existing = globalRecord[DIAGNOSTIC_TRACE_SCOPE_STATE_KEY];
    if (isDiagnosticTraceScopeState(existing)) {
        return existing;
    }
    const state = createDiagnosticTraceScopeState();
    Object.defineProperty(globalThis, DIAGNOSTIC_TRACE_SCOPE_STATE_KEY, {
        configurable: true,
        enumerable: false,
        value: state,
        writable: false,
    });
    return state;
}
/** Returns whether a value is a non-zero W3C trace id. */
export function isValidDiagnosticTraceId(value) {
    return typeof value === "string" && TRACE_ID_RE.test(value) && isNonZeroHex(value);
}
/** Returns whether a value is a non-zero W3C span id. */
export function isValidDiagnosticSpanId(value) {
    return typeof value === "string" && SPAN_ID_RE.test(value) && isNonZeroHex(value);
}
/** Returns whether a value is a valid W3C trace-flags byte. */
export function isValidDiagnosticTraceFlags(value) {
    return typeof value === "string" && TRACE_FLAGS_RE.test(value);
}
function normalizeTraceId(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = value.toLowerCase();
    return isValidDiagnosticTraceId(normalized) ? normalized : undefined;
}
function normalizeSpanId(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = value.toLowerCase();
    return isValidDiagnosticSpanId(normalized) ? normalized : undefined;
}
function normalizeTraceFlags(value) {
    if (typeof value !== "string") {
        return undefined;
    }
    const normalized = value.toLowerCase();
    return isValidDiagnosticTraceFlags(normalized) ? normalized : undefined;
}
/** Parses a W3C `traceparent` header into a normalized diagnostic trace context. */
export function parseDiagnosticTraceparent(traceparent) {
    if (typeof traceparent !== "string" || traceparent.length > MAX_TRACEPARENT_LENGTH) {
        return undefined;
    }
    const parts = traceparent.trim().toLowerCase().split("-");
    if (!parts || parts.length < 4) {
        return undefined;
    }
    const [version, traceId, spanId, traceFlags] = parts;
    if (!TRACEPARENT_VERSION_RE.test(expectDefined(version, "diagnostic trace context version")) ||
        version === "ff" ||
        (version === TRACEPARENT_VERSION && parts.length !== 4)) {
        return undefined;
    }
    const normalizedTraceId = normalizeTraceId(traceId);
    const normalizedSpanId = normalizeSpanId(spanId);
    const normalizedTraceFlags = normalizeTraceFlags(traceFlags);
    if (!normalizedTraceId || !normalizedSpanId || !normalizedTraceFlags) {
        return undefined;
    }
    return {
        traceId: normalizedTraceId,
        spanId: normalizedSpanId,
        traceFlags: normalizedTraceFlags,
    };
}
/** Formats a diagnostic trace context as a W3C `traceparent` header. */
export function formatDiagnosticTraceparent(context) {
    if (!context?.spanId) {
        return undefined;
    }
    const traceId = normalizeTraceId(context.traceId);
    const spanId = normalizeSpanId(context.spanId);
    const traceFlags = normalizeTraceFlags(context.traceFlags) ?? DEFAULT_TRACE_FLAGS;
    if (!traceId || !spanId) {
        return undefined;
    }
    return `${TRACEPARENT_VERSION}-${traceId}-${spanId}-${traceFlags}`;
}
/** Creates a normalized trace context from explicit fields, traceparent, or generated ids. */
export function createDiagnosticTraceContext(input = {}) {
    const parsed = parseDiagnosticTraceparent(input.traceparent);
    const traceId = normalizeTraceId(input.traceId) ?? parsed?.traceId ?? randomTraceId();
    const spanId = normalizeSpanId(input.spanId) ?? parsed?.spanId ?? randomSpanId();
    const parentSpanId = normalizeSpanId(input.parentSpanId);
    return {
        traceId,
        spanId,
        ...(parentSpanId && parentSpanId !== spanId ? { parentSpanId } : {}),
        traceFlags: normalizeTraceFlags(input.traceFlags) ?? parsed?.traceFlags ?? DEFAULT_TRACE_FLAGS,
    };
}
/** Creates a child context that preserves the parent trace id and records the parent span id. */
export function createChildDiagnosticTraceContext(parent, input = {}) {
    const parentSpanId = normalizeSpanId(input.parentSpanId) ?? normalizeSpanId(parent.spanId);
    return createDiagnosticTraceContext({
        traceId: parent.traceId,
        spanId: input.spanId,
        parentSpanId,
        traceFlags: input.traceFlags ?? parent.traceFlags,
    });
}
/** Creates a child of the active trace scope, or a new root context when no scope is active. */
export function createDiagnosticTraceContextFromActiveScope(input = {}) {
    const active = getActiveDiagnosticTraceContext();
    if (!active) {
        return createDiagnosticTraceContext(input);
    }
    return createChildDiagnosticTraceContext(active, input);
}
/** Returns an immutable defensive copy of a trace context. */
export function freezeDiagnosticTraceContext(context) {
    return Object.freeze({
        traceId: context.traceId,
        ...(context.spanId ? { spanId: context.spanId } : {}),
        ...(context.parentSpanId ? { parentSpanId: context.parentSpanId } : {}),
        ...(context.traceFlags ? { traceFlags: context.traceFlags } : {}),
    });
}
/** Returns the trace context bound to the current async scope. */
export function getActiveDiagnosticTraceContext() {
    return getDiagnosticTraceScopeState().storage.getStore();
}
/** Runs a callback with a frozen trace context bound to async-local storage. */
export function runWithDiagnosticTraceContext(trace, callback) {
    return getDiagnosticTraceScopeState().storage.run(freezeDiagnosticTraceContext(trace), callback);
}
