import './agentProfileMarkdownEditor.css';

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useId, useMemo, useState } from 'react';

import { i18nService } from '../../services/i18n';
import MarkdownContent from '../MarkdownContent';
import { markdownLengthLimit } from './agentProfileMarkdown';

const MarkdownMode = { Edit: 'edit', Preview: 'preview' } as const;
type MarkdownMode = typeof MarkdownMode[keyof typeof MarkdownMode];

interface AgentProfileMarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  maxLength: number;
  placeholder?: string;
  disabled?: boolean;
}

export default function AgentProfileMarkdownEditor({ value, onChange, label, maxLength, placeholder, disabled = false }: AgentProfileMarkdownEditorProps) {
  const [mode, setMode] = useState<MarkdownMode>(MarkdownMode.Edit);
  const panelId = useId();
  const extensions = useMemo(() => [
    markdown({ base: markdownLanguage, completeHTMLTags: false }),
    history(),
    keymap.of([...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({ 'aria-label': label, 'aria-multiline': 'true', 'aria-disabled': String(disabled), spellcheck: 'false' }),
    markdownLengthLimit(maxLength),
  ], [label, disabled, maxLength]);

  return (
    <div className="agent-profile-markdown-editor" data-agent-form-field="true">
      <div className="agent-profile-markdown-toolbar" role="group" aria-label={label}>
        <button type="button" aria-pressed={mode === MarkdownMode.Edit} aria-controls={`${panelId}-edit`}
          onClick={() => setMode(MarkdownMode.Edit)}>{i18nService.t('agentProfileMarkdownEdit')}</button>
        <button type="button" aria-pressed={mode === MarkdownMode.Preview} aria-controls={`${panelId}-preview`}
          onClick={() => setMode(MarkdownMode.Preview)}>{i18nService.t('agentProfileMarkdownPreview')}</button>
      </div>
      <div id={`${panelId}-edit`} className="agent-profile-markdown-source" hidden={mode !== MarkdownMode.Edit}>
        <CodeMirror value={value} onChange={onChange} extensions={extensions} height="100%" theme="none"
          basicSetup={false} indentWithTab={false} editable={!disabled} readOnly={disabled}
          placeholder={placeholder?.split(/\r?\n/)[0]} />
      </div>
      <div id={`${panelId}-preview`} className="agent-profile-markdown-preview" hidden={mode !== MarkdownMode.Preview}
        role="region" aria-label={`${label} - ${i18nService.t('agentProfileMarkdownPreview')}`}>
        {mode === MarkdownMode.Preview && (value.trim()
          ? <MarkdownContent content={value} spacing="compact" enableLargePreview={false} />
          : <p className="agent-profile-markdown-empty">{i18nService.t('agentProfileMarkdownEmpty')}</p>)}
      </div>
    </div>
  );
}
