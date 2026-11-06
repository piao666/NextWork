import { ProfileFile } from '../../shared/agentDistillation/contracts';
import { getEmptyProfileFile } from '../../shared/agentDistillation/profileValidation';
import { i18nService } from './i18n';

const PROFILE_SETTINGS = {
  [ProfileFile.Agents]: { section: 'role', label: 'employeeDistillRole' },
  [ProfileFile.Identity]: { section: 'identity', label: 'employeeDistillIdentity' },
  [ProfileFile.Soul]: { section: 'soul', label: 'employeeDistillSoul' },
  [ProfileFile.User]: { section: 'user', label: 'employeeDistillUser' },
} as const;

export function getProfileValidationError(files: Record<ProfileFile, string>) {
  const file = getEmptyProfileFile(files);
  if (!file) return undefined;
  const setting = PROFILE_SETTINGS[file];
  return {
    file,
    section: setting.section,
    message: i18nService.t('agentProfileFieldRequired').replace('{field}', i18nService.t(setting.label)),
  };
}
