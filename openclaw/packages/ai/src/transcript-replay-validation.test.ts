import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { configureAiTransportHost } from "./host.js";
import { convertMessages } from "./openai-completions-messages.js";
import { streamOpenAICompletions } from "./providers/openai-completions.js";
import { transformMessages } from "./transcript-transform.js";
import { resolveOpenAICompletionsCompat } from "./transports/openai-completions-compat.js";
import type { AssistantMessage, Message, Model } from "./types.js";

const model: Model<"openai-completions"> = {
  id: "replay-test",
  name: "Replay test",
  api: "openai-completions",
  provider: "custom",
  baseUrl: "https://example.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 128000,
  maxTokens: 4096,
};
const assistant = (content: unknown, extra: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: "assistant",
  api: model.api,
  provider: model.provider,
  model: model.id,
  content: content as AssistantMessage["content"],
  stopReason: "stop",
  timestamp: 42,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  ...extra,
});
const result = (id: unknown, text: string): Message => ({
  role: "toolResult",
  toolCallId: id as string,
  toolName: "read",
  content: [{ type: "text", text }],
  isError: false,
  timestamp: 43,
});
const call = (id: unknown, name: unknown = "read") => ({
  type: "toolCall",
  id,
  name,
  arguments: {},
});
const wire = (messages: Message[]) =>
  convertMessages(model, { messages }, resolveOpenAICompletionsCompat(model));

describe("malformed historical replay", () => {
  it.each([undefined, null, 7, "", "  "])(
    "omits tool calls with invalid id %s while preserving valid siblings",
    (id) => {
      const messages = [
        assistant([{ type: "text", text: "retained" }, call(id), call("good")]),
        result("good", "real output"),
      ];
      const snapshot = structuredClone(messages);
      const output = wire(messages);
      expect(output[0]).toMatchObject({ content: "retained", tool_calls: [{ id: "good" }] });
      expect(output[1]).toMatchObject({
        role: "tool",
        tool_call_id: "good",
        content: "real output",
      });
      expect(messages).toEqual(snapshot);
    },
  );

  it.each([undefined, null, 5, "", "  "])(
    "omits tool results with invalid id %s and preserves the missing-result fallback",
    (id) => {
      const output = wire([assistant([call("good")]), result(id, "orphan")]);
      expect(output).toHaveLength(2);
      expect(output[1]).toMatchObject({
        role: "tool",
        tool_call_id: "good",
        content: "No result provided",
      });
    },
  );

  it("keeps valid text and unknown provider blocks without interpreting them as tool calls", () => {
    const extension = { type: "provider_extension", data: "opaque" };
    const input = [
      assistant([
        null,
        { type: "text" },
        { type: "text", text: 7 },
        extension,
        { type: "text", text: "ok" },
      ]),
    ];
    expect(wire(input)).toEqual([{ role: "assistant", content: "ok" }]);
    expect(transformMessages(input, model)[0]?.content).toContainEqual(extension);
  });

  it.each(["error", "aborted"] as const)(
    "excludes malformed %s turns before transforming fields",
    (stopReason) => {
      const input: Message[] = [
        { role: "user", content: "continue", timestamp: 1 },
        assistant([null, call(undefined), call("bad"), { type: "thinking", thinking: 5 }], {
          stopReason,
        }),
        result("bad", "failed-turn output"),
      ];
      expect(wire(input)).toEqual([{ role: "user", content: "continue" }]);
    },
  );

  it("does not suppress a later valid occurrence of a rejected tool id", () => {
    const input: Message[] = [
      assistant([call("reused")], { stopReason: "error" }),
      result("reused", "rejected"),
      assistant([call("valid")]),
      result("valid", "first"),
      { role: "user", content: "again", timestamp: 44 },
      assistant([call("reused")]),
      result("reused", "second"),
    ];
    const outputs = wire(input).filter((message) => message.role === "tool");
    expect(outputs).toEqual([
      { role: "tool", tool_call_id: "valid", content: "first" },
      { role: "tool", tool_call_id: "reused", content: "second" },
    ]);
  });

  it("preserves existing unframed results and whitespace normalization", () => {
    expect(transformMessages([result(" checkpoint ", "preserved")], model)[0]).toMatchObject({
      toolCallId: "checkpoint",
    });
    expect(wire([assistant([call(" id ")]), result(" id ", "ok")])[1]).toMatchObject({
      tool_call_id: "id",
      content: "ok",
    });
  });

  it("preserves valid signed thinking and isolates unsafe signed turns", () => {
    const thinking = {
      type: "thinking",
      thinking: "",
      thinkingSignature: "opaque-signature",
      redacted: true,
    };
    expect(
      transformMessages([assistant([thinking, call("good")]), result("good", "ok")], model)[0]
        ?.content,
    ).toContainEqual(thinking);
    expect(
      wire([
        assistant([thinking, { type: "text" }, call("bad")]),
        result("bad", "must not replay"),
      ]),
    ).toEqual([]);
  });

  it("drops malformed thinking while preserving transport-owned parameter representations", () => {
    const input = [
      assistant([
        { type: "thinking", thinking: 4 },
        { ...call("good"), arguments: '{"path":"test.txt"}' },
        { type: "text", text: "ok" },
      ]),
      result("good", "real result"),
    ];
    const output = transformMessages(input, model);
    expect(output[0].content).toEqual([
      { ...call("good"), arguments: '{"path":"test.txt"}' },
      { type: "text", text: "ok" },
    ]);
    expect(output[1]).toEqual(input[1]);
  });

  it("records bounded field locations without logging transcript contents", () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const input = [
        assistant(
          Array.from({ length: 20 }, () => ({
            ...call(undefined),
            arguments: { secret: "DO_NOT_LOG" },
          })),
        ),
      ];
      const output = transformMessages(input, model);
      expect(transformMessages(output, model)).toEqual(output);
      expect(warnings).toHaveBeenCalledTimes(1);
      const serialized = warnings.mock.calls.flat().join(" ");
      expect(serialized).toContain('"messageIndex":0');
      expect(serialized).toContain('"blockIndex":0');
      expect(serialized).toContain('"timestamp":42');
      expect(serialized).toContain('"field":"id"');
      expect(serialized).not.toContain("DO_NOT_LOG");
      expect(serialized.length).toBeLessThan(2500);
    } finally {
      warnings.mockRestore();
    }
  });

  it("dispatches consecutive SDK requests with the same malformed history", async () => {
    const requests: Array<{
      messages: Array<{ role: string; content?: unknown; tool_calls?: unknown }>;
    }> = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(
          [
            `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: model.id, choices: [{ index: 0, delta: { role: "assistant", content: "recovered" }, finish_reason: null }] })}`,
            `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", model: model.id, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}`,
            "data: [DONE]",
            "",
          ].join("\n\n"),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    configureAiTransportHost({ buildModelFetch: () => globalThis.fetch });
    const history: Message[] = [
      assistant([
        { type: "text", text: "retained" },
        call(undefined),
        { type: "thinking", thinking: 5 },
      ]),
    ];
    const snapshot = structuredClone(history);
    try {
      const address = server.address() as AddressInfo;
      const target = { ...model, baseUrl: `http://127.0.0.1:${address.port}/v1` };
      for (let round = 0; round < 2; round += 1) {
        const reply = await streamOpenAICompletions(
          target,
          { messages: [...history, { role: "user", content: "continue", timestamp: 50 + round }] },
          { apiKey: "fixture-only", maxRetries: 0, signal: AbortSignal.timeout(5000) },
        ).result();
        expect(reply.stopReason).toBe("stop");
        expect(reply.content).toContainEqual(
          expect.objectContaining({ type: "text", text: "recovered" }),
        );
      }
      expect(requests).toHaveLength(2);
      for (const request of requests) {
        expect(request.messages[0]).toEqual({ role: "assistant", content: "retained" });
      }
      expect(history).toEqual(snapshot);
    } finally {
      configureAiTransportHost({});
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
