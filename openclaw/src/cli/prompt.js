// Small interactive prompt helpers for CLI confirmations.
import { stdin as input, stdout as output } from "node:process";
import readline from "node:readline/promises";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";
import { isVerbose, isYes } from "../globals.js";
import { toErrorObject } from "../infra/errors.js";
/** Signals that an interactive prompt lost stdin before a complete answer arrived. */
export class PromptInputClosedError extends Error {
    constructor() {
        super("Prompt input closed before an answer was received.");
        this.name = "PromptInputClosedError";
    }
}
function questionUntilClose(rl, question) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (complete) => {
            if (settled) {
                return;
            }
            settled = true;
            rl.off("close", onClose);
            complete();
        };
        const onClose = () => finish(() => reject(new PromptInputClosedError()));
        // readline.question does not reject on interface close, so race it with the close event.
        rl.once("close", onClose);
        void rl.question(question).then((answer) => finish(() => resolve(answer)), (error) => finish(() => reject(toErrorObject(error, "Non-Error rejection"))));
    });
}
/** Prompts for yes/no input, honoring global `--yes` before opening stdin. */
export async function promptYesNo(question, defaultYes = false) {
    if (isVerbose() && isYes()) {
        return true;
    }
    if (isYes()) {
        return true;
    }
    const rl = readline.createInterface({ input, output });
    const suffix = defaultYes ? " [Y/n] " : " [y/N] ";
    const answer = normalizeLowercaseStringOrEmpty(await questionUntilClose(rl, `${question}${suffix}`).finally(() => {
        rl.close();
    }));
    if (!answer) {
        return defaultYes;
    }
    return answer.startsWith("y");
}
export async function promptText(question) {
    const rl = readline.createInterface({ input, output });
    return await questionUntilClose(rl, question).finally(() => {
        rl.close();
    });
}
