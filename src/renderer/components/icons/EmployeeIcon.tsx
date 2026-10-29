import { ArrowPathIcon, ArrowUturnLeftIcon, ChatBubbleLeftEllipsisIcon, CheckCircleIcon, MagnifyingGlassIcon, PlusIcon, TrashIcon, UsersIcon } from '@heroicons/react/24/outline';
import { CheckCircleIcon as SolidCheckCircleIcon, XCircleIcon as SolidXCircleIcon } from '@heroicons/react/24/solid';
import React, { useEffect, useState } from 'react';

import { EmployeeIconName, getCachedEmployeeIcons, loadEmployeeIcons } from './employeeIconData';

const fallbackIcons = {
  [EmployeeIconName.Search]: MagnifyingGlassIcon,
  [EmployeeIconName.Added]: UsersIcon,
  [EmployeeIconName.Add]: PlusIcon,
  [EmployeeIconName.Update]: ArrowPathIcon,
  [EmployeeIconName.Updated]: CheckCircleIcon,
  [EmployeeIconName.Use]: ChatBubbleLeftEllipsisIcon,
  [EmployeeIconName.Success]: SolidCheckCircleIcon,
  [EmployeeIconName.Failure]: SolidXCircleIcon,
  [EmployeeIconName.Back]: ArrowUturnLeftIcon,
  [EmployeeIconName.Delete]: TrashIcon,
  [EmployeeIconName.DistillationDelete]: TrashIcon,
  [EmployeeIconName.Retry]: ArrowPathIcon,
};

const EmployeeIcon: React.FC<{ name: EmployeeIconName; className?: string }> = ({ name, className = '' }) => {
  const [icons, setIcons] = useState(getCachedEmployeeIcons);
  useEffect(() => {
    let mounted = true;
    void loadEmployeeIcons().then(data => {
      if (mounted) setIcons(data);
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  const icon = icons?.[name];
  if (!icon) {
    const Fallback = fallbackIcons[name];
    return <Fallback className={`${name} ${className}`} aria-hidden="true" />;
  }
  return (
    <svg className={`${name} ${className}`} viewBox={icon.viewBox} fill="currentColor" aria-hidden="true" focusable="false">
      {icon.paths.map((path, index) => <path key={index} d={path} fill={icon.fills?.[index]} />)}
    </svg>
  );
};

export default EmployeeIcon;
