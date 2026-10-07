import { afterEach, describe, expect, it } from "vitest";
import { addSession } from "./bash-process-registry.js";
import { createProcessSessionFixture } from "./bash-process-registry.test-helpers.js";
import { resetProcessRegistryForTests } from "./bash-process-registry.test-support.js";
import { buildActiveProcessSessionRuntimeFacts } from "./runtime-facts-prompt.js";

describe("buildActiveProcessSessionRuntimeFacts", () => {
  afterEach(() => {
    resetProcessRegistryForTests();
  });

  it("returns undefined when the scope has no running background sessions", () => {
    expect(
      buildActiveProcessSessionRuntimeFacts({ scopeKey: "agent:main:session-1" }),
    ).toBeUndefined();
    expect(buildActiveProcessSessionRuntimeFacts({ scopeKey: undefined })).toBeUndefined();
  });

  it("renders only the sessions registered for the requested scope", () => {
    const active = createProcessSessionFixture({
      id: "sess-active",
      command: "sleep 600",
      backgrounded: true,
      pid: 1234,
      cwd: "/tmp/work",
      startedAt: 1_000,
    });
    active.scopeKey = "agent:main:session-1";
    addSession(active);
    const other = createProcessSessionFixture({
      id: "sess-other",
      command: "sleep 600",
      backgrounded: true,
    });
    other.scopeKey = "agent:main:session-2";
    addSession(other);

    const facts = buildActiveProcessSessionRuntimeFacts({
      scopeKey: "agent:main:session-1",
      now: 6_000,
    });

    expect(facts).toBe(
      ["Active exec sessions:", "- sess-active running pid=1234 cwd=/tmp/work :: sleep 600"].join(
        "\n",
      ),
    );
  });
});
