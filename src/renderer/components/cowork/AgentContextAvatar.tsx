import React from 'react';

import { isAgentImageAvatar } from '../../utils/agentAvatar';
import { getAgentDisplayName, isDefaultAgentId } from '../../utils/agentDisplay';
import AgentAvatarIcon from '../agent/AgentAvatarIcon';
import RecoverableAgentImageAvatar from '../agent/RecoverableAgentImageAvatar';

export interface AgentSelectorOption {
  id: string;
  name?: string;
  icon?: string;
  enabled?: boolean;
}

/**
 * 统一的会话区上下文头像：默认 agent 用 new/left-zhuoxiaoxing.png（与左侧 agent 树一致），图片头像走
 * RecoverableAgentImageAvatar（含市场头像失败重试），其余走 SVG/emoji 图标。
 */
const AgentContextAvatar: React.FC<{
  agent: AgentSelectorOption;
  className?: string;
  /** SVG 图标在容器内的尺寸，默认与 className 同尺寸 */
  iconClassName?: string;
}> = ({ agent, className = 'h-4 w-4', iconClassName }) => {
  if (isDefaultAgentId(agent.id)) {
    return (
      <div className={`rounded-full relative overflow-hidden flex-shrink-0 ${className}`}>
        <img
          src={`${import.meta.env.BASE_URL}new/left-zhuoxiaoxing.png`}
          alt={getAgentDisplayName(agent)}
          className="h-full w-full block object-cover rounded-full"
          draggable={false}
        />
      </div>
    );
  }

  if (isAgentImageAvatar(agent.icon)) {
    return (
      <div className={`rounded-full relative overflow-hidden bg-white border border-white dark:border-white flex-shrink-0 ${className}`}>
        <RecoverableAgentImageAvatar
          agentId={agent.id}
          icon={agent.icon}
          alt={getAgentDisplayName(agent)}
          className="h-full w-full block object-cover rounded-full"
        />
      </div>
    );
  }

  return (
    <AgentAvatarIcon
      value={agent.icon}
      className={className}
      iconClassName={iconClassName ?? className}
      legacyClassName="text-[13px]"
      fallbackText={getAgentDisplayName(agent).trim().slice(0, 1).toUpperCase() || 'A'}
    />
  );
};

export default AgentContextAvatar;
