/**
 * computer built-in tool.
 *
 * Drives a paired desktop node with computer_20251124-style actions: reads
 * reuse the screen.snapshot node command as the reference frame and input is
 * routed through the dangerous computer.act node command. The tool cannot
 * tell how a node fulfills computer.act; macOS nodes are the first fulfiller.
 */
import crypto from "node:crypto";
import { formatErrorMessage } from "../../infra/errors.js";
import { sleep } from "../../utils/sleep.js";
import { resolveImageSanitizationLimits } from "../image-sanitization.js";
import { readFiniteNumberParam, readToolStringParam } from "./common.js";
import { buildComputerToolDescription } from "./computer-tool-guidance.js";
import { ComputerToolSession } from "./computer-tool-node.js";
import { buildComputerActParams, isComputerActAction } from "./computer-tool-request.js";
import { computerActResultText, projectComputerActResult, projectScreenshotResult, resolveReferenceWidth, } from "./computer-tool-result.js";
import { availableComputerActions, COMPUTER_TOOL_ACTIONS, createComputerToolSchema, } from "./computer-tool-schema.js";
import { AFTER_ACTION_SCREENSHOT_DELAY_MS, isComputerObservationAction, MAX_WAIT_SECONDS, } from "./computer-tool-shared.js";
import { readGatewayCallOptions } from "./gateway.js";
export { invalidateComputerFrameIfMissing } from "./computer-tool-result.js";
export function createComputerTool(options) {
    const executionId = crypto.randomUUID();
    const hasCleanupOwner = options?.registerRunCleanup !== undefined;
    const availableActions = (actions) => availableComputerActions(actions, hasCleanupOwner);
    const configuredLimits = resolveImageSanitizationLimits(options?.config);
    const referenceWidth = resolveReferenceWidth(configuredLimits);
    const targetScope = options?.transport ? "session" : "paired";
    // Harnesses serialize the schema before execution; a prepared desktop must
    // advertise its full action surface before the first observation.
    const initialCapabilities = options?.transport?.computerUse;
    const parameterSchema = createComputerToolSchema(availableActions(initialCapabilities?.actions ?? COMPUTER_TOOL_ACTIONS), targetScope);
    const replaceParameterSchema = (actions) => {
        const next = createComputerToolSchema(actions, targetScope);
        for (const key of Object.keys(parameterSchema)) {
            Reflect.deleteProperty(parameterSchema, key);
        }
        Object.assign(parameterSchema, next);
    };
    // Serialize execute() per tool instance. This runtime can dispatch parallel
    // tool calls (some providers enable it by default), but desktop input and the
    // shared target/frame/button state must apply in model order, not completion
    // order: a click racing a type could type into the wrong app, and split
    // mouse down/move/up could interleave. Chaining preserves invocation order.
    let opQueue = Promise.resolve();
    const serialize = (fn) => {
        const result = opQueue.then(fn, fn);
        opQueue = result.then(() => undefined, () => undefined);
        return result;
    };
    const session = new ComputerToolSession({
        executionId,
        idempotencyScope: options?.idempotencyScope,
        contextEpoch: options?.contextEpoch,
        transport: options?.transport,
        availableActions,
        defaultActions: COMPUTER_TOOL_ACTIONS,
        onCapabilitiesChanged: (capabilities) => {
            replaceParameterSchema(availableActions(capabilities?.actions ?? COMPUTER_TOOL_ACTIONS));
            tool.description = buildComputerToolDescription(capabilities, targetScope);
        },
        registerRunCleanup: options?.registerRunCleanup,
        getOperationQueue: () => opQueue,
    });
    const deliverScreenshot = async (params) => {
        const projected = await projectScreenshotResult({
            capture: params.capture,
            noteLines: params.noteLines,
            target: params.resolved.target,
            action: params.action,
            referenceWidth,
            modelHasVision: options?.modelHasVision,
        });
        const previousFrame = session.refreshUnchangedFrame({
            target: params.resolved.target,
            capture: params.capture,
            imageIdentity: projected.imageIdentity,
            modelHasVision: options?.modelHasVision,
        });
        if (previousFrame) {
            const text = [
                ...params.noteLines,
                `screen unchanged since previous frame (frameId ${previousFrame.id}); screenshot omitted — keep using this frameId for coordinates`,
            ].join("\n");
            return {
                content: [{ type: "text", text }],
                details: {
                    node: params.resolved.target.nodeId,
                    action: params.action,
                    screenIndex: params.resolved.target.screenIndex,
                    frameId: previousFrame.id,
                    refWidth: referenceWidth,
                },
            };
        }
        session.bindDeliveredFrame({
            resolved: params.resolved,
            capture: params.capture,
            frameId: projected.frameId,
            toolCallId: params.toolCallId,
            imageIdentity: projected.imageIdentity,
            modelHasVision: options?.modelHasVision,
        });
        return projected.result;
    };
    const tool = {
        label: "Computer",
        name: "computer",
        // Catalog bridges serialize nested results as JSON, which strips the
        // model-visible screenshot block that coordinate actions depend on.
        catalogMode: "direct-only",
        executionMode: "sequential",
        description: buildComputerToolDescription(initialCapabilities, targetScope),
        parameters: parameterSchema,
        execute: (toolCallId, args, signal) => serialize(async () => {
            signal?.throwIfAborted();
            const params = args;
            const action = readToolStringParam(params, "action", {
                required: true,
            });
            const gatewayOpts = readGatewayCallOptions(params);
            const resolved = await session.resolveTarget({
                action,
                input: params,
                gatewayOpts,
                signal,
            });
            switch (action) {
                case "screenshot": {
                    const capture = await session.captureScreenshot(resolved, referenceWidth, signal);
                    return await deliverScreenshot({
                        capture,
                        noteLines: [],
                        resolved,
                        action,
                        toolCallId,
                    });
                }
                case "wait": {
                    const seconds = readFiniteNumberParam(params, "duration", {
                        min: 0,
                        max: MAX_WAIT_SECONDS,
                        message: `duration must be 0-${MAX_WAIT_SECONDS} seconds for wait`,
                    }) ?? 1;
                    await sleep(Math.round(seconds * 1000), signal);
                    const capture = await session.captureScreenshot(resolved, referenceWidth, signal);
                    return await deliverScreenshot({
                        capture,
                        noteLines: [`waited ${seconds}s`],
                        resolved,
                        action,
                        toolCallId,
                    });
                }
                default:
                    break;
            }
            if (!isComputerActAction(action)) {
                throw new Error(`Unknown action: ${action}`);
            }
            const wireParams = buildComputerActParams({
                action,
                input: params,
                executionId,
                screenIndex: resolved.target.screenIndex,
                displayFrameId: resolved.frame?.displayFrameId,
                refWidth: referenceWidth,
            });
            const actResult = await session.invokeComputerAct({
                resolved,
                wireParams,
                toolCallId,
                signal,
            });
            if (actResult.observation || isComputerObservationAction(action, params.dialogAction)) {
                session.recordObservation(resolved, actResult);
                session.setTarget(resolved.target);
                return await projectComputerActResult({
                    result: actResult,
                    target: resolved.target,
                    action,
                    referenceWidth,
                    modelHasVision: options?.modelHasVision,
                });
            }
            try {
                await sleep(AFTER_ACTION_SCREENSHOT_DELAY_MS, signal);
                const capture = await session.captureScreenshot(resolved, referenceWidth, signal);
                return await deliverScreenshot({
                    capture,
                    noteLines: [computerActResultText(action, actResult)],
                    resolved,
                    action,
                    toolCallId,
                });
            }
            catch (err) {
                session.setTarget(resolved.target);
                signal?.throwIfAborted();
                // Input landed; a failed follow-up screenshot should not fail the action.
                return {
                    content: [
                        {
                            type: "text",
                            text: `${computerActResultText(action, actResult)}\nfollow-up screenshot failed: ${formatErrorMessage(err)}`,
                        },
                    ],
                    details: {
                        node: resolved.target.nodeId,
                        action,
                        screenIndex: resolved.target.screenIndex,
                        result: actResult,
                    },
                };
            }
        }),
    };
    return tool;
}
