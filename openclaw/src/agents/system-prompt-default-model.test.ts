import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { buildOpenAICompletionsParams } from "../../packages/ai/src/transports/openai-completions-params.js";
import type { Context, Model } from "../llm/types.js";
import { buildAgentSystemPrompt } from "./system-prompt.js";

const selectedModel = {
  id: "selected-model",
  name: "Selected model",
  provider: "custom",
  api: "openai-completions",
  baseUrl: "https://example.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128_000,
  maxTokens: 4096,
} satisfies Model<"openai-completions">;

const context: Context = {
  messages: [{ role: "user", content: "Stable conversation history. ".repeat(1024), timestamp: 0 }],
  tools: [
    {
      name: "read",
      description: "Read a file",
      parameters: Type.Object({ path: Type.String() }),
    },
  ],
};

function buildPrompt(
  defaultModel: string | undefined,
  promptMode: "full" | "minimal",
  modelId = selectedModel.id,
) {
  return buildAgentSystemPrompt({
    workspaceDir: "/workspace",
    promptMode,
    toolNames: ["read"],
    runtimeInfo: {
      agentId: "main",
      sessionKey: "agent:main:existing-session",
      model: `${selectedModel.provider}/${modelId}`,
      defaultModel,
    },
  });
}

describe("system prompt default model isolation", () => {
  it.each(["full", "minimal"] as const)(
    "keeps %s provider requests stable when another session changes the default model",
    (promptMode) => {
      const originalPrompt = buildPrompt("custom/selected-model", promptMode);
      const originalPayload = buildOpenAICompletionsParams(
        selectedModel,
        { ...context, systemPrompt: originalPrompt },
        undefined,
      );

      for (const defaultModel of ["other/short", "other/a-longer-default-model", undefined]) {
        const systemPrompt = buildPrompt(defaultModel, promptMode);
        const payload = buildOpenAICompletionsParams(
          selectedModel,
          { ...context, systemPrompt },
          undefined,
        );
        expect(systemPrompt).toBe(originalPrompt);
        expect(systemPrompt).not.toContain("default_model=");
        expect(systemPrompt).toContain("model=custom/selected-model");
        expect(payload).toEqual(originalPayload);
        expect(payload.model).toBe(selectedModel.id);
      }
    },
  );

  it("still reports a change to the actual running model", () => {
    const before = buildPrompt("other/default", "full");
    const after = buildPrompt("other/default", "full", "new-selected-model");
    expect(after).not.toBe(before);
    expect(after).toContain("model=custom/new-selected-model");
    expect(after).not.toContain("model=custom/selected-model");
  });
});
