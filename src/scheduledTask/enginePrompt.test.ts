import { expect, test } from 'vitest';

import { buildScheduledTaskEnginePrompt } from './enginePrompt';

test('openclaw prompt points scheduled task requests to the native automations tool', () => {
  const prompt = buildScheduledTaskEnginePrompt();

  expect(prompt).toMatch(/native `automations` tool/i);
  expect(prompt).not.toMatch(/\bcron\b/i);
  expect(prompt).toMatch(/active conversation context/i);
  expect(prompt).toMatch(/follow the current tool schema/i);
  expect(prompt).toMatch(/one-time schedules .*future iso 8601 timestamp with an explicit timezone offset/i);
  expect(prompt).toMatch(/channel delivery is configured.*sessionTarget: "isolated"/i);
  expect(prompt).toMatch(/do not use channel-specific reminder helpers, wrapper payloads, `sessions_spawn`, subagents, shell `sleep`/i);
  expect(prompt).toMatch(/if native `automations` is unavailable or the operation fails/i);

  // Message delivery guard for cron sessions
  expect(prompt).toMatch(/output the result as plain text/i);
  expect(prompt).toMatch(/automation system handles configured delivery/i);
  expect(prompt).toMatch(/do not call the `message` tool/i);
  expect(prompt).not.toMatch(/锛|閫|绔|瀹/);
});

test('scheduled task prompt always uses the openclaw instructions', () => {
  const prompt = buildScheduledTaskEnginePrompt();

  expect(prompt).not.toMatch(/switch the agent engine/i);
  expect(prompt).not.toMatch(/do not attempt to create, update, list, enable, disable, or delete scheduled tasks/i);
});
