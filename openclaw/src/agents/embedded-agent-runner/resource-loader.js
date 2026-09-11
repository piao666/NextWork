import { DefaultResourceLoader } from "../sessions/resource-loader.js";
/** Embedded sessions consume prepared resources, never ambient local discovery. */
export function createEmbeddedAgentResourceLoader(options) {
    return new DefaultResourceLoader({
        ...options,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        // Explicit empty sources bypass SYSTEM.md/APPEND_SYSTEM.md discovery before any reads.
        // Runtime-owned prompt text and bounded context are supplied by the caller.
        systemPrompt: "",
        appendSystemPrompt: [],
    });
}
