import './agentProfileMarkdownEditor.css';

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useMemo } from 'react';

import { markdownLengthLimit, markdownLivePreview } from './agentProfileMarkdown';

interface AgentProfileMarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  maxLength: number;
  placeholder?: string;
  disabled?: boolean;
}

export default function AgentProfileMarkdownEditor({ value, onChange, label, maxLength, placeholder, disabled = false }: AgentProfileMarkdownEditorProps) {
  const extensions = useMemo(() => [
    markdown({ base: markdownLanguage, completeHTMLTags: false }),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': label, 'aria-multiline': 'true', 'aria-disabled': String(disabled), spellcheck: 'false' }),
    markdownLivePreview,
    markdownLengthLimit(maxLength),
  ], [label, disabled, maxLength]);

  return <CodeMirror className="agent-profile-markdown-editor" data-agent-form-field="true"
    value={value} onChange={onChange} extensions={extensions} height="100%" theme="none"
    basicSetup={false} indentWithTab={false} editable={!disabled} readOnly={disabled}
    placeholder={placeholder} />;
}
