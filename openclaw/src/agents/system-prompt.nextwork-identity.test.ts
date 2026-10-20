import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildOpenAICompletionsParams } from "../../packages/ai/src/transports/openai-completions-params.js";
import type { Model } from "../llm/types.js";
import { buildAgentSystemPrompt } from "./system-prompt.js";

const identityEnv = "NEXTWORK_RUNTIME_IDENTITY";
const upstreamIdentity = "You are a personal assistant running inside OpenClaw.";
const productIdentity = "You are the official intelligent assistant of 企业AI工作台 (NextWork).";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("NextWork runtime product identity", () => {
  it.each(["full", "minimal", "none"] as const)(
    "uses the product identity in %s prompts without changing tool identifiers",
    (promptMode) => {
      vi.stubEnv(identityEnv, "1");
      const prompt = buildAgentSystemPrompt({
        workspaceDir: "/workspace",
        promptMode,
        toolNames: ["read", "openclaw"],
        docsPath: "/Applications/NextWork.app/Contents/Resources/cfmind/docs",
      });

      expect(prompt).toContain(productIdentity);
      expect(prompt).not.toContain(upstreamIdentity);
      expect(prompt).not.toContain("Source: https://github.com/openclaw/openclaw");
      expect(prompt).not.toContain("Mirror: https://docs.openclaw.ai");
      expect(prompt).not.toContain("Docs: /Applications/NextWork.app");
      if (promptMode !== "none") {
        expect(prompt).toContain("ask `openclaw`");
      }
    },
  );

  it("keeps the upstream behavior when the product flag is absent and separates cached identities", () => {
    const params = { workspaceDir: "/same-workspace", toolNames: ["read"] };
    vi.stubEnv(identityEnv, undefined);
    const upstreamPrompt = buildAgentSystemPrompt(params);
    expect(upstreamPrompt).toContain(upstreamIdentity);
    expect(upstreamPrompt).toContain("Source: https://github.com/openclaw/openclaw");

    vi.stubEnv(identityEnv, "1");
    const productPrompt = buildAgentSystemPrompt(params);
    expect(productPrompt).toContain(productIdentity);
    expect(productPrompt).not.toContain(upstreamIdentity);
    expect(productPrompt).not.toContain("Source: https://github.com/openclaw/openclaw");

    vi.stubEnv(identityEnv, undefined);
    expect(buildAgentSystemPrompt(params)).toBe(upstreamPrompt);
  });

  it("does not rewrite user-provided third-party context or real workspace paths", () => {
    vi.stubEnv(identityEnv, "1");
    const content = "Compare OpenClaw and NextWork. Source: https://github.com/openclaw/openclaw";
    const prompt = buildAgentSystemPrompt({
      workspaceDir: "/data/NextWork/openclaw-8.1/state/workspace-main",
      toolNames: ["read"],
      contextFiles: [{ path: "/project/notes.md", content }],
    });

    expect(prompt).toContain(content);
    expect(prompt).toContain("/data/NextWork/openclaw-8.1/state/workspace-main");
    expect(prompt).toContain("## Product Information");
  });

  it("sends the product identity without rewriting user content or tool names in provider requests", () => {
    vi.stubEnv(identityEnv, "1");
    const model = {
      id: "identity-test-model",
      name: "Identity test model",
      provider: "custom",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 4096,
    } satisfies Model<"openai-completions">;
    const content = "Compare OpenClaw and NextWork.";
    const systemPrompt = buildAgentSystemPrompt({
      workspaceDir: "/workspace",
      toolNames: ["openclaw"],
    });
    const payload = buildOpenAICompletionsParams(
      model,
      {
        systemPrompt,
        messages: [{ role: "user", content, timestamp: 0 }],
        tools: [{ name: "openclaw", description: "Runtime control", parameters: Type.Object({}) }],
      },
      undefined,
    );

    const sentSystemPrompt = payload.messages.find((message) => message.role === "system")?.content;
    expect(sentSystemPrompt).toContain(productIdentity);
    expect(sentSystemPrompt).not.toContain(upstreamIdentity);
    expect(sentSystemPrompt).not.toContain("Source: https://github.com/openclaw/openclaw");
    expect(payload.messages).toContainEqual({ role: "user", content });
    expect(payload.tools?.[0]).toMatchObject({ function: { name: "openclaw" } });
  });
});
