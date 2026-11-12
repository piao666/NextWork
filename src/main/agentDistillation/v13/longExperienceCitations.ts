const foldNonBreakingSpaces = (text: string): string => text.replace(/[\u00a0\u202f]/g, ' ');

export function matchLongExperienceQuote(source: string, quote: string): { text: string; start: number } | undefined {
  if (!quote.trim()) return;
  const exact = source.indexOf(quote);
  if (exact >= 0) return { text: quote, start: exact };
  const start = foldNonBreakingSpaces(source).indexOf(foldNonBreakingSpaces(quote));
  if (start < 0) return;
  return { text: source.slice(start, start + quote.length), start };
}
