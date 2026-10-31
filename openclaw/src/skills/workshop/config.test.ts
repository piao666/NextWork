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
  });

  // 2026-10-31：分钟级调试档位依赖小数天不被截断（3 分钟 = 0.0020833… 天）。
  // 以前这里断言 `readInterval(2.7) === 2`（Math.trunc），那会把分钟档压成 0 = 关闭。
  it.each([2.7, 0.0020833333333333333, 0.003472222222222222, 1.5])(
    "keeps the fractional history scan interval %p days",
    (days) => {
      expect(readInterval(days)).toBe(days);
    },
  );

  it("falls back to disabled when the history scan interval is not a number", () => {
    expect(readInterval("3" as never)).toBe(0);
  });
});

function readInterval(historyScanIntervalDays: unknown): number {
  return resolveSkillWorkshopConfig({
    skills: { workshop: { autonomous: { historyScanIntervalDays } } },
  } as never).autonomous.historyScanIntervalDays;
}
