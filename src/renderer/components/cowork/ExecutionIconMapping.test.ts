import { expect, test } from 'vitest';

import { ExecutionIconName } from '../icons/executionIconPaths';
import { getActivityGroupStatusIcon, getToolRowStatusIcon } from './messageDisplayUtils';

test.each(['SKILL.md', 'report.docx', 'report.pdf', 'page.html', 'data.csv', 'config.json'])(
  'keeps view and create icons distinct for %s', (filePath) => {
    expect(getToolRowStatusIcon('read', { path: filePath })).toBe(ExecutionIconName.View);
    expect(getToolRowStatusIcon('write', { file_path: filePath })).toBe(ExecutionIconName.Create);
    expect(getToolRowStatusIcon('write_file', { path: filePath })).toBe(ExecutionIconName.Create);
  },
);

test('uses the create icon for a group heading describing file creation', () => {
  expect(getActivityGroupStatusIcon([{
    type: 'tool_group',
    group: {
      type: 'tool_group',
      toolUse: {
        id: 'write-1',
        type: 'tool_use',
        content: '',
        timestamp: 1,
        metadata: { toolName: 'write', toolInput: { file_path: 'weather.md', content: 'Weather' } },
      },
    },
  }])).toBe(ExecutionIconName.Create);
});

test('maps execution, default and fetching actions to the requested icons', () => {
  expect(getToolRowStatusIcon('exec', { command: 'npm test' })).toBe(ExecutionIconName.Run);
  expect(getToolRowStatusIcon('ask_user', {})).toBe(ExecutionIconName.Default);
  expect(getToolRowStatusIcon('web_fetch', { url: 'https://example.com' })).toBe(ExecutionIconName.NetworkFetch);
});
