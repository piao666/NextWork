import React from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { i18nService } from '../../services/i18n';
import { resolveLocalizedText } from '../../services/skill';
import { RootState } from '../../store';
import { toggleActiveKit } from '../../store/slices/kitSlice';
import { PROMPT_KIT_BADGE_CLASS } from '../common/promptContextBadgeStyles';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';

const ActiveKitBadge: React.FC = () => {
  const dispatch = useDispatch();
  const activeKitIds = useSelector((state: RootState) => state.kit.activeKitIds);
  const marketplaceKits = useSelector((state: RootState) => state.kit.marketplaceKits);

  const activeKits = activeKitIds
    .map(id => marketplaceKits.find(k => k.id === id))
    .filter((k): k is NonNullable<typeof k> => k !== undefined);

  if (activeKits.length === 0) return null;

  const handleRemoveKit = (e: React.MouseEvent, kitId: string) => {
    e.stopPropagation();
    dispatch(toggleActiveKit(kitId));
  };

  return (
    <>
      {activeKits.map(kit => (
        <button
          type="button"
          key={kit.id}
          onClick={(e) => handleRemoveKit(e, kit.id)}
          className={PROMPT_KIT_BADGE_CLASS}
          title={i18nService.t('clearKit')}
        >
          <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center">
            <i aria-hidden="true" className="iconfont icon-NW_icon_zhuanjiataojian inline-flex h-4 w-4 items-center justify-center transition-opacity group-hover:opacity-0 group-focus-visible:opacity-0" style={{ fontSize: 16, lineHeight: 1 }} />
            <EmployeeIcon name={EmployeeIconName.Close} className="absolute inset-0 h-4 w-4 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          </span>
          <span className="min-w-0 truncate">
            {resolveLocalizedText(kit.name)}
          </span>
        </button>
      ))}
    </>
  );
};

export default ActiveKitBadge;
