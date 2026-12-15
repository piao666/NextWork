import type {
  AutomationAlignment, AutomationBatchResponse, AutomationFontWrite, AutomationHandle, AutomationHost, AutomationOperation,
  AutomationOperationResult, AutomationParagraphFormatWrite, AutomationSpanRef,
} from '@docx-editor.dev/core/automation';

import {
  WORD_AGENT_AUTHOR, WORD_EDIT_MAX_TEXT_LENGTH, WORD_READ_REVIEW_VIEW, WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE,
  WORD_REVIEW_UNAVAILABLE_REASON, WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE, type WordAgentRevision, WordAlignment,
  WordDocumentEdge, WordEditMode, type WordEditOutcome, WordEditOutcomeStatus, WordEditType, WordInsertPosition,
  type WordRevisionAction,
} from '../../../../shared/office/word/wordAgent';
import { BODY_STYLE_NAME, HEADING_STYLE_NAME } from './wordStyles';

/**
 * Translates the agent's paragraph-addressed edits into the engine's automation protocol.
 *
 * One automation batch commits atomically, but the engine refuses a batch that touches one
 * paragraph in two incompatible ways (a text edit beside a format, two inserts at one anchor).
 * Edits are therefore scheduled into rounds: each round is one batch of compatible steps, and a
 * step that needs a paragraph created earlier waits for the round that creates it. Running the
 * same edits on a headless copy first rejects invalid or conflicting input before any live
 * write. A live call is not atomic: a later refused round can leave earlier rounds committed,
 * which is why every edit gets its own outcome.
 */

export class WordAgentError extends Error {}

/** A conservative preflight refusal: the target paragraph has pending revisions. */
class PendingRevisionConflict extends WordAgentError {
  constructor(message: string, readonly revisions: WordAgentRevision[]) {
    super(message);
  }
}

/** A refused engine round or failed search, carrying the edit it belongs to. */
class WordAgentStepError extends Error {
  constructor(message: string, readonly editIndex: number, readonly status: WordEditOutcomeStatus,
    readonly reason?: string, readonly matches?: number) {
    super(message);
  }
}

export interface WordAgentParagraph {
  id: string;
  index: number;
  style: string;
  text: string;
  table?: { table: number; row: number; cell: number };
}

export interface WordAgentDocument {
  revision: number;
  total: number;
  offset: number;
  paragraphs: WordAgentParagraph[];
  reviewView: typeof WORD_READ_REVIEW_VIEW;
}

export interface WordAgentEdit {
  type: string;
  paragraph?: string;
  anchor?: string;
  position?: string;
  find?: string;
  replace?: string;
  occurrence?: number;
  text?: string;
  style?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  highlight?: string;
  size?: number;
  font?: string;
  alignment?: string;
  lineSpacing?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  firstLineIndent?: number;
  leftIndent?: number;
  rows?: string[][];
}

export interface WordAgentEditResult {
  revision: number;
  applied: number;
  proposed: number;
  /** Batches that changed the document; each is one step in the engine's undo history. */
  commits: number;
  paragraphs: { id: string; text: string }[];
  warnings: string[];
  /** Per-edit outcome; a rejected edit never stops the report from naming the others. */
  outcomes: WordEditOutcome[];
  /** Revision handles created by a tracked call, in this session's automation host. */
  createdRevisionIds?: string[];
}

export interface WordAgentResolveResult {
  action: WordRevisionAction;
  revisionIds: string[];
  resolved: { key: string; author: string; kind: string }[];
  skipped: { key: string; reason: string }[];
  remaining: number;
  commits: number;
}

const DEFAULT_READ_LIMIT = 300;
const MAX_READ_LIMIT = 1000;
const MAX_PARAGRAPH_TEXT = 4000;
const MAX_TABLE_CELLS = 2000;
const MAX_ROUNDS = 64;
const PARAGRAPH_ID = /^[0-9a-f]{8}$/i;
/** Joins lines of one inserted block until the engine splits them into paragraphs. */
const LINE_DELIMITER = '\uE0B7';
const ALIGNMENT: Record<string, AutomationAlignment> = {
  [WordAlignment.Left]: 'Left', [WordAlignment.Center]: 'Centered', [WordAlignment.Right]: 'Right', [WordAlignment.Justify]: 'Justified',
};

type Value = {
  kind: string; handle?: AutomationHandle; handles?: AutomationHandle[]; text?: string; name?: string;
  spans?: AutomationSpanRef[]; span?: AutomationSpanRef;
};

function batch(host: AutomationHost, operations: unknown[], expectedRevision?: number): AutomationBatchResponse {
  return host.execute({ operations: operations as AutomationOperation[], ...(expectedRevision === undefined ? {} : { expectedRevision }) });
}

function reasonOf(result: AutomationOperationResult | undefined): string {
  if (result?.status === 'error') return `${result.error.message}${result.error.detail ? ` (${result.error.detail})` : ''}`;
  return result ? result.status : 'refused';
}

function valueOf(result: AutomationOperationResult | undefined, what: string): Value {
  if (!result || result.status !== 'ok') throw new WordAgentError(`Could not read ${what}: ${reasonOf(result)}`);
  return result.value as Value;
}

function queryAll(host: AutomationHost, operations: unknown[], what: string): Value[] {
  if (!operations.length) return [];
  return batch(host, operations).results.map(result => valueOf(result, what));
}

type ChangeTrackingMode = 'Off' | 'TrackAll' | 'TrackMineOnly';
const TRACKING_OFF: ChangeTrackingMode = 'Off';
const TRACKING_MINE_ONLY: ChangeTrackingMode = 'TrackMineOnly';

function trackingMode(host: AutomationHost): ChangeTrackingMode {
  const [mode] = queryAll(host, [{ op: 'getChangeTrackingMode' }], 'the change tracking mode');
  return mode.text === 'TrackAll' || mode.text === 'TrackMineOnly' ? mode.text : TRACKING_OFF;
}

function setTrackingMode(host: AutomationHost, mode: ChangeTrackingMode, author?: string): void {
  const response = batch(host, [{ op: 'setChangeTrackingMode', mode, ...(author ? { author } : {}) }]);
  if (!response.ok) throw new WordAgentError(`Could not set the change tracking mode: ${reasonOf(response.results[0])}.`);
}

interface ParagraphIndex {
  revision: number;
  body: AutomationHandle;
  handles: AutomationHandle[];
  ids: string[];
  byId: Map<string, AutomationHandle>;
  /** Paragraphs hidden from the accepted view by pending structural deletions. */
  hiddenById: Map<string, AutomationHandle>;
  ambiguous: Set<string>;
}

function indexParagraphs(host: AutomationHost, deletedParagraphIds: ReadonlySet<string> = new Set()): ParagraphIndex {
  const revision = host.revision();
  const [document] = queryAll(host, [{ op: 'getDocument' }], 'the document');
  const [body] = queryAll(host, [{ op: 'getBody', document: document.handle }], 'the document body');
  const [list] = queryAll(host, [{ op: 'getParagraphs', body: body.handle }], 'paragraphs');
  const allHandles = list.handles ?? [];
  const allIds = queryAll(host, allHandles.map(paragraph => ({ op: 'getParagraphId', paragraph })), 'paragraph ids').map(value => value.text ?? '');
  const handles: AutomationHandle[] = [];
  const ids: string[] = [];
  const hiddenById = new Map<string, AutomationHandle>();
  allHandles.forEach((handle, position) => {
    const id = allIds[position];
    const key = id.toUpperCase();
    if (deletedParagraphIds.has(key)) {
      if (key) hiddenById.set(key, handle);
      return;
    }
    handles.push(handle);
    ids.push(id);
  });
  const byId = new Map<string, AutomationHandle>();
  const ambiguous = new Set<string>();
  ids.forEach((id, index) => {
    const key = id.toUpperCase();
    if (!key) return;
    if (byId.has(key)) ambiguous.add(key);
    else byId.set(key, handles[index]);
  });
  for (const key of hiddenById.keys()) if (byId.has(key)) ambiguous.add(key);
  return { revision, body: body.handle!, handles, ids, byId, hiddenById, ambiguous };
}

/** Cell coordinates for paragraphs inside top-level tables. */
function tableCells(host: AutomationHost, body: AutomationHandle): Map<string, WordAgentParagraph['table']> {
  const cells = new Map<string, WordAgentParagraph['table']>();
  const [tables] = queryAll(host, [{ op: 'getTables', scope: { body } }], 'tables');
  const rows = queryAll(host, (tables.handles ?? []).map(table => ({ op: 'getTableRows', table })), 'table rows');
  const rowRefs = rows.flatMap((value, table) => (value.handles ?? []).map((row, rowIndex) => ({ row, table, rowIndex })));
  const cellValues = queryAll(host, rowRefs.map(ref => ({ op: 'getTableCells', row: ref.row })), 'table cells');
  const cellRefs = cellValues.flatMap((value, index) => (value.handles ?? []).map((cell, cellIndex) => ({ ...rowRefs[index], cell, cellIndex })))
    .slice(0, MAX_TABLE_CELLS);
  const bodies = queryAll(host, cellRefs.map(ref => ({ op: 'getTableCellBody', cell: ref.cell })), 'cell bodies');
  const paragraphs = queryAll(host, bodies.map(value => ({ op: 'getParagraphs', body: value.handle })), 'cell paragraphs');
  const owners = paragraphs.flatMap((value, index) => (value.handles ?? []).map(paragraph => ({ paragraph, ref: cellRefs[index] })));
  queryAll(host, owners.map(owner => ({ op: 'getParagraphId', paragraph: owner.paragraph })), 'cell paragraph ids').forEach((value, index) => {
    const { table, rowIndex, cellIndex } = owners[index].ref;
    cells.set((value.text ?? '').toUpperCase(), { table, row: rowIndex, cell: cellIndex });
  });
  return cells;
}

export function readWordDocument(host: AutomationHost, options: {
  offset?: number; limit?: number; deletedParagraphIds?: ReadonlySet<string>;
} = {}): WordAgentDocument {
  const index = indexParagraphs(host, options.deletedParagraphIds);
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const limit = Math.min(MAX_READ_LIMIT, Math.max(1, Math.floor(options.limit ?? DEFAULT_READ_LIMIT)));
  const slice = index.handles.slice(offset, offset + limit);
  const details = queryAll(host, slice.flatMap(paragraph => [
    { op: 'getReviewedText', span: { paragraph }, version: 'current' }, { op: 'getStyle', span: { paragraph } },
  ]), 'paragraph text');
  const cells = tableCells(host, index.body);
  const paragraphs = slice.map((_, position): WordAgentParagraph => {
    const id = index.ids[offset + position];
    const text = details[position * 2].text ?? '';
    const table = cells.get(id.toUpperCase());
    return {
      id, index: offset + position, style: details[position * 2 + 1].name ?? '',
      text: text.length > MAX_PARAGRAPH_TEXT ? `${text.slice(0, MAX_PARAGRAPH_TEXT)}…` : text,
      ...(table ? { table } : {}),
    };
  });
  return { revision: index.revision, total: index.handles.length, offset, paragraphs, reviewView: WORD_READ_REVIEW_VIEW };
}

const StepKind = {
  Text: 'text', Font: 'font', Format: 'format', Insert: 'insert', Split: 'split', Delete: 'delete', Table: 'table',
  Propose: 'propose',
} as const;
type StepKind = typeof StepKind[keyof typeof StepKind];

/** A paragraph known now, or one a previous step creates (a split yields several). */
type Target = { handle: AutomationHandle } | { step: number; part?: number };

interface Step {
  id: number;
  edit: number;
  kind: StepKind;
  target: Target;
  find?: { text: string; occurrence?: number };
  text?: string;
  where?: 'before' | 'after';
  font?: AutomationFontWrite;
  format?: AutomationParagraphFormatWrite;
  table?: { location: 'Before' | 'After'; rowCount: number; columnCount: number; values: string[][] };
  /** `tracked` edits become explicit propose* operations; deletion means an empty replacement. */
  propose?: { deletion?: boolean; wholeParagraph?: boolean };
  /** Styles of inserted paragraphs: a refusal becomes a warning, not a failed call. */
  optional?: boolean;
}

/** Which steps the engine accepts on one paragraph within one batch. */
function compatible(used: Set<StepKind>, kind: StepKind): boolean {
  if (!used.size) return true;
  // A proposal must not share a paragraph batch with another edit: transformations of the
  // same paragraph are sequenced in separate rounds so each is assessed against the last.
  if (used.has(StepKind.Propose) || kind === StepKind.Propose) return false;
  if (used.has(StepKind.Insert) || used.has(StepKind.Delete) || used.has(StepKind.Split)) return false;
  if (kind === StepKind.Insert || kind === StepKind.Delete || kind === StepKind.Split) return false;
  if (kind === StepKind.Text) return [...used].every(existing => existing === StepKind.Text);
  if (used.has(StepKind.Text)) return false;
  return !used.has(kind);
}

function requireString(value: unknown, field: string, edit: number): string {
  if (typeof value !== 'string' || !value.length) throw new WordAgentError(`Edit #${edit + 1}: "${field}" is required.`);
  return value;
}

function checkTextLength(value: string, field: string, edit: number): string {
  if (value.length > WORD_EDIT_MAX_TEXT_LENGTH) {
    throw new WordAgentError(`Edit #${edit + 1}: "${field}" exceeds ${WORD_EDIT_MAX_TEXT_LENGTH} characters.`);
  }
  return value;
}

function optionalText(value: unknown, field: string, edit: number): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') throw new WordAgentError(`Edit #${edit + 1}: "${field}" must be a string.`);
  return checkTextLength(value, field, edit);
}

function requireText(value: unknown, field: string, edit: number): string {
  if (typeof value !== 'string') throw new WordAgentError(`Edit #${edit + 1}: "${field}" must be a string.`);
  return checkTextLength(value, field, edit);
}

function occurrenceArg(value: unknown, edit: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new WordAgentError(`Edit #${edit + 1}: "occurrence" must be a positive integer.`);
  }
  return value;
}

function optionalBoolean(value: unknown, field: string, edit: number): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new WordAgentError(`Edit #${edit + 1}: "${field}" must be a boolean.`);
  }
}

function optionalFinite(value: unknown, field: string, edit: number): void {
  if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw new WordAgentError(`Edit #${edit + 1}: "${field}" must be a finite number.`);
  }
}

const lines = (text: string): string[] => text.replace(/\r\n?/g, '\n').split('\n');

/** Plan the agent's edits as steps; nothing is written here. */
function planSteps(
  host: AutomationHost, index: ParagraphIndex, edits: WordAgentEdit[], mode: WordEditMode,
  outcomes: (WordEditOutcome | undefined)[],
): Step[] {
  const steps: Step[] = [];
  const add = (step: Omit<Step, 'id'>): number => { steps.push({ ...step, id: steps.length }); return steps.length - 1; };
  const checkPending = (handle: AutomationHandle, edit: number, text: string): void => {
    const [scoped] = queryAll(host, [{ op: 'getRevisions', scope: { paragraph: handle } }], 'pending revisions');
    const pendingHandles = scoped.handles ?? [];
    if (!pendingHandles.length) return;
    throw new PendingRevisionConflict(
      `Edit #${edit + 1}: paragraph "${text}" has pending tracked revisions, so this target was not modified. `
      + 'This build does not offer revision accept or reject; tell the user about the pending revisions and edit another paragraph instead.',
      describeRevisions(host, pendingHandles),
    );
  };
  const paragraph = (id: unknown, edit: number, field = 'paragraph'): AutomationHandle => {
    const text = requireString(id, field, edit);
    const key = text.toUpperCase();
    if (PARAGRAPH_ID.test(text) && index.ambiguous.has(key)) {
      throw new WordAgentError(`Edit #${edit + 1}: paragraph "${text}" is ambiguous (more than one paragraph shares that id). Call word_read for current ids.`);
    }
    const handle = PARAGRAPH_ID.test(text) ? index.byId.get(key) : undefined;
    if (!handle) {
      const hidden = PARAGRAPH_ID.test(text) ? index.hiddenById.get(key) : undefined;
      if (hidden) {
        checkPending(hidden, edit, text);
        throw new WordAgentError(`Edit #${edit + 1}: paragraph "${text}" is not visible in the accepted review view. Call word_read for current ids.`);
      }
      throw new WordAgentError(`Edit #${edit + 1}: paragraph "${text}" does not exist. Call word_read for current ids.`);
    }
    checkPending(handle, edit, text);
    return handle;
  };
  let cellCache: Map<string, WordAgentParagraph['table']> | undefined;
  const containerOf = (id: string): string => {
    cellCache ??= tableCells(host, index.body);
    const cell = cellCache.get(id.toUpperCase());
    return cell ? `table:${cell.table}:${cell.row}:${cell.cell}` : 'body';
  };
  const anchor = (edit: WordAgentEdit, at: number): { handle: AutomationHandle; where: 'before' | 'after' } => {
    if (edit.anchor === WordDocumentEdge.Start) {
      if (!index.handles.length) throw new WordAgentError(`Edit #${at + 1}: the document has no paragraph to anchor an insertion.`);
      if (containerOf(index.ids[0]) !== 'body') {
        throw new WordAgentError(`Edit #${at + 1}: the document boundary is inside a table; anchor the insertion to a body paragraph id instead.`);
      }
      checkPending(index.handles[0], at, index.ids[0]);
      return { handle: index.handles[0], where: WordInsertPosition.Before };
    }
    if (edit.anchor === WordDocumentEdge.End) {
      if (!index.handles.length) throw new WordAgentError(`Edit #${at + 1}: the document has no paragraph to anchor an insertion.`);
      if (containerOf(index.ids[index.ids.length - 1]) !== 'body') {
        throw new WordAgentError(`Edit #${at + 1}: the document boundary is inside a table; anchor the insertion to a body paragraph id instead.`);
      }
      checkPending(index.handles[index.handles.length - 1], at, index.ids[index.ids.length - 1]);
      return { handle: index.handles[index.handles.length - 1], where: WordInsertPosition.After };
    }
    return { handle: paragraph(edit.anchor, at, 'anchor'), where: edit.position === WordInsertPosition.Before ? WordInsertPosition.Before : WordInsertPosition.After };
  };
  /** A block of lines lands as one paragraph, then splits into one paragraph per line. */
  const writeLines = (at: number, created: number, count: number, style?: string) => {
    let parts: Target[] = [{ step: created }];
    if (count > 1) {
      const split = add({ edit: at, kind: StepKind.Split, target: { step: created } });
      parts = Array.from({ length: count }, (_, part) => ({ step: split, part }));
    }
    if (style) for (const target of parts) add({ edit: at, kind: StepKind.Format, target, format: { style }, optional: true });
  };

  edits.forEach((edit, at) => {
    try {
    if (mode === WordEditMode.Tracked) {
        if (edit?.type === WordEditType.ReplaceText) {
          const target = paragraph(edit.paragraph, at);
          const find = checkTextLength(requireString(edit.find, 'find', at), 'find', at);
          const occurrence = occurrenceArg(edit.occurrence, at);
          const replacement = optionalText(edit.replace, 'replace', at);
          if (/[\r\n]/.test(replacement)) {
            throw new WordAgentError(`Edit #${at + 1}: tracked replace_text cannot insert paragraph breaks; use direct mode or separate edits.`);
          }
          add({ edit: at, kind: StepKind.Propose, target: { handle: target }, find: { text: find, occurrence },
            text: replacement, propose: { deletion: replacement.length === 0 } });
          return;
        }
        if (edit?.type === WordEditType.SetText) {
          const target = paragraph(edit.paragraph, at);
          const texts = lines(requireText(edit.text, 'text', at));
          const first = add({ edit: at, kind: StepKind.Propose, target: { handle: target }, text: texts[0],
            propose: { deletion: texts[0].length === 0, wholeParagraph: true } });
          let previous = first;
          for (let line = 1; line < texts.length; line++) {
            const anchor: Target = line === 1 ? { handle: target } : { step: previous };
            previous = add({ edit: at, kind: StepKind.Insert, target: anchor, where: 'after', text: texts[line] });
          }
          return;
        }
      }
    switch (edit?.type) {
      case WordEditType.ReplaceText:
        checkTextLength(requireString(edit.find, 'find', at), 'find', at);
        optionalText(edit.replace, 'replace', at);
        add({ edit: at, kind: StepKind.Text, target: { handle: paragraph(edit.paragraph, at) },
          find: { text: requireString(edit.find, 'find', at), occurrence: occurrenceArg(edit.occurrence, at) },
          text: optionalText(edit.replace, 'replace', at) });
        break;
      case WordEditType.SetText: {
        const target = paragraph(edit.paragraph, at);
        const texts = lines(requireText(edit.text, 'text', at));
        const created = add({ edit: at, kind: StepKind.Text, target: { handle: target }, text: texts.join(LINE_DELIMITER) });
        if (texts.length > 1) add({ edit: at, kind: StepKind.Split, target: { step: created } });
        break;
      }
      case WordEditType.InsertParagraph: {
        const target = anchor(edit, at);
        const texts = lines(checkTextLength(requireString(edit.text, 'text', at), 'text', at));
        const anchorStyle = queryAll(host, [{ op: 'getStyle', span: { paragraph: target.handle } }], 'anchor style')[0].name ?? '';
        // Word gives the paragraph after a heading its body style; do the same unless told otherwise.
        const style = edit.style ?? (HEADING_STYLE_NAME.test(anchorStyle) ? BODY_STYLE_NAME : undefined);
        if (mode === WordEditMode.Tracked) {
          const parts: Target[] = [];
          let previous: Target = { handle: target.handle };
          for (let line = 0; line < texts.length; line++) {
            const created = add({ edit: at, kind: StepKind.Insert, target: previous,
              where: line === 0 ? target.where : 'after', text: texts[line] });
            parts.push({ step: created });
            previous = { step: created };
          }
          if (style) for (const part of parts) add({ edit: at, kind: StepKind.Format, target: part, format: { style }, optional: true });
          break;
        }
        const created = add({ edit: at, kind: StepKind.Insert, target: { handle: target.handle }, where: target.where, text: texts.join(LINE_DELIMITER) });
        writeLines(at, created, texts.length, style);
        break;
      }
      case WordEditType.DeleteParagraph:
        add({ edit: at, kind: StepKind.Delete, target: { handle: paragraph(edit.paragraph, at) } });
        break;
      case WordEditType.FormatText: {
        for (const field of ['bold', 'italic', 'underline', 'strike'] as const) optionalBoolean(edit[field], field, at);
        if (edit.color !== undefined && (typeof edit.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(edit.color))) {
          throw new WordAgentError(`Edit #${at + 1}: "color" must be a hex color such as #C00000.`);
        }
        if (edit.size !== undefined && (typeof edit.size !== 'number' || !Number.isFinite(edit.size) || edit.size <= 0)) {
          throw new WordAgentError(`Edit #${at + 1}: "size" must be a positive number.`);
        }
        if (edit.highlight !== undefined && (typeof edit.highlight !== 'string' || !edit.highlight.length)) {
          throw new WordAgentError(`Edit #${at + 1}: "highlight" must be a Word highlight name or "none".`);
        }
        if (edit.font !== undefined && (typeof edit.font !== 'string' || !edit.font.length || edit.font.length > 200)) {
          throw new WordAgentError(`Edit #${at + 1}: "font" must be a font family name.`);
        }
        const font: AutomationFontWrite = {
          ...(edit.bold !== undefined ? { bold: edit.bold } : {}),
          ...(edit.italic !== undefined ? { italic: edit.italic } : {}),
          ...(edit.underline !== undefined ? { underline: edit.underline ? 'Single' : 'None' } : {}),
          ...(edit.strike !== undefined ? { strikeThrough: edit.strike } : {}),
          ...(edit.color ? { color: edit.color } : {}),
          ...(edit.highlight ? { highlightColor: edit.highlight.toLowerCase() === 'none' ? null : edit.highlight } : {}),
          ...(edit.size !== undefined ? { size: edit.size } : {}),
          ...(edit.font ? { name: edit.font } : {}),
        };
        if (!Object.keys(font).length) throw new WordAgentError(`Edit #${at + 1}: format_text needs at least one formatting field.`);
        const findText = edit.find === undefined ? undefined : checkTextLength(requireString(edit.find, 'find', at), 'find', at);
        add({ edit: at, kind: StepKind.Font, target: { handle: paragraph(edit.paragraph, at) }, font,
          ...(findText ? { find: { text: findText, occurrence: occurrenceArg(edit.occurrence, at) } } : {}) });
        break;
      }
      case WordEditType.FormatParagraph: {
        if (edit.alignment && !ALIGNMENT[edit.alignment]) throw new WordAgentError(`Edit #${at + 1}: unknown alignment "${edit.alignment}".`);
        if (edit.alignment !== undefined && !edit.alignment) {
          throw new WordAgentError(`Edit #${at + 1}: "alignment" must be left, center, right or justify.`);
        }
        if (edit.style !== undefined && (typeof edit.style !== 'string' || !edit.style.length || edit.style.length > 200)) {
          throw new WordAgentError(`Edit #${at + 1}: "style" must be a paragraph style name.`);
        }
        for (const field of ['lineSpacing', 'spaceBefore', 'spaceAfter', 'firstLineIndent', 'leftIndent'] as const) {
          optionalFinite(edit[field], field, at);
        }
        const format: AutomationParagraphFormatWrite = {
          ...(edit.style ? { style: edit.style } : {}),
          ...(edit.alignment ? { alignment: ALIGNMENT[edit.alignment] } : {}),
          ...(edit.lineSpacing !== undefined ? { lineSpacing: edit.lineSpacing } : {}),
          ...(edit.spaceBefore !== undefined ? { spaceBefore: edit.spaceBefore } : {}),
          ...(edit.spaceAfter !== undefined ? { spaceAfter: edit.spaceAfter } : {}),
          ...(edit.firstLineIndent !== undefined ? { firstLineIndent: edit.firstLineIndent } : {}),
          ...(edit.leftIndent !== undefined ? { leftIndent: edit.leftIndent } : {}),
        };
        if (!Object.keys(format).length) throw new WordAgentError(`Edit #${at + 1}: format_paragraph needs at least one field.`);
        add({ edit: at, kind: StepKind.Format, target: { handle: paragraph(edit.paragraph, at) }, format });
        break;
      }
      case WordEditType.InsertTable: {
        const rows = Array.isArray(edit.rows) ? edit.rows.map(row => (Array.isArray(row) ? row.map(cell => String(cell ?? '')) : [])) : [];
        const columnCount = Math.max(0, ...rows.map(row => row.length));
        if (!rows.length || !columnCount || rows.length > 200 || columnCount > 30) {
          throw new WordAgentError(`Edit #${at + 1}: rows must be a non-empty table of at most 200 rows and 30 columns.`);
        }
        const target = anchor(edit, at);
        add({ edit: at, kind: StepKind.Table, target: { handle: target.handle }, table: {
          location: target.where === WordInsertPosition.Before ? 'Before' : 'After', rowCount: rows.length, columnCount,
          values: rows.map(row => [...row, ...Array<string>(columnCount - row.length).fill('')]),
        } });
        break;
      }
      default:
        throw new WordAgentError(`Edit #${at + 1}: unknown edit type "${String(edit?.type)}".`);
    }
    } catch (error) {
      if (!(error instanceof WordAgentError)) throw error;
      if (error instanceof PendingRevisionConflict) {
        outcomes[at] = {
          origin: { list: 0, index: at }, status: WordEditOutcomeStatus.Skipped, reason: 'pending-revision', error: error.message,
          conflict: { reason: 'pending-revision', revisions: error.revisions },
        };
      } else {
        outcomes[at] = { origin: { list: 0, index: at }, status: WordEditOutcomeStatus.Error, error: error.message };
      }
    }
  });
  return steps;
}

/**
 * Several `insert_paragraph ... after` edits sharing one anchor must be applied in reverse
 * request order, so the final document order matches the request order.
 */
function orderInsertionSteps(steps: Step[], edits: WordAgentEdit[]): Step[] {
  if (steps.length < 2) return steps;
  const groups = new Map<string, number[]>();
  edits.forEach((edit, at) => {
    if (edit?.type !== WordEditType.InsertParagraph || edit.position === WordInsertPosition.Before) return;
    if (edit.anchor === WordDocumentEdge.Start || !edit.anchor) return;
    const anchorKey = edit.anchor === WordDocumentEdge.End ? '\u0000end' : edit.anchor;
    const list = groups.get(anchorKey) ?? [];
    list.push(at);
    groups.set(anchorKey, list);
  });
  const order = [...new Set(steps.map(step => step.edit))];
  let changed = false;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const positions = list.map(edit => order.indexOf(edit)).filter(position => position >= 0).sort((a, b) => a - b);
    if (positions.length < 2) continue;
    const reversed = positions.map(position => order[position]).reverse();
    positions.forEach((position, index) => { order[position] = reversed[index]; });
    changed = true;
  }
  if (!changed) return steps;
  const byEdit = new Map<number, Step[]>();
  for (const step of steps) {
    const list = byEdit.get(step.edit) ?? [];
    list.push(step);
    byEdit.set(step.edit, list);
  }
  return order.flatMap(edit => byEdit.get(edit) ?? []);
}

/**
 * Apply one agent call. Preflight rejects invalid, unsupported or pending-revision-conflicting
 * edits before any write. After writing starts, rounds run in order and a refused round stops
 * the remaining rounds; earlier rounds stay committed. A headless rehearsal lets callers keep
 * the visible document untouched on predictable refusals, not on an unexpected live failure.
 *
 * Direct edits apply immediately. Tracked edits run with the engine's TrackMineOnly mode
 * and `author`: text replacement uses explicit propose* operations, while the other edit
 * types produce the engine's native tracked formatting, paragraph and table revisions.
 * Multi-line set_text/insert_paragraph run as one tracked replacement/insertion per line.
 */
export function applyWordEdits(host: AutomationHost, request: {
  expectedRevision?: number; edits: WordAgentEdit[]; mode?: string; author?: string;
  /** Whether the live editor registered the optional review module required by tracked mode. */
  reviewAvailable: boolean;
  /** Paragraph ids that pending structural deletions (row, cell, paragraph mark) removed. */
  deletedParagraphIds?: ReadonlySet<string>;
}): WordAgentEditResult {
  const edits = Array.isArray(request.edits) ? request.edits : [];
  if (!edits.length) throw new WordAgentError('No edits were provided.');
  if (request.mode !== undefined && request.mode !== WordEditMode.Direct && request.mode !== WordEditMode.Tracked) {
    throw new WordAgentError(`Unknown edit mode "${String(request.mode)}"; use "direct" or "tracked".`);
  }
  const mode = request.mode === WordEditMode.Tracked ? WordEditMode.Tracked : WordEditMode.Direct;
  const tracked = mode === WordEditMode.Tracked;
  if (tracked && !request.reviewAvailable) {
    return {
      revision: host.revision(), applied: 0, proposed: 0, commits: 0, paragraphs: [], warnings: [],
      outcomes: edits.map((_, index) => ({
        origin: { list: 0, index }, status: WordEditOutcomeStatus.Error,
        reason: WORD_REVIEW_UNAVAILABLE_REASON, error: WORD_TRACKED_CHANGES_UNAVAILABLE_MESSAGE,
      })),
    };
  }
  const author = (request.author ?? WORD_AGENT_AUTHOR).trim();
  if (tracked && !author) throw new WordAgentError('A non-empty author is required for tracked edits.');
  const current = host.revision();
  if (request.expectedRevision !== undefined && request.expectedRevision !== current) {
    throw new WordAgentError(`The document changed since revision ${request.expectedRevision} (now ${current}). Call word_read again and retry with the new ids and revision.`);
  }
  const index = indexParagraphs(host, request.deletedParagraphIds);
  const outcomes: (WordEditOutcome | undefined)[] = new Array(edits.length).fill(undefined);
  const steps = orderInsertionSteps(planSteps(host, index, edits, mode, outcomes), edits);
  const finalizeOutcomes = (): WordEditOutcome[] => edits.map((_, at) => outcomes[at] ?? ({
    origin: { list: 0, index: at }, status: WordEditOutcomeStatus.Error, error: 'Edit was not executed.',
  }));
  // Refuse the whole call before any write when a planned edit is invalid or unsupported.
  if (outcomes.some(outcome => outcome?.status === WordEditOutcomeStatus.Error
    || outcome?.status === WordEditOutcomeStatus.Skipped)) {
    return {
      revision: host.revision(), applied: 0, proposed: 0, commits: 0, paragraphs: [], warnings: [],
      outcomes: finalizeOutcomes(),
    };
  }
  const beforeRevisions = tracked ? new Set(revisionIds(host, index.body)) : undefined;
  const previousMode = trackingMode(host);
  const desiredMode = tracked ? TRACKING_MINE_ONLY : TRACKING_OFF;
  const switchedMode = tracked || previousMode !== TRACKING_OFF;
  if (switchedMode) setTrackingMode(host, desiredMode, tracked ? author : undefined);
  try {
  const produced = new Map<number, AutomationHandle[]>();
  const touched = new Map<string, AutomationHandle>();
  const deleted = new Set<string>();
  const warnings: string[] = [];
  const executed = new Set<number>();
  const stepIdsByEdit = new Map<number, number[]>();
  for (const step of steps) {
    const ids = stepIdsByEdit.get(step.edit) ?? [];
    ids.push(step.id);
    stepIdsByEdit.set(step.edit, ids);
  }
  let commits = 0;
  const resolve = (target: Target): AutomationHandle | undefined =>
    ('handle' in target ? target.handle : produced.get(target.step)?.[target.part ?? 0]);

  const runRound = (round: Step[]): void => {
    const searches = round.filter(step => step.find);
    const found = queryAll(host, searches.map(step => ({
      op: 'search', scope: { paragraph: resolve(step.target) }, text: step.find!.text, options: { matchCase: true },
    })), 'search results');
    const spans = new Map<number, AutomationSpanRef>();
    searches.forEach((step, position) => {
      const matches = found[position].spans ?? [];
      const { text, occurrence } = step.find!;
      const label = `Edit #${step.edit + 1}`;
      if (!matches.length) {
        throw new WordAgentStepError(`${label}: "${text}" was not found in paragraph ${edits[step.edit].paragraph}.`,
          step.edit, WordEditOutcomeStatus.NotFound, undefined, 0);
      }
      if (occurrence === undefined && matches.length > 1) {
        throw new WordAgentStepError(`${label}: "${text}" occurs ${matches.length} times in paragraph ${edits[step.edit].paragraph}; pass "occurrence" (1-based) or a longer phrase.`,
          step.edit, WordEditOutcomeStatus.Ambiguous, undefined, matches.length);
      }
      const span = matches[(occurrence ?? 1) - 1];
      if (!span) {
        throw new WordAgentStepError(`${label}: occurrence ${occurrence} does not exist (${matches.length} found).`,
          step.edit, WordEditOutcomeStatus.NotFound, undefined, matches.length);
      }
      spans.set(step.id, span);
    });
    const operations = round.map(step => {
      if (step.kind === StepKind.Propose) {
        const paragraph = resolve(step.target)!;
        const span = step.propose?.wholeParagraph ? { paragraph } : (spans.get(step.id) ?? { paragraph });
        if (step.propose?.deletion) return { op: 'proposeDeletion', span, author };
        return { op: 'proposeReplacement', span, text: step.text ?? '', author };
      }
      const paragraph = resolve(step.target)!;
      switch (step.kind) {
        case StepKind.Text: return { op: 'replaceSpan', span: spans.get(step.id) ?? { paragraph }, text: step.text };
        case StepKind.Font: return { op: 'setFont', span: spans.get(step.id) ?? { paragraph }, font: step.font };
        case StepKind.Format: return { op: 'setParagraphFormat', paragraph: { paragraph }, format: step.format };
        case StepKind.Insert: return { op: 'insertParagraph', anchor: { paragraph }, where: step.where, text: step.text };
        case StepKind.Split: return { op: 'splitParagraph', paragraph, delimiters: [LINE_DELIMITER], trimDelimiters: true };
        case StepKind.Delete: return { op: 'deleteParagraph', paragraph };
        case StepKind.Table: return { op: 'insertTable', span: { paragraph }, ...step.table };
        default: return { op: 'replaceSpan', span: { paragraph }, text: '' };
      }
    });
    const response = batch(host, operations, host.revision());
    if (!response.ok) {
      const failed = Math.max(0, response.results.findIndex(result => result.status === 'error'));
      const step = round[failed] ?? round[0];
      const refused = response.results[failed];
      const message = `Edit #${step.edit + 1} (${edits[step.edit].type}) was refused: ${reasonOf(refused)}.`;
      if (refused?.status === 'error' && refused.error.code === 'unsupported-revision') {
        throw new WordAgentStepError(message, step.edit, WordEditOutcomeStatus.Skipped, 'pre-existing-revisions');
      }
      throw new WordAgentStepError(message, step.edit, WordEditOutcomeStatus.Error);
    }
    if (response.changed) commits++;
    round.forEach(step => { executed.add(step.id); });
    round.forEach((step, position) => {
      const value = (response.results[position] as { value?: Value }).value;
      if (step.kind === StepKind.Insert && value?.handle) produced.set(step.id, [value.handle]);
      if (step.kind === StepKind.Split) {
        const parts = (value?.spans ?? []).flatMap(span => ('start' in span && 'paragraph' in span.start ? [span.start.paragraph] : []));
        produced.set(step.id, parts);
      }
      const paragraph = resolve(step.target);
      if (step.kind === StepKind.Delete && paragraph) deleted.add(paragraph.ref);
      else if (paragraph) touched.set(paragraph.ref, paragraph);
      for (const handle of produced.get(step.id) ?? []) touched.set(handle.ref, handle);
    });
  };

  const schedule = (pending: Step[], optional: boolean): void => {
    let queue = pending;
    for (let round = 0; queue.length; round++) {
      if (round >= MAX_ROUNDS) throw new WordAgentError('Too many dependent edits in one call; split them into several word_edit calls.');
      const used = new Map<string, Set<StepKind>>();
      const blocked = new Set<string>();
      const batchSteps: Step[] = [];
      const deferred: Step[] = [];
      let solitary = false;
      for (const step of queue) {
        const paragraph = resolve(step.target);
        const key = paragraph?.ref ?? `step:${'step' in step.target ? step.target.step : ''}`;
        const kinds = used.get(key) ?? new Set<StepKind>();
        const fits = paragraph && !solitary && !blocked.has(key) && compatible(kinds, step.kind)
          && (step.kind !== StepKind.Table || !batchSteps.length)
          && (step.kind !== StepKind.Propose || !batchSteps.length);
        if (!fits) {
          // Later steps on the same paragraph keep their order behind this one.
          blocked.add(key);
          deferred.push(step);
          continue;
        }
        kinds.add(step.kind);
        used.set(key, kinds);
        batchSteps.push(step);
        if (step.kind === StepKind.Table) solitary = true;
      }
      if (!batchSteps.length) throw new WordAgentError('Some edits depend on paragraphs that were never created.');
      if (!optional) runRound(batchSteps);
      else {
        try {
          runRound(batchSteps);
        } catch {
          // Salvage what applies; report the styles the document does not define.
          for (const step of batchSteps) {
            try { runRound([step]); } catch { warnings.push(`Paragraph style "${step.format?.style}" could not be applied (edit #${step.edit + 1}). Use a style name defined in this document.`); }
          }
        }
      }
      queue = deferred;
    }
  };

  let failure: WordAgentStepError | WordAgentError | undefined;
  let failedEditIndex: number | undefined;
  try {
    schedule(steps.filter(step => !step.optional), false);
    schedule(steps.filter(step => step.optional), true);
  } catch (error) {
    if (error instanceof WordAgentStepError) {
      failure = error;
      failedEditIndex = error.editIndex;
    } else if (error instanceof WordAgentError) {
      failure = error;
    } else {
      throw error;
    }
  }

  for (let at = 0; at < edits.length; at++) {
    if (outcomes[at]) continue;
    const ids = stepIdsByEdit.get(at) ?? [];
    if (ids.length && ids.every(id => executed.has(id))) {
      outcomes[at] = { origin: { list: 0, index: at }, status: tracked ? WordEditOutcomeStatus.Proposed : WordEditOutcomeStatus.Applied };
      continue;
    }
    if (failure instanceof WordAgentStepError && failedEditIndex === at) {
      const outcome: WordEditOutcome = { origin: { list: 0, index: at }, status: failure.status };
      if (failure.reason) outcome.reason = failure.reason;
      if (failure.matches !== undefined) outcome.matches = failure.matches;
      if (failure.status !== WordEditOutcomeStatus.Skipped) outcome.error = failure.message;
      outcomes[at] = outcome;
    } else if (failure) {
      outcomes[at] = failedEditIndex !== undefined && at > failedEditIndex
        ? { origin: { list: 0, index: at }, status: WordEditOutcomeStatus.Skipped, reason: 'previous-edit-failed' }
        : { origin: { list: 0, index: at }, status: WordEditOutcomeStatus.Error, error: failure.message };
    } else {
      outcomes[at] = { origin: { list: 0, index: at }, status: WordEditOutcomeStatus.Error, error: 'Edit was not executed.' };
    }
  }

  const handles = [...touched.values()].filter(handle => !deleted.has(handle.ref));
  const details = handles.length ? batch(host, handles.flatMap(handle => [{ op: 'getParagraphId', paragraph: handle }, { op: 'getReviewedText', span: { paragraph: handle }, version: 'current' }])).results : [];
  const paragraphs = handles.flatMap((_, position) => {
    const id = details[position * 2];
    const text = details[position * 2 + 1];
    return id?.status === 'ok' && text?.status === 'ok' ? [{ id: (id.value as Value).text ?? '', text: (text.value as Value).text ?? '' }] : [];
  });
  const finalOutcomes = finalizeOutcomes();
  const applied = finalOutcomes.filter(outcome => outcome.status === WordEditOutcomeStatus.Applied
    || outcome.status === WordEditOutcomeStatus.AppliedUnmanaged).length;
  const proposed = finalOutcomes.filter(outcome => outcome.status === WordEditOutcomeStatus.Proposed).length;
  const afterRevisions = tracked ? revisionIds(host, index.body) : undefined;
  const createdRevisionIds = tracked ? afterRevisions!.filter(id => !beforeRevisions!.has(id)) : undefined;
  return {
    revision: host.revision(), applied, proposed, commits, paragraphs, warnings, outcomes: finalOutcomes,
    ...(createdRevisionIds ? { createdRevisionIds } : {}),
  };
  } finally {
    if (switchedMode && previousMode !== desiredMode) {
      setTrackingMode(host, previousMode, previousMode === TRACKING_MINE_ONLY ? author : undefined);
    }
  }
}

function revisionHandles(host: AutomationHost): { handles: AutomationHandle[]; body: AutomationHandle } {
  const [document] = queryAll(host, [{ op: 'getDocument' }], 'the document');
  const [body] = queryAll(host, [{ op: 'getBody', document: document.handle }], 'the document body');
  const [list] = queryAll(host, [{ op: 'getRevisions', body: body.handle }], 'revisions');
  return { handles: list.handles ?? [], body: body.handle! };
}

function revisionIds(host: AutomationHost, body: AutomationHandle): string[] {
  const [list] = queryAll(host, [{ op: 'getRevisions', body }], 'revisions');
  return (list.handles ?? []).map(handle => handle.ref);
}

/** Pending tracked revisions in the main story, in document order. */
export function listWordRevisions(host: AutomationHost): WordAgentRevision[] {
  const { handles } = revisionHandles(host);
  return describeRevisions(host, handles);
}

function describeRevisions(host: AutomationHost, handles: AutomationHandle[]): WordAgentRevision[] {
  if (!handles.length) return [];
  const types = queryAll(host, handles.map(handle => ({ op: 'getRevisionType', revision: handle })), 'revision types');
  const authors = queryAll(host, handles.map(handle => ({ op: 'getRevisionAuthor', revision: handle })), 'revision authors');
  const dates = queryAll(host, handles.map(handle => ({ op: 'getRevisionDate', revision: handle })), 'revision dates');
  return handles.map((handle, index) => ({
    id: handle.ref, type: types[index].text ?? '', author: authors[index].text ?? '', date: dates[index].text ?? '',
  }));
}

/** Resolve only the revisions this editor session created; never touches other authors' changes. */
export function resolveWordRevisions(host: AutomationHost, request: {
  action: WordRevisionAction; revisionIds?: readonly string[]; ownedIds: ReadonlySet<string>;
  /** Whether the live editor registered the optional review module required to resolve revisions. */
  reviewAvailable: boolean;
}): WordAgentResolveResult {
  if (!request.reviewAvailable) throw new WordAgentError(WORD_RESOLVE_REVISIONS_UNAVAILABLE_MESSAGE);
  const { handles, body } = revisionHandles(host);
  if (!handles.length) {
    if (request.revisionIds?.length) throw new WordAgentError('The requested revision does not exist or is no longer pending.');
    return { action: request.action, revisionIds: [], resolved: [], skipped: [], remaining: 0, commits: 0 };
  }
  const byId = new Map<string, AutomationHandle>(handles.map(handle => [handle.ref as string, handle]));
  let selected: string[];
  if (request.revisionIds?.length) {
    selected = [...new Set(request.revisionIds)];
    for (const id of selected) {
      if (!byId.has(id) || !request.ownedIds.has(id)) {
        throw new WordAgentError(`Revision "${id}" is not a pending revision created by KoniKoni in this session.`);
      }
    }
  } else {
    selected = handles.map(handle => handle.ref).filter(id => request.ownedIds.has(id));
    if (!selected.length) {
      return { action: request.action, revisionIds: [], resolved: [], skipped: [], remaining: handles.length, commits: 0 };
    }
  }
  const targetHandles = selected.map(id => byId.get(id)!);
  const response = batch(host, [{ op: 'resolveRevisionBatch', body, action: request.action, revisions: targetHandles }], host.revision());
  const result = response.results[0];
  if (!result || result.status !== 'ok') throw new WordAgentError(`Could not ${request.action} revisions: ${reasonOf(result)}.`);
  const batchResult = (result.value as unknown as { result?: {
    resolved: { key: string; author: string; revisionKind: string }[];
    skipped: { key: string; reason: string }[];
    remaining: number;
  } }).result ?? { resolved: [], skipped: [], remaining: handles.length };
  return {
    action: request.action, revisionIds: selected,
    resolved: batchResult.resolved.map(entry => ({ key: entry.key, author: entry.author, kind: entry.revisionKind })),
    skipped: batchResult.skipped.map(entry => ({ key: entry.key, reason: entry.reason })),
    remaining: batchResult.remaining, commits: response.changed ? 1 : 0,
  };
}
