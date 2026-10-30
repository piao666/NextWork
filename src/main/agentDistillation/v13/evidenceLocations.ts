import { EvidenceSource } from '../../../shared/agentDistillation/v13';
import type { EvidenceInput } from './evidence';

export interface EvidenceLocation { label: string; text: string; source: EvidenceInput }
interface MarkdownContext { headings: Array<{ level: number; title: string }>; fence?: string }

export const normalizeEvidenceLineEndings = (text: string): string => text.replace(/\r\n/g, '\n');

export function matchEvidenceQuote(source: string, quote: string): string | undefined {
  if (source.includes(quote)) return quote;
  if (!/[。！？；]/u.test(quote)) return;
  const folded = quote.replace(/(?<=[。！？；])\n+/gu, '');
  const pattern = folded.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[。！？；]/gu, '$&\\n*');
  return source.match(new RegExp(pattern, 'u'))?.[0].trimEnd();
}

export function evidenceLocations(sources: EvidenceInput[]): EvidenceLocation[] {
  const locations = sources.map(source => ({ label: source.label, text: normalizeEvidenceLineEndings(source.text), source }));
  const contexts = new Map<string, MarkdownContext>();
  for (const source of sources) {
    if (source.src !== EvidenceSource.Doc) continue;
    const fileName = source.label.match(/^(.*\.(?:md|markdown))(?:§.*)?$/i)?.[1];
    if (!fileName) continue;
    const documentId = source.fileId ?? fileName;
    const context = contexts.get(documentId) ?? { headings: [] };
    contexts.set(documentId, context);
    let lines: string[] = [];
    const flush = (): void => {
      const text = lines.join('\n').trim();
      if (text) {
        const labels = new Set(context.headings.map(heading => `${fileName}§${heading.title}`));
        if (context.headings.length > 1) labels.add(`${fileName}§${context.headings.map(heading => heading.title).join('§')}`);
        for (const label of labels) locations.push({ label, text, source });
      }
      lines = [];
    };
    for (const line of normalizeEvidenceLineEndings(source.text).split('\n')) {
      const fence = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (fence) {
        if (!context.fence) context.fence = fence[1];
        else if (fence[1][0] === context.fence[0] && fence[1].length >= context.fence.length && !fence[2].trim()) context.fence = undefined;
      }
      const heading = !context.fence && !fence ? line.match(/^ {0,3}(#{1,6})[\t ]+(.+?)(?:[\t ]+#+)?[\t ]*$/) : null;
      if (heading) {
        flush();
        while (context.headings.at(-1) && context.headings.at(-1)!.level >= heading[1].length) context.headings.pop();
        context.headings.push({ level: heading[1].length, title: heading[2] });
      }
      lines.push(line);
    }
    flush();
  }
  return locations;
}
