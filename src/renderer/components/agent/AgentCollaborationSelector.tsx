import React from 'react';

import { isDefaultAgentId } from '../../utils/agentDisplay';
import { getAgentDisplayName } from '../../utils/agentDisplay';
import AgentAvatarIcon from './AgentAvatarIcon';
import EmployeeTaskErrorIcon from './EmployeeTaskErrorIcon';

interface AgentCollaborationSelectorProps {
  agents: CollaborationAgent[];
  currentAgentId: string;
  selectedAgentIds: string[];
  hint: string;
  emptyText: string;
  onToggle: (agentId: string) => void;
  disabled?: boolean;
  saving?: boolean;
  className?: string;
}

interface CollaborationAgent {
  id: string;
  name?: string;
  description?: string;
  icon?: string;
  enabled: boolean;
}

const AgentCollaborationSelector: React.FC<AgentCollaborationSelectorProps> = ({
  agents,
  currentAgentId,
  selectedAgentIds,
  hint,
  emptyText,
  onToggle,
  disabled = false,
  saving = false,
  className = '',
}) => {
  const candidates = agents
    .filter(agent => !isDefaultAgentId(agent.id) && agent.id !== currentAgentId && agent.enabled)
    .sort((left, right) => getAgentDisplayName(left).localeCompare(getAgentDisplayName(right)));

  const toggleAgent = (agentId: string): void => {
    if (disabled) return;
    onToggle(agentId);
  };

  return (
    <div className={`employee-collaboration-selector ${className}`} aria-busy={saving}>
      <p className="employee-collaboration-hint">
        <EmployeeTaskErrorIcon className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{hint}</span>
      </p>
      {candidates.length === 0 ? (
        <div className="employee-collaboration-empty">{emptyText}</div>
      ) : (
        <div className="employee-collaboration-list">
          {candidates.map(candidate => {
            const selected = selectedAgentIds.includes(candidate.id);
            return (
              <button
                key={candidate.id}
                type="button"
                className="employee-collaboration-row"
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => toggleAgent(candidate.id)}
              >
                <AgentAvatarIcon value={candidate.icon} className="employee-collaboration-avatar" iconClassName="h-5 w-5" fallbackText={getAgentDisplayName(candidate).slice(0, 1)} />
                <span className="employee-collaboration-copy">
                  <strong>{getAgentDisplayName(candidate)}</strong>
                  <small>{candidate.description}</small>
                </span>
                <span className="employee-collaboration-check" aria-hidden="true">
                  {selected && (
                    <svg viewBox="0 0 12 12" fill="none">
                      <path d="M2.25 6.1 4.8 8.55 9.75 3.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default AgentCollaborationSelector;
