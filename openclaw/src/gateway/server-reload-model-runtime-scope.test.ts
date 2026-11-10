import { describe, expect, it } from "vitest";
import { resolveReloadAgentIds } from "./server-reload-model-runtime-scope.js";

describe("prepared model runtime reload scope", () => {
  it("collects normalized agent ids from agent-entry-local paths", () => {
    expect(
      resolveReloadAgentIds(["agents.entries.Alpha.model", "agents.entries.beta.name"]),
    ).toEqual(new Set(["alpha", "beta"]));
  });

  it("ignores machine-managed metadata beside an agent-local path", () => {
    expect(resolveReloadAgentIds(["agents.entries.alpha.model", "meta.lastTouchedAt"])).toEqual(
      new Set(["alpha"]),
    );
  });

  it.each([
    [[]],
    [["agents.entries"]],
    [["agents.entries.alpha.model", "models.providers.openai.api"]],
  ])("falls back to full refresh for an unbounded path set: %j", (paths) => {
    expect(resolveReloadAgentIds(paths)).toBeUndefined();
  });

  // 2026-11-02 field incidents (NextWork twin publication): a config write that
  // touches only model-runtime-irrelevant paths must resolve to a scoped
  // refresh, never a full one. A full refresh superseded every published
  // plugin generation and failed unrelated in-flight turns with
  // "prepared model runtime plugin generation was superseded".
  it.each([
    // 11:29:20 reload — sessionStore-only write (app↔engine ownership churn).
    [["agents.defaults.sessionStore"]],
    [["agents.defaults.sessionStore.agentId"]],
    // 11:29:14 reload — a new twin entry beside the sessionStore churn.
    [
      [
        "agents.defaults.sessionStore",
        "agents.entries.twin-f137a53c-7f89-45b9-bc03-0bae88c10eb4",
      ],
    ],
    // 20:49:51 reload — twin entry + its distilled skill entry + sessionStore.
    [
      [
        "agents.defaults.sessionStore",
        "agents.entries.twin-3427aa99-d903-484a-b30d-d9d8faf81730",
        "skills.entries.distilled-twin-3427aa99-d903-484a-b30d-d9d8faf81730-skill-01",
      ],
    ],
    [["skills.entries.distilled-twin-x-skill-01"], ["session.store"], ["meta"]],
  ])(
    "keeps model-runtime-irrelevant paths out of the full-refresh trigger: %j",
    (paths) => {
      const scope = resolveReloadAgentIds(paths as string[]);
      expect(scope).toBeDefined();
      // Entry-local changes scope to their agents; irrelevant-only changes
      // resolve to an empty scope (stamp-advance refresh, nothing superseded).
      expect(scope!.size).toBeLessThanOrEqual(1);
    },
  );

  it("resolves an empty scope when every changed path is model-runtime-irrelevant", () => {
    expect(resolveReloadAgentIds(["agents.defaults.sessionStore", "skills.entries.x"])).toEqual(
      new Set(),
    );
  });

  it("still scopes an irrelevant path beside agent-entry changes", () => {
    expect(
      resolveReloadAgentIds([
        "agents.defaults.sessionStore",
        "agents.entries.twin-a",
        "skills.entries.anything",
      ]),
    ).toEqual(new Set(["twin-a"]));
  });

  it("still full-refreshes for model-runtime-relevant defaults", () => {
    expect(resolveReloadAgentIds(["agents.defaults.model.primary"])).toBeUndefined();
    expect(resolveReloadAgentIds(["agents.defaults.sandbox.mode"])).toBeUndefined();
    expect(resolveReloadAgentIds(["models.providers.openai.apiKey"])).toBeUndefined();
  });
});
