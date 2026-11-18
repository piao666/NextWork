import React from 'react';

import { i18nService } from '../../services/i18n';
import Tooltip, { TooltipAppearance, TooltipPosition } from '../ui/Tooltip';

export const EncryptedSkillIcon: React.FC<{ className?: string }> = ({ className = '' }) => (
  <i
    aria-hidden="true"
    className={`encrypted-skill-icon icon-NW_icon_jiami inline-flex shrink-0 items-center justify-center leading-none ${className}`}
  />
);

export const EncryptedSkillIndicator: React.FC = () => (
  <Tooltip
    portal
    appearance={TooltipAppearance.Employee}
    position={TooltipPosition.Top}
    delay={150}
    content={i18nService.t('skillEncryptedLabel')}
    contentClassName="!rounded-lg !px-2 !py-1.5"
  >
    <button
      type="button"
      aria-label={i18nService.t('skillEncryptedLabel')}
      onClick={(event) => event.stopPropagation()}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[#B5B5B5] outline-none transition-colors hover:text-[#868686] focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <EncryptedSkillIcon className="h-4 w-4 text-[16px]" />
    </button>
  </Tooltip>
);
