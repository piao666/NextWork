import {
  classifyErrorKey,
  isCoworkErrorI18nKey,
  looksLikeLocalizedErrorCopy,
} from '../../../../common/coworkErrorClassify';

type Translate = (key: string) => string;

const ERROR_PREFIX_PATTERN = /^(?:error|runtimeerror|typeerror):\s*/i;

export const localizeImageEditFailureReason = (reason: string, translate: Translate): string => {
  const normalizedReason = reason.trim().replace(ERROR_PREFIX_PATTERN, '').trim();
  if (!normalizedReason) return translate('imageEditUnknownFailureReason');

  if (isCoworkErrorI18nKey(normalizedReason)) {
    return translate(normalizedReason);
  }

  const classifiedKey = classifyErrorKey(normalizedReason);
  if (classifiedKey) {
    return translate(classifiedKey);
  }

  if (looksLikeLocalizedErrorCopy(normalizedReason)) {
    return normalizedReason;
  }

  return translate('imageEditUnknownFailureReason');
};
