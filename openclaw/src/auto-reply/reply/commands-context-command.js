// Implements context inspection commands for the active reply session.
import { defineAuthorizedTextCommand, matchCommandPrefix } from "./command-gates.js";
import { buildContextReply } from "./commands-context-report.js";
export const handleContextCommand = defineAuthorizedTextCommand({
    label: "/context",
    match: (body) => matchCommandPrefix(body, "/context"),
    silentUnauthorized: true,
}, async (params) => ({ shouldContinue: false, reply: await buildContextReply(params) }));
