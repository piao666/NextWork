/**
 * Agent tools that read and edit the Word document LobsterAI has open, in place. Edits go
 * through the live editor, so the user sees them immediately and can undo them as one step.
 */
export const WordAgentTool = {
  Read: 'word_read',
  Edit: 'word_edit',
  ResolveRevisions: 'word_resolve_revisions',
} as const;
export type WordAgentTool = typeof WordAgentTool[keyof typeof WordAgentTool];

export const WordEditMode = { Direct: 'direct', Tracked: 'tracked' } as const;
export type WordEditMode = typeof WordEditMode[keyof typeof WordEditMode];

export const WordRevisionAction = { Accept: 'accept', Reject: 'reject' } as const;
export type WordRevisionAction = typeof WordRevisionAction[keyof typeof WordRevisionAction];

export const WordEditOutcomeStatus = {
  Applied: 'applied',
  AppliedUnmanaged: 'applied-unmanaged',
  Proposed: 'proposed',
  NotFound: 'not-found',
  Ambiguous: 'ambiguous',
  Skipped: 'skipped',
  Unknown: 'unknown',
  Error: 'error',
} as const;
export type WordEditOutcomeStatus = typeof WordEditOutcomeStatus[keyof typeof WordEditOutcomeStatus];

/** The author recorded on revisions produced by the in-app Word agent. */
export const WORD_AGENT_AUTHOR = 'KoniKoni';

export interface WordEditOutcomeOrigin {
  list: number;
  index: number;
}

export interface WordEditOutcome {
  origin: WordEditOutcomeOrigin;
  status: WordEditOutcomeStatus;
  reason?: string;
  error?: string;
  matches?: number;
  /** Set when a conservative preflight refusal found pending revisions on the target paragraph. */
  conflict?: WordRevisionConflict;
}

/** A structured refusal: the target is affected by pending revisions and was not modified. */
export interface WordRevisionConflict {
  reason: 'pending-revision';
  revisions: WordAgentRevision[];
}

export interface WordAgentRevision {
  id: string;
  type: string;
  author: string;
  date: string;
}

/** The text projection word_read returns: every pending listed revision is assumed accepted. */
export const WORD_READ_REVIEW_VIEW = 'all-revisions-accepted' as const;

export const WordEditType = {
  ReplaceText: 'replace_text',
  SetText: 'set_text',
  InsertParagraph: 'insert_paragraph',
  DeleteParagraph: 'delete_paragraph',
  FormatText: 'format_text',
  FormatParagraph: 'format_paragraph',
  InsertTable: 'insert_table',
} as const;
export type WordEditType = typeof WordEditType[keyof typeof WordEditType];

export const WordInsertPosition = { Before: 'before', After: 'after' } as const;
export type WordInsertPosition = typeof WordInsertPosition[keyof typeof WordInsertPosition];

/** Anchors for inserting at the document boundaries instead of next to a paragraph. */
export const WordDocumentEdge = { Start: 'start', End: 'end' } as const;

export const WordAlignment = { Left: 'left', Center: 'center', Right: 'right', Justify: 'justify' } as const;
export type WordAlignment = typeof WordAlignment[keyof typeof WordAlignment];

export const WORD_AGENT_TIMEOUT_MS = 60_000;
export const WORD_EDIT_TIMEOUT_BASE_MS = 30_000;
export const WORD_EDIT_TIMEOUT_PER_EDIT_MS = 3_000;
export const WORD_EDIT_TIMEOUT_MAX_MS = 180_000;
export const WORD_EDIT_MAX_TEXT_LENGTH = 20_000;

/** Read stays at the fixed 60s timeout; edit stretches with the batch, capped at 180s. */
export function wordAgentTimeoutMs(tool: string, args: Record<string, unknown>): number {
  if (tool !== WordAgentTool.Edit) return WORD_AGENT_TIMEOUT_MS;
  const count = Array.isArray(args.edits) ? args.edits.length : 0;
  return Math.min(WORD_EDIT_TIMEOUT_MAX_MS, WORD_EDIT_TIMEOUT_BASE_MS + WORD_EDIT_TIMEOUT_PER_EDIT_MS * count);
}

/** The LobsterAI-managed MCP server that exposes these tools to OpenClaw. */
export const WORD_AGENT_MCP_SERVER_NAME = 'lobster-word';

/** Tool descriptions and schemas shared by the MCP server and the renderer's validator. */
export const WORD_AGENT_TOOL_DEFINITIONS = [
  {
    name: WordAgentTool.Read,
    description: [
      'Open a local .docx in KoniKoni\'s Word editor (right-side panel) and read it paragraph by paragraph.',
      'Returns the document revision, each visible paragraph\'s id, style and accepted-view text, table cell positions, and the user\'s current selection.',
      'Text is projected as if every pending tracked revision were accepted: pending insertions and replacements appear in their accepted form, and paragraphs deleted by a pending revision or inside a deleted table row/cell are omitted. This is a read view only; it does not accept or reject anything.',
      'Pending revisions are listed separately with their own ids, authors and types; they are never embedded as markup in paragraph text. Paragraph ids address the visible, accepted structure.',
      'Use this before word_edit. Prefer these tools over rewriting the .docx file when the user wants to change an existing Word document,',
      'because edits then appear live in the editor, keep all formatting the tools do not touch, and can be undone in one step.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the .docx file.' },
        offset: { type: 'number', description: 'First paragraph index to return (default 0).' },
        limit: { type: 'number', description: 'Maximum paragraphs to return (default 300, maximum 1000).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: WordAgentTool.Edit,
    description: [
      'Apply edits to a .docx open in KoniKoni\'s Word editor. Changes appear live and save automatically.',
      'Validation and a rehearsal on a copy run before writing: if either reports a failure or conflict, nothing is written and the response says so. Once live writing starts the call is not guaranteed all-or-nothing: the engine may refuse or fail a later round after earlier edits have already committed. The result always reports per-edit outcomes; edits that ran before a later failure can remain applied or proposed, and only outcomes marked applied, applied-unmanaged or proposed took effect. After any failure or timeout, call word_read before deciding what to do; never blindly retry a batch that may have partly applied.',
      'Set mode to "tracked" to write pending revisions that the user can accept or reject with word_resolve_revisions; the default "direct" applies edits immediately. Tracked mode supports every edit type: replace_text and set_text are proposed as tracked insertions/deletions, and formatting, paragraph and table edits produce the editor engine\'s native tracked changes. Multi-line set_text and insert_paragraph create one tracked line per paragraph. The editor\'s tracking mode is restored after the call. Undoing an edit removes the operation; it does not accept or reject a revision.',
      'The result includes per-edit outcomes; proposed counts as success in tracked mode. Paragraphs with pending revisions are refused conservatively before writing with status skipped, reason pending-revision and a structured conflict listing those revisions; other paragraphs remain editable. The agent never accepts others\' pending revisions and never supersedes its own: resolve revisions this session created with word_resolve_revisions instead.',
      'Address paragraphs by the ids from word_read. Pass expectedRevision from word_read; if the user changed the document since, the call is refused and you must read again.',
      'Edit types: replace_text {paragraph, find, replace, occurrence?} replaces an exact phrase inside a paragraph and keeps its formatting;',
      'set_text {paragraph, text} replaces a paragraph\'s whole text; insert_paragraph {anchor: paragraph id | "start" | "end", position: "before" | "after", text, style?};',
      'delete_paragraph {paragraph}; format_text {paragraph, find?, occurrence?, bold?, italic?, underline?, strike?, color?, highlight?, size?, font?};',
      'format_paragraph {paragraph, style?, alignment? (left|center|right|justify), lineSpacing?, spaceBefore?, spaceAfter?, firstLineIndent?, leftIndent?} with lengths in points;',
      'insert_table {anchor, position, rows: string[][]}. A newline in text starts a new paragraph.',
      'Style names are the document\'s paragraph style names, e.g. "Normal", "Heading 1", "Title".',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the .docx file.' },
        expectedRevision: { type: 'number', description: 'The revision returned by word_read.' },
        mode: { type: 'string', enum: Object.values(WordEditMode), description: 'direct (default) applies edits immediately; tracked writes pending revisions for review.' },
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: Object.values(WordEditType) },
              paragraph: { type: 'string' },
              anchor: { type: 'string' },
              position: { type: 'string', enum: Object.values(WordInsertPosition) },
              find: { type: 'string', maxLength: WORD_EDIT_MAX_TEXT_LENGTH },
              replace: { type: 'string', maxLength: WORD_EDIT_MAX_TEXT_LENGTH },
              occurrence: { type: 'integer', minimum: 1 },
              text: { type: 'string', maxLength: WORD_EDIT_MAX_TEXT_LENGTH },
              style: { type: 'string', maxLength: 200 },
              bold: { type: 'boolean' },
              italic: { type: 'boolean' },
              underline: { type: 'boolean' },
              strike: { type: 'boolean' },
              color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description: 'Hex color such as #C00000.' },
              highlight: { type: 'string', description: 'Word highlight name such as yellow, or "none".' },
              size: { type: 'number', description: 'Font size in points.' },
              font: { type: 'string', description: 'Font family, e.g. 宋体 or Arial.' },
              alignment: { type: 'string', enum: Object.values(WordAlignment) },
              lineSpacing: { type: 'number' },
              spaceBefore: { type: 'number' },
              spaceAfter: { type: 'number' },
              firstLineIndent: { type: 'number' },
              leftIndent: { type: 'number' },
              rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
            },
            required: ['type'],
            additionalProperties: false,
          },
        },
      },
      required: ['path', 'edits'],
      additionalProperties: false,
    },
  },
  {
    name: WordAgentTool.ResolveRevisions,
    description: [
      'Accept or reject pending tracked revisions in a .docx open in KoniKoni\'s Word editor.',
      'Revisions are identified by the ids returned in word_read (revisions[].id). Only revisions created by KoniKoni in this editor session can be resolved; pre-existing revisions from other authors are refused.',
      'Omit revisions to resolve all pending KoniKoni revisions in this session. Returns the resolved and skipped decisions and the remaining pending count.',
      'Undo reverses the last edit operation; it is not the same as accepting or rejecting a revision.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the .docx file.' },
        expectedRevision: { type: 'number', description: 'The revision returned by word_read.' },
        action: { type: 'string', enum: Object.values(WordRevisionAction), description: 'accept keeps the revised content; reject restores the original content.' },
        revisions: {
          type: 'array', items: { type: 'string' },
          description: 'Revision ids from word_read. Omit to resolve all pending KoniKoni revisions in this session.',
        },
      },
      required: ['path', 'action'],
      additionalProperties: false,
    },
  },
] as const;
