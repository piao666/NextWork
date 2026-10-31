import { DistillationErrorCode, type ParsedDocument } from '../../shared/agentDistillation/contracts';
import { checkCancelled, DistillationError } from './errors';

const skippableParseErrors: ReadonlySet<DistillationErrorCode> = new Set([
  DistillationErrorCode.ParseFailed, DistillationErrorCode.Empty, DistillationErrorCode.Unsupported,
  DistillationErrorCode.ConversionUnavailable, DistillationErrorCode.OcrRequired, DistillationErrorCode.Timeout,
]);

export function nonEmptyDocument(document: ParsedDocument): ParsedDocument {
  const blocks = document.blocks.filter(block => block.text.replace(/[\u0000\u200b\ufeff]/g, '').trim());
  if (!document.image && !document.pageImages?.length && !blocks.length) throw new DistillationError(DistillationErrorCode.Empty);
  return { ...document, blocks };
}

export async function readUpload(parse: () => Promise<ParsedDocument>, signal: AbortSignal): Promise<{
  document?: ParsedDocument; errorCode?: DistillationErrorCode;
}> {
  checkCancelled(signal);
  try {
    const document = nonEmptyDocument(await parse());
    checkCancelled(signal);
    return { document };
  } catch (error) {
    checkCancelled(signal);
    const code = error instanceof DistillationError ? error.code : DistillationErrorCode.ParseFailed;
    if (!skippableParseErrors.has(code)) throw error;
    return { errorCode: code };
  }
}
