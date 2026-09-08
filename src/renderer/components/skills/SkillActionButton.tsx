import React from 'react';

type SkillActionVariant = 'upgrade' | 'install' | 'installed';

interface SkillActionButtonProps {
  variant: SkillActionVariant;
  label: string;
  onClick?: (e: React.MouseEvent) => void;
  disabled?: boolean;
  className?: string;
}

const baseClass =
  'inline-flex items-center text-xs font-medium rounded-lg justify-center whitespace-nowrap overflow-hidden';

const variantClass: Record<SkillActionVariant, string> = {
  upgrade:
    'border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400 transition-colors disabled:opacity-50 disabled:cursor-not-allowed gap-1 px-[8px] py-[5px]',
  install:
    'bg-[#294AFB]/[0.12] dark:bg-surface hover:bg-[#294AFB] dark:hover:bg-[#294AFB] text-[#294AFB] hover:text-white dark:border dark:border-[#294AFB] transition-colors disabled:opacity-50 disabled:cursor-not-allowed gap-[2px] px-[8px] py-[5px]',
  installed: 'text-green-600 dark:text-green-400 bg-green-500/10 gap-1 px-[8px] py-[5px]',
};

export function SkillActionButton({
  variant,
  label,
  onClick,
  disabled,
  className,
}: SkillActionButtonProps) {
  if (variant === 'installed') {
    return (
      <span className={`${baseClass} ${variantClass[variant]} ${className ?? ''}`}>
        {label}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`${baseClass} ${variantClass[variant]} ${className ?? ''}`}
    >
      {label}
    </button>
  );
}