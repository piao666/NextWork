import { describe, expect, test } from 'vitest';

import { extractPdfFormFields } from './pdfForm';

describe('extractPdfFormFields', () => {
  test('extracts text and checkbox values and joins arrays', () => {
    expect(extractPdfFormFields([
      { subtype: 'Widget', fieldName: 'bidderName', fieldValue: 'Acme' },
      { subtype: 'Widget', fieldName: 'tags', fieldValue: ['a', 'b'] },
      { subtype: 'Widget', fieldName: 'agree', fieldValue: 'Yes' },
      { subtype: 'Link', fieldName: 'ignored', fieldValue: 'x' },
      { subtype: 'Widget', fieldName: '', fieldValue: 'x' },
    ])).toEqual([
      { name: 'bidderName', value: 'Acme' },
      { name: 'tags', value: 'a, b' },
      { name: 'agree', value: 'Yes' },
    ]);
  });

  test('skips password fields and push buttons', () => {
    expect(extractPdfFormFields([
      { fieldName: 'secret', fieldValue: 'hunter2', fieldFlags: 1 << 13 },
      { fieldName: 'secret2', fieldValue: 'hunter3', password: true },
      { fieldName: 'submit', fieldValue: 'Send', fieldFlags: 1 << 16 },
    ])).toEqual([]);
  });

  test('radio widgets only report the selected button value', () => {
    const annotations = [
      { fieldName: 'method', fieldValue: 'B', buttonValue: 'A', radioButton: true },
      { fieldName: 'method', fieldValue: 'B', buttonValue: 'B', radioButton: true },
      { fieldName: 'flag', fieldValue: 'Yes', fieldFlags: 1 << 15, exportValue: 'Yes' },
      { fieldName: 'flag', fieldValue: 'Yes', fieldFlags: 1 << 15, exportValue: 'No' },
    ];
    expect(extractPdfFormFields(annotations)).toEqual([
      { name: 'method', value: 'B' },
      { name: 'flag', value: 'Yes' },
    ]);
  });
});
