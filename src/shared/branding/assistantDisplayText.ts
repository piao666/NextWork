import { replaceBrandedToolIdentifiers } from './brandedToolIdentifiers';
import { restoreProtectedBrandPhraseNames } from './protectedBrandPhrases';

export const formatAssistantDisplayText = (text?: string | null): string => (
  restoreProtectedBrandPhraseNames(replaceBrandedToolIdentifiers(text ?? ''))
);
