import { syntaxTree } from '@codemirror/language';
import { EditorState, type Range } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { ExternalChange } from '@uiw/react-codemirror';

const MarkdownNode = {
  HeaderMark: 'HeaderMark',
  EmphasisMark: 'EmphasisMark',
  CodeMark: 'CodeMark',
  StrikethroughMark: 'StrikethroughMark',
  Strong: 'StrongEmphasis',
  Emphasis: 'Emphasis',
  Code: 'InlineCode',
  Strikethrough: 'Strikethrough',
} as const;
const inlineClasses: Record<string, string> = {
  [MarkdownNode.Strong]: 'agent-md-strong',
  [MarkdownNode.Emphasis]: 'agent-md-emphasis',
  [MarkdownNode.Code]: 'agent-md-code',
  [MarkdownNode.Strikethrough]: 'agent-md-strike',
};
const inlineMarkers = new Set<string>([MarkdownNode.EmphasisMark, MarkdownNode.CodeMark, MarkdownNode.StrikethroughMark]);

export function markdownDecorations(state: EditorState, focused: boolean): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const isEditing = (from: number, to: number) => focused && !state.readOnly
    && state.selection.ranges.some(range => range.from <= to && range.to >= from);
  syntaxTree(state).iterate({
    enter(node) {
      if (/^ATXHeading[1-6]$/.test(node.name)) {
        decorations.push(Decoration.line({ class: `agent-md-heading agent-md-heading-${node.name.slice(-1)}` }).range(node.from));
      }
      const className = inlineClasses[node.name];
      if (className) decorations.push(Decoration.mark({ class: className }).range(node.from, node.to));
      const parent = node.node.parent;
      if (!parent || isEditing(parent.from, parent.to)) return;
      if (node.name === MarkdownNode.HeaderMark) {
        let end = node.to;
        if (node.from === parent.from && state.doc.sliceString(end, end + 1) === ' ') end++;
        decorations.push(Decoration.replace({}).range(node.from, end));
      } else if (inlineMarkers.has(node.name) && inlineClasses[parent.name]) {
        decorations.push(Decoration.replace({}).range(node.from, node.to));
      }
    },
  });
  return Decoration.set(decorations, true);
}

export const markdownLivePreview = ViewPlugin.fromClass(class {
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.decorations = markdownDecorations(view.state, view.hasFocus);
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.focusChanged
      || update.startState.readOnly !== update.state.readOnly
      || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = markdownDecorations(update.state, update.view.hasFocus);
    }
  }
}, { decorations: plugin => plugin.decorations });

export function markdownLengthLimit(maxLength: number) {
  return EditorState.changeFilter.of(transaction => !transaction.docChanged || Boolean(transaction.annotation(ExternalChange))
    || transaction.newDoc.length <= maxLength || transaction.newDoc.length < transaction.startState.doc.length);
}
