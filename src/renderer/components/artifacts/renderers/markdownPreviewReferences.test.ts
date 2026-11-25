import { EditorState, type Text } from '@codemirror/state';
import { GFM, parser } from '@lezer/markdown';
import { describe, expect, test } from 'vitest';

import {
  type MarkdownPreviewReferences,
  markdownPreviewReferences,
  resolvePreviewLinkTarget,
} from './markdownPreviewReferences';

const fieldOf = (doc: string): MarkdownPreviewReferences =>
  EditorState.create({ doc, extensions: [markdownPreviewReferences] })
    .field(markdownPreviewReferences);

const update = (state: EditorState, changes: { from: number; to?: number; insert: string }): EditorState =>
  state.update({ changes }).state;

const identifiersOf = (references: MarkdownPreviewReferences): string[] =>
  [...references.definitionMap.keys()].sort();

describe('markdownPreviewReferences create', () => {
  test('collects top-level definitions and serializes them', () => {
    const references = fieldOf('para\n\n[foo]: /target "the title"\n\nmore [text][foo]');
    expect(identifiersOf(references)).toEqual(['foo']);
    expect(references.definitionMap.get('foo')).toEqual({ url: '/target', title: 'the title' });
    expect(references.definitions).toBe('[foo]: </target> "the title"');
  });

  test('first definition of an identifier wins', () => {
    const references = fieldOf('[foo]: /first\n\n[foo]: /second\n');
    expect(references.definitionMap.get('foo')).toEqual({ url: '/first', title: null });
  });

  test('collects definitions inside blockquotes and list items', () => {
    const references = fieldOf('> [quoted]: /q\n\n- [listed]: /l\n');
    expect(identifiersOf(references)).toEqual(['listed', 'quoted']);
  });

  test('ignores definition-looking lines inside fenced code', () => {
    const references = fieldOf('```\n[foo]: /inside\n```\n\n[real]: /outside\n');
    expect(identifiersOf(references)).toEqual(['real']);
  });

  test('ignores definition-looking lines inside display math', () => {
    const references = fieldOf('$$\n[foo]: /inside-math\n$$\n\n[real]: /outside\n');
    expect(identifiersOf(references)).toEqual(['real']);
  });

  test('ignores indented-code lines', () => {
    const references = fieldOf('    [foo]: /indented\n\n[real]: /outside\n');
    expect(identifiersOf(references)).toEqual(['real']);
  });

  test('ignores the YAML frontmatter', () => {
    const references = fieldOf('---\n[foo]: /frontmatter\n---\n\n[real]: /outside\n');
    expect(identifiersOf(references)).toEqual(['real']);
  });

  test('consumes a title on the continuation line', () => {
    const references = fieldOf('[foo]: /target\n"the title"\n');
    expect(references.definitionMap.get('foo')).toEqual({ url: '/target', title: 'the title' });
    expect(references.definitionRanges[0]).toMatchObject({ from: 0, to: '[foo]: /target\n"the title"'.length });
  });
});

describe('markdownPreviewReferences incremental updates', () => {
  test('keeps definitions when editing an unrelated paragraph', () => {
    const state = EditorState.create({
      doc: '[foo]: /target\n\nmiddle paragraph\n',
      extensions: [markdownPreviewReferences],
    });
    const before = state.field(markdownPreviewReferences);
    const next = update(state, { from: 16, to: 22, insert: 'sentence' });
    const after = next.field(markdownPreviewReferences);
    expect(identifiersOf(after)).toEqual(['foo']);
    expect(after.definitionRanges[0]).toEqual(before.definitionRanges[0]);
  });

  test('remaps positions when text is inserted above a definition', () => {
    const insert = 'much longer opening line\n\n';
    const state = EditorState.create({
      doc: 'top\n\n[foo]: /target\n',
      extensions: [markdownPreviewReferences],
    });
    const next = update(state, { from: 0, to: 0, insert });
    const after = next.field(markdownPreviewReferences);
    expect(after.definitionMap.get('foo')).toEqual({ url: '/target', title: null });
    // 'top\n\n' pushes the definition line from 5 to 5 + insert.length.
    expect(after.definitionRanges[0]).toMatchObject({ from: 5 + insert.length });
  });

  test('registers a definition typed in a plain paragraph', () => {
    const state = EditorState.create({
      doc: '[a]: /a\n\nparagraph text\n',
      extensions: [markdownPreviewReferences],
    });
    const next = update(state, { from: 21, to: 21, insert: '\n\n[b]: /b\n' });
    expect(identifiersOf(next.field(markdownPreviewReferences))).toEqual(['a', 'b']);
  });

  test('drops a definition when its line is deleted', () => {
    const state = EditorState.create({
      doc: '[a]: /a\n\n[b]: /b\n',
      extensions: [markdownPreviewReferences],
    });
    const next = update(state, { from: 0, to: 8, insert: '' });
    expect(identifiersOf(next.field(markdownPreviewReferences))).toEqual(['b']);
  });

  test('stays correct when a definition line is edited into prose', () => {
    const state = EditorState.create({
      doc: '[a]: /a\n\nbody\n',
      extensions: [markdownPreviewReferences],
    });
    // Replace ']:' so the line no longer matches a definition.
    const next = update(state, { from: 2, to: 4, insert: 'x' });
    expect(identifiersOf(next.field(markdownPreviewReferences))).toEqual([]);
  });

  test('does not leak a definition typed inside a code fence', () => {
    const state = EditorState.create({
      doc: '```\ncode\n```\n\n[real]: /outside\n',
      extensions: [markdownPreviewReferences],
    });
    const next = update(state, { from: 4, to: 8, insert: '[foo]: /inside' });
    expect(identifiersOf(next.field(markdownPreviewReferences))).toEqual(['real']);
  });

  test('keeps fence opacity when editing the middle of a long code block', () => {
    const doc = '```\none\ntwo\n[foo]: /fenced\nthree\nfour\n```\n\n[real]: /outside\n';
    const state = EditorState.create({ doc, extensions: [markdownPreviewReferences] });
    // Replace 'three' — well inside the fence, away from the marker lines,
    // so this exercises the incremental path with an enclosing fence.
    const next = update(state, { from: doc.indexOf('three'), to: doc.indexOf('three') + 5, insert: '[bar]: /also-fenced' });
    expect(identifiersOf(next.field(markdownPreviewReferences))).toEqual(['real']);
  });

  test('a definition typed right after a closing fence line is registered', () => {
    // Enter at the end of the ``` line, then a definition on the new line:
    // the fence must not swallow the new line.
    const doc = '```\ncode\n```\n\n[real]: /outside\n';
    let state = EditorState.create({ doc, extensions: [markdownPreviewReferences] });
    const closeEnd = doc.indexOf('```', 8) + 3;
    state = update(state, { from: closeEnd, to: closeEnd, insert: '\n[typed]: /typed\n' });
    expect(identifiersOf(state.field(markdownPreviewReferences))).toEqual(['real', 'typed']);
  });

  test('recomputes when a fence is opened around a former definition', () => {
    const state = EditorState.create({
      doc: '[foo]: /target\n\nbody\n',
      extensions: [markdownPreviewReferences],
    });
    // Insert a fence opener before the definition line, turning it opaque.
    const next = update(state, { from: 0, to: 0, insert: '```\n' });
    expect(identifiersOf(next.field(markdownPreviewReferences))).toEqual([]);
  });

  test('matches a full rescan after a sequence of mixed edits', () => {
    const doc = [
      '---',
      'title: x',
      '---',
      '',
      '[alpha]: /a "A"',
      '[beta]: /b',
      '"B title"',
      '',
      'text with [link][alpha] inside',
      '',
      '```',
      '[gamma]: /fenced',
      '```',
      '',
      '> [delta]: /quoted',
      '',
      '- [epsilon]: /listed',
      '',
      '    [zeta]: /indented',
      '',
      'closing paragraph',
    ].join('\n');
    let state = EditorState.create({ doc, extensions: [markdownPreviewReferences] });
    const edits: { from: number; to?: number; insert: string }[] = [
      { from: 0, to: 0, insert: 'preamble line\n\n' },
      { from: 40, to: 46, insert: 'ALPHA' },
      { from: 80, to: 80, insert: '\n\n[theta]: /theta\n' },
      { from: 120, to: 126, insert: '' },
      { from: 160, to: 160, insert: '```' },
      { from: 200, to: 204, insert: 'new' },
    ];
    for (const edit of edits) {
      state = update(state, edit);
    }
    const incremental = state.field(markdownPreviewReferences);
    const fresh = fieldOf(state.doc.toString());
    expect(incremental.definitions).toBe(fresh.definitions);
    expect([...incremental.definitionMap].sort()).toEqual([...fresh.definitionMap].sort());
    expect(incremental.definitionRanges).toEqual(fresh.definitionRanges);
  });
});

describe('resolvePreviewLinkTarget', () => {
  const lezer = parser.configure([GFM]);

  const findLink = (source: string, name = 'Link'): { doc: Text; node: import('@lezer/common').SyntaxNode } => {
    const tree = lezer.parse(source);
    let found: import('@lezer/common').SyntaxNode | null = null;
    tree.iterate({
      enter(ref) {
        if (ref.name === name && !found) found = ref.node;
      },
    });
    const doc = EditorState.create({ doc: source }).doc;
    if (!found) throw new Error(`no ${name} node`);
    return { doc, node: found };
  };

  test('resolves a full reference link against the definitions', () => {
    const source = 'see [text][foo] here\n\n[foo]: /target "t"\n';
    const { doc, node } = findLink(source);
    const references = fieldOf(source);
    expect(resolvePreviewLinkTarget(doc, node, references)).toEqual({ to: 15, url: '/target', title: 't' });
  });

  test('resolves an explicit inline link', () => {
    const source = 'see [inline](/url "t") here\n';
    const { doc, node } = findLink(source);
    const references = fieldOf(source);
    expect(resolvePreviewLinkTarget(doc, node, references)).toEqual({ to: 22, url: '/url', title: 't' });
  });

  test('returns undefined for an unresolved reference', () => {
    const source = 'see [text][missing] here\n';
    const { doc, node } = findLink(source);
    expect(resolvePreviewLinkTarget(doc, node, fieldOf(source))).toBeUndefined();
  });

  test('suppresses links inside a definition source', () => {
    // The parser itself classifies pure definition lines as LinkReference,
    // so the suppression guard is exercised with a hand-built range that
    // covers the link's position.
    const source = 'see [text][foo] here\n';
    const { doc, node } = findLink(source);
    const references: MarkdownPreviewReferences = {
      definitions: '',
      definitionMap: new Map(),
      definitionRanges: [{ from: 0, to: source.length }],
    };
    expect(resolvePreviewLinkTarget(doc, node, references)).toBeUndefined();
    // Outside the range the same node resolves normally.
    const outside: MarkdownPreviewReferences = {
      definitions: '',
      definitionMap: new Map([['foo', { url: '/target' }]]),
      definitionRanges: [{ from: 0, to: 3 }],
    };
    expect(resolvePreviewLinkTarget(doc, node, outside)).toEqual({ to: 15, url: '/target', title: undefined });
  });
});

describe('markdownPreviewReferences performance', () => {
  test('per-keystroke updates stay incremental on a large document', () => {
    // A 50k-line document: the old full-reparse implementation paid tens of
    // milliseconds per keystroke here. The incremental scan must stay far
    // below that; the bound is generous so slow CI machines do not flake.
    const paragraph = 'plain paragraph of ordinary markdown text without links\n\n';
    const doc = (`[ref]: /target\n\n${paragraph.repeat(25_000)}tail paragraph\n`);
    let state = EditorState.create({ doc, extensions: [markdownPreviewReferences] });
    const cursor = state.doc.length - 'tail paragraph'.length;
    const started = performance.now();
    for (let index = 0; index < 12; index++) {
      state = update(state, { from: cursor + index, to: cursor + index + 1, insert: 'x' });
    }
    const elapsed = performance.now() - started;
    expect(identifiersOf(state.field(markdownPreviewReferences))).toEqual(['ref']);
    expect(elapsed).toBeLessThan(250);
  });
});
