import React, { useState } from 'react';

import SidebarKitsIcon from '../icons/SidebarKitsIcon';

interface KitIconProps {
  icon?: string;
  className?: string;
  /** 应用到 <img> 的附加样式，默认圆角与兜底占位的 rounded-xl 对齐 */
  imgClassName?: string;
  fallbackClassName?: string;
  fallbackIconClassName?: string;
}

const KitIcon: React.FC<KitIconProps> = ({
  icon,
  className = 'h-16 w-16',
  imgClassName = 'rounded-xl',
  fallbackClassName = 'rounded-xl bg-[#294AFB]/10 text-[#294AFB]',
  fallbackIconClassName = 'h-1/2 w-1/2',
}) => {
  const [imageFailed, setImageFailed] = useState(false);
  const normalizedIcon = icon?.trim();

  if (normalizedIcon && !imageFailed) {
    return (
      <img
        alt=""
        className={`${className} ${imgClassName} shrink-0 object-contain`}
        draggable={false}
        src={normalizedIcon}
        onError={() => setImageFailed(true)}
      />
    );
  }

  return (
    <span className={`${className} ${fallbackClassName} inline-flex shrink-0 items-center justify-center`}>
      <SidebarKitsIcon className={fallbackIconClassName} />
    </span>
  );
};

export default KitIcon;
