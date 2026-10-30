import WordExtractor from 'word-extractor';

import { DistillationErrorCode, DistillationLimits, type DocumentBlock, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { DistillationError } from './errors';
import { validateLegacyWordContainer } from './legacyWordContainer';

export async function parseLegacyWord(buffer: Buffer): Promise<ParsedDocument> {
  try {
    validateLegacyWordContainer(buffer);
    const document = await new WordExtractor().extract(buffer);
    const options = { filterUnicode: false };
    const sections = [
      ['body', document.getBody(options)],
      ['footnotes', document.getFootnotes(options)],
      ['endnotes', document.getEndnotes(options)],
      ['headers', document.getHeaders({ ...options, includeFooters: false })],
      ['footers', document.getFooters(options)],
      ['textboxes', document.getTextboxes(options)],
    ];
    const blocks: DocumentBlock[] = [];
    let characters = 0;
    for (const [section, text] of sections) {
      for (const [index, paragraph] of text.split(/\r\n|[\r\n]/).entries()) {
        const cleaned = paragraph.replace(/\u0000/g, '').trim();
        if (!cleaned) continue;
        characters += cleaned.length;
        if (characters > DistillationLimits.TextCharacters) throw new DistillationError(DistillationErrorCode.TooLarge);
        blocks.push({ id: `block-${blocks.length + 1}`, locator: `WordDocument ${section} paragraph ${index + 1}`, text: cleaned });
      }
    }
    return { blocks };
  } catch (error) {
    if (error instanceof DistillationError) throw error;
    throw new DistillationError(DistillationErrorCode.ParseFailed, 'Could not extract legacy Word text');
  }
}
