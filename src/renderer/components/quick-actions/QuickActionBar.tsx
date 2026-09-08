import React from 'react';

import type { LocalizedQuickAction } from '../../types/quickAction';
import AcademicCapIcon from '../icons/AcademicCapIcon';
import ChartBarIcon from '../icons/ChartBarIcon';
import DevicePhoneMobileIcon from '../icons/DevicePhoneMobileIcon';
import DocumentTextIcon from '../icons/DocumentTextIcon';
import GlobeAltIcon from '../icons/GlobeAltIcon';
import PresentationChartBarIcon from '../icons/PresentationChartBarIcon';

interface QuickActionBarProps {
  actions: LocalizedQuickAction[];
  selectedActionId?: string | null;
  onActionSelect: (actionId: string) => void;
  onTopButtonClick?: (buttonId: string, prompt: string, skillId?: string) => void;
}

// 图标映射
const iconMap: Record<string, React.ComponentType<{ className?: string }>> = {
  PresentationChartBarIcon,
  GlobeAltIcon,
  DevicePhoneMobileIcon,
  DocumentTextIcon,
  ChartBarIcon,
  AcademicCapIcon,
};

const topQuickButtons = [
  {
    id: 'what-can-you-do',
    label: '你能做什么？',
    prompt: '请介绍下你的能力，能帮我做哪些事情？并给出使用示例提示词',
  },
  {
    id: 'user-guide',
    label: '使用指南',
    prompt: '发我一份你所有功能详细的使用指南？',
  },
  {
    id: 'web-creation',
    label: '网页制作',
    prompt: `帮我做一个烘焙工作室的展示网页,工作室名叫「麦田烘焙」。

页面内容:

• 首屏大图:工作室名称、一句口号「用心烘焙,温暖每一天」、"查看菜单"按钮
• 招牌产品:展示6款人气产品卡片(含图片占位、名称、价格、简短描述)
• 关于我们:工作室的故事,创始人理念,配一张店内环境图占位
• 顾客好评:3条用户评价,带头像和星级评分
• 联系与地址:营业时间、地址、电话,嵌入地图占位区域

设计风格:
温馨文艺、奶油色和棕色为主色调、圆角卡片、手写风格标题字体、整体氛围温暖亲切。`,
    skillId: 'frontend-design',
  },
  {
    id: 'enterprise-research',
    label: '企业调研报告',
    prompt: '生成深度的【请填写公司名称】的企业调研报告，输出html格式',
    skillId: '88char-search',
  },
];

const QuickActionBar: React.FC<QuickActionBarProps> = ({
  actions,
  selectedActionId,
  onActionSelect,
  onTopButtonClick,
}) => {
  if (actions.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4">
      <div data-skin-quick-actions="true" className="flex flex-wrap items-center justify-center gap-2.5">
        {topQuickButtons.map((button) => (
          <button
            key={button.id}
            type="button"
            onClick={() => onTopButtonClick?.(button.id, button.prompt, button.skillId)}
            className="flex items-center gap-2 rounded-[20px] border border-border-subtle bg-surface px-4 py-2 text-sm font-medium text-secondary transition-all duration-200 ease-out hover:border-primary/30 hover:bg-surface-raised hover:text-foreground hover:shadow-subtle"
          >
            <span>{button.label}</span>
          </button>
        ))}
      </div>

      <div data-skin-quick-actions="true" className="flex flex-wrap items-center justify-center gap-2">
        {actions.map((action) => {
          const IconComponent = iconMap[action.icon];
          const isSelected = action.id === selectedActionId;

          return (
            <button
              key={action.id}
              type="button"
              aria-pressed={isSelected}
              onClick={() => onActionSelect(action.id)}
              className={`group flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[length:var(--lobster-text-sidebarCompact)] font-normal leading-5 transition-all duration-200 ease-out active:translate-y-0 active:scale-[0.97] ${
                isSelected
                  ? 'border-[color-mix(in_srgb,var(--lobster-primary)_50%,transparent)] bg-primary-muted text-primary'
                  : 'border-border-subtle bg-surface text-secondary hover:-translate-y-px hover:border-primary/30 hover:bg-surface-raised hover:text-foreground hover:shadow-subtle'
              }`}
            >
              {IconComponent && (
                <IconComponent
                  className={`h-3.5 w-3.5 transition-colors duration-200 ${
                    isSelected ? 'text-primary' : 'text-secondary group-hover:text-primary'
                  }`}
                />
              )}
              <span>{action.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
};

export default QuickActionBar;
