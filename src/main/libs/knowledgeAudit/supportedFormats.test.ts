import { describe, expect, test } from 'vitest';

import { KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS } from '../../../shared/knowledgeAudit/constants';
import { DocClassifyTextExt, isTextExtractable } from '../docClassify/textExtract';
import { isSupportedKnowledgeAuditFile } from './localDocumentParser';

describe('knowledge audit format contract', () => {
  test('matches the development specification section 7.2, including the HTM alias for HTML', () => {
    expect([...KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS].sort()).toEqual([
      'csv', 'docx', 'htm', 'html', 'markdown', 'md', 'pdf', 'pptx', 'txt', 'xlsx',
    ]);
  });

  test.each(KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS)('accepts .%s case-insensitively', (ext) => {
    expect(isSupportedKnowledgeAuditFile(`document.${ext}`)).toBe(true);
    expect(isSupportedKnowledgeAuditFile(`document.${ext.toUpperCase()}`)).toBe(true);
  });

  test.each(['json', 'doc', 'xls', 'ppt', 'ipynb', 'png'])('rejects unsupported .%s', (ext) => {
    expect(isSupportedKnowledgeAuditFile(`document.${ext}`)).toBe(false);
  });

  test('documents the exact differences from classification without removing its existing capabilities', () => {
    const auditFormats: readonly string[] = KNOWLEDGE_AUDIT_SUPPORTED_EXTENSIONS;
    const classificationFormats = Object.values(DocClassifyTextExt);
    expect(auditFormats.filter((ext) => !isTextExtractable(`document.${ext}`)).sort()).toEqual(['htm', 'html']);
    expect(classificationFormats.filter((ext) => !auditFormats.includes(ext)).sort()).toEqual(['doc', 'ipynb', 'json', 'xls']);
    expect(auditFormats.filter((ext) => isTextExtractable(`document.${ext}`)).sort()).toEqual([
      'csv', 'docx', 'markdown', 'md', 'pdf', 'pptx', 'txt', 'xlsx',
    ]);
  });
});
