import React from 'react';

const SidebarAgentsIcon: React.FC<{ className?: string }> = ({ className }) => {
  const iconUrl = `${import.meta.env.BASE_URL}employee-tab.svg`;
  const maskStyle: React.CSSProperties = {
    WebkitMaskImage: `url("${iconUrl}")`,
    WebkitMaskPosition: 'center',
    WebkitMaskRepeat: 'no-repeat',
    WebkitMaskSize: 'contain',
    maskImage: `url("${iconUrl}")`,
    maskPosition: 'center',
    maskRepeat: 'no-repeat',
    maskSize: 'contain',
  };

  return (
    <span
      aria-hidden="true"
      className={`inline-block bg-current ${className ?? ''}`}
      style={maskStyle}
    />
  );
};

export default SidebarAgentsIcon;
