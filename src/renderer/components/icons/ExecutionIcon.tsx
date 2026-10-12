import React from 'react';

import { EXECUTION_ICON_PATHS } from './executionIconPaths';

interface ExecutionIconProps {
  name: string;
  className?: string;
}

const ExecutionIcon: React.FC<ExecutionIconProps> = ({ name, className = '' }) => {
  const paths = EXECUTION_ICON_PATHS[name];
  if (!paths) {
    return (
      <i
        aria-hidden="true"
        className={`iconfont ${name} inline-flex h-4 w-4 shrink-0 items-center justify-center ${className}`}
        style={{ fontSize: 16, lineHeight: 1 }}
      />
    );
  }

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      data-execution-icon={name}
      className={`h-4 w-4 shrink-0 ${className}`}
      viewBox="0 0 1024 1024"
      fill="currentColor"
    >
      {paths.map((path, index) => <path key={index} d={path} />)}
    </svg>
  );
};

export default ExecutionIcon;
