import { formatAssistantDisplayText as formatAssistantText } from '../../shared/branding/assistantDisplayText';
import { replaceProductBrandDisplayText } from './brandSanitizer';

// Render historical text with the current brand without updating stored messages.
export const formatAssistantDisplayText = (text?: string | null): string => (
  replaceProductBrandDisplayText(formatAssistantText(text))
);
