// Proves isolated cron/hook runs carry the published Gateway plugin generation
// into embedded execution instead of rebuilding metadata per run (#125596 family).
import { describe, expect, it, vi } from "vitest";
import { createDeferred } from "../../../test/helpers/promise.js";
import {
  getPreparedModelRuntimePluginGeneration,
  getPreparedModelRuntimeBorrowedSnapshot,
} from "../../agents/prepared-model-runtime-generation-scope.js";
import type { PreparedModelRuntimePluginGeneration } from "../../agents/prepared-model-runtime.types.js";
import { createPluginMetadataSnapshot } from "../../config/plugin-auto-enable.test-helpers.js";
import { createEmptyPluginRegistry } from "../../plugins/registry-empty.js";
import { makeIsolatedAgentParamsFixture } from "./job-fixtures.js";
import { setupRunCronIsolatedAgentTurnSuite } from "./run.suite-helpers.js";
import {
  loadRunCronIsolatedAgentTurn,
  mockRunCronFallbackPassthrough,
  runEmbeddedAgentMock,
  acquirePreparedModelRuntimeMock,
  loadPublishedReplyDispatchRuntimeMock,
  loadModelCatalogOwnerMock,
  resolveAgentConfigMock,
} from "./run.test-harness.js";

const preparedRuntimeMocks = {
  acquireRuntime: acquirePreparedModelRuntimeMock,
  loadDispatchRuntime: loadPublishedReplyDispatchRuntimeMock,
};

const { PreparedModelRuntimeOwnerNotPublishedError } = await vi.importActual<
  typeof import("../../agents/prepared-model-runtime.errors.js")
>("../../agents/prepared-model-runtime.errors.js");

const runCronIsolatedAgentTurn = await loadRunCronIsolatedAgentTurn();

describe("runCronIsolatedAgentTurn plugin generation carry", () => {
  setupRunCronIsolatedAgentTurnSuite();

  it("admits the published generation and keeps it active through embedded execution", async () => {
    const config = {
      agents: { entries: { default: { thinkingDefault: "high" as const } } },
    };
    const metadataSnapshot = createPluginMetadataSnapshot({
      config,
      manifestRegistry: { plugins: [], diagnostics: [] },
    });
    const pluginGeneration = {
      configuredCatalogEntries: [],
      inlineProviderModels: [],
      pluginMetadataSnapshot: metadataSnapshot,
    } satisfies PreparedModelRuntimePluginGeneration;
    const { resolveAgentConfig } = await vi.importActual<
      typeof import("../../agents/agent-scope-config.js")
    >("../../agents/agent-scope-config.js");
    resolveAgentConfigMock.mockImplementation(resolveAgentConfig);
    loadModelCatalogOwnerMock.mockResolvedValue({
      agentId: "default",
      agentDir: "/tmp/dispatch-agent-dir",
      workspaceDir: "/tmp/workspace",
      config,
      metadataSnapshot,
      modelCatalog: { entries: [], routeVariants: [] },
    });
    preparedRuntimeMocks.loadDispatchRuntime.mockResolvedValue({
      agentId: "default",
      agentDir: "/tmp/dispatch-agent-dir",
      workspaceDir: "/tmp/dispatch-workspace",
      config,
      pluginGeneration,
    });
    const release = vi.fn();
    const selectedGeneration = {
      ...pluginGeneration,
      pluginRegistry: createEmptyPluginRegistry(),
    };
    preparedRuntimeMocks.acquireRuntime.mockResolvedValue({
      snapshot: { config, metadataSnapshot, pluginRegistry: selectedGeneration.pluginRegistry },
      pluginGeneration: selectedGeneration,
      release,
    });
    mockRunCronFallbackPassthrough();
    const afterRun = createDeferred();
    let borrowedAfterClose: Promise<unknown> | undefined;
    let embeddedRunGeneration: unknown = "not-captured";
    runEmbeddedAgentMock.mockImplementation(async (params) => {
      expect(params.config).toEqual(preparedRuntimeMocks.acquireRuntime.mock.calls[0]?.[0].config);
      embeddedRunGeneration = getPreparedModelRuntimePluginGeneration();
      borrowedAfterClose = afterRun.promise.then(() =>
        getPreparedModelRuntimeBorrowedSnapshot(selectedGeneration),
      );
      return { payloads: [{ text: "test output" }], meta: { agentMeta: {} } };
    });

    const result = await runCronIsolatedAgentTurn(
      makeIsolatedAgentParamsFixture({ cfg: config, agentId: "default" }),
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe("ok");
    const dispatchAdmission = preparedRuntimeMocks.loadDispatchRuntime.mock.calls[0]?.[0] as {
      abortSignal: AbortSignal;
    };
    expect(dispatchAdmission).toMatchObject({ agentId: "default", abortSignal: expect.anything() });
    expect(preparedRuntimeMocks.acquireRuntime).toHaveBeenCalledWith(
      {
        config: {
          agents: {
            entries: config.agents.entries,
            defaults: { thinkingDefault: "high" },
          },
        },
        agentId: "default",
        agentDir: "/tmp/dispatch-agent-dir",
        allowGatewaySubagentBinding: true,
        workspaceDir: "/tmp/workspace",
        runtimePluginSelections: [
          { provider: "openai", modelId: "gpt-5.4", agentId: "default" },
          { provider: "openai", modelId: "gpt-5.6-sol", agentId: "default" },
        ],
      },
      { catalogMode: "static", pluginGeneration, abortSignal: dispatchAdmission.abortSignal },
    );
    expect(embeddedRunGeneration === selectedGeneration).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    afterRun.resolve();
    await expect(borrowedAfterClose).resolves.toBeUndefined();
    expect(getPreparedModelRuntimePluginGeneration()).toBeUndefined();
  });

  it("prepares a standalone generation when no Gateway publication exists", async () => {
    preparedRuntimeMocks.loadDispatchRuntime.mockResolvedValue(undefined);
    mockRunCronFallbackPassthrough();
    let embeddedRunGeneration: unknown = "not-captured";
    runEmbeddedAgentMock.mockImplementation(async () => {
      embeddedRunGeneration = getPreparedModelRuntimePluginGeneration();
      return { payloads: [{ text: "test output" }], meta: { agentMeta: {} } };
    });

    await expect(runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture())).resolves.toMatchObject(
      { status: "ok" },
    );
    expect(preparedRuntimeMocks.acquireRuntime).toHaveBeenCalledOnce();
    expect(embeddedRunGeneration).toBeDefined();
  });

  it("rejects preparation when the published owner is unavailable", async () => {
    preparedRuntimeMocks.loadDispatchRuntime.mockRejectedValue(
      new PreparedModelRuntimeOwnerNotPublishedError("owner not published"),
    );

    await expect(runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture())).rejects.toThrow(
      "owner not published",
    );
    expect(preparedRuntimeMocks.acquireRuntime).not.toHaveBeenCalled();
  });

  it("retries lease admission against the current owner when the pinned generation was superseded", async () => {
    // 复现 2026-09-27 的线上事故：配置同步（reason=server-models-updated，用户放开模型）
    // 在「读到世代快照」和「申请租约」之间换掉了插件世代。第一次申请带着已过期的世代被拒，
    // 应当不带世代重试一次并成功，而不是把整轮 run 判死。
    const config = {
      agents: { entries: { default: { thinkingDefault: "high" as const } } },
    };
    const metadataSnapshot = createPluginMetadataSnapshot({
      config,
      manifestRegistry: { plugins: [], diagnostics: [] },
    });
    const pluginGeneration = {
      configuredCatalogEntries: [],
      inlineProviderModels: [],
      pluginMetadataSnapshot: metadataSnapshot,
    } satisfies PreparedModelRuntimePluginGeneration;
    const { resolveAgentConfig } = await vi.importActual<
      typeof import("../../agents/agent-scope-config.js")
    >("../../agents/agent-scope-config.js");
    resolveAgentConfigMock.mockImplementation(resolveAgentConfig);
    loadModelCatalogOwnerMock.mockResolvedValue({
      agentId: "default",
      agentDir: "/tmp/dispatch-agent-dir",
      workspaceDir: "/tmp/workspace",
      config,
      metadataSnapshot,
      modelCatalog: { entries: [], routeVariants: [] },
    });
    preparedRuntimeMocks.loadDispatchRuntime.mockResolvedValue({
      agentId: "default",
      agentDir: "/tmp/dispatch-agent-dir",
      workspaceDir: "/tmp/dispatch-workspace",
      config,
      pluginGeneration,
    });
    const release = vi.fn();
    preparedRuntimeMocks.acquireRuntime
      .mockRejectedValueOnce(
        new PreparedModelRuntimeOwnerNotPublishedError(
          "prepared model runtime plugin generation was superseded for /tmp/dispatch-agent-dir",
        ),
      )
      .mockResolvedValueOnce({
        snapshot: { config, metadataSnapshot, pluginRegistry: createEmptyPluginRegistry() },
        pluginGeneration: { ...pluginGeneration, pluginRegistry: createEmptyPluginRegistry() },
        release,
      });
    mockRunCronFallbackPassthrough();
    runEmbeddedAgentMock.mockResolvedValue({
      payloads: [{ text: "test output" }],
      meta: { agentMeta: {} },
    });

    await expect(
      runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture({ cfg: config, agentId: "default" })),
    ).resolves.toMatchObject({ status: "ok" });
    // 恰好两次：带世代的一次 + 不带世代的一次重试。
    expect(preparedRuntimeMocks.acquireRuntime).toHaveBeenCalledTimes(2);
    const retryOptions = preparedRuntimeMocks.acquireRuntime.mock.calls[1]?.[1] as Record<
      string,
      unknown
    >;
    // 重试必须丢掉被取代的世代，并回落到 catalog 元数据快照，否则 lease 会原样再拒一次。
    expect(retryOptions).not.toHaveProperty("pluginGeneration");
    expect(retryOptions.pluginMetadataSnapshot).toBe(metadataSnapshot);
    expect(release).toHaveBeenCalledOnce();
  });

  it("fails honestly when the generation is still superseded on retry", async () => {
    // 换代尚未提交时两次都该失败 —— 重试只有一次，不允许等待或死循环。
    preparedRuntimeMocks.loadDispatchRuntime.mockResolvedValue(undefined);
    preparedRuntimeMocks.acquireRuntime.mockRejectedValue(
      new PreparedModelRuntimeOwnerNotPublishedError("superseded again"),
    );
    mockRunCronFallbackPassthrough();

    // publishedRuntime 为空时没有可陈旧的世代，重试无从谈起：原样抛且不申请租约。
    await expect(runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture())).rejects.toThrow(
      "superseded again",
    );
    expect(preparedRuntimeMocks.acquireRuntime).toHaveBeenCalledTimes(1);
  });

  it("releases the prepared lease when continuation initialization fails", async () => {
    const state = await import("./run-session-state.js");
    const initialize = vi.spyOn(state, "createCronRunContinuationSession").mockReturnValue({
      initialize: async () => {
        throw new Error("continuation fixture failed");
      },
      sync: async () => {},
      setCliExecutionProvider: async () => {},
      seal: async () => {},
    });
    const release = vi.fn();
    preparedRuntimeMocks.acquireRuntime.mockResolvedValue({
      snapshot: { pluginRegistry: createEmptyPluginRegistry() },
      release,
    });
    try {
      await expect(runCronIsolatedAgentTurn(makeIsolatedAgentParamsFixture())).rejects.toThrow(
        "continuation fixture failed",
      );
      expect(release).toHaveBeenCalledOnce();
    } finally {
      initialize.mockRestore();
    }
  });
});
