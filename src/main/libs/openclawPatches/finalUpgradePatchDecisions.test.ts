import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

import { expectCurrentOpenClawPatchMissing, expectPatchContains } from './patchTestUtils';

describe('final OpenClaw v2026.8.1 patch decisions', () => {
  test('carries aborted tool loop breaker because upstream generic loop detection is not enough', () => {
    expectPatchContains('openclaw-aborted-tool-loop-breaker.patch', [
      'ABORTED_TOOL_LOOP_CRITICAL_THRESHOLD',
      'detector: "aborted_tool_loop"',
      'sanitizeAbortedToolLoopHistory',
      'MAX_PRESERVED_ABORTED_TOOL_HISTORY_PAIRS',
    ]);
  });

  test('carries prompt segment fallback skip because derivePromptSegments is diagnostic-only', () => {
    expectPatchContains('openclaw-skip-derive-prompt-segments-deadloop.patch', [
      'Prompt segmentation is trace-only',
      'const promptSegments = runResult.meta?.promptSegments',
    ]);
  });

  test('carries subagent cleanup finalize best-effort handling for bundle runtime', () => {
    expectPatchContains('openclaw-subagent-cleanup-finalize-best-effort.patch', [
      'emitCompletionEndedHookBestEffort',
      'failed to emit subagent ended hook during cleanup',
      'GATEWAY_BUNDLE_BASENAME',
      './dist/${joined.slice(2)}',
    ]);
  });

  test('does not carry the Kimi K3 length-continuation patch because 8.1 handles length stops natively', () => {
    // 6.1 时代靠这个补丁去续写"被输出预算截断的 Kimi K3 回复"；8.1 的
    // isIncompleteTerminalAssistantTurn 已原生把 stopReason === "length"
    // （且没有任何可见输出）判定为 incomplete turn，覆盖了同一场景，
    // 所以补丁只留在 6.1 目录里，8.1 的 27 个补丁集不携带它。
    expectCurrentOpenClawPatchMissing('openclaw-kimi-k3-length-continuation.patch');

    const retiredPatch = fs.readFileSync(
      path.resolve('scripts', 'patches', 'v2026.6.1', 'openclaw-kimi-k3-length-continuation.patch'),
      'utf8',
    );
    // 补丁实体仍在 6.1 目录里留档（6.1 分支仍需要它），别被顺手删掉。
    expect(retiredPatch).toContain('DEFAULT_LENGTH_LIMITED_RETRY_LIMIT');
    expect(retiredPatch).toContain('resolveLengthLimitedRetryInstruction');
  });
});
