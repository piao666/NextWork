/**
 * Ported from Mike's extraction/failure.ts. A parser that rejected the bytes themselves
 * will fail the same way on every attempt, so callers can stop retrying. Environment
 * failures (errno, runtime abort/timeout, conversion steps) are never byte rejections.
 */
const PARSE_KIND = 'extraction.parse_failed';
const RETRYABLE_KIND = 'extraction.failed';

const SYSTEM_CODE = /^(?:E[A-Z0-9]{2,}|ERR_[A-Z0-9_]+|UND_ERR_[A-Z0-9_]+)$/;
const RUNTIME_NAMES = new Set(['AbortError', 'TimeoutError']);
const ENVIRONMENT_KIND = /^(?:conversion\.|extraction\.failed$)/;

/**
 * Only the classes pdf.js's getDocument can actually surface: its wrapReason passes
 * InvalidPDFException and PasswordException through and turns every other worker-side
 * error (FormatError, XRefParseException included) into UnknownErrorException.
 */
const PARSER_REJECTION_NAMES = new Set(['InvalidPDFException', 'PasswordException']);
const PARSER_REJECTION_MESSAGE = new RegExp([
  "^Can't find end of central directory",
  '^(?:Bug or )?[Cc]orrupted zip',
  '^End of data reached',
  '^Encrypted zip are not supported',
  '^Multi-volumes zip are not supported',
  '^Could not find main document part',
  '^document\\.xml missing from docx$',
  '^w:body missing from document\\.xml$',
  '^document_text_unsupported_format$',
].join('|'));

/** The error and its causes, breadth-first, bounded like the source walker. */
function chainOf(error: unknown): Array<Record<string, unknown>> {
  const links: Array<Record<string, unknown>> = [];
  const pending: unknown[] = [error];
  const seen = new Set<object>();
  while (pending.length && links.length < 12) {
    const item = pending.shift();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    const link = item as Record<string, unknown>;
    links.push(link);
    if (link.cause) pending.push(link.cause);
    if (Array.isArray(link.errors)) pending.push(...link.errors.slice(0, 5));
  }
  return links;
}

export function isByteRejection(error: unknown): boolean {
  const links = chainOf(error);
  const environment = links.some(link =>
    (typeof link.code === 'string' && SYSTEM_CODE.test(link.code))
    || (typeof link.name === 'string' && RUNTIME_NAMES.has(link.name))
    || (typeof link.kind === 'string' && ENVIRONMENT_KIND.test(link.kind)));
  if (environment) return false;
  return links.some(link =>
    (typeof link.name === 'string' && PARSER_REJECTION_NAMES.has(link.name))
    || (typeof link.message === 'string' && PARSER_REJECTION_MESSAGE.test(link.message)));
}

/** Whether a failed extraction should be retried (anything not proven to be the bytes). */
export function isRetryableExtractionFailure(error: unknown): boolean {
  return !isByteRejection(error);
}

export const ParseFailureKind = { Parse: PARSE_KIND, Retryable: RETRYABLE_KIND } as const;
