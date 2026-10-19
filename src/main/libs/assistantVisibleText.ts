const BALANCED_THINKING_BLOCK_RE = /<(think|thinking)>[\s\S]*?<\/\1>/gi;
const OPEN_THINKING_TAG_RE = /<(?:think|thinking)>/gi;
const LEADING_OPEN_THINKING_TAG_RE = /^\s*<(?:think|thinking)>/i;
const STRAY_THINKING_TAG_RE = /<\/?(?:think|thinking)>/gi;

export interface ParsedAssistantInlineThinking {
  visibleText: string;
  thinkingText: string;
}

export function parseAssistantInlineThinking(text: string): ParsedAssistantInlineThinking {
  if (!text) {
    return {
      visibleText: '',
      thinkingText: '',
    };
  }

  const thinkingParts: string[] = [];
  let normalized = text.replace(BALANCED_THINKING_BLOCK_RE, (match) => {
    const thinking = match
      .replace(/^<(?:think|thinking)>/i, '')
      .replace(/<\/(?:think|thinking)>$/i, '')
      .trim();
    if (thinking) {
      thinkingParts.push(thinking);
    }
    return '';
  }).trim();

  if (LEADING_OPEN_THINKING_TAG_RE.test(normalized)) {
    OPEN_THINKING_TAG_RE.lastIndex = 0;
    const firstOpenTagMatch = OPEN_THINKING_TAG_RE.exec(normalized);
    if (firstOpenTagMatch && firstOpenTagMatch.index === normalized.match(/^\s*/)![0].length) {
      const unmatchedThinking = normalized
        .slice(firstOpenTagMatch.index + firstOpenTagMatch[0].length)
        .trim();
      if (unmatchedThinking) {
        thinkingParts.push(unmatchedThinking);
      }
      normalized = normalized.slice(0, firstOpenTagMatch.index).trim();
    }
  }

  return {
    visibleText: normalized.replace(STRAY_THINKING_TAG_RE, '').trim(),
    thinkingText: thinkingParts.join('\n\n').trim(),
  };
}

export function stripAssistantInlineThinking(text: string): string {
  return parseAssistantInlineThinking(text).visibleText;
}
