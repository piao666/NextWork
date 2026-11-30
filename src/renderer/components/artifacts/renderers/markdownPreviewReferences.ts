import { StateField, type Text, type Transaction } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

const Syntax = {
  Link: 'Link', Image: 'Image', LinkLabel: 'LinkLabel', LinkMark: 'LinkMark',
} as const;
const MarkdownNode = { Definition: 'definition', Link: 'link', Image: 'image' } as const;
const LinkTargetKind = { Reference: 'reference', Explicit: 'explicit' } as const;

const parser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false }).use(remarkMath);

type Content = ReturnType<typeof parser.parse>['children'][number];
type Definition = Extract<Content, { type: 'definition' }>;
type Phrasing = Extract<Content, { type: 'paragraph' }>['children'][number];
type ExplicitLink = Extract<Phrasing, { type: 'link' | 'image' }>;
type LinkTarget = { kind: typeof LinkTargetKind.Reference; identifier: string }
  | { kind: typeof LinkTargetKind.Explicit; url: string; title?: string | null };

export interface MarkdownPreviewLink {
  to: number;
  url: string;
  title?: string | null;
}

export interface MarkdownPreviewReferenceDefinition {
  url: string;
  title?: string | null;
}

export interface MarkdownPreviewReferences {
  /** Serialized reference definitions, appended to preview-block sources. */
  definitions: string;
  /** Reference definitions by normalized identifier. */
  definitionMap: ReadonlyMap<string, MarkdownPreviewReferenceDefinition>;
  /** Doc ranges occupied by definition sources. Links inside them stay literal. */
  definitionRanges: readonly { from: number; to: number }[];
}

interface DefinitionEntry extends MarkdownPreviewReferenceDefinition {
  identifier: string;
  from: number;
  to: number;
}

interface FenceState {
  code: boolean;
  marker: string;
}

interface FenceRange extends FenceState {
  from: number;
  to: number;
}

interface ReferenceState extends MarkdownPreviewReferences {
  entries: DefinitionEntry[];
  /** Fenced code / display-math regions; their contents are never definitions. */
  fences: FenceRange[];
}

// Remark has already decoded destinations and titles. Encode them for a new
// display-only definition without changing their values when parsed again.
const escapeDefinitionValue = (value: string): string => value
  .replace(/&/g, '&amp;')
  .replace(/\\/g, '\\\\')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/\n/g, '&#10;')
  .replace(/\r/g, '&#13;');

const serializeDefinitions = (entries: readonly DefinitionEntry[]): string => (
  entries.map(definition => (
    `[${definition.identifier}]: <${escapeDefinitionValue(definition.url)}>`
    + (definition.title == null ? '' : ` "${escapeDefinitionValue(definition.title)}"`)
  )).join('\n')
);

// ───────────────────────────────────────────────────────────────────────────
// Line-level scanning.
//
// The previous implementation kept a second, full-document Lezer parse (plus a
// full tree walk on every keystroke) to collect reference definitions, which
// made 3 MB documents pay ~50 ms per keystroke and ~300 ms on open. Reference
// definitions, however, are line-oriented: one source line (optionally with a
// title continuation line), never inside fenced code or display math. That
// makes them maintainable with a line walk:
//   * open:   one pass over the document (a few character comparisons per
//             line; remark only for the rare candidate lines);
//   * edits: re-scan only the changed lines (± neighbours) and remap the rest.
// Definition semantics that the old tree walk derived from structure are
// matched with explicit line tests: blockquote/list prefixes are stripped,
// content indented ≥ 4 spaces never qualifies, and fenced / math regions are
// opaque. Nesting combinations the old parser accepted (for example a
// definition four spaces deep inside a list continuation) are not recognized;
// the cost is that such a link stays literal in the live preview.
// ───────────────────────────────────────────────────────────────────────────

/** Marker prefixes stripped before a definition can be recognized. */
const MARKER_PREFIX = /^(?:[ \t]*(?:>[ \t]?|[-*+][ \t]|\d{1,9}[.)][ \t]))*/;
const MARKER = /^(?:>[ \t]?|[-*+][ \t]|\d{1,9}[.)][ \t])/;
const DEFINITION_LINE = /^ {0,3}\[[^\]\n]+\]:[ \t]*\S/;
const TITLE_CONTINUATION = /^["'(]/;
const CODE_FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})/;
const MATH_FENCE_OPEN = /^ {0,3}(\${2,})[^$]*$/;
const MATH_FENCE_CLOSE = /^ {0,3}(\${2,})[ \t]*$/;

const stripMarkers = (line: string): string => {
  const prefix = MARKER_PREFIX.exec(line)![0];
  return prefix ? line.slice(prefix.length) : line;
};

/** Indented-code semantics: ≥ 4 spaces of indentation never hold a definition. */
const indentAllowsDefinition = (line: string): boolean => {
  let indent = 0;
  let position = 0;
  while (position < line.length) {
    const rest = line.slice(position);
    const indentRun = /^[ \t]*/.exec(rest)![0];
    indent += indentRun.length;
    position += indentRun.length;
    // A marker resets the context: content after it starts a fresh block,
    // so its own leading whitespace is judged from zero again.
    if (indent > 3) return false;
    const marker = MARKER.exec(rest.slice(indentRun.length));
    if (!marker) break;
    position += marker[0].length;
    indent = 0;
  }
  return true;
};

const atLineStart = (doc: Text, position: number): boolean => doc.lineAt(position).from === position;

function frontmatterLength(doc: Text): number {
  const head = doc.sliceString(0, Math.min(doc.length, 64 * 1024));
  return /^\uFEFF?---\n[\s\S]*?\n(?:---|\.\.\.)(?:\n|$)/.exec(head)?.[0].length ?? 0;
}

function parseDefinitionFragment(fragment: string): Definition[] {
  return parser.parse(fragment).children
    .filter(child => child.type === MarkdownNode.Definition) as Definition[];
}

const codeFenceCloses = (text: string, marker: string): boolean => {
  const match = CODE_FENCE_MARKER.exec(text);
  return Boolean(match && match[1][0] === marker[0] && match[1].length >= marker.length);
};

const mathFenceCloses = (text: string, marker: string): boolean => {
  const match = MATH_FENCE_CLOSE.exec(text);
  return Boolean(match && match[1].length >= marker.length);
};

interface ScanResult {
  entries: DefinitionEntry[];
  fences: FenceRange[];
}

/**
 * One pass over the given line range, tracking fenced code / display-math
 * regions and collecting definition candidates. `initialFence` describes a
 * fence already open at the range's start (partial rescans). Fence state is
 * correct within the range; when the range ends inside an open fence, that
 * fence is returned with `to` at the range's last line.
 */
function scanLines(doc: Text, lineFrom: number, lineTo: number, initialFence: FenceState | null, metadataEnd: number): ScanResult {
  const entries: DefinitionEntry[] = [];
  const fences: FenceRange[] = [];
  let open: (FenceState & { from: number }) | null = initialFence ? { ...initialFence, from: doc.line(lineFrom).from } : null;
  for (let number = lineFrom; number <= lineTo; number++) {
    const line = doc.line(number);
    const text = line.text;
    if (open) {
      const closed = open.code ? codeFenceCloses(text, open.marker) : mathFenceCloses(text, open.marker);
      if (closed) {
        fences.push({ from: open.from, to: line.to, code: open.code, marker: open.marker });
        open = null;
      }
      continue;
    }
    const codeMarker = CODE_FENCE_MARKER.exec(text);
    if (codeMarker) {
      open = { from: line.from, code: true, marker: codeMarker[1] };
      continue;
    }
    const mathOpen = MATH_FENCE_OPEN.exec(text);
    if (mathOpen) {
      open = { from: line.from, code: false, marker: mathOpen[1] };
      continue;
    }
    if (line.from < metadataEnd) continue;
    if (!indentAllowsDefinition(text)) continue;
    const stripped = stripMarkers(text);
    if (!DEFINITION_LINE.test(stripped)) continue;
    // Candidate: the line plus an optional title continuation line.
    let fragment = stripped;
    let end = line.to;
    if (number < lineTo) {
      const next = doc.line(number + 1);
      if (next.from >= metadataEnd && TITLE_CONTINUATION.test(stripMarkers(next.text))) {
        fragment += '\n' + stripMarkers(next.text);
        end = next.to;
      }
    }
    const definition = parseDefinitionFragment(fragment)[0];
    if (!definition) continue;
    entries.push({
      identifier: definition.identifier,
      url: definition.url,
      title: definition.title,
      from: line.from,
      to: end,
    });
  }
  if (open) {
    // An unclosed fence runs to the end of the scanned range. Only the
    // full-document scan keeps such a fence; partial scans re-derive their
    // fence ranges from the remapped global list.
    fences.push({ from: open.from, to: doc.line(lineTo).to, code: open.code, marker: open.marker });
  }
  entries.sort((a, b) => a.from - b.from);
  return { entries, fences };
}

const scanDocument = (doc: Text): ScanResult => scanLines(doc, 1, doc.lines, null, frontmatterLength(doc));

function stateFrom(entries: DefinitionEntry[], fences: FenceRange[]): ReferenceState {
  const definitionMap = new Map<string, MarkdownPreviewReferenceDefinition>();
  const definitionRanges: { from: number; to: number }[] = [];
  for (const entry of entries) {
    if (!definitionMap.has(entry.identifier)) {
      definitionMap.set(entry.identifier, { url: entry.url, title: entry.title });
    }
    definitionRanges.push({ from: entry.from, to: entry.to });
  }
  return {
    definitions: serializeDefinitions(entries),
    definitionMap,
    definitionRanges,
    entries,
    fences,
  };
}

/** A change matters for fences when its lines (± neighbours) look like fence markers. */
function touchesFenceMarkers(oldDoc: Text, newDoc: Text, fromA: number, toA: number, fromB: number, toB: number): boolean {
  const docs: readonly [Text, number, number][] = [[oldDoc, fromA, toA], [newDoc, fromB, toB]];
  for (const [doc, from, to] of docs) {
    const first = doc.lineAt(Math.max(0, from - 1)).number;
    const last = doc.lineAt(Math.min(doc.length, to)).number;
    for (let number = first; number <= Math.min(last + 1, doc.lines); number++) {
      const text = doc.line(number).text;
      if (CODE_FENCE_MARKER.test(text) || MATH_FENCE_OPEN.test(text)) return true;
    }
  }
  return false;
}

function fullRescan(doc: Text): ReferenceState {
  const scan = scanDocument(doc);
  return stateFrom(scan.entries, scan.fences);
}

function applyReferenceChanges(value: ReferenceState, transaction: Transaction): ReferenceState {
  const doc = transaction.newDoc;
  const changes = transaction.changes;
  let dirtyFrom = Number.POSITIVE_INFINITY;
  let dirtyTo = 0;
  let needsFullScan = false;
  const ranges: { fromA: number; toA: number; fromB: number; toB: number }[] = [];
  changes.iterChangedRanges((fromA, toA, fromB, toB) => {
    ranges.push({ fromA, toA, fromB, toB });
    dirtyFrom = Math.min(dirtyFrom, fromB);
    dirtyTo = Math.max(dirtyTo, toB);
    if (touchesFenceMarkers(transaction.startState.doc, doc, fromA, toA, fromB, toB)) needsFullScan = true;
  });
  if (needsFullScan) return fullRescan(doc);

  // mapPos walks the change set per call; documents with thousands of fenced
  // blocks pay that thousands of times per keystroke. A single changed range
  // — the normal keystroke — maps every position with plain arithmetic
  // instead. Boundary positions are still validated below (atLineStart), and
  // multi-range transactions keep using the general mapPos.
  //
  // Two biases: starts associate with the character after them (an insertion
  // at a fence's start breaks its line, so the shifted position fails the
  // line-start check and forces a rescan), while ends associate with the
  // character before them — typing after a fence's closing line must not
  // swallow the new line into the fence.
  const single = ranges.length === 1 ? ranges[0] : null;
  const mapStart = single
    ? (position: number): number => position < single.fromA ? position
      : position >= single.toA ? position + (single.toB - single.toA)
        : single.fromB + (position - single.fromA)
    : (position: number): number => changes.mapPos(position);
  const mapEnd = single
    ? (position: number): number => single.fromA === single.toA
      ? (position <= single.fromA ? position : position + (single.toB - single.fromA))
      : position <= single.fromA ? position
        : position >= single.toA ? position + (single.toB - single.toA)
          : single.fromB + (position - single.fromA)
    : (position: number): number => changes.mapPos(position, -1);

  // Remap fence ranges. A boundary that no longer sits at a line start means
  // the edit straddled a fence edge in a way position mapping cannot express
  // — fall back to a full scan.
  const fences: FenceRange[] = [];
  for (const fence of value.fences) {
    const from = mapStart(fence.from);
    const to = mapEnd(fence.to);
    if (from > to || !atLineStart(doc, from)) return fullRescan(doc);
    fences.push({ from, to, code: fence.code, marker: fence.marker });
  }

  const dirtyFirst = Math.max(1, doc.lineAt(Math.max(0, dirtyFrom)).number - 1);
  const dirtyLast = Math.min(doc.lines, doc.lineAt(dirtyTo).number + 1);
  const metadataEnd = frontmatterLength(doc);

  // Keep entries outside the dirty span (± one line), remapped through the
  // change. The span covers title-continuation edits on neighbouring lines.
  const entries: DefinitionEntry[] = [];
  for (const entry of value.entries) {
    const from = mapStart(entry.from);
    const to = mapEnd(entry.to);
    if (from > to || !atLineStart(doc, from)) continue;
    const firstLine = doc.lineAt(from).number;
    const lastLine = doc.lineAt(Math.max(from, to - 1)).number;
    if (firstLine <= dirtyLast && lastLine >= dirtyFirst) continue;
    entries.push({ ...entry, from, to });
  }

  // Re-scan the dirty lines, starting with the fence state that encloses
  // them (so candidates inside a code block are still skipped), and keep
  // only entries that are not inside a remapped fence.
  const scanStart = doc.line(dirtyFirst).from;
  const enclosing = fences.find(fence => scanStart >= fence.from && scanStart < fence.to);
  const initialFence: FenceState | null = enclosing && scanStart > enclosing.from
    ? { code: enclosing.code, marker: enclosing.marker }
    : null;
  const scan = scanLines(doc, dirtyFirst, dirtyLast, initialFence, metadataEnd);
  for (const entry of scan.entries) {
    if (fences.some(fence => entry.from >= fence.from && entry.from < fence.to)) continue;
    entries.push(entry);
  }
  entries.sort((a, b) => a.from - b.from);
  return stateFrom(entries, fences);
}

export const markdownPreviewReferences = StateField.define<ReferenceState>({
  create(state) {
    return fullRescan(state.doc);
  },
  update(value, transaction) {
    if (!transaction.docChanged) return value;
    return applyReferenceChanges(value, transaction);
  },
});

export const withMarkdownReferenceDefinitions = (source: string, references: MarkdownPreviewReferences): string => (
  references.definitions ? `${source}\n\n${references.definitions}` : source
);

// ───────────────────────────────────────────────────────────────────────────
// On-demand link resolution.
//
// The old field resolved every link in the document into a position-keyed map
// on every keystroke. Decoration only ever asks about links inside the
// viewport, so resolution happens at decoration time, against the
// incrementally maintained definitions. A small module cache keeps repeated
// explicit-link fragments from being re-parsed across rebuilds.
// ───────────────────────────────────────────────────────────────────────────

const LINK_CACHE_LIMIT = 500;
const linkTargetCache = new Map<string, LinkTarget | undefined>();

const rememberLinkTarget = (fragment: string, target: LinkTarget | undefined): void => {
  if (linkTargetCache.size >= LINK_CACHE_LIMIT) {
    const oldest = linkTargetCache.keys().next().value;
    if (oldest !== undefined) linkTargetCache.delete(oldest);
  }
  linkTargetCache.set(fragment, target);
};

function stripQuotePrefixes(fragment: string, node: SyntaxNode): string {
  if (!fragment.includes('\n')) return fragment;
  let quoteDepth = 0;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'Blockquote') quoteDepth++;
  }
  if (!quoteDepth) return fragment;
  return fragment.split('\n').map((line, index) => {
    if (!index) return line;
    for (let depth = 0; depth < quoteDepth; depth++) line = line.replace(/^[\t ]*>[\t ]?/, '');
    return line;
  }).join('\n');
}

function getLinkTarget(doc: Text, node: SyntaxNode): LinkTarget | undefined {
  const marks = node.getChildren(Syntax.LinkMark);
  if (marks.length > 2) {
    // Parse each distinct explicit link once for empty destinations and escapes.
    const fragment = stripQuotePrefixes(doc.sliceString(node.from, node.to), node);
    if (linkTargetCache.has(fragment)) return linkTargetCache.get(fragment);
    const paragraph = parser.parse(fragment).children[0];
    const link = paragraph && 'children' in paragraph
      ? paragraph.children.find(child => child.type === MarkdownNode.Link || child.type === MarkdownNode.Image) as ExplicitLink | undefined
      : undefined;
    const target: LinkTarget | undefined = link
      ? { kind: LinkTargetKind.Explicit, url: link.url, title: link.title }
      : undefined;
    rememberLinkTarget(fragment, target);
    return target;
  }
  if (marks.length !== 2) return undefined;
  const label = node.getChild(Syntax.LinkLabel);
  const identifier = label && label.to - label.from > 2
    ? doc.sliceString(label.from + 1, label.to - 1) : doc.sliceString(marks[0].to, marks[1].from);
  return { kind: LinkTargetKind.Reference, identifier: normalizeIdentifier(stripQuotePrefixes(identifier, node)).toLowerCase() };
}

/** Resolves a Link or Image node against the current definitions. */
export function resolvePreviewLinkTarget(
  doc: Text,
  node: SyntaxNode,
  references: MarkdownPreviewReferences,
): MarkdownPreviewLink | undefined {
  // Links inside a definition's source stay literal.
  for (const range of references.definitionRanges) {
    if (range.from > node.to) break;
    if (node.from >= range.from && node.from < range.to) return undefined;
  }
  const target = getLinkTarget(doc, node);
  if (!target) return undefined;
  if (target.kind === LinkTargetKind.Reference) {
    const definition = references.definitionMap.get(target.identifier);
    if (!definition) return undefined;
    return { to: node.to, url: definition.url, title: definition.title };
  }
  return { to: node.to, url: target.url, title: target.title };
}
