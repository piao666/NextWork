import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_AVAILABILITY_POLICY } from "../plugins/runtime-degraded-state.js";

const mocks = vi.hoisted(() => ({ converge: vi.fn(), verify: vi.fn() }));
vi.mock("./doctor/shared/startup-plugin-convergence-plan.js", () => ({
  planStartupPluginConvergence: async () => ({ required: true, installRecords: {} }),
}));
vi.mock("../cli/update-cli/post-core-plugin-convergence.js", () => ({
  runPostCorePluginConvergence: mocks.converge,
}));
vi.mock("../cli/update-cli/active-plugin-payload-validation.js", () => ({
  runActivePluginPayloadSmokeCheck: mocks.verify,
}));
vi.mock("../../packages/terminal-core/src/note.js", () => ({ note: vi.fn() }));

const { runStartupUpgradeConvergence, refreshStartupPluginQuarantine } =
  await import("./doctor-config-preflight-plugin-verification.js");

describe("configured plugin availability at startup", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["memory-tencentdb", "another-plugin"])(
    "retains config and quarantines %s after update and peer-link repair failures",
    async (pluginId) => {
      const cfg = { plugins: { entries: { [pluginId]: { enabled: true, config: { keep: 42 } } } } };
      const before = structuredClone(cfg);
      mocks.converge.mockResolvedValue({
        changes: [],
        warnings: [
          {
            pluginId,
            reason: "package repair failed",
            message: "Failed to update plugin",
            guidance: [],
          },
        ],
        smokeFailures: [
          {
            pluginId,
            reason: "missing-openclaw-peer-link",
            detail: "missing host link",
            installPath: "/plugins/broken",
          },
        ],
      });
      const result = await runStartupUpgradeConvergence({ cfg, env: {} });
      expect(result.warnings).toEqual(["Failed to update plugin"]);
      expect(result.quarantinedPlugins).toEqual([
        expect.objectContaining({ pluginId, state: PLUGIN_AVAILABILITY_POLICY.state }),
      ]);
      expect(cfg).toEqual(before);
    },
  );

  it("keeps a pathless installed record unavailable across a current checkpoint", async () => {
    mocks.verify.mockResolvedValue({
      failures: [
        { pluginId: "pathless", reason: "missing-install-path", detail: "Install path missing" },
      ],
    });
    const result = await refreshStartupPluginQuarantine({
      cfg: { plugins: { entries: { pathless: { enabled: true } } } },
      env: {},
    });
    expect(result.quarantinedPlugins).toEqual([
      expect.objectContaining({ pluginId: "pathless", state: PLUGIN_AVAILABILITY_POLICY.state }),
    ]);
    expect(mocks.converge).not.toHaveBeenCalled();
  });

  it("does not turn an unexpected convergence exception into a successful boot", async () => {
    mocks.converge.mockRejectedValue(new Error("state database is unreadable"));
    await expect(runStartupUpgradeConvergence({ cfg: {}, env: {} })).rejects.toThrow(
      "state database is unreadable",
    );
  });
});
