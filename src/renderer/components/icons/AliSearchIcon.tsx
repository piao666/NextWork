import React from 'react';

interface AliSearchIconProps extends React.SVGProps<SVGSVGElement> {
  title?: string;
}

const AliSearchIcon: React.FC<AliSearchIconProps> = ({ title, ...props }) => (
  <svg viewBox="0 0 1024 1024" fill="none" aria-hidden={title ? undefined : true} {...props}>
    {title && <title>{title}</title>}
    <path
      d="M941.568 873.984l-177.92-177.92a391.424 391.424 0 0 0 81.472-239.552 391.296 391.296 0 0 0-238.08-360.96 388.48 388.48 0 0 0-151.68-30.656A387.84 387.84 0 0 0 179.584 179.84a391.296 391.296 0 0 0-114.112 276.928 391.296 391.296 0 0 0 237.952 360.96c48.128 20.48 99.2 30.72 151.808 30.72a386.816 386.816 0 0 0 239.872-82.752l177.6 177.6a48.96 48.96 0 0 0 68.928 0 49.28 49.28 0 0 0-0.128-69.248z m-486.272-105.664c-170.88 0-310.016-139.84-310.016-311.68 0-171.904 139.008-311.68 310.016-311.68 170.88 0 310.016 139.776 310.016 311.68 0 171.84-139.136 311.68-310.016 311.68z"
      fill="currentColor"
    />
  </svg>
);

export default AliSearchIcon;
