import { afterEach, describe, expect, it } from "vitest";
import { AWS_SECRET_ACCESS_KEY_VALUE_REDACT_PATTERN } from "./redact-patterns.js";
import {
  computeSensitiveRedactionBitmap,
  getDefaultRedactPatterns,
  redactSensitiveText,
  redactToolPayloadTextWithConfig,
  resolveRedactOptions,
} from "./redact.js";
import { registerSecretValueForRedaction } from "./secret-redaction-registry.js";
import { resetSecretRedactionRegistryForTest } from "./secret-redaction-registry.test-support.js";

const macPath = "/Users/tester/Library/Application Support/LobsterAI/openclaw/state/gateway-token";
const linuxPath = "/home/tester/Application-Support/LobsterAI/openclaw/state/gateway-token";
const windowsPath = "C:/Users/tester/lobsterai/project/chinajoy-ppt/deck.pptx";
/**
 * A Unix absolute path whose first 40-character `[A-Za-z0-9/+=]` run lands exactly
 * on a segment break — `/Users/wutata/NextWork/project/generated` is 40 chars and is
 * followed by `-`, which is what let the AWS-secret heuristic swallow it. The paths
 * above never hit this because they contain spaces and hyphens that break the run
 * earlier, so this shape needs its own coverage.
 */
const macMediaPath = "/Users/wutata/NextWork/project/generated-image-20261012-100940-1.jpg";
const pathFragment = "Support/LobsterAI/openclaw/state/gateway";
const secret = "Wj7/".repeat(10);
const fileComponent = "Gx9Q".repeat(10);

afterEach(resetSecretRedactionRegistryForTest);

describe("file paths in credential redaction", () => {
  it.each([
    `cat "${macPath}"`,
    `The file is \`${macPath}\`.`,
    `[token file](file://${macPath})`,
    JSON.stringify({ text: macPath }),
    JSON.stringify({ command: `cat "${macPath}"` }),
    linuxPath,
    `cat '${linuxPath}'`,
    windowsPath,
    `[deck](file:///${windowsPath})`,
    `cat "C:${macPath}"`,
    String.raw`C:\Users\tester\${fileComponent}.json`,
    String.raw`C:\Users\tester\${fileComponent}\next.txt`,
    `/tmp/report-${fileComponent}.txt`,
    macMediaPath,
    `MEDIA:${macMediaPath}`,
    `[generated-image.jpg](${macMediaPath})`,
    `MEDIA:C:/Users/tester/lobsterai/project/chinajoy-ppt/deck.pptx`,
    `before\n${"x".repeat(32_760)} cat "${macPath}"\nafter`,
  ])("preserves the complete path in case %#", (input) => {
    expect(redactSensitiveText(input, { mode: "tools" })).toBe(input);
    expect(redactToolPayloadTextWithConfig(input)).toBe(input);
    const explicitDefaults = { mode: "tools" as const, patterns: getDefaultRedactPatterns() };
    expect(redactSensitiveText(input, explicitDefaults)).toBe(input);
    expect(
      computeSensitiveRedactionBitmap(input, resolveRedactOptions(explicitDefaults)),
    ).not.toContain(true);
    expect(
      computeSensitiveRedactionBitmap(input, resolveRedactOptions({ mode: "tools" })),
    ).not.toContain(true);
  });

  it.each([
    `bare ${secret}`,
    `bare ${secret}.`,
    `x:${secret}`,
    `bare ${"/Ab7".repeat(10)}`,
    `bare ${"/Ab7".repeat(10)}-suffix`,
    `bare ${"/Ab7".repeat(10)}.txt`,
    `bare ${pathFragment}`,
    `AWS_SECRET_ACCESS_KEY="${secret}"`,
    JSON.stringify({ SecretAccessKey: secret }),
    `tool --aws-secret-access-key '${secret}'`,
    `cat "${macPath}"; printf '${secret}'`,
    `/tmp/notes ${secret}`,
    `Read /tmp/notes first; the key is ${secret}`,
    `path=/tmp/a plus ${secret}-suffix`,
    `/tmp/a plus ${secret}-suffix`,
    `/tmp/a ${secret}.json`,
    `"/tmp/a" ${secret}-suffix`,
    `echo "/tmp/a" "${secret}"`,
    // A token that starts the argument is exempt only for a named root, so a
    // base64 run leading with a bare `/` stays masked wherever it appears.
    `api_key:${"/Ab7".repeat(10)}-suffix`,
    `${"/Ab7".repeat(10)}-suffix`,
    `(${"/Ab7".repeat(10)}-x)`,
    // Deliberate tradeoff, locked in so a future widening has to be intentional:
    // a perfectly path-shaped root outside the named list is still masked. An
    // unresolved `…` is recoverable; a leaked key is not.
    `/myapp/wutata/NextWork/project/generated-image-20261012-100940-1.jpg`,
  ])("still masks credentials in case %#", (input) => {
    const credential =
      [
        secret,
        pathFragment,
        "/myapp/wutata/NextWork/project/generated",
        "/Ab7".repeat(10),
      ].find((candidate) => input.includes(candidate)) ?? "/Ab7".repeat(10);
    expect(redactSensitiveText(input, { mode: "tools" })).not.toContain(credential);
    expect(redactToolPayloadTextWithConfig(input)).not.toContain(credential);
    expect(
      computeSensitiveRedactionBitmap(input, resolveRedactOptions({ mode: "tools" })),
    ).toContain(true);
  });

  it("keeps custom and registered secret rules authoritative inside paths", () => {
    const input = `cat "${macPath}"`;
    expect(redactToolPayloadTextWithConfig(input, { redactPatterns: ["unrelated-marker"] })).toBe(
      input,
    );
    expect(
      redactToolPayloadTextWithConfig(input, {
        redactPatterns: [AWS_SECRET_ACCESS_KEY_VALUE_REDACT_PATTERN],
      }),
    ).not.toContain(pathFragment);
    expect(
      redactToolPayloadTextWithConfig(input, { redactPatterns: [pathFragment] }),
    ).not.toContain(pathFragment);
    registerSecretValueForRedaction(pathFragment);
    expect(redactSensitiveText(input, { mode: "tools" })).not.toContain(pathFragment);
    expect(redactToolPayloadTextWithConfig(input)).not.toContain(pathFragment);
  });

  it("still masks explicitly labeled path-shaped credentials", () => {
    const input = JSON.stringify({ SecretAccessKey: macPath });
    expect(redactSensitiveText(input, { mode: "tools" })).not.toContain(macPath);
    expect(redactToolPayloadTextWithConfig(input)).not.toContain(macPath);
  });
});
