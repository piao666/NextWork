import { type AutomationHost,createServerAutomationHost } from '@docx-editor.dev/core/automation';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';

import { makeWordFixture } from '../../../../../tests/fixtures/word';
import {
  WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE, WORD_REVIEW_UNAVAILABLE_REASON, WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE,
  WordEditMode, WordEditOutcomeStatus, WordRevisionAction,
} from '../../../../shared/office/word/wordAgent';
import { summarizeWordEditOutcomes } from '../../../../shared/office/word/wordEditOutcomes';
import {
  applyWordEdits as applyWithReview, listWordRevisions, readWordDocument, resolveWordRevisions as resolveWithReview,
  type WordAgentEdit, WordAgentError,
} from './wordAgentOperations';

type ReviewOptional<T> = Omit<T, 'reviewAvailable'> & { reviewAvailable?: boolean };

// These engine-semantics tests opt in explicitly; production passes the live session's capability.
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

async function documentXml(host: AutomationHost): Promise<string> {
  const saved = host.save();
  if (!saved.ok) throw new Error(saved.error.message);
  const zip = await JSZip.loadAsync(saved.bytes);
  return (await zip.file('word/document.xml')!.async('string'));
}

function paragraphId(host: AutomationHost, contains: string): string {
  const found = readWordDocument(host).paragraphs.find(paragraph => paragraph.text.includes(contains));
  if (!found) throw new Error(`No paragraph containing ${contains}`);
  return found.id;
}

function trackingModeOf(host: AutomationHost): string | undefined {
  const response = host.execute({ operations: [{ op: 'getChangeTrackingMode' }] });
  if (!response.ok) throw new Error('Could not read change tracking mode');
  return (response.results[0] as { value?: { text?: string } }).value?.text;
}

const replace = (paragraph: string, find: string, value: string): WordAgentEdit => ({
  type: 'replace_text', paragraph, find, replace: value,
});

describe('word agent tracked edits', () => {
  test('direct mode keeps applying immediately with applied outcomes', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const result = applyWordEdits(host, { edits: [replace(p, '第一段正文', '新段落正文')] });
    expect(result.outcomes).toEqual([{ origin: { list: 0, index: 0 }, status: WordEditOutcomeStatus.Applied }]);
    expect(result.applied).toBe(1);
    expect(result.proposed).toBe(0);
    const xml = await documentXml(host);
    expect(xml).toContain('新段落正文');
    expect(xml).not.toMatch(/<w:ins\b/);
    expect(xml).not.toMatch(/<w:del\b/);
  });

  test('tracked replace_text writes w:ins and w:del with the author and proposed outcomes', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const result = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '新段落正文')], mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(result.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    expect(result.proposed).toBe(1);
    expect(result.applied).toBe(0);
    expect(result.createdRevisionIds).toHaveLength(2);
    const xml = await documentXml(host);
    expect(xml).toMatch(/<w:ins\b/);
    expect(xml).toMatch(/<w:del\b/);
    expect(xml).toContain('w:author="KoniKoni"');
    expect(xml).toContain('新段落正文');
    expect(xml).toContain('第一段正文');
    expect(listWordRevisions(host).map(revision => revision.type).sort()).toEqual(['Delete', 'Insert']);
    expect(listWordRevisions(host).every(revision => revision.author === 'KoniKoni')).toBe(true);
    expect(summarizeWordEditOutcomes(result.outcomes)).toMatchObject({ failed: 0, proposed: 1, applied: 0 });
  });

  test('tracked set_text supports multiple lines and accept/reject restores the intended text', async () => {
    for (const action of [WordRevisionAction.Accept, WordRevisionAction.Reject]) {
      const host = await open();
      const p = paragraphId(host, '第一段正文');
      const result = applyWordEdits(host, {
        edits: [{ type: 'set_text', paragraph: p, text: '第一行\n第二行\n第三行' }], mode: WordEditMode.Tracked, author: 'KoniKoni',
      });
      expect(result.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Proposed });
      expect(result.proposed).toBe(1);
      expect(result.commits).toBeGreaterThan(0);
      expect(result.createdRevisionIds!.length).toBeGreaterThan(0);
      const xml = await documentXml(host);
      expect(xml).toContain('第一段正文');
      expect(xml.indexOf('第一行')).toBeLessThan(xml.indexOf('第二行'));
      expect(xml.indexOf('第二行')).toBeLessThan(xml.indexOf('第三行'));
      expect(trackingModeOf(host)).toBe('Off');
      const ids = result.createdRevisionIds!;
      const resolved = resolveWordRevisions(host, { action, revisionIds: ids, ownedIds: new Set(ids) });
      expect(resolved.remaining).toBe(0);
      const texts = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
      if (action === WordRevisionAction.Accept) {
        expect(texts).toContain('第一行');
        expect(texts).toContain('第二行');
        expect(texts).toContain('第三行');
        expect(texts).not.toContain('第一段正文，可以直接编辑。Hello Word.');
      } else {
        expect(texts).toContain('第一段正文，可以直接编辑。Hello Word.');
        expect(texts.join('\n')).not.toContain('第一行');
        expect(texts.join('\n')).not.toContain('第二行');
        expect(texts.join('\n')).not.toContain('第三行');
      }
      expect(listWordRevisions(host)).toHaveLength(0);
    }
  });

  test('tracked multiline insert_paragraph creates one tracked line per paragraph in order', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const result = applyWordEdits(host, {
      edits: [{ type: 'insert_paragraph', anchor: p, position: 'after', text: 'TRACK_ONE\nTRACK_TWO\nTRACK_THREE' }],
      mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(result.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Proposed });
    expect(result.createdRevisionIds!.length).toBeGreaterThan(0);
    const xml = await documentXml(host);
    expect(xml.indexOf('TRACK_ONE')).toBeGreaterThanOrEqual(0);
    expect(xml.indexOf('TRACK_ONE')).toBeLessThan(xml.indexOf('TRACK_TWO'));
    expect(xml.indexOf('TRACK_TWO')).toBeLessThan(xml.indexOf('TRACK_THREE'));
    const ids = result.createdRevisionIds!;
    const accepted = resolveWordRevisions(host, { action: WordRevisionAction.Accept, revisionIds: ids, ownedIds: new Set(ids) });
    expect(accepted.remaining).toBe(0);
    const texts = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
    expect(texts).toContain('TRACK_ONE');
    expect(texts).toContain('TRACK_TWO');
    expect(texts).toContain('TRACK_THREE');
  });

  test('tracked multiline insert_paragraph reject leaves the document unchanged', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const before = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
    const result = applyWordEdits(host, {
      edits: [{ type: 'insert_paragraph', anchor: p, position: 'after', text: 'REJECT_ONE\nREJECT_TWO' }],
      mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    const ids = result.createdRevisionIds!;
    const rejected = resolveWordRevisions(host, { action: WordRevisionAction.Reject, revisionIds: ids, ownedIds: new Set(ids) });
    expect(rejected.remaining).toBe(0);
    const after = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
    expect(after).toEqual(before);
  });

  test('tracked insert_paragraph edits sharing an anchor keep request order', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const result = applyWordEdits(host, {
      edits: [
        { type: 'insert_paragraph', anchor: p, position: 'after', text: 'TRACK_A_ONE\nTRACK_A_TWO' },
        { type: 'insert_paragraph', anchor: p, position: 'after', text: 'TRACK_B_ONE' },
      ],
      mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(result.outcomes.map(outcome => outcome.status)).toEqual(['proposed', 'proposed']);
    expect(result.warnings).toEqual([]);
    const ids = result.createdRevisionIds!;
    const accepted = resolveWordRevisions(host, { action: WordRevisionAction.Accept, revisionIds: ids, ownedIds: new Set(ids) });
    expect(accepted.remaining).toBe(0);
    const texts = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
    const aOne = texts.indexOf('TRACK_A_ONE');
    const aTwo = texts.indexOf('TRACK_A_TWO');
    const bOne = texts.indexOf('TRACK_B_ONE');
    expect(aOne).toBeGreaterThanOrEqual(0);
    expect(aTwo).toBe(aOne + 1);
    expect(bOne).toBe(aTwo + 1);
  });

  test.each([WordEditMode.Direct, WordEditMode.Tracked])('multiple insert_paragraph edits at the document end keep request order in %s mode', async (mode) => {
    const host = await open();
    const result = applyWordEdits(host, {
      edits: [
        { type: 'insert_paragraph', anchor: 'end', position: 'after', text: 'END_FIRST' },
        { type: 'insert_paragraph', anchor: 'end', position: 'after', text: 'END_SECOND' },
      ],
      mode,
    });
    expect(result.outcomes.map(outcome => outcome.status)).toEqual(mode === WordEditMode.Tracked ? ['proposed', 'proposed'] : ['applied', 'applied']);
    if (mode === WordEditMode.Tracked) {
      const ids = result.createdRevisionIds!;
      resolveWordRevisions(host, { action: WordRevisionAction.Accept, revisionIds: ids, ownedIds: new Set(ids) });
    }
    const texts = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
    const first = texts.indexOf('END_FIRST');
    expect(first).toBeGreaterThanOrEqual(0);
    expect(texts.indexOf('END_SECOND')).toBe(first + 1);
  });

  test('tracked insertion with a style keeps the style request as a tracked change', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const result = applyWordEdits(host, {
      edits: [{ type: 'insert_paragraph', anchor: p, position: 'after', text: 'STYLED_TRACK', style: 'Heading 1' }],
      mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(result.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Proposed });
    expect(result.warnings).toEqual([]);
    const xml = await documentXml(host);
    expect(xml).toContain('STYLED_TRACK');
    expect(xml).toMatch(/<w:pStyle w:val="Heading1"\/>/);
  });

  test('tracking mode is restored after tracked and direct edits', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    expect(trackingModeOf(host)).toBe('Off');
    applyWordEdits(host, { edits: [replace(p, '第一段正文', '新正文')], mode: WordEditMode.Tracked, author: 'KoniKoni' });
    expect(trackingModeOf(host)).toBe('Off');
    const heading = paragraphId(host, '中文文档');
    const direct = applyWordEdits(host, { edits: [replace(heading, '中文文档', '直接修改')] });
    expect(direct.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Applied });
    expect(await documentXml(host)).toContain('直接修改');
    expect(trackingModeOf(host)).toBe('Off');

    const switched = host.execute({ operations: [{ op: 'setChangeTrackingMode', mode: 'TrackMineOnly', author: 'User' }] });
    expect(switched.ok).toBe(true);
    expect(trackingModeOf(host)).toBe('TrackMineOnly');
    const revisionsBefore = listWordRevisions(host).length;
    const directWhileTrackMine = applyWordEdits(host, { edits: [replace(heading, '直接修改', '又直接改')] });
    expect(directWhileTrackMine.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Applied });
    expect(await documentXml(host)).toContain('又直接改');
    expect(listWordRevisions(host)).toHaveLength(revisionsBefore);
    expect(trackingModeOf(host)).toBe('TrackMineOnly');
    applyWordEdits(host, { edits: [replace(heading, '又直接改', '追踪恢复')], mode: WordEditMode.Tracked, author: 'KoniKoni' });
    expect(trackingModeOf(host)).toBe('TrackMineOnly');
  });
  test.each([
    ['insert_paragraph', { type: 'insert_paragraph', anchor: 'start', position: 'after', text: 'TRACKED_INSERTED' }, /<w:ins\b/, 'TRACKED_INSERTED'],
    ['delete_paragraph', { type: 'delete_paragraph' }, /<w:del\b/, '第一段正文'],
    ['format_text', { type: 'format_text', bold: true }, /<w:rPrChange\b/, '第一段正文'],
    ['format_paragraph', { type: 'format_paragraph', alignment: 'center' }, /<w:pPrChange\b/, '第一段正文'],
    ['insert_table', { type: 'insert_table', anchor: 'start', position: 'after', rows: [['TRACKED_TABLE_CELL']] }, /<w:ins\b/, 'TRACKED_TABLE_CELL'],
  ] as const)('tracked %s creates a pending revision', async (type, edit, pattern, text) => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const full = { ...edit, ...(type === 'delete_paragraph' || type === 'format_text' || type === 'format_paragraph' ? { paragraph: p } : {}) };
    const result = applyWordEdits(host, {
      edits: [full as WordAgentEdit], mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(result.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Proposed });
    expect(result.proposed).toBe(1);
    expect(result.applied).toBe(0);
    expect(result.commits).toBeGreaterThan(0);
    expect(result.createdRevisionIds!.length).toBeGreaterThan(0);
    const xml = await documentXml(host);
    expect(xml).toMatch(pattern);
    expect(xml).toContain(text);
    expect(listWordRevisions(host).length).toBeGreaterThan(0);
  });

  test.each([
    ['delete_paragraph', { type: 'delete_paragraph' }, '第一段正文', false],
    ['format_text', { type: 'format_text', bold: true }, '第一段正文', true],
    ['format_paragraph', { type: 'format_paragraph', alignment: 'center' }, '第一段正文', true],
    ['insert_table', { type: 'insert_table', anchor: 'start', position: 'after', rows: [['ROUND_TRIP_CELL']] }, 'ROUND_TRIP_CELL', true],
  ] as const)('tracked %s can be accepted or rejected with the expected result', async (type, edit, text, acceptedHasText) => {
    for (const action of [WordRevisionAction.Accept, WordRevisionAction.Reject]) {
      const host = await open();
      const p = paragraphId(host, '第一段正文');
      const full = { ...edit, ...(type === 'delete_paragraph' || type === 'format_text' || type === 'format_paragraph' ? { paragraph: p } : {}) };
      const result = applyWordEdits(host, {
        edits: [full as WordAgentEdit], mode: WordEditMode.Tracked, author: 'KoniKoni',
      });
      const ids = result.createdRevisionIds!;
      const resolved = resolveWordRevisions(host, { action, revisionIds: ids, ownedIds: new Set(ids) });
      expect(resolved.remaining).toBe(0);
      expect(listWordRevisions(host)).toHaveLength(0);
      const xml = await documentXml(host);
      expect(xml).not.toMatch(/<w:(ins|del|rPrChange|pPrChange)\b/);
      if (type === 'delete_paragraph') {
        const texts = readWordDocument(host).paragraphs.map(paragraph => paragraph.text);
        if (action === WordRevisionAction.Accept) expect(texts.join('\n')).not.toContain('第一段正文');
        else expect(texts).toContain('第一段正文，可以直接编辑。Hello Word.');
      } else if (type === 'format_text') {
        if (action === WordRevisionAction.Accept) expect(xml).toMatch(/<w:b(?:\s|\/>)/);
        else expect(xml).not.toMatch(/<w:b(?:\s|\/>)/);
      } else if (type === 'format_paragraph') {
        if (action === WordRevisionAction.Accept) expect(xml).toContain('<w:jc w:val="center"/>');
        else expect(xml).not.toContain('<w:jc w:val="center"/>');
      } else {
        expect(xml.includes(text)).toBe(action === WordRevisionAction.Accept ? acceptedHasText : !acceptedHasText);
      }
    }
  });

  test('not-found and ambiguous searches report their own statuses with zero commits', async () => {
    const host = await open({
      'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>same same</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
    });
    const p = paragraphId(host, 'same same');
    const ambiguous = applyWordEdits(host, { edits: [replace(p, 'same', 'x')] });
    expect(ambiguous.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Ambiguous, matches: 2 });
    expect(ambiguous.commits).toBe(0);
    const missing = applyWordEdits(host, { edits: [replace(p, 'absent', 'x')] });
    expect(missing.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.NotFound, matches: 0 });
    expect(missing.commits).toBe(0);
  });

  test('a tracked edit targeting a paragraph with its own pending revision is skipped with a structured conflict', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const first = applyWordEdits(host, { edits: [{ type: 'set_text', paragraph: p, text: '整段提议' }], mode: WordEditMode.Tracked, author: 'KoniKoni' });
    expect(first.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    const revisionsBefore = listWordRevisions(host);
    const revision = host.revision();
    const second = applyWordEdits(host, { edits: [replace(p, '整段', '再改')], mode: WordEditMode.Tracked, author: 'KoniKoni' });
    expect(second.outcomes[0]).toMatchObject({
      status: WordEditOutcomeStatus.Skipped,
      reason: 'pending-revision',
      conflict: { reason: 'pending-revision', revisions: revisionsBefore },
    });
    expect(second.outcomes[0].error).toContain('pending tracked revisions');
    expect(second.outcomes[0].error).not.toContain('word_resolve_revisions');
    expect(second.applied + second.proposed).toBe(0);
    expect(second.commits).toBe(0);
    expect(host.revision()).toBe(revision);
    expect(listWordRevisions(host)).toEqual(revisionsBefore);
  });

  test('resolve accept and reject round-trip tracked replacements', async () => {
    for (const action of [WordRevisionAction.Accept, WordRevisionAction.Reject]) {
      const host = await open();
      const p = paragraphId(host, '第一段正文');
      const applied = applyWordEdits(host, {
        edits: [{ type: 'set_text', paragraph: p, text: '替换后正文' }], mode: WordEditMode.Tracked, author: 'KoniKoni',
      });
      const ids = applied.createdRevisionIds!;
      expect(ids).toHaveLength(2);
      const resolved = resolveWordRevisions(host, { action, revisionIds: ids, ownedIds: new Set(ids) });
      expect(resolved.commits).toBe(1);
      expect(resolved.resolved.length).toBeGreaterThan(0);
      expect(resolved.remaining).toBe(0);
      const xml = await documentXml(host);
      expect(xml).not.toMatch(/<w:ins\b/);
      expect(xml).not.toMatch(/<w:del\b/);
      if (action === WordRevisionAction.Accept) expect(xml).toContain('替换后正文');
      else {
        expect(xml).toContain('第一段正文');
        expect(xml).not.toContain('替换后正文');
      }
    }
  });

  test('resolve refuses revision ids not owned by this editor session', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const applied = applyWordEdits(host, {
      edits: [{ type: 'set_text', paragraph: p, text: '替换后正文' }], mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    expect(() => resolveWordRevisions(host, {
      action: WordRevisionAction.Accept, revisionIds: applied.createdRevisionIds!, ownedIds: new Set(),
    })).toThrow(WordAgentError);
    expect(listWordRevisions(host)).toHaveLength(2);
  });

  test('an unknown mode is rejected before writing', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    expect(() => applyWordEdits(host, { edits: [replace(p, '第一段正文', 'x')], mode: 'tracked-all' })).toThrow(WordAgentError);
  });

  test('invalid occurrence, overlong text and bad formatting are rejected before the engine', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const before = await documentXml(host);
    const revision = host.revision();
    const badOccurrence = applyWordEdits(host, { edits: [{ ...replace(p, '第一段正文', 'x'), occurrence: 0 }] });
    expect(badOccurrence.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Error });
    expect(badOccurrence.outcomes[0].error).toContain('occurrence');
    const tooLong = applyWordEdits(host, { edits: [replace(p, '第一段正文', 'x'.repeat(20_001))] });
    expect(tooLong.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Error });
    expect(tooLong.outcomes[0].error).toContain('20000');
    const badColor = applyWordEdits(host, { edits: [{ type: 'format_text', paragraph: p, color: 'red' }] });
    expect(badColor.outcomes[0]).toMatchObject({ status: WordEditOutcomeStatus.Error });
    expect(badColor.outcomes[0].error).toContain('color');
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(before);
  });

  test('multiple insert_paragraph after the same anchor keep request order', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const result = applyWordEdits(host, {
      edits: [
        { type: 'insert_paragraph', anchor: p, position: 'after', text: 'INSERT_ONE' },
        { type: 'insert_paragraph', anchor: p, position: 'after', text: 'INSERT_TWO' },
      ],
    });
    expect(result.outcomes.map(outcome => outcome.status)).toEqual(['applied', 'applied']);
    const xml = await documentXml(host);
    expect(xml.indexOf('INSERT_ONE')).toBeGreaterThanOrEqual(0);
    expect(xml.indexOf('INSERT_TWO')).toBeGreaterThanOrEqual(0);
    expect(xml.indexOf('INSERT_ONE')).toBeLessThan(xml.indexOf('INSERT_TWO'));
  });

  test('insertion anchored inside a table cell stays inside that cell', async () => {
    const host = await open();
    const cellParagraph = readWordDocument(host).paragraphs.find(paragraph => paragraph.table && paragraph.text.includes('数量'));
    expect(cellParagraph).toBeTruthy();
    const result = applyWordEdits(host, {
      edits: [{ type: 'insert_paragraph', anchor: cellParagraph!.id, position: 'after', text: 'CELL_INSERT' }],
    });
    expect(result.outcomes[0].status).toBe('applied');
    const xml = await documentXml(host);
    const inserted = xml.indexOf('CELL_INSERT');
    expect(inserted).toBeGreaterThan(0);
    expect(inserted).toBeLessThan(xml.indexOf('</w:tbl>'));
  });
});

describe('word agent without the registered review module', () => {
  test('refuses every tracked edit before planning, with zero commits or document changes', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const beforeXml = await documentXml(host);
    const revision = host.revision();
    const modeBefore = trackingModeOf(host);
    const result = applyWordEdits(host, {
      edits: [
        replace(p, '第一段正文', '不应写入'),
        { type: 'format_text', paragraph: p, bold: true },
        { type: 'insert_paragraph', anchor: p, position: 'after', text: '不应插入' },
      ],
      mode: WordEditMode.Tracked, author: 'KoniKoni', reviewAvailable: false,
    });
    expect(result).toMatchObject({
      revision, applied: 0, proposed: 0, commits: 0, paragraphs: [], warnings: [],
    });
    expect(result.outcomes).toEqual([0, 1, 2].map(index => ({
      origin: { list: 0, index }, status: WordEditOutcomeStatus.Error,
      reason: WORD_REVIEW_UNAVAILABLE_REASON, error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE,
    })));
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(beforeXml);
    expect(listWordRevisions(host)).toEqual([]);
    expect(trackingModeOf(host)).toBe(modeBefore);
  });

  test('direct edits and the accepted read view still work without the review module', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const revision = host.revision();
    const result = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '直接写入成功')], mode: WordEditMode.Direct, reviewAvailable: false,
    });
    expect(result.outcomes).toEqual([{ origin: { list: 0, index: 0 }, status: WordEditOutcomeStatus.Applied }]);
    expect(result.applied).toBe(1);
    expect(result.commits).toBeGreaterThan(0);
    expect(host.revision()).toBeGreaterThan(revision);
    expect(readWordDocument(host).paragraphs.find(paragraph => paragraph.id === p)?.text).toContain('直接写入成功');
    expect(listWordRevisions(host)).toEqual([]);
  });

  test('refuses to resolve revisions without the review module and leaves them pending', async () => {
    const host = await open();
    const p = paragraphId(host, '第一段正文');
    const proposed = applyWordEdits(host, {
      edits: [replace(p, '第一段正文', '待处理修订')], mode: WordEditMode.Tracked, author: 'KoniKoni',
    });
    const ids = proposed.createdRevisionIds ?? [];
    expect(proposed.outcomes[0].status).toBe(WordEditOutcomeStatus.Proposed);
    expect(ids.length).toBeGreaterThan(0);
    const beforeXml = await documentXml(host);
    const revision = host.revision();
    const revisionsBefore = listWordRevisions(host);
    expect(revisionsBefore.map(revision => revision.id)).toEqual(expect.arrayContaining(ids));
    try {
      resolveWordRevisions(host, {
        action: WordRevisionAction.Accept, revisionIds: ids, ownedIds: new Set(ids), reviewAvailable: false,
      });
      throw new Error('resolve should have been refused');
    } catch (error) {
      expect(error).toBeInstanceOf(WordAgentError);
      expect((error as Error).message).toBe(WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE);
    }
    expect(host.revision()).toBe(revision);
    expect(await documentXml(host)).toBe(beforeXml);
    expect(listWordRevisions(host)).toEqual(revisionsBefore);
  });
});
