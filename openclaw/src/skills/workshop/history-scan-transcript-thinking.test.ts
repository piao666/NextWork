import { describe, expect, it } from "vitest";
import { formatSkillHistoryScanTranscript } from "./history-scan-transcript-content.js";

describe("thinking 渲染（S3 C5）", () => {
  it("thinking 块渲染成可读文本，而不是原始 JSON", () => {
    const transcript = formatSkillHistoryScanTranscript(
      [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "先看看这份表格的编码。" },
            { type: "text", text: "我来处理。" },
          ],
        },
      ],
      4_000,
    );
    expect(transcript).toContain("[thinking]\n先看看这份表格的编码。");
    expect(transcript).not.toContain('{"type":"thinking"');
    // 原有 text 块格式不变。
    expect(transcript).toContain("我来处理。");
  });

  it("被 redact 的 thinking 只留标记，不泄露密文", () => {
    const transcript = formatSkillHistoryScanTranscript(
      [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "", thinkingSignature: "opaque", redacted: true },
          ],
        },
      ],
      4_000,
    );
    expect(transcript).toContain("[thinking redacted]");
    expect(transcript).not.toContain("opaque");
  });

  it("toolCall 与 text 的既有格式不变", () => {
    const transcript = formatSkillHistoryScanTranscript(
      [
        {
          role: "assistant",
          content: [
            { type: "text", text: "读文件" },
            { type: "toolCall", name: "read", arguments: { path: "a.md" } },
          ],
        },
      ],
      4_000,
    );
    expect(transcript).toContain("读文件");
    expect(transcript).toContain('[tool call: read] {"path":"a.md"}');
  });
});
