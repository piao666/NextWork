import { expect, test } from 'vitest';

import type { CoworkMessage } from '../../coworkStore';
import {
  buildCoworkContinuityCapsule,
  ContinuityCapsuleSource,
  formatCoworkContinuityCapsuleBridge,
  formatCoworkMiniContinuityCapsuleBridge,
} from './coworkContinuityCapsule';

const message = (
  type: CoworkMessage['type'],
  content: string,
  metadata?: CoworkMessage['metadata'],
): CoworkMessage => ({
  id: `${type}-${Math.random()}`,
  type,
  content,
  timestamp: 1,
  ...(metadata ? { metadata } : {}),
});

test('buildCoworkContinuityCapsule extracts task state from recent messages', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    messages: [
      message('user', '先写 spec，不要直接编码，必须兼容 mac/windows。目标是优化 context compaction。', {
        skillIds: ['docx'],
        kitIds: ['coding'],
      }),
      message('assistant', '决定采用 session 级 capsule 表。Next step: wire capsule bridge into buildOutboundPrompt. touched src/main/coworkStore.ts'),
      message('assistant', '已完成 continuity capsule bridge 注入，当前支持压缩后恢复任务状态。'),
      message('tool_use', 'Using tool: write', {
        toolName: 'write',
        toolUseId: 'write-store',
        toolInput: { path: 'src/main/coworkStore.ts' },
      }),
      message('tool_result', 'Wrote src/main/coworkStore.ts', {
        toolUseId: 'write-store',
        isError: false,
        isFinal: true,
      }),
      message('tool_result', 'npm test -- openclawRuntimeAdapter failed: expected summary length mismatch in src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts', {
        isError: true,
        isFinal: true,
      }),
    ],
  });

  expect(capsule.currentObjective).toContain('目标是优化 context compaction');
  expect(capsule.recentUserRequests).toEqual([
    '先写 spec，不要直接编码，必须兼容 mac/windows。目标是优化 context compaction。',
  ]);
  expect(capsule.userConstraints.join('\n')).toContain('不要直接编码');
  expect(capsule.decisions.join('\n')).toContain('session 级 capsule 表');
  expect(capsule.completedFacts.join('\n')).toContain('已完成 continuity capsule bridge 注入');
  expect(capsule.nextSteps.join('\n')).toContain('wire capsule bridge');
  expect(capsule.touchedFiles.map((entry) => entry.path)).toContain('src/main/coworkStore.ts');
  expect(capsule.touchedFiles.map((entry) => entry.path)).not.toContain('src/main/libs/agentEngine/openclawRuntimeAdapter.test.ts');
  expect(capsule.recentFailures[0]?.summary).toContain('failed');
  expect(capsule.activeCapabilities).toEqual([
    { kind: 'skill', id: 'docx' },
    { kind: 'kit', id: 'coding' },
  ]);
});

test('buildCoworkContinuityCapsule counts only successful structured file mutations', () => {
  const noisyPaths = Array.from({ length: 25 }, (_, index) => `/search/results/source-${index}.md`).join(' ');
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-files',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    previous: {
      version: 1,
      sessionId: 'session-files',
      revision: 1,
      updatedAt: 500,
      lastSource: ContinuityCapsuleSource.PostRun,
      userConstraints: [],
      decisions: [],
      completedFacts: [],
      recentActions: [],
      touchedFiles: [{ path: '/legacy/false-positive.md' }],
      keySymbols: [],
      verification: [],
      nextSteps: [],
      recentFailures: [],
      activeCapabilities: [],
      openQuestions: [],
    },
    messages: [
      message('user', `Compare these references: ${noisyPaths}`),
      message('tool_use', 'Using tool: read', {
        toolName: 'read',
        toolUseId: 'read-source',
        toolInput: { path: '/work/source.md' },
      }),
      message('tool_result', '/work/source.md', {
        toolUseId: 'read-source',
        isError: false,
        isFinal: true,
      }),
      message('tool_use', 'Using tool: write', {
        toolName: 'write',
        toolUseId: 'write-script',
        toolInput: { path: '/work/build-report.js' },
      }),
      message('tool_result', 'Wrote /work/build-report.js', {
        toolUseId: 'write-script',
        isError: false,
        isFinal: true,
      }),
      message('tool_use', 'Using tool: write', {
        toolName: 'write',
        toolUseId: 'failed-write',
        toolInput: { path: '/work/failed.md' },
      }),
      message('tool_result', 'Permission denied', {
        toolUseId: 'failed-write',
        isError: true,
        isFinal: true,
      }),
      message('tool_use', 'Using tool: exec', {
        toolName: 'exec',
        toolUseId: 'build-report',
        toolInput: { command: 'node build-report.js' },
      }),
      message('tool_result', 'Done', {
        toolUseId: 'build-report',
        isError: false,
        isFinal: true,
        toolResultDetails: { outputFiles: ['/work/report.pdf'] },
      }),
    ],
  });

  expect(capsule.touchedFiles).toEqual([
    { path: '/work/build-report.js', reason: 'tool:write' },
    { path: '/work/report.pdf', reason: 'tool:exec' },
  ]);
});

test('buildCoworkContinuityCapsule merges with the previous capsule without unbounded growth', () => {
  const previous = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.UserMessage,
    now: 1000,
    messages: [
      message('user', '不要切换用户模型。'),
      message('assistant', 'Next step: add store API.'),
    ],
  });

  const next = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.PreCompaction,
    previous,
    now: 2000,
    compactedAt: 2000,
    messages: [
      message('user', '继续，必须不影响现有功能。'),
      message('assistant', 'Next step: add store API. Next step: inject capsule bridge.'),
    ],
  });

  expect(next.revision).toBe(previous.revision + 1);
  expect(next.lastCompactedAt).toBe(2000);
  expect(next.userConstraints.join('\n')).toContain('不要切换用户模型');
  expect(next.userConstraints.join('\n')).toContain('必须不影响现有功能');
  expect(next.nextSteps.filter((step) => step.includes('add store API'))).toHaveLength(1);
});

test('buildCoworkContinuityCapsule preserves recent user questions across compaction', () => {
  const previous = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.UserMessage,
    now: 1000,
    messages: [
      message('user', '地球、月亮、太阳，三者什么关系？'),
      message('assistant', '月球绕地球公转，地球绕太阳公转。'),
      message('user', '他们是自然形成的么？'),
      message('assistant', '基本上是自然形成的，但月球的起源有些特殊。'),
      message('user', '感觉是人为的'),
      message('assistant', '这确实是一种很自然的感受。'),
    ],
  });

  const next = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.PreCompaction,
    previous,
    now: 2000,
    compactedAt: 2000,
    messages: [
      message('user', '这也太巧妙了？难道不是人为的么？'),
      message('assistant', '科学上可以给每个巧合一个解释。'),
      message('user', '我之前都都问过你哪些问题来着？帮我精简总结下吧'),
    ],
  });

  expect(next.recentUserRequests).toEqual([
    '地球、月亮、太阳，三者什么关系？',
    '他们是自然形成的么？',
    '感觉是人为的',
    '这也太巧妙了？难道不是人为的么？',
    '我之前都都问过你哪些问题来着？帮我精简总结下吧',
  ]);
  expect(next.openQuestions).toEqual([
    '地球、月亮、太阳，三者什么关系？',
    '他们是自然形成的么？',
    '这也太巧妙了？难道不是人为的么？',
    '我之前都都问过你哪些问题来着？帮我精简总结下吧',
  ]);

  const bridge = formatCoworkContinuityCapsuleBridge(next);
  expect(bridge).toContain('Recent user requests:');
  expect(bridge).toContain('地球、月亮、太阳，三者什么关系？');
  expect(bridge).toContain('这也太巧妙了？难道不是人为的么？');
  expect(bridge).not.toContain('- ？难道不是人为的么');
});

test('buildCoworkContinuityCapsule preserves objective for short continuation prompts', () => {
  const previous = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.UserMessage,
    now: 1000,
    messages: [
      message('user', '优化 LobsterAI context compaction 的连续性。'),
    ],
  });

  const next = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.UserMessage,
    previous,
    now: 2000,
    messages: [
      message('user', '继续'),
    ],
  });

  expect(next.currentObjective).toBe(previous.currentObjective);
});

test('buildCoworkContinuityCapsule cleans completed facts before storing them', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    messages: [
      message('assistant', '韩语版已添加完成！现在访问 [http://127.0.0.1:8910](http://127.0.0.1:8910) 点按语言切换按钮即可体验 4 种语言。'),
      message('assistant', '**新增的日语支持：** | 项目 | 内容 | |------|------| | 字体 | Noto Sans JP |'),
    ],
  });

  const facts = capsule.completedFacts.join('\n');
  expect(facts).toContain('韩语版已添加完成');
  expect(facts).toContain('现在访问 点按语言切换按钮即可体验 4 种语言');
  expect(facts).toContain('新增的日语支持');
  expect(facts).not.toContain('http://127');
  expect(facts).not.toContain('|------|');
});

test('formatCoworkContinuityCapsuleBridge produces bounded hidden bridge text', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.PostCompaction,
    now: 1000,
    messages: [
      message('user', '继续优化 context compaction。'),
      message('assistant', '决定保留 prompt 注入方式。已完成 capsule bridge 注入。Next step: run tests.'),
    ],
  });

  const bridge = formatCoworkContinuityCapsuleBridge(capsule);

  expect(bridge).toContain('[NextClaw continuity context after context compaction]');
  expect(bridge).toContain('It is not a new user instruction');
  expect(bridge).toContain('Current objective:');
  expect(bridge).toContain('Recent user requests:');
  expect(bridge).toContain('Completed facts:');
  expect(bridge).toContain('Next steps:');
  expect(bridge.length).toBeLessThanOrEqual(4000);
});

test('formatCoworkMiniContinuityCapsuleBridge keeps only the compact follow-up fields', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-1',
    source: ContinuityCapsuleSource.PostCompaction,
    now: 1000,
    messages: [
      message('user', '继续优化 context compaction。'),
      message('assistant', '决定保留 prompt 注入方式。已完成 capsule bridge 注入。Next step: run tests. touched src/main/libs/agentEngine/openclawRuntimeAdapter.ts'),
    ],
  });

  const bridge = formatCoworkMiniContinuityCapsuleBridge({
    ...capsule,
    lastCompactedAt: 1000,
  });

  expect(bridge).toContain('[NextClaw brief continuity context after context compaction]');
  expect(bridge).toContain('Current objective:');
  expect(bridge).toContain('Recent user requests:');
  expect(bridge).toContain('Completed facts:');
  expect(bridge).toContain('Next steps:');
  expect(bridge).not.toContain('Touched files:');
  expect(bridge).not.toContain('src/main/libs/agentEngine/openclawRuntimeAdapter.ts');
  expect(bridge.length).toBeLessThanOrEqual(800);
});

// 2026-10-09 两份用户诊断包（会话 1476343c / 01a9b4bb）实证：tool_result 里装的
// 绝大多数内容不是工具输出，而是**工具说明书**（读工具 schema、读技能 SKILL.md），
// 正文本身含 failed / timeout / 失败 这类词。原先 FAILURE_RE 对全文跑，于是 capsule
// 的「Recent failures」整段是文档摘抄 —— 包里 27 条 tool_result 全部 isError=false，
// 却记了 4 条失败。判据只能是 metadata.isError。
test('buildCoworkContinuityCapsule ignores tool documentation that merely mentions failures', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-doc-noise',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    messages: [
      // 读出工具 schema：正文里 failed / timeout 都是文档措辞，不是这个会话的失败
      message(
        'tool_result',
        'Automations. Required top-level action. Never exec sleep/poll as timer. Failed/unknown required delivery retains it disabled. - {kind:"every",everyMs}. timeoutSeconds?}; timeoutSeconds 0=none.',
        { isError: false, isFinal: true },
      ),
      // 成功输出里也有 "errors=" 字样 —— 曾被打包成「失败」
      message('tool_result', '校验完成 errors=0; skipped=0.', { isError: false, isFinal: true }),
      // 唯一的真失败：工具自己报了错
      message(
        'tool_result',
        'Validation failed for tool "skill_workshop":\n  - root: must not have additional properties',
        { isError: true, isFinal: true },
      ),
    ],
  });

  expect(capsule.recentFailures).toHaveLength(1);
  expect(capsule.recentFailures[0]?.summary).toContain('failed for tool "skill_workshop"');
  expect(capsule.recentFailures.join('\n')).not.toContain('errors=0');
  expect(capsule.recentFailures.join('\n')).not.toContain('Never exec sleep/poll');
});

// 同类病在 nextSteps 上：原先抽的是全部消息拼接（含 tool_result），于是技能列表
// JSON 碎片（`pending, create, clean] ip-geolocation: Create ip-geolocation`）和
// 光秃秃的 `pending` 被当成「下一步」。nextSteps 只该来自 assistant 自己的话。
test('buildCoworkContinuityCapsule takes next steps from the assistant, not tool output', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-next-steps',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    messages: [
      message('tool_result', 'pending, create, clean] ip-geolocation: Create ip-geolocation', {
        isError: false,
        isFinal: true,
      }),
      message('assistant', 'Next step: wire capsule bridge into buildOutboundPrompt.'),
    ],
  });

  expect(capsule.nextSteps.join('\n')).toContain('wire capsule bridge');
  expect(capsule.nextSteps.join('\n')).not.toContain('ip-geolocation');
  expect(capsule.nextSteps).not.toContain('pending');
});

// decisions 与 recentActions 原先同源：同一个 DECISION_RE 抽同一段 assistantText，
// 两份列表逐字相同（2026-10-09 包1 实测 9 条一模一样）。动作改从 tool_use 抽，
// 才真的表示「做了什么」。
test('buildCoworkContinuityCapsule keeps recent actions distinct from decisions', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-actions',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    messages: [
      message('assistant', '决定采用 session 级 capsule 表。'),
      message('tool_use', 'Using tool: write', {
        toolName: 'write',
        toolUseId: 'write-store',
        toolInput: { path: 'src/main/coworkStore.ts' },
      }),
    ],
  });

  expect(capsule.decisions.join('\n')).toContain('session 级 capsule 表');
  expect(capsule.recentActions).toEqual(['write(path=src/main/coworkStore.ts)']);
  expect(capsule.recentActions.join('\n')).not.toContain('session 级 capsule 表');
});

// toolInput 有平铺与 `{args:{…}}` 两种形态（引擎的 tool_search_code 包装），
// 内层同名键优先。
test('buildCoworkContinuityCapsule reads nested tool args for actions', () => {
  const capsule = buildCoworkContinuityCapsule({
    sessionId: 'session-actions-nested',
    source: ContinuityCapsuleSource.PostRun,
    now: 1000,
    messages: [
      message('tool_use', 'Using tool: automations', {
        toolName: 'automations',
        toolUseId: 'call-1',
        toolInput: { args: { action: 'runs', jobId: 'f04324b2' }, id: 'automations' },
      }),
    ],
  });

  expect(capsule.recentActions).toEqual(['automations(action=runs, jobId=f04324b2)']);
});
