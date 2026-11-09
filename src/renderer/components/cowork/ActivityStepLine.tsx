import {
  ClipboardDocumentListIcon,
  ClockIcon,
  CommandLineIcon,
  DocumentTextIcon,
  GlobeAltIcon,
  MagnifyingGlassIcon,
  PhotoIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import React from 'react';

import ComposeIcon from '../icons/ComposeIcon';
import SubagentIcon from '../icons/SubagentIcon';
import { ActivityStepKind } from './constants';
import type { ActivityLiveDetail } from './messageDisplayUtils';

const STEP_ICONS: Record<
  Exclude<ActivityStepKind, typeof ActivityStepKind.Thinking>,
  React.ComponentType<{ className?: string }>
> = {
  [ActivityStepKind.Command]: CommandLineIcon,
  [ActivityStepKind.Read]: DocumentTextIcon,
  // 应用自己的 compose 图标（新任务/新 agent），写文件与在 LobsterAI 里创建
  // 任何东西一个观感。抄自上游。
  [ActivityStepKind.Edit]: ComposeIcon,
  [ActivityStepKind.Search]: MagnifyingGlassIcon,
  [ActivityStepKind.Web]: GlobeAltIcon,
  [ActivityStepKind.Media]: PhotoIcon,
  // 子代理面板同款图标，启动/等待子代理与面板一致。抄自上游。
  [ActivityStepKind.Agent]: SubagentIcon,
  [ActivityStepKind.Todo]: ClipboardDocumentListIcon,
  [ActivityStepKind.Schedule]: ClockIcon,
  [ActivityStepKind.Tool]: WrenchScrewdriverIcon,
};

// 图标用 em 尺寸跟随用户的界面字号；一行的文字从图标后面开始
// （1em 的 text-sm）加 0.375rem 间距。
const ICON_TEXT_INDENT_CLASS = 'pl-[calc(var(--lobster-text-sm)+0.375rem)]';

const hasStepIcon = (kind: ActivityStepKind | undefined): kind is Exclude<ActivityStepKind, typeof ActivityStepKind.Thinking> => (
  kind !== undefined && kind !== ActivityStepKind.Thinking
);

/**
 * 活动流的一行（WorkBuddy 风格）：浅灰小图标 + 短语，hover 时加深。整行
 * 点击展开/收起细节，无箭头——多数读者从不展开，会展开的人靠 hover 发现。
 * 思考行、非步骤的行（turn 的耗时行）不带图标。
 * 抄自上游 LobsterAI ActivityStepLine。
 */
export const ActivityStepLine: React.FC<{
  kind?: ActivityStepKind;
  label: string;
  isLive?: boolean;
  hasError?: boolean;
  isExpanded: boolean;
  onToggle: () => void;
  /** 紧跟文案之后：diff 统计、运行中步骤的已耗时。 */
  trailing?: React.ReactNode;
}> = ({ kind, label, isLive = false, hasError = false, isExpanded, onToggle, trailing }) => {
  const Icon = hasStepIcon(kind) ? STEP_ICONS[kind] : null;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="flex max-w-full items-center gap-1.5 py-0.5 text-left text-sm text-muted transition-colors hover:text-secondary"
      aria-expanded={isExpanded}
      data-activity-step-kind={kind}
    >
      {Icon && (
        <span
          className={`flex flex-shrink-0 ${hasError ? 'text-red-500/80' : ''}`}
          aria-hidden="true"
          data-activity-step-error={hasError ? 'true' : undefined}
        >
          <Icon className="h-[1em] w-[1em]" />
        </span>
      )}
      {/* live 与 settled 文案是两个独立元素。在一个 span 上切 shimmer class
          会让文字颜色从透明过渡，于是每个完成的步骤都闪 150ms。 */}
      {isLive ? (
        <span key="live" data-activity-label="live" className="shimmer-text min-w-0 truncate">
          {label}
        </span>
      ) : (
        <span key="settled" data-activity-label="settled" className="min-w-0 truncate">
          {label}
        </span>
      )}
      {trailing}
    </button>
  );
};

/**
 * live 步骤行下方那行弱化预览：它眼下在干什么——流式思考的尾部，或命令
 * 刚打印的最后一行。抄自上游 LobsterAI ActivityLiveDetailLine。
 */
export const ActivityLiveDetailLine: React.FC<{
  detail: ActivityLiveDetail;
  kind?: ActivityStepKind;
}> = ({ detail, kind }) => (
  <div
    className={`mt-0.5 max-w-full text-xs leading-5 text-muted ${hasStepIcon(kind) ? ICON_TEXT_INDENT_CLASS : ''} ${
      detail.kind === 'reasoning' ? 'line-clamp-2 italic' : 'truncate font-mono'
    }`}
    aria-live="polite"
    data-activity-live-detail={detail.kind}
  >
    {detail.text}
  </div>
);
