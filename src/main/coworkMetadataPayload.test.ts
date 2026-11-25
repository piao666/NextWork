import { describe, expect, it } from 'vitest';

import {
  COWORK_TOOL_DETAILS_MAX_STRING_CHARS,
  limitCoworkMetadataForStorage,
  stringifyCoworkMetadataForStorage,
} from './coworkMetadataPayload';

describe('limitCoworkMetadataForStorage', () => {
  it('returns the same reference when there is no toolResultDetails', () => {
    const metadata = { isThinking: true, openclawThinkingKey: 'k' };
    expect(limitCoworkMetadataForStorage(metadata)).toBe(metadata);
  });

  it('keeps short tool detail strings untouched', () => {
    const metadata = { toolResultDetails: { status: 'ok', aggregated: 'short output' } };
    expect(limitCoworkMetadataForStorage(metadata)).toEqual(metadata);
  });

  it('truncates oversized strings and keeps the prefix plus a marker', () => {
    const longText = 'x'.repeat(COWORK_TOOL_DETAILS_MAX_STRING_CHARS + 5000);
    const metadata = { toolResultDetails: { aggregated: longText } };
    const limited = limitCoworkMetadataForStorage(metadata) as typeof metadata;
    expect(limited.toolResultDetails.aggregated.length).toBeLessThan(longText.length);
    expect(limited.toolResultDetails.aggregated.startsWith('x'.repeat(100))).toBe(true);
    expect(limited.toolResultDetails.aggregated.endsWith('(truncated for storage)')).toBe(true);
  });

  it('walks nested objects and arrays', () => {
    const longText = 'y'.repeat(COWORK_TOOL_DETAILS_MAX_STRING_CHARS + 1);
    const metadata = {
      toolResultDetails: {
        result: { content: [{ type: 'text', text: longText }] },
      },
    };
    const limited = limitCoworkMetadataForStorage(metadata) as typeof metadata;
    expect(limited.toolResultDetails.result.content[0].text.endsWith('(truncated for storage)')).toBe(true);
  });

  it('never touches imageAttachmentPreviews base64 or other metadata keys', () => {
    const bigBase64 = 'A'.repeat(COWORK_TOOL_DETAILS_MAX_STRING_CHARS * 3);
    const metadata = {
      imageAttachmentPreviews: [{ base64Data: bigBase64, mimeType: 'image/png' }],
      toolResultDetails: { aggregated: 'z'.repeat(COWORK_TOOL_DETAILS_MAX_STRING_CHARS + 1) },
      isThinking: true,
    };
    const limited = limitCoworkMetadataForStorage(metadata) as typeof metadata;
    expect(limited.imageAttachmentPreviews[0].base64Data).toBe(bigBase64);
    expect(limited.isThinking).toBe(true);
    expect(limited.toolResultDetails.aggregated.length).toBeLessThan(COWORK_TOOL_DETAILS_MAX_STRING_CHARS + 100);
  });

  it('does not mutate the caller object', () => {
    const longText = 'q'.repeat(COWORK_TOOL_DETAILS_MAX_STRING_CHARS + 10);
    const metadata = { toolResultDetails: { aggregated: longText } };
    limitCoworkMetadataForStorage(metadata);
    expect(metadata.toolResultDetails.aggregated).toBe(longText);
  });
});

describe('stringifyCoworkMetadataForStorage', () => {
  it('returns null for null/undefined', () => {
    expect(stringifyCoworkMetadataForStorage(null)).toBeNull();
    expect(stringifyCoworkMetadataForStorage(undefined)).toBeNull();
  });

  it('produces JSON that still parses after truncation', () => {
    const metadata = { toolResultDetails: { aggregated: 'a'.repeat(COWORK_TOOL_DETAILS_MAX_STRING_CHARS + 1) } };
    const json = stringifyCoworkMetadataForStorage(metadata);
    expect(json).not.toBeNull();
    const parsed = JSON.parse(json as string) as { toolResultDetails: { aggregated: string } };
    expect(parsed.toolResultDetails.aggregated.endsWith('(truncated for storage)')).toBe(true);
  });
});