import React from 'react';

import { i18nService } from '../../services/i18n';
import { EncryptedSkillIcon } from '../common/EncryptedSkillIcon';

const EncryptedSkillResult: React.FC = () => (
  <div className="flex flex-col gap-1.5" data-encrypted-skill-result>
    <div className="text-[13px] font-medium leading-5 text-[#585858] dark:text-[#B5B5B5]">
      {i18nService.t('coworkToolResult')}
    </div>
    <div className="flex items-center gap-1.5 text-[#868686]">
      <EncryptedSkillIcon className="h-4 w-4 text-[16px] text-[#B5B5B5]" />
      <span className="text-[15px] leading-6">
        {i18nService.t('coworkEncryptedSkillContentUnavailable')}
      </span>
    </div>
  </div>
);

export default EncryptedSkillResult;
