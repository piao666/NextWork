import { type AutomationHost, createServerAutomationHost } from '@docx-editor.dev/core/automation';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import { makeWordFixture } from '../../../../../tests/fixtures/word';
import { WORD_READ_REVIEW_VIEW, WordEditMode, WordEditOutcomeStatus, WordRevisionAction } from '../../../../shared/office/word/wordAgent';
import {
  applyWordEdits as applyWithReview, listWordRevisions, readWordDocument, resolveWordRevisions as resolveWithReview,
  type WordAgentEdit,
} from './wordAgentOperations';
import { findStructurallyDeletedParagraphIds } from './wordStructuralRevisions';

type ReviewOptional<T> = Omit<T, 'reviewAvailable'> & { reviewAvailable?: boolean };

// Accepted-view semantics are engine capabilities; production enables them only when the module is registered.
function applyWordEdits(host: AutomationHost, request: ReviewOptional<Parameters<typeof applyWithReview>[1]>): ReturnType<typeof applyWithReview> {
  return applyWithReview(host, { ...request, reviewAvailable: request.reviewAvailable ?? true });
}
function resolveWordRevisions(host: AutomationHost, request: ReviewOptional<Parameters<typeof resolveWithReview>[1]>): ReturnType<typeof resolveWithReview> {
  return resolveWithReview(host, { ...request, reviewAvailable: request.reviewAvailable ?? true });
}

async function open(parts?: Record<string, string>): Promise<AutomationHost> {
  const opened = createServerAutomationHost(await makeWordFixture('中文文档', parts));
  if (!opened.ok) throw new Error(`Could not open fixture: ${opened.reason}`);
  return opened.host;
}

function bytesOf(host: AutomationHost): Uint8Array {
  const saved = host.save();
  if (!saved.ok) throw new Error(saved.error.message);
  return saved.bytes;
}

async function documentXml(host: AutomationHost): Promise<string> {
  const zip = await JSZip.loadAsync(bytesOf(host));
  return zip.file('word/document.xml')!.async('string');
}

async function openMutated(mutate: (xml: string) => string): Promise<{ host: AutomationHost; bytes: Uint8Array }> {
  const base = await open();
  const zip = await JSZip.loadAsync(bytesOf(base));
  const original = await zip.file('word/document.xml')!.async('string');
  const changed = mutate(original);
  expect(changed).not.toBe(original);
  zip.file('word/document.xml', changed);
  const bytes = await zip.generateAsync({ type: 'uint8array' });
  const opened = createServerAutomationHost(bytes);
  if (!opened.ok) throw new Error(`Could not open mutated fixture: ${opened.reason}`);
  return { host: opened.host, bytes };
}

function paragraphId(host: AutomationHost, contains: string): string {
  const found = readWordDocument(host).paragraphs.find(paragraph => paragraph.text.includes(contains));
  if (!found) throw new Error(`No paragraph containing ${contains}`);
  return found.id;
}

const replace = (paragraph: string, find: string, value: string): WordAgentEdit => ({
  type: 'replace_text', paragraph, find, replace: value,
});

const cellDel = '<w:cellDel w:id="901" w:author="Alice" w:date="2026-12-15T00:00:00Z"/>';
const rowDel = '<w:trPr><w:del w:id="902" w:author="Alice" w:date="2026-12-15T00:00:00Z"/></w:trPr>';

describe('word agent accepted review view', () => {
  test('reads accepted text for pending replacements while revisions stay pending', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '新正文')], mode: WordEditMode.Tracked, author: 'Alice',
    });
    expect(proposed.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const revisions = listWordRevisions(host);
    expect(revisions).toHaveLength(2);
    const revision = host.revision();
    const doc = readWordDocument(host);
    expect(doc.reviewView).toBe(WORD_READ_REVIEW_VIEW);
    expect(doc.paragraphs.find(paragraph => paragraph.id === p)?.text).toBe('新正文，可以直接编辑。Hello Word.');
    expect(doc.paragraphs.map(paragraph => paragraph.text).join('\n')).not.toContain('第一段正文');
    expect(host.revision()).toBe(revision);
    expect(listWordRevisions(host)).toEqual(revisions);
    const xml = await documentXml(host);
    expect(xml).toMatch(/<w:ins\b/);
    expect(xml).toMatch(/<w:del\b/);
  });

  test('reads pending insertions as accepted paragraphs without resolving them', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [{ type: 'insert_paragraph', anchor: p, position: 'after', text: '插入的接受视图' }],
      mode: WordEditMode.Tracked, author: 'Alice',
    });
    expect(proposed.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const revisions = listWordRevisions(host);
    expect(revisions.some(revision => revision.type === 'Insert')).toBe(true);
    const doc = readWordDocument(host);
    expect(doc.reviewView).toBe(WORD_READ_REVIEW_VIEW);
    const inserted = doc.paragraphs.find(paragraph => paragraph.text === '插入的接受视图');
    expect(inserted).toBeTruthy();
    expect(inserted?.id).toMatch(/^[0-9a-f]{8}$/i);
    expect(doc.total).toBe(doc.paragraphs.length);
    expect(listWordRevisions(host)).toEqual(revisions);
  });

  test('omits paragraphs whose paragraph mark is pending deletion but keeps revision metadata', async () => {
    const host = await open();
    const before = readWordDocument(host);
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [{ type: 'delete_paragraph', paragraph: p }], mode: WordEditMode.Tracked, author: 'Alice',
    });
    expect(proposed.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const bytes = bytesOf(host);
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytes);
    expect([...deletedParagraphIds]).toContain(p);
    const doc = readWordDocument(host, { deletedParagraphIds });
    expect(doc.reviewView).toBe(WORD_READ_REVIEW_VIEW);
    expect(doc.total).toBe(before.total - 1);
    expect(doc.paragraphs.some(paragraph => paragraph.id === p)).toBe(false);
    expect(doc.paragraphs.map(paragraph => paragraph.text).join('\n')).not.toContain('第一段正文');
    expect(doc.paragraphs.map(paragraph => paragraph.text)).toContain('中文文档');
    expect(doc.paragraphs.some(paragraph => paragraph.text === '')).toBe(true);
    expect(listWordRevisions(host).some(revision => revision.type === 'Delete' && revision.author === 'Alice')).toBe(true);
  });

  test('omits a tracked-deleted table cell without hiding its sibling cell', async () => {
    const { host, bytes } = await openMutated(xml => xml.replace(
      '<w:tcPr><w:tcW w:type="dxa" w:w="2500"/></w:tcPr><w:p w14:paraId="38AEB213"',
      `<w:tcPr><w:tcW w:type="dxa" w:w="2500"/>${cellDel}</w:tcPr><w:p w14:paraId="38AEB213"`,
    ));
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytes);
    expect([...deletedParagraphIds]).toEqual(['38AEB213']);
    const doc = readWordDocument(host, { deletedParagraphIds });
    expect(doc.paragraphs.some(paragraph => paragraph.text === '数量 42')).toBe(false);
    expect(doc.paragraphs.map(paragraph => paragraph.text)).toContain('项目');
    expect(doc.paragraphs.map(paragraph => paragraph.text)).toContain('第一段正文，可以直接编辑。Hello Word.');
    expect(doc.paragraphs.some(paragraph => paragraph.text === '')).toBe(true);
    expect(doc.total).toBe(doc.paragraphs.length);
  });

  test('omits every paragraph in a tracked-deleted table row and leaves later body paragraphs visible', async () => {
    const { host, bytes } = await openMutated(xml => xml.replace('<w:tr><w:tc>', `<w:tr>${rowDel}<w:tc>`));
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytes);
    expect([...deletedParagraphIds].sort()).toEqual(['38AEB213', '3E799254']);
    const before = readWordDocument(host);
    const doc = readWordDocument(host, { deletedParagraphIds });
    const texts = doc.paragraphs.map(paragraph => paragraph.text);
    expect(texts).not.toContain('项目');
    expect(texts).not.toContain('数量 42');
    expect(texts).toContain('中文文档');
    expect(texts).toContain('第一段正文，可以直接编辑。Hello Word.');
    expect(doc.total).toBe(before.total - 2);
    expect(doc.paragraphs.some(paragraph => paragraph.text === '')).toBe(true);
  });

  test('empty paragraphs are never guessed to be deleted', async () => {
    const host = await open();
    const bytes = bytesOf(host);
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytes);
    expect(deletedParagraphIds.size).toBe(0);
    const doc = readWordDocument(host, { deletedParagraphIds });
    expect(doc.paragraphs.some(paragraph => paragraph.text === '')).toBe(true);
    expect(doc.total).toBe(doc.paragraphs.length);
  });

  test('offset and limit page over the visible accepted paragraphs only', async () => {
    const { host, bytes } = await openMutated(xml => xml.replace('<w:tr><w:tc>', `<w:tr>${rowDel}<w:tc>`));
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytes);
    const all = readWordDocument(host, { deletedParagraphIds });
    const page = readWordDocument(host, { deletedParagraphIds, offset: 1, limit: 2 });
    expect(page.total).toBe(all.total);
    expect(page.paragraphs.map(paragraph => paragraph.id)).toEqual(all.paragraphs.slice(1, 3).map(paragraph => paragraph.id));
    expect(page.paragraphs.map(paragraph => paragraph.index)).toEqual([1, 2]);
  });
});

describe('word agent pending revision conflicts', () => {
  test('another author pending replacement blocks tracked and direct target edits without auto-accepting', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '爱丽丝提议')], mode: WordEditMode.Tracked, author: 'Alice',
    });
    expect(proposed.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const revisions = listWordRevisions(host);
    const before = await documentXml(host);
    const revision = host.revision();
    const tracked = applyWordEdits(host, {
      edits: [replace(p, '爱丽丝提议', '再次修改')], mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(tracked.outcomes[0]).toMatchObject({
      origin: { list: 0, index: 0 },
      status: WordEditOutcomeStatus.Skipped,
      reason: 'pending-revision',
      conflict: { reason: 'pending-revision', revisions },
    });
    expect(tracked.outcomes[0].conflict?.revisions.every(item => item.author === 'Alice')).toBe(true);
    expect(tracked.outcomes[0].error).toContain('pending tracked revisions');
    const direct = applyWordEdits(host, { edits: [replace(p, '爱丽丝提议', '直接修改')], mode: WordEditMode.Direct });
    expect(direct.outcomes[0]).toMatchObject({
      status: WordEditOutcomeStatus.Skipped, reason: 'pending-revision', conflict: { reason: 'pending-revision', revisions },
    });
    expect(tracked.applied + tracked.proposed + direct.applied + direct.proposed).toBe(0);
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(before);
    expect(listWordRevisions(host)).toEqual(revisions);
    expect(readWordDocument(host).paragraphs.find(paragraph => paragraph.id === p)?.text).toBe('爱丽丝提议，可以直接编辑。Hello Word.');
  });

  test('a pending revision is not owned merely because its author is KoniKoni', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '同名作者提议')], mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    const ids = proposed.createdRevisionIds!;
    expect(ids).toHaveLength(2);
    expect(listWordRevisions(host).every(revision => revision.author === 'KoniKoni')).toBe(true);
    expect(() => resolveWordRevisions(host, {
      action: WordRevisionAction.Accept, revisionIds: ids, ownedIds: new Set(),
    })).toThrow('Revision ');
    expect(listWordRevisions(host)).toHaveLength(2);
  });

  test('an unrelated paragraph remains editable while another paragraph has pending revisions', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const heading = paragraphId(host, '中文文档');
    applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '爱丽丝提议')], mode: WordEditMode.Tracked, author: 'Alice',
    });
    const revisions = listWordRevisions(host);
    const unrelated = applyWordEdits(host, { edits: [replace(heading, '中文文档', '修改后的标题')], mode: WordEditMode.Direct });
    expect(unrelated.outcomes[0].status).toBe(WordEditOutcomeStatus.Applied);
    expect(unrelated.applied).toBe(1);
    expect(listWordRevisions(host)).toEqual(revisions);
    const paragraphs = readWordDocument(host).paragraphs;
    expect(paragraphs.find(paragraph => paragraph.id === heading)?.text).toBe('修改后的标题');
    expect(paragraphs.find(paragraph => paragraph.id === p)?.text).toBe('爱丽丝提议，可以直接编辑。Hello Word.');
  });

  test('pending formatting blocks both target edits and insertions anchored to that paragraph', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const formatted = applyWordEdits(host, {
      edits: [{ type: 'format_text', paragraph: p, bold: true }], mode: WordEditMode.Tracked, author: 'Alice',
    });
    expect(formatted.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const revisions = listWordRevisions(host);
    expect(revisions.length).toBeGreaterThan(0);
    const before = await documentXml(host);
    const revision = host.revision();
    const anchored = applyWordEdits(host, {
      edits: [{ type: 'insert_paragraph', anchor: p, position: 'after', text: '不应插入' }],
      mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(anchored.outcomes[0]).toMatchObject({
      origin: { list: 0, index: 0 }, status: WordEditOutcomeStatus.Skipped, reason: 'pending-revision',
      conflict: { reason: 'pending-revision', revisions },
    });
    expect(anchored.commits).toBe(0);
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(before);
    expect(listWordRevisions(host)).toEqual(revisions);
    expect(readWordDocument(host).paragraphs.some(paragraph => paragraph.text.includes('不应插入'))).toBe(false);
  });

  test('a multi-edit batch is not written when any target has a pending conflict', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const heading = paragraphId(host, '中文文档');
    applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '爱丽丝提议')], mode: WordEditMode.Tracked, author: 'Alice',
    });
    const revisions = listWordRevisions(host);
    const before = await documentXml(host);
    const revision = host.revision();
    const mixed = applyWordEdits(host, {
      edits: [replace(heading, '中文文档', '不应生效的标题'), replace(p, '爱丽丝提议', '不应生效的正文')],
      mode: WordEditMode.Direct,
    });
    expect(mixed.outcomes[0]).toMatchObject({ origin: { list: 0, index: 0 }, status: WordEditOutcomeStatus.Error, error: 'Edit was not executed.' });
    expect(mixed.outcomes[1]).toMatchObject({
      origin: { list: 0, index: 1 }, status: WordEditOutcomeStatus.Skipped, reason: 'pending-revision',
      conflict: { reason: 'pending-revision', revisions },
    });
    expect(mixed.commits).toBe(0);
    expect(mixed.applied + mixed.proposed).toBe(0);
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(before);
    expect(listWordRevisions(host)).toEqual(revisions);
  });

  test('a stale id hidden by a pending paragraph deletion reports a structured conflict instead of a write', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [{ type: 'delete_paragraph', paragraph: p }], mode: WordEditMode.Tracked, author: 'Alice',
    });
    expect(proposed.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytesOf(host));
    const revisions = listWordRevisions(host);
    const before = await documentXml(host);
    const revision = host.revision();
    const stale = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '不应写入')], mode: WordEditMode.Direct, deletedParagraphIds,
    });
    expect(stale.outcomes[0]).toMatchObject({
      origin: { list: 0, index: 0 }, status: WordEditOutcomeStatus.Skipped, reason: 'pending-revision',
      conflict: { reason: 'pending-revision', revisions },
    });
    expect(stale.commits).toBe(0);
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(before);
    expect(listWordRevisions(host)).toEqual(revisions);
  });

  test('a paragraph in a pending-deleted table cell cannot be edited through its stale id', async () => {
    const { host, bytes } = await openMutated(xml => xml.replace(
      '<w:tcPr><w:tcW w:type="dxa" w:w="2500"/></w:tcPr><w:p w14:paraId="38AEB213"',
      `<w:tcPr><w:tcW w:type="dxa" w:w="2500"/>${cellDel}</w:tcPr><w:p w14:paraId="38AEB213"`,
    ));
    const deletedParagraphIds = await findStructurallyDeletedParagraphIds(bytes);
    const revisions = listWordRevisions(host);
    expect(revisions.length).toBeGreaterThan(0);
    const before = await documentXml(host);
    const revision = host.revision();
    const stale = applyWordEdits(host, {
      edits: [replace('38AEB213', '数量 42', '不应写入')], mode: WordEditMode.Direct, deletedParagraphIds,
    });
    expect(stale.outcomes[0]).toMatchObject({
      origin: { list: 0, index: 0 }, status: WordEditOutcomeStatus.Skipped, reason: 'pending-revision',
      conflict: { reason: 'pending-revision', revisions },
    });
    expect(stale.commits).toBe(0);
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(before);
    expect(listWordRevisions(host)).toEqual(revisions);
  });
});
