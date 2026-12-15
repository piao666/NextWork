import { describe, expect, test } from 'vitest';

import {
  WORD_AGENT_TOOL_DEFINITIONS, WordAgentTool,
} from '../../../../shared/office/word/wordAgent';
import { WORD_EDITOR_MODULES, wordReviewAvailable } from './wordReviewCapability';

describe('word review capability', () => {
  test('this build registers no optional review module', () => {
    expect(WORD_EDITOR_MODULES).toEqual([]);
    expect(wordReviewAvailable()).toBe(false);
  });

  test('agent-facing descriptions expose only direct editing and refuse tracked edits and resolving', () => {
    const edit = WORD_AGENT_TOOL_DEFINITIONS.find(tool => tool.name === WordAgentTool.Edit)!;
    const resolve = WORD_AGENT_TOOL_DEFINITIONS.find(tool => tool.name === WordAgentTool.ResolveRevisions)!;
    expect(edit.description).toContain('Tracked mode is unavailable in this build');
    expect(edit.description).toContain('every tracked request is refused before anything is written');
    expect(edit.description).toContain('never silently treated as direct');
    expect(edit.description).not.toMatch(/when (?:the )?(?:review|capability).*enabled/i);
    const modes = (edit.inputSchema as { properties: { mode: { description: string } } }).properties.mode.description;
    expect(modes).toContain('Tracked mode is unavailable in this build');
    expect(resolve.description).toContain('unavailable in this build');
    expect(resolve.description).toContain('refused without changing the document');
    expect(resolve.description).not.toMatch(/when (?:the )?(?:review|capability).*enabled/i);
    const revisionIds = (resolve.inputSchema as { properties: { revisions: { description: string } } }).properties.revisions.description;
    expect(revisionIds).toContain('refused before these are used');
    expect(revisionIds).not.toMatch(/Omit to resolve all/);
  });
});
