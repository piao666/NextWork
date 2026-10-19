import { describe, expect, it } from "vitest";
import {
  finalizeTerminalToolCallArguments,
  parseTerminalToolCallArguments,
  readMalformedToolCallArgumentsDiagnostics,
} from "./transport-stream-shared.js";

const MALFORMED_TOOL_CALL_TERMINAL_ERROR_MESSAGE =
  "Provider completed tool call with malformed JSON arguments";
const REPAIR = { repairStringLiterals: true } as const;

function captureError(run: () => unknown): Error & { errorCode?: string; errorBody?: string } {
  try {
    run();
  } catch (error) {
    return error as Error & { errorCode?: string; errorBody?: string };
  }
  throw new Error("expected a throw");
}

describe("parseTerminalToolCallArguments", () => {
  it("preserves unsafe integer literals in complete object arguments", () => {
    expect(parseTerminalToolCallArguments('{"target":9223372036854775807,"safe":42}')).toEqual({
      target: "9223372036854775807",
      safe: 42,
    });
    expect(parseTerminalToolCallArguments({})).toEqual({});
  });

  it("stays strict by default: raw control characters are rejected without repair", () => {
    const thrown = captureError(() =>
      parseTerminalToolCallArguments('{"path":"a.py","newText":"x = 1\ny = 2"}'),
    );
    expect(thrown.message).toBe(MALFORMED_TOOL_CALL_TERMINAL_ERROR_MESSAGE);
    expect(readMalformedToolCallArgumentsDiagnostics(thrown)).toMatchObject({
      repairAttempted: false,
    });
  });

  it("repairs raw control characters inside complete string values when opted in", () => {
    expect(
      parseTerminalToolCallArguments(
        '{"path":"a.py","newText":"x = 1\ny = 2\tend"}',
        undefined,
        REPAIR,
      ),
    ).toEqual({ path: "a.py", newText: "x = 1\ny = 2\tend" });
  });

  it("repairs invalid escapes by preserving the backslash the model meant", () => {
    // JS string is: {"command":"grep -E \d+ file"} — an unescaped regex backslash.
    expect(
      parseTerminalToolCallArguments('{"command":"grep -E \\d+ file"}', undefined, REPAIR),
    ).toEqual({ command: "grep -E \\d+ file" });
  });

  it("preserves valid control escapes in sibling fields, even after a path-like prefix", () => {
    // oldText legitimately contains a newline (a valid \n escape after "C:"); newText has a raw
    // newline that needs repair. The repair must not turn oldText into a literal backslash-n.
    const raw = '{"path":"C:\\\\app\\\\a.py","oldText":"C:\\nnext","newText":"x = 1\ny = 2"}';
    expect(parseTerminalToolCallArguments(raw, undefined, REPAIR)).toEqual({
      path: "C:\\app\\a.py",
      oldText: "C:\nnext",
      newText: "x = 1\ny = 2",
    });
  });

  it("keeps unsafe integers intact when a repair was needed", () => {
    expect(
      parseTerminalToolCallArguments('{"id":9223372036854775807,"note":"a\nb"}', undefined, REPAIR),
    ).toEqual({ id: "9223372036854775807", note: "a\nb" });
  });

  it.each([
    "",
    "   ",
    '{"secret":"do-not-echo"',
    "[]",
    "null",
    null,
    // Truncated free-text arguments must never be "repaired" into a shorter, executable
    // command (a cut-off `rm -rf /srv/app/tmp/build-cache` would otherwise become `rm -rf /`).
    '{"command":"rm -rf /',
    '{"command":"rm -rf /srv/app/tmp/bu',
    '{"command":"rm -rf /srv/app/tmp/build-cache","timeout":6',
    // An unescaped quote ends the string early; string-literal repair cannot guess intent.
    '{"note":"he said "do-not-echo" twice"}',
  ])("rejects non-object or malformed terminal input %# without exposing it", (value) => {
    for (const options of [undefined, REPAIR]) {
      const thrown = captureError(() => parseTerminalToolCallArguments(value, undefined, options));
      expect(thrown).toMatchObject({ message: MALFORMED_TOOL_CALL_TERMINAL_ERROR_MESSAGE });
      const surfaced = `${String(thrown)}${JSON.stringify(readMalformedToolCallArgumentsDiagnostics(thrown) ?? null)}`;
      expect(surfaced).not.toContain("do-not-echo");
      expect(surfaced).not.toContain("rm -rf");
    }
  });

  it("attaches privacy-safe diagnostics without changing projected error fields", () => {
    const truncated = '{"secret":"do-not-echo"';
    const thrown = captureError(() => parseTerminalToolCallArguments(truncated, undefined, REPAIR));
    expect(readMalformedToolCallArgumentsDiagnostics(thrown)).toEqual({
      argumentChars: truncated.length,
      argumentHash: expect.stringMatching(/^[0-9a-z]+$/),
      repairAttempted: true,
      parseError: "unexpected_token",
      parseErrorPosition: truncated.length,
    });
    // Transports that surface this error keep their existing projection and failover inputs.
    expect(thrown.cause).toBeUndefined();
    expect(thrown).not.toHaveProperty("code");
    expect(thrown.errorCode).toBeUndefined();
    expect(thrown.errorBody).toBeUndefined();
  });

  it.each([
    { value: "", parseError: "empty" },
    { value: "[1]", parseError: "non_object" },
    { value: null, parseError: "non_object" },
    { value: '{"a":"unterminated', parseError: "unterminated_string", parseErrorPosition: 18 },
    { value: '{"a":"x\ny"}', parseError: "bad_control_character", parseErrorPosition: 7 },
    { value: '{"a":"x\\qy"}', parseError: "bad_escape", parseErrorPosition: 8 },
    { value: '{"a":1} trailing', parseError: "trailing_content", parseErrorPosition: 8 },
    { value: '{"a":}', parseError: "unexpected_token" },
  ] as const)("classifies the unrepaired JSON failure of $value", (fixture) => {
    const thrown = captureError(() => parseTerminalToolCallArguments(fixture.value));
    const diagnostics = readMalformedToolCallArgumentsDiagnostics(thrown);
    expect(diagnostics?.parseError).toBe(fixture.parseError);
    expect(diagnostics?.parseErrorPosition).toBe(
      "parseErrorPosition" in fixture ? fixture.parseErrorPosition : undefined,
    );
  });

  it("ignores errors that do not carry malformed-argument diagnostics", () => {
    expect(readMalformedToolCallArgumentsDiagnostics(new Error("other"))).toBeUndefined();
    expect(readMalformedToolCallArgumentsDiagnostics("text")).toBeUndefined();
  });
});

describe("finalizeTerminalToolCallArguments", () => {
  it("repairs a sibling call without touching already-valid siblings", () => {
    const calls = [
      {
        name: "read",
        arguments: {} as Record<string, unknown>,
        partialJson: '{"path":"README.md"}',
      },
      {
        name: "edit",
        arguments: {} as Record<string, unknown>,
        partialJson: '{"path":"a.py","newText":"x\ny"}',
      },
    ];
    finalizeTerminalToolCallArguments(calls, (call) => call.partialJson, undefined, REPAIR);
    expect(calls[0]?.arguments).toEqual({ path: "README.md" });
    expect(calls[1]?.arguments).toEqual({ path: "a.py", newText: "x\ny" });
  });

  it("does not mutate any sibling when one call stays malformed", () => {
    const calls = [
      {
        name: "read",
        arguments: {} as Record<string, unknown>,
        partialJson: '{"path":"README.md"}',
      },
      {
        name: "edit",
        arguments: {} as Record<string, unknown>,
        partialJson: '{"path":"a.py","newText":"x',
      },
    ];
    expect(() =>
      finalizeTerminalToolCallArguments(calls, (call) => call.partialJson, undefined, REPAIR),
    ).toThrow(MALFORMED_TOOL_CALL_TERMINAL_ERROR_MESSAGE);
    expect(calls[0]?.arguments).toEqual({});
    expect(calls[1]?.arguments).toEqual({});
  });
});
