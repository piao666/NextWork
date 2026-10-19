import { afterEach, expect, it, vi } from "vitest";
import {
  clearHealthChecksForTest,
  HealthCheckRegistrationError,
  listExtensionHealthChecksForDoctor,
  registerHealthCheck,
} from "./health-check-registry.js";
import type { HealthCheckContext, HealthFinding } from "./health-checks.js";
import { collectPluginHealthAvailability } from "./plugin-health-availability.js";

afterEach(clearHealthChecksForTest);

it("quarantines stale callbacks for one invocation and restores them when the owner recovers", async () => {
  const detect = vi.fn().mockResolvedValue([]);
  const repair = vi.fn();
  registerHealthCheck({
    id: "fixture/health",
    kind: "plugin",
    source: "fixture",
    description: "fixture",
    detect,
    repair,
  });
  const findings: HealthFinding[] = [];
  collectPluginHealthAvailability(findings, "fixture", () => {
    throw new Error("missing doctor API");
  });
  const [unavailable] = listExtensionHealthChecksForDoctor([], findings);
  expect(await unavailable.detect({} as HealthCheckContext)).toEqual([
    expect.objectContaining({ severity: "warning", source: "fixture" }),
  ]);
  expect(unavailable.repair).toBeUndefined();
  expect(detect).not.toHaveBeenCalled();
  expect(listExtensionHealthChecksForDoctor([])[0].detect).toBe(detect);
});

it("keeps duplicate registration errors fatal", () => {
  expect(() =>
    collectPluginHealthAvailability([], "fixture", () => {
      throw new HealthCheckRegistrationError("core/doctor/reserved");
    }),
  ).toThrow(HealthCheckRegistrationError);
});
