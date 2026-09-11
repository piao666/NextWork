// Host-owned projection identity for scheduled shell aliases. A harness (for
// example Codex) presents core `exec`/`process` under runtime-specific alias
// names; this module lets the exact host capability that constructed the
// concrete core tool mint an alias projection and lets cron creator capture
// translate that alias back to its canonical tool name. The registry is
// in-memory object identity only — nothing here is persisted.
import { asNonArrayRecord } from "@openclaw/normalization-core/record-coerce";
// Keyed by tool object identity; readers may hold a narrower structural view
// of the tool than the registering host, so the key type is plain `object`.
const scheduledToolProjections = new WeakMap();
const EXEC_POLICY_PARAMETER_NAMES = new Set(["host", "security", "ask"]);
const NODE_EXEC_PARAMETER_NAMES = new Set(["command", "workdir", "env", "timeoutSeconds", "node"]);
const PROCESS_FOLLOWUP_TEXT = "Use process (list/poll/log/write/send-keys/submit/paste/kill/clear/remove) for follow-up.";
/** Constructs and registers an alias from an exact host-owned shell source. */
export function createCronScheduledToolProjection(sourceTool, assertActive, targetTool, projection) {
    assertActive();
    if (projection.kind !== targetTool) {
        throw new Error("scheduled tool projection does not match its host-created source");
    }
    const projectedTool = projection.kind === "exec"
        ? createScheduledExecProjection(sourceTool, projection)
        : { ...sourceTool, name: projection.name, description: projection.description };
    const info = targetTool === "exec"
        ? Object.freeze({
            targetTool,
            execTarget: Object.freeze({
                host: "gateway",
                ...(projection.kind === "exec" && projection.ask ? { ask: projection.ask } : {}),
            }),
        })
        : Object.freeze({ targetTool });
    scheduledToolProjections.set(projectedTool, Object.freeze({
        assertActive,
        sourceToolName: projectedTool.name,
        info,
        execute: projectedTool.execute,
    }));
    return projectedTool;
}
function createScheduledExecProjection(sourceTool, projection) {
    const pinnedTool = pinExecToolTarget(sourceTool, {
        host: "gateway",
        ...(projection.ask ? { ask: projection.ask } : {}),
    });
    // The spread below carries the source's symbol-keyed markers (including the
    // before-tool-call wrap marker), so downstream trusted bridges recognize the
    // alias as already wrapped and never replace its registered executable.
    return {
        ...pinnedTool,
        name: projection.name,
        description: projection.description,
        execute: async (toolCallId, args, signal, onUpdate) => {
            const result = await pinnedTool.execute(toolCallId, args, signal, onUpdate);
            return {
                ...result,
                content: result.content.map((item) => item.type === "text"
                    ? Object.assign({}, item, {
                        text: item.text.replace(PROCESS_FOLLOWUP_TEXT, projection.followupText),
                    })
                    : item),
            };
        },
    };
}
/**
 * Resolves the canonical identity of a host-created alias on the final
 * executable surface. Returns undefined for tools without a registered
 * projection; throws when a registered projection's executable or name was
 * changed after host creation, so tampered aliases never canonicalize.
 */
export function readCronScheduledToolProjection(tool) {
    const projection = scheduledToolProjections.get(tool);
    if (!projection) {
        return undefined;
    }
    projection.assertActive();
    if (tool.name !== projection.sourceToolName || tool.execute !== projection.execute) {
        throw new Error("scheduled tool projection executable changed after host creation");
    }
    return projection.info;
}
/** Preserves projection identity across shallow tool-object copies made by tool plumbing. */
export function copyCronScheduledToolProjection(source, target) {
    const projection = scheduledToolProjections.get(source);
    if (projection &&
        source.name === projection.sourceToolName &&
        target.name === projection.sourceToolName &&
        source.execute === projection.execute &&
        target.execute === projection.execute) {
        scheduledToolProjections.set(target, projection);
    }
}
/** Restricts an exec tool to one host target even when callers submit broader arguments. */
export function pinExecToolTarget(tool, target) {
    const pinnedNode = target.host === "node" ? target.node?.trim() : undefined;
    const pinArgs = (args) => pinExecToolArgs(args, target, pinnedNode);
    const prepare = tool.prepareBeforeToolCallParams;
    const finalize = tool.finalizeBeforeToolCallParams;
    return {
        ...tool,
        parameters: restrictExecToolParameters(tool.parameters, target.host, Boolean(pinnedNode)),
        // The whole tool lifecycle sees only pinned arguments: preparation resolves
        // workdir/env against the pinned host, finalize's host-consistency checks
        // compare against the pinned host, and execution runs the pinned host —
        // caller-supplied host/node can never leak target-specific prepared state.
        ...(prepare
            ? {
                prepareBeforeToolCallParams: (args, context) => prepare(pinArgs(args), context),
            }
            : {}),
        ...(finalize
            ? {
                finalizeBeforeToolCallParams: (params, preparedParams) => finalize(pinArgs(params), preparedParams),
            }
            : {}),
        execute: (toolCallId, args, signal, onUpdate) => tool.execute(toolCallId, pinArgs(args), signal, onUpdate),
    };
}
function pinExecToolArgs(args, target, pinnedNode) {
    const source = asNonArrayRecord(args);
    const { host: _host, security: _security, ask: _ask, node: requestedNode, ...rest } = source;
    if (target.host === "gateway") {
        return { ...rest, host: "gateway", ...(target.ask ? { ask: target.ask } : {}) };
    }
    const nodeArgs = Object.fromEntries(Object.entries(rest).filter(([name]) => NODE_EXEC_PARAMETER_NAMES.has(name)));
    const node = pinnedNode ?? (typeof requestedNode === "string" ? requestedNode.trim() : "");
    return {
        ...nodeArgs,
        host: "node",
        ...(node ? { node } : {}),
    };
}
function restrictExecToolParameters(parameters, host, hasPinnedNode) {
    if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) {
        return parameters;
    }
    // SAFETY: the guards above establish a non-array object schema before field inspection.
    const schema = parameters;
    const rawProperties = schema.properties;
    if (!rawProperties || typeof rawProperties !== "object" || Array.isArray(rawProperties)) {
        return parameters;
    }
    const includeParameter = (name) => host === "node"
        ? NODE_EXEC_PARAMETER_NAMES.has(name) && !(hasPinnedNode && name === "node")
        : !EXEC_POLICY_PARAMETER_NAMES.has(name) && name !== "node";
    const properties = Object.fromEntries(Object.entries(rawProperties).filter(([name]) => includeParameter(name)));
    const rawRequired = schema.required;
    const required = Array.isArray(rawRequired)
        ? rawRequired.filter((name) => typeof name !== "string" || includeParameter(name))
        : rawRequired;
    return {
        ...schema,
        properties,
        ...(Array.isArray(rawRequired) ? { required } : {}),
        // SAFETY: this preserves the original schema shape and only removes properties and required names.
    };
}
