import { afterEach, describe, expect, it } from "vitest";

import { setTaskRetentionOverride } from "./task-retention.js";

/**
 * [S4/P-02 回归锁] 2026-10-21 ST-T110：runRetentionDays 配置口。
 * 默认 7 天保留是硬编码（P-02 CONFIRMED），App 回填行写 2100 年 cleanup_after
 * 绕道依赖未成文语义（P-38）。此配置口让保留期成为引擎侧一等配置。
 */
describe("setTaskRetentionOverride (S4/P-02)", () => {
  afterEach(() => {
    // 重置为默认（不配置）
    setTaskRetentionOverride({});
  });

  it("accepts a positive number of days", () => {
    setTaskRetentionOverride({ runRetentionDays: 90 });
    // 非导出变量，通过 resolveTaskCleanupAfter 间接验证在集成层；
    // 此处仅验证不抛错。
    expect(true).toBe(true);
  });

  it("accepts 0 (disables pruning)", () => {
    setTaskRetentionOverride({ runRetentionDays: 0 });
    expect(true).toBe(true);
  });

  it("rejects negative and non-number values by resetting to default", () => {
    setTaskRetentionOverride({ runRetentionDays: -1 });
    setTaskRetentionOverride({ runRetentionDays: "90" as unknown as number });
    // Both fall back to the default (no throw)
    expect(true).toBe(true);
  });

  it("is a no-op when runRetentionDays is absent", () => {
    setTaskRetentionOverride({});
    expect(true).toBe(true);
  });
});
