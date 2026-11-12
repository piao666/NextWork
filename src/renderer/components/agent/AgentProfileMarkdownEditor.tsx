import './agentProfileMarkdownEditor.css';

import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, keymap } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useId, useMemo, useState } from 'react';

import { i18nService } from '../../services/i18n';
import EmployeeIcon from '../icons/EmployeeIcon';
import { EmployeeIconName } from '../icons/employeeIconData';
import MarkdownContent from '../MarkdownContent';
import { markdownLengthLimit } from './agentProfileMarkdown';

export const AgentProfileMarkdownMode = { Edit: 'edit', Preview: 'preview' } as const;
export type AgentProfileMarkdownMode = typeof AgentProfileMarkdownMode[keyof typeof AgentProfileMarkdownMode];

interface AgentProfileMarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  label: string;
  maxLength: number;
  placeholder?: string;
  disabled?: boolean;
  employeeAppearance?: boolean;
  showCharacterCount?: boolean;
}

export default function AgentProfileMarkdownEditor({
  value,
  onChange,
  label,
  maxLength,
  placeholder,
  disabled = false,
  employeeAppearance = false,
  showCharacterCount = false,
}: AgentProfileMarkdownEditorProps) {
  const [mode, setMode] = useState<AgentProfileMarkdownMode>(AgentProfileMarkdownMode.Edit);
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
    <div className={`agent-profile-markdown-editor${employeeAppearance ? ' agent-profile-markdown-editor--employee' : ''}`} data-agent-form-field="true">
      <div className="agent-profile-markdown-toolbar" role="group" aria-label={label}>
        <button type="button" aria-pressed={mode === AgentProfileMarkdownMode.Edit} aria-controls={`${panelId}-edit`}
          onClick={() => setMode(AgentProfileMarkdownMode.Edit)}>
          {employeeAppearance && <EmployeeIcon name={EmployeeIconName.SettingsEdit} />}
          <span>{i18nService.t(employeeAppearance ? 'agentProfileMarkdownEditShort' : 'agentProfileMarkdownEdit')}</span>
        </button>
        <button type="button" aria-pressed={mode === AgentProfileMarkdownMode.Preview} aria-controls={`${panelId}-preview`}
          onClick={() => setMode(AgentProfileMarkdownMode.Preview)}>
          {employeeAppearance && <EmployeeIcon name={EmployeeIconName.Preview} />}
          <span>{i18nService.t('agentProfileMarkdownPreview')}</span>
        </button>
      </div>
      <div id={`${panelId}-edit`} className="agent-profile-markdown-source" hidden={mode !== AgentProfileMarkdownMode.Edit}>
        <CodeMirror value={value} onChange={onChange} extensions={extensions} height="100%" theme="none"
          basicSetup={false} indentWithTab={false} editable={!disabled} readOnly={disabled}
          placeholder={placeholder?.split(/\r?\n/)[0]} />
      </div>
      <div id={`${panelId}-preview`} className="agent-profile-markdown-preview" hidden={mode !== AgentProfileMarkdownMode.Preview}
        role="region" aria-label={`${label} - ${i18nService.t('agentProfileMarkdownPreview')}`}>
        {mode === AgentProfileMarkdownMode.Preview && (value.trim()
          ? <MarkdownContent content={value} spacing="compact" enableLargePreview={false} />
          : <p className="agent-profile-markdown-empty">{i18nService.t('agentProfileMarkdownEmpty')}</p>)}
      </div>
      {showCharacterCount && mode === AgentProfileMarkdownMode.Edit && (
        <div className="agent-profile-markdown-count">{value.length}/{maxLength}</div>
      )}
    </div>
  );
}
