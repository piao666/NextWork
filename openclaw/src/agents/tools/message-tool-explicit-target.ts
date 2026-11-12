import { normalizeOptionalString } from "@openclaw/normalization-core/string-coerce";
import type { PreparedMessageToolCatalog } from "../../channels/plugins/message-action-discovery.js";
import type { ChannelMessageActionName } from "../../channels/plugins/types.public.js";
import { MessageActionDeniedError } from "../../infra/outbound/message-action-denial.js";
import {
  actionRequiresTarget,
  resolveActionDeliveryTargetAlias,
} from "../../infra/outbound/message-action-spec.js";
import { normalizeMessageChannel } from "../../utils/message-channel.js";
import { asToolParamsRecord, type AnyAgentTool, readToolStringParam } from "./common.js";
import { createMessageToolDecisionRecorder } from "./message-tool-decision.js";

type ExplicitMessageTargetContext = {
  currentChannelProvider?: string;
  preparedMessageToolCatalog?: PreparedMessageToolCatalog;
};

type ExplicitMessageTargetGuard = {
  prepareBeforeToolCallParams: NonNullable<AnyAgentTool["prepareBeforeToolCallParams"]>;
  finalizeBeforeToolCallParams: NonNullable<AnyAgentTool["finalizeBeforeToolCallParams"]>;
  require(params: Record<string, unknown>, action: ChannelMessageActionName): void;
};

function actionNeedsExplicitTarget(action: ChannelMessageActionName): boolean {
  return action === "broadcast" || actionRequiresTarget(action);
}

function requireExplicitMessageTarget(
  params: Record<string, unknown>,
  action: ChannelMessageActionName,
  context: ExplicitMessageTargetContext,
): void {
  if (!actionNeedsExplicitTarget(action)) {
    return;
  }
  const hasCanonicalTarget =
    (typeof params.target === "string" && params.target.trim().length > 0) ||
    (typeof params.to === "string" && params.to.trim().length > 0) ||
    (typeof params.channelId === "string" && params.channelId.trim().length > 0) ||
    (Array.isArray(params.targets) &&
      params.targets.some((value) => typeof value === "string" && value.trim().length > 0));
  if (hasCanonicalTarget) {
    // [P-15/S10b] 渠道名当 target 的真实性校验（2026-10-21 ST-T115）：
    // 模型在无人值守轮次自发 message 且把 to 补成渠道名（如 "dingtalk"/
    // "dingtalk-connector"）——真实会话的 peerId 是人/群的真实 ID，绝不会
    // 等于渠道名。此前闸门只验「有没有」不验「是不是真实会话」（2026-10-13
    // 事故路径），且钉钉硬闸的「当前渠道放行」豁免恰好让事故路径裸奔。
    if (isChannelNameAsTarget(params, context)) {
      const target = readToolStringParam(params, "target") ?? readToolStringParam(params, "to") ?? "";
      throw new MessageActionDeniedError(
        `Unrecognized message target: "${target}" — a channel name is not a valid peerId. Provide a real user/group id.`,
        "message_target_channel_name",
        "message-target:channel-name",
      );
    }
    return;
  }
  const channel =
    normalizeMessageChannel(normalizeOptionalString(params.channel)) ??
    normalizeMessageChannel(context.currentChannelProvider);
  const aliasSpec = channel
    ? context.preparedMessageToolCatalog?.getChannel(channel)?.actions
        ?.messageActionTargetAliases?.[action]
    : undefined;
  if (
    channel &&
    aliasSpec &&
    resolveActionDeliveryTargetAlias(action, params, { channel, aliasSpec })
  ) {
    return;
  }
  throw new MessageActionDeniedError(
    "Explicit message target required for this run. Provide target/targets (and channel when needed).",
    "message_target_missing",
    "message-target:explicit",
  );
}

/**
 * [P-15/S10b] Detects whether the message tool's target/to/channelId is a
 * channel name or its alias rather than a real peerId (user/group id).
 * Real conversation peerIds never equal a channel name.
 */
function isChannelNameAsTarget(
  params: Record<string, unknown>,
  context: ExplicitMessageTargetContext,
): boolean {
  const target =
    readToolStringParam(params, "target") ??
    readToolStringParam(params, "to") ??
    readToolStringParam(params, "channelId") ??
    "";
  const normalized = target.trim().toLowerCase();
  if (!normalized) return false;

  // Resolve the channel we're sending through
  const channel =
    normalizeMessageChannel(normalizeOptionalString(params.channel)) ??
    normalizeMessageChannel(context.currentChannelProvider);
  if (!channel) return false;
  const channelLower = channel.toLowerCase();

  // Channel names appear bare ("dingtalk") and prefixed
  // ("channel:dingtalk", "group:dingtalk"). Real peerIds never equal a
  // channel name (bare or after prefix stripping).
  if (normalized === channelLower) return true;

  // Strip any prefix ("user:", "group:", "channel:", "cid:", or generic "xxx:")
  const stripped = normalized.replace(/^[^:]*:/, "");
  if (stripped === channelLower) return true;

  // Also check against the channel's bare id (without "-connector" suffix)
  const bareChannelId = channelLower.replace(/-connector$/, "");
  if (normalized === bareChannelId || stripped === bareChannelId) return true;

  return false;
}

export function createMessageToolExplicitTargetGuard(params: {
  currentChannelProvider?: string;
  preparedMessageToolCatalog?: PreparedMessageToolCatalog;
  decisionChannel?: string;
}): ExplicitMessageTargetGuard {
  const toolCallIds = new WeakMap<object, string>();
  const context: ExplicitMessageTargetContext = {
    currentChannelProvider: params.currentChannelProvider,
    preparedMessageToolCatalog: params.preparedMessageToolCatalog,
  };
  const requireTarget = (actionParams: Record<string, unknown>, action: ChannelMessageActionName) =>
    requireExplicitMessageTarget(actionParams, action, context);

  return {
    prepareBeforeToolCallParams(rawParams, hookContext) {
      if (rawParams && typeof rawParams === "object" && hookContext.toolCallId) {
        toolCallIds.set(rawParams, hookContext.toolCallId);
      }
      return rawParams;
    },
    finalizeBeforeToolCallParams(rawParams, preparedParams) {
      const actionParams = asToolParamsRecord(rawParams);
      const actionId =
        preparedParams && typeof preparedParams === "object"
          ? toolCallIds.get(preparedParams)
          : undefined;
      const action = readToolStringParam(actionParams, "action", {
        required: true,
      }) as ChannelMessageActionName; // SAFETY: the message tool schema owns this closed vocabulary.
      if (!actionId) {
        requireTarget(actionParams, action);
        return rawParams;
      }
      createMessageToolDecisionRecorder({
        actionId,
        action,
        channel: params.decisionChannel,
      }).runBoundary(() => requireTarget(actionParams, action));
      return rawParams;
    },
    require: requireTarget,
  };
}
