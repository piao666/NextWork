import { describe, expect, it } from "vitest";
import { shouldAdmitFreshChannelOwnerCronAuthority } from "../../agents/cron-creator-authority-context.js";

const BASE = {
  senderIsOwner: true,
  messageProvider: "telegram",
  senderId: "owner-1",
  isHeartbeat: false,
  isRoomEvent: false,
};

describe("fresh channel owner cron authority admission", () => {
  it.each(["telegram", "discord", "slack", "custom-channel"])(
    "admits an authenticated direct owner turn from %s without channel-specific policy",
    (messageProvider) => {
      expect(shouldAdmitFreshChannelOwnerCronAuthority({ ...BASE, messageProvider })).toBe(true);
    },
  );

  it.each(["feishu", "telegram", "discord"])(
    "admits a non-owner channel turn only with scheduling enabled: %s",
    (messageProvider) => {
      const turn = { ...BASE, senderIsOwner: false, messageProvider };
      expect(shouldAdmitFreshChannelOwnerCronAuthority(turn)).toBe(false);
      expect(
        shouldAdmitFreshChannelOwnerCronAuthority({ ...turn, allowChannelScheduling: false }),
      ).toBe(false);
      expect(
        shouldAdmitFreshChannelOwnerCronAuthority({ ...turn, allowChannelScheduling: true }),
      ).toBe(true);
    },
  );

  it.each(["webchat", "cron", "heartbeat", "webhook", "sessions_send", "unknown-channel"])(
    "does not grant channel scheduling to internal or unknown sources: %s",
    (messageProvider) => {
      expect(
        shouldAdmitFreshChannelOwnerCronAuthority({
          ...BASE,
          senderIsOwner: false,
          messageProvider,
          allowChannelScheduling: true,
        }),
      ).toBe(false);
    },
  );

  it.each([
    { name: "non-owner", overrides: { senderIsOwner: false } },
    { name: "missing provider", overrides: { messageProvider: undefined } },
    { name: "missing sender", overrides: { senderId: undefined } },
    { name: "heartbeat", overrides: { isHeartbeat: true } },
    { name: "room event", overrides: { isRoomEvent: true } },
    { name: "continuation provenance", overrides: { inputProvenance: { kind: "continuation" } } },
    { name: "spawned session", overrides: { spawnedBy: "agent:parent" } },
    { name: "replayed turn", overrides: { suppressNextUserMessagePersistence: true } },
  ])("rejects $name", ({ overrides }) => {
    expect(shouldAdmitFreshChannelOwnerCronAuthority({ ...BASE, ...overrides })).toBe(false);
    if (overrides.senderIsOwner !== false) {
      expect(
        shouldAdmitFreshChannelOwnerCronAuthority({
          ...BASE,
          senderIsOwner: false,
          allowChannelScheduling: true,
          ...overrides,
        }),
      ).toBe(false);
    }
  });
});
