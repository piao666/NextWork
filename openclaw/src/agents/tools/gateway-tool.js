/** Read-only Gateway config tool for regular agents. */
import { readStringValue } from "@openclaw/normalization-core/string-coerce";
import { Type } from "typebox";
import { GatewayClientRequestError } from "../../gateway/client.js";
import { parseConfigPathArrayIndex } from "../../shared/path-array-index.js";
import { stringEnum } from "../schema/typebox.js";
import { jsonResult, readToolStringParam, textResult, ToolInputError, } from "./common.js";
import { gatewayCallOptionSchemaProperties } from "./gateway-schema.js";
import { callGatewayTool, readGatewayCallOptions } from "./gateway.js";
// Keep complete JSON below the smallest default tool-result presentation budget.
const MAX_GATEWAY_CONFIG_GET_TEXT_CHARS = 12000;
const CONFIG_SCHEMA_PATH_NOT_FOUND_MESSAGE = "config schema path not found";
function getSnapshotConfig(snapshot) {
    if (!snapshot || typeof snapshot !== "object") {
        throw new Error("config.get response is not an object.");
    }
    const config = snapshot.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new Error("config.get response is missing a config object.");
    }
    return config;
}
function splitGatewayConfigGetPath(path) {
    return path
        .trim()
        .replace(/\[(\d+)\]/g, ".$1")
        .split(".")
        .filter(Boolean);
}
function resolveGatewayConfigGetPath(config, path) {
    const parts = splitGatewayConfigGetPath(path);
    if (parts.length === 0) {
        return undefined;
    }
    let current = config;
    for (const part of parts) {
        if (!current || typeof current !== "object") {
            return undefined;
        }
        if (Array.isArray(current)) {
            const index = parseConfigPathArrayIndex(part);
            if (index === undefined || index >= current.length) {
                return undefined;
            }
            current = current[index];
            continue;
        }
        if (!Object.hasOwn(current, part)) {
            return undefined;
        }
        current = current[part];
    }
    return current;
}
function selectGatewayConfigGetResult(snapshot, path) {
    if (!path) {
        return snapshot;
    }
    const value = resolveGatewayConfigGetPath(getSnapshotConfig(snapshot), path);
    if (value === undefined) {
        throw new ToolInputError(`config path not found: ${path}`);
    }
    const hash = readStringValue(snapshot.hash);
    return {
        ...(hash ? { hash } : {}),
        path,
        config: value,
    };
}
function createGatewayConfigGetToolResult(result) {
    const text = JSON.stringify({ ok: true, result }, null, 2);
    if (text.length > MAX_GATEWAY_CONFIG_GET_TEXT_CHARS) {
        throw new ToolInputError("config.get response is too large; use path to request a narrower config subtree");
    }
    return textResult(text, { ok: true });
}
function isConfigSchemaPathNotFoundError(error) {
    return (error instanceof GatewayClientRequestError &&
        error.gatewayCode === "INVALID_REQUEST" &&
        error.message.includes(CONFIG_SCHEMA_PATH_NOT_FOUND_MESSAGE));
}
const GATEWAY_ACTIONS = ["config.get", "config.schema.lookup"];
const GatewayToolSchema = Type.Object({
    action: stringEnum(GATEWAY_ACTIONS),
    ...gatewayCallOptionSchemaProperties(),
    path: Type.Optional(Type.String({
        description: "Required for config.schema.lookup; optional for config.get.",
    })),
});
export function createGatewayTool() {
    return {
        label: "Gateway",
        name: "gateway",
        description: "Read gateway config + schema. Writes/restart unavailable; ask human.",
        parameters: GatewayToolSchema,
        execute: async (_toolCallId, args, signal) => {
            const params = args;
            const action = readToolStringParam(params, "action", { required: true });
            const gatewayOpts = readGatewayCallOptions(params);
            if (action === "config.get") {
                const path = readToolStringParam(params, "path");
                const snapshot = await callGatewayTool("config.get", gatewayOpts, {}, { signal });
                const result = selectGatewayConfigGetResult(snapshot, path);
                return createGatewayConfigGetToolResult(result);
            }
            if (action === "config.schema.lookup") {
                const path = readToolStringParam(params, "path", {
                    required: true,
                    label: "path",
                });
                try {
                    const result = await callGatewayTool("config.schema.lookup", gatewayOpts, { path }, { signal });
                    return jsonResult({ ok: true, result });
                }
                catch (error) {
                    if (isConfigSchemaPathNotFoundError(error)) {
                        return jsonResult({
                            ok: false,
                            code: "schema_path_not_found",
                            path,
                            message: CONFIG_SCHEMA_PATH_NOT_FOUND_MESSAGE,
                        });
                    }
                    throw error;
                }
            }
            throw new Error(`Unknown action: ${action}`);
        },
    };
}
