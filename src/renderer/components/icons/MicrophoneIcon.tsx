import React from 'react';

const MicrophoneIcon: React.FC<{ className?: string }> = ({ className }) => {
  return (
    <i
      aria-hidden="true"
      className={`iconfont icon-Nw_icon_luyinL inline-flex items-center justify-center ${className ?? ''}`}
      style={{ fontSize: 16, lineHeight: 1 }}
    />
  );
};

export default MicrophoneIcon;
