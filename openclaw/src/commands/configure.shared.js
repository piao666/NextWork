// Shared prompt wrappers and section metadata for the configure wizard.
import { confirm as clackConfirm, intro as clackIntro, outro as clackOutro, password as clackPassword, select as clackSelect, text as clackText, } from "@clack/prompts";
import { styleSelectParams } from "../../packages/terminal-core/src/prompt-select-styled-params.js";
import { stylePromptMessage, stylePromptTitle, } from "../../packages/terminal-core/src/prompt-style.js";
export const CONFIGURE_WIZARD_SECTIONS = [
    "workspace",
    "model",
    "web",
    "gateway",
    "daemon",
    "channels",
    "plugins",
    "skills",
    "health",
];
/** Parse repeated `--section` values into known configure wizard sections and invalid entries. */
export function parseConfigureWizardSections(raw) {
    const sectionsRaw = Array.isArray(raw) ? raw.map((section) => String(section).trim()) : [];
    if (sectionsRaw.length === 0) {
        return { sections: [], invalid: [] };
    }
    const invalid = sectionsRaw.filter((s) => !CONFIGURE_WIZARD_SECTIONS.includes(s));
    const sections = sectionsRaw.filter((s) => CONFIGURE_WIZARD_SECTIONS.includes(s));
    return { sections, invalid };
}
export const CONFIGURE_SECTION_OPTIONS = [
    { value: "workspace", label: "Workspace", hint: "Set workspace + sessions" },
    { value: "model", label: "Model", hint: "Pick provider + credentials" },
    { value: "web", label: "Web tools", hint: "Configure web search (Perplexity/Brave) + fetch" },
    { value: "gateway", label: "Gateway", hint: "Port, bind, auth, tailscale" },
    {
        value: "daemon",
        label: "Daemon",
        hint: "Install/manage the background service",
    },
    {
        value: "channels",
        label: "Channels",
        hint: "Link WhatsApp/Telegram/etc and defaults",
    },
    { value: "plugins", label: "Plugins", hint: "Configure plugin settings (sandbox, tools, etc.)" },
    { value: "skills", label: "Skills", hint: "Install/enable workspace skills" },
    {
        value: "health",
        label: "Health check",
        hint: "Run gateway + channel checks",
    },
];
/** Styled configure wizard intro wrapper. */
export const intro = (message) => clackIntro(stylePromptTitle(message) ?? message);
/** Styled configure wizard outro wrapper. */
export const outro = (message) => clackOutro(stylePromptTitle(message) ?? message);
/** Styled text prompt wrapper. */
export const text = (params) => clackText({
    ...params,
    message: stylePromptMessage(params.message),
});
/** Styled password prompt wrapper. Echoes bullets so secrets never appear in cleartext. */
export const password = (params) => clackPassword({
    ...params,
    message: stylePromptMessage(params.message),
});
/** Styled confirm prompt wrapper. */
export const confirm = (params) => clackConfirm({
    ...params,
    message: stylePromptMessage(params.message),
});
/** Styled select prompt wrapper that also normalizes option hints. */
export const select = (params) => clackSelect(styleSelectParams(params));
