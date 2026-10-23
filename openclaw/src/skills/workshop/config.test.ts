import { describe, expect, it } from "vitest";
import { resolveSkillWorkshopConfig } from "./config.js";

describe("resolveSkillWorkshopConfig", () => {
  it("defaults autonomous learning to auto", () => {
    expect(resolveSkillWorkshopConfig().autonomous.mode).toBe("auto");
  });

  it.each(["off", "propose", "auto"] as const)("reads autonomous mode %s", (mode) => {
    expect(
      resolveSkillWorkshopConfig({ skills: { workshop: { autonomous: { mode } } } }).autonomous
        .mode,
    ).toBe(mode);
  });

  it("does not read the retired boolean key at runtime", () => {
    expect(
      resolveSkillWorkshopConfig({
        skills: { workshop: { autonomous: { enabled: false } } },
      } as never).autonomous.mode,
    ).toBe("auto");
  });

  it("defaults the history scan interval to disabled", () => {
    expect(resolveSkillWorkshopConfig().autonomous.historyScanIntervalDays).toBe(0);
  });

  it.each([1, 3, 7, 30])("reads a history scan interval of %i days", (days) => {
    expect(readInterval(days)).toBe(days);
  });

  it("clamps out-of-range history scan intervals", () => {
    expect(readInterval(-5)).toBe(0);
    expect(readInterval(31)).toBe(30);
    expect(readInterval(2.7)).toBe(2);
  });

  it("falls back to disabled when the history scan interval is not a number", () => {
    expect(readInterval("3" as never)).toBe(0);
  });
});

function readInterval(historyScanIntervalDays: unknown): number {
  return resolveSkillWorkshopConfig({
    skills: { workshop: { autonomous: { historyScanIntervalDays } } },
  } as never).autonomous.historyScanIntervalDays;
}
