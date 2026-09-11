/**
 * Phase helpers for node-host exec.
 * Resolves nodes, prepares `system.run` payloads, analyzes remote approval
 * requirements, and formats node invoke results for the exec tool.
 */
import crypto from "node:crypto";
import { describeInterpreterInlineEval, } from "../infra/command-analysis/inline-eval.js";
import { detectPolicyInlineEval } from "../infra/command-analysis/policy.js";
import { commandRequiresSecurityAuditSuppressionApproval, countObsoleteGeneratedExecApprovals, evaluateShellAllowlistWithAuthorization, hasDurableExecApproval, hasNodeCommandAllowAlwaysMarker, resolveExecApprovalsFromFile, resolveAllowAlwaysPersistenceDecision, resolveAllowAlwaysPatternCoverage, } from "../infra/exec-approvals.js";
import { isBlockedShellWrapperCommand } from "../infra/exec-wrapper-resolution.js";
import { buildNodeShellCommand } from "../infra/node-shell.js";
import { parsePreparedSystemRunPayload, } from "../infra/system-run-approval-context.js";
import { extractShellCommandFromArgv, resolveSystemRunCommandRequest, } from "../infra/system-run-command.js";
import { addSafeTimeoutDelayGraceMs } from "../utils/timer-delay.js";
import { formatNodeInvokeFailureToolResult, invokeNodeSystemRun, } from "./bash-tools.exec-host-node-failure.js";
import { appendExecTimeoutRetryGuidance, renderExecUpdateText } from "./bash-tools.exec-output.js";
import { callGatewayTool } from "./tools/gateway.js";
import { listNodes, resolveNodeIdFromList } from "./tools/nodes-utils.js";
function resolveNodeRunTimeoutSec(timeoutSec, defaultTimeoutSec) {
    return typeof timeoutSec === "number" && Number.isFinite(timeoutSec)
        ? timeoutSec
        : defaultTimeoutSec;
}
// Gateway invocation deadline: the node program budget plus transport grace. A
// `timeout: 0` run keeps no program timer, so the deadline falls back to the
// default budget instead of becoming unbounded.
function resolveNodeInvokeDeadlineMs(runTimeoutSec, defaultTimeoutSec) {
    const baseTimeoutSec = Number.isFinite(runTimeoutSec) && runTimeoutSec > 0 ? runTimeoutSec : defaultTimeoutSec;
    if (!Number.isFinite(baseTimeoutSec) || baseTimeoutSec <= 0) {
        return 10000;
    }
    return Math.max(10000, addSafeTimeoutDelayGraceMs(baseTimeoutSec * 1000, 5000));
}
// Caller wait must outlast the Gateway deadline so the deadline expiry answer
// wins the race instead of the caller giving up first. Both saturate together at
// MAX_SAFE_TIMEOUT_DELAY_MS, where the ordering degenerates by design.
function resolveNodeInvokeWaitMs(invokeDeadlineMs) {
    return addSafeTimeoutDelayGraceMs(invokeDeadlineMs, 5000);
}
function resolveNodeRunTimeoutMs(runTimeoutSec) {
    return Number.isFinite(runTimeoutSec) && runTimeoutSec > 0
        ? addSafeTimeoutDelayGraceMs(runTimeoutSec * 1000, 0, { minMs: 0 })
        : 0;
}
function hasExactCommandDurableApproval(params) {
    const normalizedCommand = params.commandText.trim();
    if (!normalizedCommand) {
        return false;
    }
    const commandPattern = `=command:${crypto
        .createHash("sha256")
        .update(normalizedCommand)
        .digest("hex")
        .slice(0, 16)}`;
    return params.allowlist.some((entry) => entry.source === "allow-always" &&
        (entry.pattern === commandPattern ||
            (typeof entry.commandText === "string" && entry.commandText.trim() === normalizedCommand)));
}
function extractPreparedNodeShellPayload(argv) {
    const extracted = extractShellCommandFromArgv([...argv]);
    if (extracted) {
        return extracted;
    }
    const executable = argv[0]?.split(/[\\/]/).pop()?.toLowerCase();
    const flag = argv[1]?.trim();
    const payload = argv[2]?.trim();
    if (argv.length === 3 && executable === "sh" && flag === "-lc" && payload) {
        return payload;
    }
    return null;
}
function buildNodeApprovalAnalysisEnv(env) {
    return {
        ...env,
        // The gateway cannot see the node host PATH, so bare-name resolution must
        // not fall back to the gateway process environment during the precheck.
        PATH: "",
        Path: "",
    };
}
function hasNodeAllowAlwaysCommandApproval(params) {
    const normalizedCommand = params.commandText.trim();
    if (!normalizedCommand) {
        return false;
    }
    if (params.segments.length === 0) {
        return false;
    }
    if (!hasNodeCommandAllowAlwaysMarker({
        allowlist: params.allowlist,
        commandText: normalizedCommand,
    })) {
        return false;
    }
    const matchingEntries = new Set();
    for (const entry of params.allowlist) {
        if (entry.source !== "allow-always") {
            continue;
        }
        matchingEntries.add(`${entry.pattern}\x00${entry.argPattern ?? ""}`);
    }
    const coverage = params.nodeCoverage ??
        resolveAllowAlwaysPatternCoverage({
            segments: [...params.segments],
            cwd: params.cwd,
            env: params.env,
            platform: params.platform,
            strictInlineEval: params.strictInlineEval,
        });
    const expectedPatterns = coverage.patterns.map((pattern) => `${pattern.pattern}\x00${pattern.argPattern ?? ""}`);
    if (!coverage.complete || expectedPatterns.length === 0) {
        return false;
    }
    return expectedPatterns.every((pattern) => matchingEntries.has(pattern));
}
/** Formats a raw `node.invoke system.run` response as an exec tool result. */
function formatNodeRunToolResult(params) {
    const payload = params.raw && typeof params.raw === "object"
        ? params.raw.payload
        : undefined;
    const payloadObj = payload && typeof payload === "object" ? payload : {};
    const stdout = typeof payloadObj.stdout === "string" ? payloadObj.stdout : "";
    const stderr = typeof payloadObj.stderr === "string" ? payloadObj.stderr : "";
    const errorText = typeof payloadObj.error === "string" ? payloadObj.error : "";
    const success = typeof payloadObj.success === "boolean" ? payloadObj.success : false;
    const exitCode = typeof payloadObj.exitCode === "number" ? payloadObj.exitCode : null;
    const timedOut = payloadObj.timedOut === true;
    // Failure must be visible in the text the model reads, matching the
    // local/gateway host rendering — output alone reads as success.
    const outcomeNote = timedOut
        ? appendExecTimeoutRetryGuidance("Command timed out.", "overall-timeout")
        : !success && exitCode !== null && exitCode !== 0
            ? `(Command exited with code ${exitCode})`
            : "";
    const output = [stdout, stderr, errorText, outcomeNote].filter(Boolean).join("\n");
    return {
        content: [
            {
                type: "text",
                text: renderExecUpdateText({
                    tailText: output,
                    warnings: params.warnings ?? [],
                }),
            },
        ],
        details: {
            status: success ? "completed" : "failed",
            exitCode,
            durationMs: Date.now() - params.startedAt,
            aggregated: output,
            ...(timedOut ? { timedOut: true } : {}),
            cwd: params.cwd,
        },
    };
}
/** Resolves the node id, platform, argv, env, and timeout for a node-host exec. */
export async function resolveNodeExecutionTarget(params) {
    const nodes = await listNodes({});
    if (nodes.length === 0) {
        throw new Error("exec host=node requires a paired node (none available). This requires a companion app or node host.");
    }
    // Canonicalize boundNode and requestedNode (which may be display names, IPs,
    // or partial ID prefixes) to full device IDs before comparing.
    let resolvedBoundNodeId;
    if (params.boundNode) {
        try {
            resolvedBoundNodeId = resolveNodeIdFromList(nodes, params.boundNode);
        }
        catch {
            // boundNode comes from config; if it cannot be resolved, fall through
            // to the existing nodeQuery resolution which produces a clearer error.
        }
    }
    let resolvedRequestedNodeId;
    if (params.requestedNode) {
        try {
            resolvedRequestedNodeId = resolveNodeIdFromList(nodes, params.requestedNode);
        }
        catch (err) {
            throw new Error(`requested node not found: ${params.requestedNode} (${err instanceof Error ? err.message : String(err)})`, { cause: err });
        }
    }
    const canonicalBound = resolvedBoundNodeId ?? params.boundNode;
    if (canonicalBound && resolvedRequestedNodeId && canonicalBound !== resolvedRequestedNodeId) {
        throw new Error(`exec node not allowed (bound to ${canonicalBound}, requested resolved to ${resolvedRequestedNodeId})`);
    }
    // Prefer resolved IDs; fall back to raw boundNode so stale/unresolvable
    // values still reach resolveNodeIdFromList (which produces a clear
    // "unknown node" error) instead of silently picking a default node.
    const nodeQuery = resolvedBoundNodeId || resolvedRequestedNodeId || params.boundNode;
    let nodeId;
    try {
        nodeId = resolveNodeIdFromList(nodes, nodeQuery, !nodeQuery);
    }
    catch (err) {
        if (!nodeQuery && String(err).includes("node required")) {
            throw new Error("exec host=node requires a node id when multiple nodes are available (set tools.exec.node or exec.node).", { cause: err });
        }
        throw err;
    }
    const nodeInfo = nodes.find((entry) => entry.nodeId === nodeId);
    if (nodeInfo?.connected === false) {
        throw new Error(`exec host=node requires a connected node (${nodeId} is currently disconnected). Start or reconnect the companion app or node host, or select a connected node.`);
    }
    const declaredCommands = Array.isArray(nodeInfo?.commands) ? nodeInfo.commands : [];
    const supportsSystemRun = declaredCommands.includes("system.run");
    if (!supportsSystemRun) {
        throw new Error("exec host=node requires a node that supports system.run (companion app or node host).");
    }
    const runTimeoutSec = resolveNodeRunTimeoutSec(params.timeoutSec, params.defaultTimeoutSec);
    const invokeDeadlineMs = resolveNodeInvokeDeadlineMs(runTimeoutSec, params.defaultTimeoutSec);
    return {
        nodeId,
        platform: nodeInfo?.platform,
        argv: buildNodeShellCommand(params.command, nodeInfo?.platform),
        env: params.requestedEnv ? { ...params.requestedEnv } : undefined,
        invokeDeadlineMs,
        invokeWaitMs: resolveNodeInvokeWaitMs(invokeDeadlineMs),
        runTimeoutSec,
        supportsSystemRunPrepare: declaredCommands.includes("system.run.prepare"),
    };
}
/** Builds the `node.invoke` payload for `system.run`. */
export function buildNodeSystemRunInvoke(params) {
    const timeoutMs = resolveNodeRunTimeoutMs(params.target.runTimeoutSec);
    const runId = params.runId ?? crypto.randomUUID();
    return {
        nodeId: params.target.nodeId,
        command: "system.run",
        // Top-level timeout arms the Gateway invocation deadline; the nested value is
        // the node program timer. Without this the Gateway falls back to a fixed 30s
        // pending-invoke timer and discards a later node result as `ignored`.
        timeoutMs: params.target.invokeDeadlineMs,
        params: {
            command: params.command,
            rawCommand: params.rawCommand,
            ...(params.systemRunPlan ? { systemRunPlan: params.systemRunPlan } : {}),
            ...(params.cwd != null ? { cwd: params.cwd } : {}),
            env: params.target.env,
            timeoutMs,
            agentId: params.agentId,
            sessionKey: params.sessionKey,
            ...(params.turnSourceChannel != null ? { turnSourceChannel: params.turnSourceChannel } : {}),
            ...(params.turnSourceTo != null ? { turnSourceTo: params.turnSourceTo } : {}),
            ...(params.turnSourceAccountId != null
                ? { turnSourceAccountId: params.turnSourceAccountId }
                : {}),
            ...(params.turnSourceThreadId != null
                ? { turnSourceThreadId: params.turnSourceThreadId }
                : {}),
            approved: params.approved,
            approvalDecision: params.approvalDecision ?? undefined,
            approvalSource: params.approvalSource,
            runId,
            suppressNotifyOnExit: params.suppressNotifyOnExit === true || params.notifyOnExit === false ? true : undefined,
        },
        idempotencyKey: crypto.randomUUID(),
    };
}
/** Dispatches an authorized run and renders its transport or execution outcome. */
export async function dispatchNodeSystemRun(params) {
    const startedAt = Date.now();
    params.request.signal?.throwIfAborted();
    const result = await invokeNodeSystemRun({
        invokeWaitMs: params.target.invokeWaitMs,
        invoke: params.invoke,
        scopes: params.scopes,
        signal: params.request.signal,
    });
    if (!result.ok) {
        return formatNodeInvokeFailureToolResult({
            failure: result.failure,
            nodeId: params.target.nodeId,
            command: params.request.command,
            startedAt,
            cwd: params.request.workdir,
            warnings: [...params.request.warnings, ...(params.request.foregroundWarnings ?? [])],
        });
    }
    return formatNodeRunToolResult({
        raw: result.raw,
        startedAt,
        cwd: params.request.workdir,
        warnings: [...params.request.warnings, ...(params.request.foregroundWarnings ?? [])],
    });
}
/** Prepares a node-host system run using remote prepare support or local fallback. */
export async function prepareNodeSystemRun(params) {
    if (!params.target.supportsSystemRunPrepare) {
        throw new Error("exec denied: node approval requires system.run.prepare support");
    }
    const prepareRaw = await callGatewayTool("node.invoke", { timeoutMs: 15000 }, {
        nodeId: params.target.nodeId,
        command: "system.run.prepare",
        params: {
            command: params.target.argv,
            security: params.request.security,
            ask: params.request.ask,
            rawCommand: params.request.command,
            ...(params.request.workdir != null ? { cwd: params.request.workdir } : {}),
            ...(params.target.env !== undefined ? { env: params.target.env } : {}),
            ...(params.request.strictInlineEval === true ? { strictInlineEval: true } : {}),
            agentId: params.request.agentId,
            sessionKey: params.request.sessionKey,
        },
        idempotencyKey: crypto.randomUUID(),
    });
    const prepared = parsePreparedSystemRunPayload(prepareRaw?.payload);
    if (!prepared) {
        throw new Error("invalid system.run.prepare response");
    }
    return {
        plan: prepared.plan,
        argv: prepared.plan.argv,
        rawCommand: prepared.plan.commandText,
        transportRawCommand: prepared.plan.commandText,
        cwd: prepared.plan.cwd ?? params.request.workdir,
        agentId: prepared.plan.agentId ?? params.request.agentId,
        sessionKey: prepared.plan.sessionKey ?? params.request.sessionKey,
        ...(prepared.execPolicy ? { execPolicy: prepared.execPolicy } : {}),
        allowAlwaysCoverage: prepared.allowAlwaysCoverage,
    };
}
/** Analyzes whether a prepared node run satisfies node/caller approval policy. */
export async function analyzeNodeApprovalRequirement(params) {
    const approvalCommand = params.prepared.rawCommand;
    const approvalCwd = params.prepared.cwd ?? params.request.workdir;
    const analysisEnv = buildNodeApprovalAnalysisEnv(params.target.env);
    const baseAllowlistEval = await evaluateShellAllowlistWithAuthorization({
        command: approvalCommand,
        allowlist: [],
        safeBins: new Set(),
        cwd: approvalCwd,
        env: analysisEnv,
        platform: params.target.platform,
        trustedSafeBinDirs: params.request.trustedSafeBinDirs,
    });
    const bindingCommandEvals = [
        {
            command: approvalCommand,
            cwd: approvalCwd,
            allowlistEval: baseAllowlistEval,
        },
    ];
    const addCommandEval = async (entries, command, cwd) => {
        const normalizedCommand = command?.trim();
        if (!normalizedCommand) {
            return;
        }
        if (entries.some((entry) => entry.command.trim() === normalizedCommand && entry.cwd === cwd)) {
            return;
        }
        entries.push({
            command: normalizedCommand,
            cwd,
            allowlistEval: await evaluateShellAllowlistWithAuthorization({
                command: normalizedCommand,
                allowlist: [],
                safeBins: new Set(),
                cwd,
                env: analysisEnv,
                platform: params.target.platform,
                trustedSafeBinDirs: params.request.trustedSafeBinDirs,
            }),
        });
    };
    const preparedCommand = resolveSystemRunCommandRequest({
        command: params.prepared.argv,
        rawCommand: params.prepared.rawCommand,
    });
    const preparedShellPayload = extractPreparedNodeShellPayload(params.prepared.argv) ??
        (preparedCommand.ok ? preparedCommand.shellPayload : null);
    await addCommandEval(bindingCommandEvals, preparedShellPayload, approvalCwd);
    const autoReviewBindingCommand = preparedShellPayload?.trim() || approvalCommand;
    const autoReviewBindingEval = bindingCommandEvals.find((entry) => entry.command.trim() === autoReviewBindingCommand.trim() && entry.cwd === approvalCwd)?.allowlistEval ?? baseAllowlistEval;
    const policyCommandEvals = [...bindingCommandEvals];
    await addCommandEval(policyCommandEvals, params.prepared.plan.commandPreview, approvalCwd);
    await addCommandEval(policyCommandEvals, params.request.command, params.request.workdir);
    let analysisOk = baseAllowlistEval.analysisOk;
    let allowlistSatisfied = false;
    let durableApprovalSatisfied = false;
    let nodeApprovalsFileKnown = false;
    let obsoleteGeneratedApprovalCount = 0;
    const inlineEvalHit = params.request.strictInlineEval === true
        ? (policyCommandEvals
            .map((entry) => detectPolicyInlineEval(entry.allowlistEval.segments))
            .find((hit) => hit !== null) ?? null)
        : null;
    if (inlineEvalHit) {
        params.request.warnings.push(`Warning: strict inline-eval mode requires reviewer or explicit approval for ${describeInterpreterInlineEval(inlineEvalHit)}.`);
    }
    const suppressionCommandEvals = preparedShellPayload && preparedShellPayload.trim().length > 0
        ? policyCommandEvals.filter((entry) => entry.command.trim() !== approvalCommand.trim() || entry.cwd !== approvalCwd)
        : policyCommandEvals;
    const requiresSecurityAuditSuppressionApproval = suppressionCommandEvals.some((entry) => commandRequiresSecurityAuditSuppressionApproval({
        command: entry.command,
        cwd: entry.cwd,
        env: analysisEnv,
        segments: entry.allowlistEval.segments,
    })) && !(params.hostSecurity === "full" && params.hostAsk === "off");
    if ((params.hostAsk === "always" ||
        params.hostSecurity === "allowlist" ||
        params.prepared.execPolicy?.security === "allowlist" ||
        params.prepared.execPolicy?.ask === "always" ||
        params.request.autoReview === true) &&
        analysisOk) {
        try {
            const approvalsSnapshot = await callGatewayTool("exec.approvals.node.get", { timeoutMs: 10000 }, { nodeId: params.target.nodeId });
            const approvalsFile = approvalsSnapshot && typeof approvalsSnapshot === "object"
                ? approvalsSnapshot.file
                : undefined;
            if (approvalsFile && typeof approvalsFile === "object") {
                nodeApprovalsFileKnown = true;
                const resolved = resolveExecApprovalsFromFile({
                    file: approvalsFile,
                    agentId: params.prepared.agentId,
                    overrides: { security: "full" },
                });
                obsoleteGeneratedApprovalCount = countObsoleteGeneratedExecApprovals(resolved.file);
                // Allowlist-only precheck; safe bins are node-local and may diverge.
                // POSIX node transport wraps commands, so mirror node policy by
                // accepting either the prepared wrapper or its semantic inner command.
                const allowlistEvals = await Promise.all(bindingCommandEvals.map(async (entry) => {
                    const allowlistEval = await evaluateShellAllowlistWithAuthorization({
                        command: entry.command,
                        allowlist: resolved.allowlist,
                        safeBins: new Set(),
                        cwd: entry.cwd,
                        env: analysisEnv,
                        platform: params.target.platform,
                        trustedSafeBinDirs: params.request.trustedSafeBinDirs,
                    });
                    return {
                        command: entry.command,
                        allowlistEligible: !preparedShellPayload || entry.command.trim() === preparedShellPayload.trim(),
                        exactDurableApprovalSatisfied: hasExactCommandDurableApproval({
                            allowlist: resolved.allowlist,
                            commandText: entry.command,
                        }),
                        nodeCommandDurableApprovalSatisfied: hasNodeAllowAlwaysCommandApproval({
                            allowlist: resolved.allowlist,
                            commandText: params.prepared.rawCommand,
                            segments: entry.allowlistEval.segments,
                            cwd: entry.cwd,
                            env: analysisEnv,
                            platform: params.target.platform,
                            strictInlineEval: params.request.strictInlineEval,
                            nodeCoverage: params.prepared.allowAlwaysCoverage,
                        }),
                        allowlistEval,
                        durableApprovalSatisfied: hasDurableExecApproval({
                            analysisOk: allowlistEval.analysisOk,
                            segmentAllowlistEntries: allowlistEval.segmentAllowlistEntries,
                            allowlist: resolved.allowlist,
                            commandText: entry.command,
                        }),
                    };
                }));
                durableApprovalSatisfied = allowlistEvals.some((entry) => (entry.durableApprovalSatisfied &&
                    (entry.allowlistEligible || entry.exactDurableApprovalSatisfied)) ||
                    entry.nodeCommandDurableApprovalSatisfied);
                allowlistSatisfied = allowlistEvals.some((entry) => entry.allowlistEligible && entry.allowlistEval.allowlistSatisfied);
                analysisOk = allowlistEvals.some((entry) => entry.allowlistEval.analysisOk);
            }
        }
        catch {
            // Fall back to requiring approval if node approvals cannot be fetched.
        }
    }
    const [autoReviewSegment] = autoReviewBindingEval.segments;
    // Review the semantic node payload, not the ordinary outer transport shell.
    const autoReviewArgv = autoReviewBindingEval.segments.length === 1 &&
        autoReviewSegment !== undefined &&
        autoReviewSegment.resolution?.policyBlocked !== true &&
        !isBlockedShellWrapperCommand(autoReviewSegment.argv) &&
        (autoReviewSegment.raw === undefined ||
            autoReviewSegment.raw.trim() === autoReviewBindingCommand.trim())
        ? autoReviewSegment.argv
        : undefined;
    if ((params.hostSecurity === "allowlist" || params.prepared.execPolicy?.security === "allowlist") &&
        !allowlistSatisfied &&
        obsoleteGeneratedApprovalCount > 0) {
        params.request.warnings.push(`${obsoleteGeneratedApprovalCount} older generated exec ${obsoleteGeneratedApprovalCount === 1 ? "approval is" : "approvals are"} inactive on this node because they are not tied to a working directory. Run "openclaw doctor --fix" on the node, then rerun the workflow and choose "Always allow here".`);
    }
    return {
        analysisOk,
        allowlistSatisfied,
        durableApprovalSatisfied,
        nodeApprovalPolicyKnown: nodeApprovalsFileKnown && params.prepared.execPolicy !== undefined,
        nodeSecurity: params.prepared.execPolicy?.security,
        nodeAsk: params.prepared.execPolicy?.ask,
        inlineEvalHit,
        requiresSecurityAuditSuppressionApproval,
        allowAlwaysPersistence: resolveAllowAlwaysPersistenceDecision({
            segments: baseAllowlistEval.segments,
            commandText: approvalCommand,
            cwd: approvalCwd,
            env: analysisEnv,
            platform: params.target.platform,
            strictInlineEval: params.request.strictInlineEval,
            authorizationPlan: baseAllowlistEval.authorizationPlan,
            runtimePayload: inlineEvalHit !== null,
            preparedCoverage: params.prepared.allowAlwaysCoverage,
        }),
        autoReviewArgv,
    };
}
