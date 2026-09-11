// Formats pairing challenge replies and setup instructions.
import { formatCliCommand } from "../cli/command-format.js";
// User-facing pairing reply formatter sent to unapproved channel users. The
// owner command is formatted through CLI helpers so profiles/aliases stay valid.
export function buildPairingReply(params) {
    const { channel, idLine, code } = params;
    const approveCommand = formatCliCommand(`openclaw pairing approve ${channel} ${code}`);
    return [
        "OpenClaw: access not configured.",
        "",
        idLine,
        "Pairing code:",
        "```",
        code,
        "```",
        "",
        "Ask the bot owner to approve with:",
        "```",
        approveCommand,
        "```",
    ].join("\n");
}
