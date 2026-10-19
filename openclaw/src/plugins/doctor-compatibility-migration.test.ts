import { describe, expect, it } from "vitest";
import type { OpenClawConfig } from "../config/types.js";
import { applyPluginDoctorCompatibilityMigration } from "./doctor-compatibility-migration.js";

describe("plugin config repair isolation", () => {
  it("discards partial mutations when a plugin throws and permits the next owner", () => {
    const config: OpenClawConfig = {
      plugins: { entries: { broken: { config: { retained: 42 } } } },
    };
    const before = structuredClone(config);
    const failed = applyPluginDoctorCompatibilityMigration({
      pluginId: "broken",
      config,
      normalize: ({ cfg }) => {
        delete cfg.plugins!.entries!.broken;
        throw new Error("fixture config hook failure");
      },
    });
    expect(config).toEqual(before);
    expect(failed.config).toBe(config);
    expect(failed.changes).toEqual([]);
    expect(failed.warnings).toEqual([expect.stringContaining("fixture config hook failure")]);
    const healthy = applyPluginDoctorCompatibilityMigration({
      pluginId: "healthy",
      config: failed.config,
      normalize: ({ cfg }) => ({
        config: { ...cfg, gateway: { mode: "local" } },
        changes: ["Updated healthy owner"],
      }),
    });
    expect(healthy.config.plugins).toEqual(before.plugins);
    expect(healthy.config.gateway?.mode).toBe("local");
  });
});
