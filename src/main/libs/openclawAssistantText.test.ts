import { describe, expect, test } from 'vitest';

import {
  extractOpenClawAssistantStreamDelta,
  extractOpenClawAssistantStreamParts,
  extractOpenClawAssistantStreamText,
} from './openclawAssistantText';

describe('extractOpenClawAssistantStreamText', () => {
  test('extracts direct text field', () => {
    expect(extractOpenClawAssistantStreamText({ text: 'hello' })).toBe('hello');
  });

  test('extracts a raw delta without trimming token-boundary whitespace', () => {
    expect(extractOpenClawAssistantStreamDelta({ delta: ' world ' })).toBe(' world ');
  });

  test('extracts nested content parts', () => {
    expect(
      extractOpenClawAssistantStreamText({
        content: {
          parts: [
            { text: 'first' },
            { text: 'second' },
          ],
        },
      })
    ).toBe('first\nsecond');
  });

  test('extracts output_text and candidate text', () => {
    expect(
      extractOpenClawAssistantStreamText({
        candidates: [
          {
            content: [{ type: 'output_text', text: 'candidate output' }],
          },
        ],
      })
    ).toBe('candidate output');
  });

  test('extracts OpenAI-compatible reasoning fields as thinking', () => {
    expect(
      extractOpenClawAssistantStreamParts({
        content: [
          { type: 'text', text: 'visible answer' },
          { reasoning_content: 'check the config first' },
        ],
      })
    ).toEqual({
      text: 'visible answer',
      thinking: 'check the config first',
    });
  });

  test('strips leaked inline thinking tags from visible assistant text without dropping prior visible text', () => {
    expect(
      extractOpenClawAssistantStreamText({
        text: 'The user wants a summary.\n</think>\n这是最终答案',
      })
    ).toBe('The user wants a summary.\n\n这是最终答案');
  });

  test('converts balanced think tags into separate thinking output', () => {
    expect(
      extractOpenClawAssistantStreamParts({
        text: '<think>先看图像细节</think>这是一张截图',
      })
    ).toEqual({
      text: '这是一张截图',
      thinking: '先看图像细节',
    });
  });
});
