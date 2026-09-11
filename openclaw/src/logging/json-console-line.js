// Shared JSON console envelope formatting for captured and pre-capture diagnostics.
import { stripVTControlCharacters } from "node:util";
import { readLoggingConfig } from "./config.js";
import { redactSensitiveText } from "./redact.js";
import { loggingState } from "./state.js";
import { formatTimestamp } from "./timestamps.js";
export function formatJsonConsoleLine(params) {
    const envelope = {
        ...params.meta,
        time: formatTimestamp(new Date(), { style: "long" }),
        level: params.level,
        ...(params.subsystem ? { subsystem: params.subsystem } : {}),
        message: params.message,
    };
    const serialized = JSON.stringify(envelope, function (key, value) {
        const isStructuralField = this === envelope && (key === "time" || key === "level");
        return typeof value === "string" && !isStructuralField ? redactSensitiveText(value) : value;
    });
    // Retain serialized-object redaction for secret-bearing field names and other structured forms.
    return redactSensitiveText(serialized);
}
/** Formats diagnostics that must bypass console capture without bypassing JSON console style. */
export function formatConsoleDiagnosticLine(params) {
    const override = loggingState.overrideSettings;
    const style = override?.consoleStyle ?? readLoggingConfig()?.consoleStyle;
    return style === "json" ? formatJsonConsoleLine(params) : params.message;
}
/** Preserves human diagnostic blocks while serializing the whole block as one JSONL record. */
export function formatConsoleDiagnosticBlock(params) {
    const override = loggingState.overrideSettings;
    const style = override?.consoleStyle ?? readLoggingConfig()?.consoleStyle;
    if (style !== "json") {
        return params.message;
    }
    const trailingNewline = params.message.endsWith("\n") ? "\n" : "";
    return `${formatJsonConsoleLine({
        level: params.level,
        message: stripVTControlCharacters(params.message).trimEnd(),
    })}${trailingNewline}`;
}
