import { ArrowPathIcon, ArrowUturnLeftIcon, ChatBubbleLeftEllipsisIcon, CheckCircleIcon, CloudArrowUpIcon, EyeIcon, FolderOpenIcon, ListBulletIcon, MagnifyingGlassIcon, PencilSquareIcon, PlusIcon, ShareIcon, TrashIcon, UsersIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { CheckCircleIcon as SolidCheckCircleIcon, XCircleIcon as SolidXCircleIcon } from '@heroicons/react/24/solid';
import React, { useEffect, useState } from 'react';

import localIcons from './employeeIconAssets.json';
import { type EmployeeIconData, EmployeeIconName, getCachedEmployeeIcons, loadEmployeeIcons } from './employeeIconData';

const bundledIcons: Partial<Record<EmployeeIconName, EmployeeIconData>> = localIcons;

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
  [EmployeeIconName.Close]: XMarkIcon,
  [EmployeeIconName.Upload]: CloudArrowUpIcon,
  [EmployeeIconName.SettingsEdit]: PencilSquareIcon,
  [EmployeeIconName.Preview]: EyeIcon,
  [EmployeeIconName.OpenFolder]: FolderOpenIcon,
  [EmployeeIconName.BatchTasks]: ListBulletIcon,
  [EmployeeIconName.RenameTask]: PencilSquareIcon,
  [EmployeeIconName.ShareTask]: ShareIcon,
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

  const icon = bundledIcons[name] ?? icons?.[name];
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
