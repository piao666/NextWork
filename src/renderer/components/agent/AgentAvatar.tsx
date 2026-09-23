import React from 'react';

interface AgentAvatarProps {
  src: string;
  alt: string;
  /** 头像边长，单位 px */
  size?: number;
  className?: string;
  shadow?: string;
  children?: React.ReactNode;
  onError?: (e: React.SyntheticEvent<HTMLImageElement>) => void;
}

/**
 * 统一的 Agent/员工 圆形头像组件。
 * 使用 border 真实边框形成 2px 白色边框效果，深浅色模式自适应。
 */
const AgentAvatar: React.FC<AgentAvatarProps> = ({
  src,
  alt,
  size = 40,
  className = '',
  shadow = '0px 4px 10px 0px rgba(0, 0, 0, 0.1)',
  children,
  onError,
}) => {
  return (
    <div
      className={`rounded-full relative overflow-hidden bg-surface border-2 border-white flex-shrink-0 transition-shadow ${className}`}
      style={{
        width: size,
        height: size,
        boxShadow: shadow,
      }}
    >
      <img
        src={src}
        alt={alt}
        className="w-full h-full block object-cover rounded-full"
        onError={onError}
      />
      {children}
    </div>
  );
};

export default AgentAvatar;