import React from 'react';

interface SidebarExpandIconProps {
  isExpanded: boolean;
}

const SidebarExpandIcon: React.FC<SidebarExpandIconProps> = ({ isExpanded }) => (
  <span
    aria-hidden="true"
    className="sidebar-expand-icon inline-flex shrink-0 items-center justify-center text-[#797979]"
    style={{ width: 12, height: 12 }}
  >
    <svg
      data-icon="icon-icon_xiala"
      width="7.5"
      height="3.5"
      viewBox="213 0 599 300"
      fill="currentColor"
      preserveAspectRatio="none"
      className={`shrink-0 transition-transform ${isExpanded ? '' : '-rotate-90'}`}
    >
      <path d="M213 34Q213 24 218.5 16Q224 8 233 4Q242 0 251.5 2Q261 4 268 11L480 223Q493 236 512 236Q531 236 544 223L756 11Q762 5 770.5 3Q779 1 787 3Q795 5 801 11Q807 17 809.5 25.5Q812 34 809.5 42Q807 50 801 57L589 268Q574 284 554 292Q534 300 512 300Q490 300 470 292Q450 284 435 268L223 56Q213 47 213 34Z" />
    </svg>
  </span>
);

export default SidebarExpandIcon;
