// Applies command feature gates before command handlers execute.
import { isCommandFlagEnabled } from "../../config/commands.flags.js";
import { logVerbose } from "../../globals.js";
import { redactIdentifier } from "../../logging/redact-identifier.js";
import { isNativeCommandTurn, resolveCommandTurnContext } from "../command-turn-context.js";
/** Builds the standard terminal text response shared by chat command handlers. */
export function commandReply(text) {
    return { shouldContinue: false, reply: { text } };
}
/** Returns command arguments only when the complete slash-command token matches. */
export function matchCommandPrefix(body, command) {
    return body === command
        ? ""
        : body.startsWith(`${command} `)
            ? body.slice(command.length).trim()
            : null;
}
/** Keeps matching, text-command enablement, and sender authorization in one owner. */
export function defineAuthorizedTextCommand(options, run) {
    return async (params, allowTextCommands) => {
        if (!allowTextCommands) {
            return null;
        }
        const match = options.match(params.command.commandBodyNormalized, params);
        if (match === null) {
            return null;
        }
        const unauthorized = rejectUnauthorizedCommand(params, options.label);
        if (unauthorized) {
            return options.silentUnauthorized ? { shouldContinue: false } : unauthorized;
        }
        const ownerOnly = typeof options.ownerOnly === "function"
            ? options.ownerOnly(params, match)
            : options.ownerOnly;
        return ownerOnly
            ? (rejectNonOwnerCommand(params, options.label) ?? run(params, match))
            : run(params, match);
    };
}
function buildNativeCommandGateReply(text) {
    return commandReply(text);
}
export function rejectUnauthorizedCommand(params, commandLabel) {
    if (params.command.isAuthorizedSender) {
        return null;
    }
    logVerbose(`Ignoring ${commandLabel} from unauthorized sender: ${redactIdentifier(params.command.senderId)}`);
    if (isNativeCommandTurn(resolveCommandTurnContext(params.ctx))) {
        return buildNativeCommandGateReply("You are not authorized to use this command.");
    }
    return { shouldContinue: false };
}
export function rejectNonOwnerCommand(params, commandLabel) {
    if (params.command.senderIsOwner) {
        return null;
    }
    logVerbose(`Ignoring ${commandLabel} from non-owner sender: ${redactIdentifier(params.command.senderId)}`);
    if (isNativeCommandTurn(resolveCommandTurnContext(params.ctx))) {
        return buildNativeCommandGateReply("You are not authorized to use this command.");
    }
    return { shouldContinue: false };
}
export function requireGatewayClientScope(params, config) {
    const scopes = params.ctx.GatewayClientScopes;
    if (!Array.isArray(scopes)) {
        return null;
    }
    if (config.allowedScopes.some((scope) => scopes.includes(scope))) {
        return null;
    }
    logVerbose(`Ignoring ${config.label} from gateway client missing scope: ${config.allowedScopes.join(" or ")}`);
    return commandReply(config.missingText);
}
export function buildDisabledCommandReply(params) {
    const disabledVerb = params.disabledVerb ?? "is";
    const docsSuffix = params.docsUrl ? ` Docs: ${params.docsUrl}` : "";
    return {
        text: `⚠️ ${params.label} ${disabledVerb} disabled. Set commands.${params.configKey}=true to enable.${docsSuffix}`,
    };
}
export function requireCommandFlagEnabled(cfg, params) {
    if (isCommandFlagEnabled(cfg, params.configKey)) {
        return null;
    }
    return {
        shouldContinue: false,
        reply: buildDisabledCommandReply(params),
    };
}
