import { readFileSync } from 'node:fs';

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import AgentCollaborationSelector from './AgentCollaborationSelector';

describe('collaboration autosave entry points', () => {
  test('disables collaboration toggles only when explicitly unavailable and retains checked state', () => {
    const html = renderToStaticMarkup(React.createElement(AgentCollaborationSelector, {
      agents: [{ id: 'agent-2', name: 'Helper', enabled: true }],
      currentAgentId: 'agent-1', selectedAgentIds: ['agent-2'], hint: '', emptyText: '',
      disabled: true, onToggle: () => {},
    }));
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('disabled=""');
  });

  test('keeps every collaboration candidate clickable while autosaving', () => {
    const html = renderToStaticMarkup(React.createElement(AgentCollaborationSelector, {
      agents: [
        { id: 'agent-2', name: 'First helper', enabled: true },
        { id: 'agent-3', name: 'Second helper', enabled: true },
      ],
      currentAgentId: 'agent-1', selectedAgentIds: ['agent-2'], hint: '', emptyText: '',
      saving: true, onToggle: () => {},
    }));
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('disabled=""');
  });

  test('both existing-agent editors save collaboration independently from draft settings', () => {
    for (const file of ['AgentsView.tsx', 'AgentSettingsPanel.tsx']) {
      const source = readFileSync(`src/renderer/components/agent/${file}`, 'utf8');
      expect(source).toContain('useAgentCollaborationAutosave({');
      const selector = source.slice(source.indexOf('<AgentCollaborationSelector'), source.indexOf('/>', source.indexOf('<AgentCollaborationSelector')));
      expect(selector).toContain('onToggle={collaboration.toggle}');
      expect(selector).toContain('saving={collaboration.saving}');
      expect(selector).not.toContain('disabled={saving || collaboration.saving');
      expect(source).toContain('waitForAgentCollaborationSave(agent');
      expect(source).toContain('if (collaboration.saving) return;');
    }
  });

  test('cancel and close preserve the automatically saved collaboration baseline', () => {
    const detail = readFileSync('src/renderer/components/agent/AgentsView.tsx', 'utf8');
    const modal = readFileSync('src/renderer/components/agent/AgentSettingsPanel.tsx', 'utf8');
    expect(detail).toContain('savedCollaborationIds.current = agentIds;');
    expect(detail).toContain('setEditedSubagentAllowAgentIds(savedCollaborationIds.current);');
    expect(modal).toContain('initialValuesRef.current.subagentAllowAgentIds = agentIds;');
    expect(modal).toContain('setProfileRevision(profile.revision);');
  });
});
