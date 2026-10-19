import React from 'react';

const CopyIcon: React.FC<{ className?: string }> = ({ className }) => (
  <i className={`iconfont icon-ico_fuzhi1 ${className ?? ''}`} aria-hidden="true" />
);

export default CopyIcon;
