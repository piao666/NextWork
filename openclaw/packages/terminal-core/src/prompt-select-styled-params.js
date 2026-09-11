// Terminal Core module implements prompt select styled params behavior.
import { stylePromptHint, stylePromptMessage } from "./prompt-style.js";
/** Default terminal stylers for select prompts. */
const defaultStylers = {
    message: stylePromptMessage,
    hint: stylePromptHint,
};
/** Return select params with styled prompt message and per-option hints. */
export function styleSelectParams(params, stylers = defaultStylers) {
    return {
        ...params,
        message: stylers.message(params.message),
        options: params.options.map((opt) => {
            const hint = "hint" in opt && typeof opt.hint === "string" ? opt.hint : undefined;
            return hint === undefined ? opt : { ...opt, hint: stylers.hint(hint) };
        }),
    };
}
