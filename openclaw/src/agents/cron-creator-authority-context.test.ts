import { describe, expect, it, vi } from "vitest";
import {
  bindActiveOperatorTurnAuthority,
  bindActiveCronCreatorAuthorityResolver,
  createCronCreatorAuthorityCapability,
  runWithCronCreatorAuthorityCapability,
  runWithCronCreatorAuthorityCapabilityResolver,
} from "./cron-creator-authority-context.js";

describe("bindActiveOperatorTurnAuthority", () => {
  it("preserves scheduling-only restrictions across gateway and SDK module copies", async () => {
    vi.resetModules();
    const sdk = await import("./cron-creator-authority-context.js");
    const capability = createCronCreatorAuthorityCapability(
      "sdk-channel-run",
      { kind: "external", channel: "feishu" },
      { schedulingOnly: true },
    )!;
    await runWithCronCreatorAuthorityCapability(capability, async () => {
      sdk.runWithCronCreatorAuthorityCapabilityResolver({
        capability,
        runId: "sdk-channel-run",
        resolve: async () => ({
          tools: ["read"],
          provenance: { version: 1, source: "final-executable-surface" },
        }),
        run: () => {
          expect(sdk.bindActiveOperatorTurnAuthority("sdk-channel-run")).toBeUndefined();
          expect(sdk.bindActiveCronCreatorAuthorityResolver("sdk-channel-run")).toBeTypeOf(
            "function",
          );
        },
      });
    });
  });

  it("binds an explicit exact-run origin and expires retained authority", async () => {
    const capability = createCronCreatorAuthorityCapability("owner-run", {
      kind: "external",
      channel: "discord",
    });
    if (!capability) {
      throw new Error("expected capability");
    }
    let retained: ReturnType<typeof bindActiveOperatorTurnAuthority>;

    await runWithCronCreatorAuthorityCapability(capability, async () => {
      expect(bindActiveOperatorTurnAuthority("other-run")).toBeUndefined();
      retained = bindActiveOperatorTurnAuthority("owner-run");
      expect(retained?.source).toBe("channel-owner");
      expect(() => retained?.assertActive()).not.toThrow();
    });

    expect(() => retained?.assertActive()).toThrow();
  });

  it("keeps channel scheduling authority separate from operator authority and revokes it", async () => {
    const capability = createCronCreatorAuthorityCapability(
      "channel-run",
      { kind: "external", channel: "feishu" },
      { schedulingOnly: true },
    )!;
    const resolver = runWithCronCreatorAuthorityCapabilityResolver({
      capability,
      runId: "channel-run",
      resolve: async () => ({
        tools: ["read"],
        provenance: { version: 1, source: "final-executable-surface" },
      }),
      run: () => bindActiveCronCreatorAuthorityResolver("channel-run"),
    })!;
    await runWithCronCreatorAuthorityCapability(capability, async () => {
      expect(bindActiveOperatorTurnAuthority("channel-run")).toBeUndefined();
      await expect(resolver()).resolves.toMatchObject({ tools: ["read"] });
    });
    await expect(resolver()).rejects.toThrow("no longer active");
  });

  it("does not promote an unknown active origin", async () => {
    const capability = createCronCreatorAuthorityCapability("unknown-run");
    if (!capability) {
      throw new Error("expected capability");
    }

    await runWithCronCreatorAuthorityCapability(capability, async () => {
      expect(bindActiveOperatorTurnAuthority("unknown-run")).toBeUndefined();
    });
  });
});
