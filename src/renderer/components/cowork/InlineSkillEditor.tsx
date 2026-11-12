import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';

import type { CoworkSkillPlacement } from '../../../shared/cowork/skillPlacement';
import { i18nService } from '../../services/i18n';
import { PROMPT_KIT_BADGE_CLASS, PROMPT_SKILL_BADGE_CLASS } from '../common/promptContextBadgeStyles';
import promptIconAssets from '../icons/employeeIconAssets.json';
import { EmployeeIconName } from '../icons/employeeIconData';
import { SKILL_SELECTION_ICON_PATH } from '../icons/SkillSelectionIcon';

export interface InlineSkillEditorSkill {
  skillKey: string;
  name: string;
}

export interface InlineSkillEditorKit {
  id: string;
  name: string;
}

export interface InlineSkillEditorHandle {
  focus: () => void;
  getText: () => string;
  getSkillPlacements: () => CoworkSkillPlacement[];
  replaceTextRange: (start: number, end: number, text: string) => void;
  setCaretPosition: (offset: number) => void;
  /**
   * 把 caret 放到内容末尾（并聚焦）。文本被外部程序化重建后，DOM 里没有可用
   * selection，浏览器会把 caret 落在内容起点；清空 + 回填的调用方要在回填后
   * 调它，否则用户接着打字会插到第一个字前面。
   */
  focusAtEnd: () => void;
}

interface InlineSkillEditorProps {
  value: string;
  skills: InlineSkillEditorSkill[];
  kits?: InlineSkillEditorKit[];
  placeholder: string;
  disabled?: boolean;
  className?: string;
  placeholderClassName?: string;
  wrapperClassName?: string;
  style?: React.CSSProperties;
  onChange: (value: string, caretOffset: number) => void;
  onFocus?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLDivElement>) => void;
  onRemoveSkill: (skillId: string) => void;
  onRemoveKit?: (kitId: string) => void;
}

const SKILL_ATTRIBUTE = 'data-inline-skill-id';
const KIT_ATTRIBUTE = 'data-inline-kit-id';
const REMOVE_ATTRIBUTE = 'data-inline-context-remove';
const EMPTY_KITS: InlineSkillEditorKit[] = [];
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

const isSkillNode = (node: Node | null): node is HTMLElement => (
  node instanceof HTMLElement && node.hasAttribute(SKILL_ATTRIBUTE)
);

const isKitNode = (node: Node | null): node is HTMLElement => (
  node instanceof HTMLElement && node.hasAttribute(KIT_ATTRIBUTE)
);

const isContextNode = (node: Node | null): node is HTMLElement => isSkillNode(node) || isKitNode(node);

const isEmptyTextNode = (node: Node | null): boolean => (
  node?.nodeType === Node.TEXT_NODE && (node.textContent ?? '').replace(/\u200b/g, '').length === 0
);

const findAdjacentContentNode = (node: Node | null, direction: 'previous' | 'next'): Node | null => {
  let candidate = node;
  while (isEmptyTextNode(candidate)) {
    candidate = direction === 'previous' ? candidate?.previousSibling ?? null : candidate?.nextSibling ?? null;
  }
  return candidate;
};

const getPlainText = (root: HTMLElement): string => {
  let text = '';
  const visit = (node: Node): void => {
    if (isContextNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent ?? '';
      return;
    }
    if (node instanceof HTMLBRElement) {
      text += '\n';
      return;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return text.replace(/\u200b/g, '');
};

const getSkillPlacements = (root: HTMLElement): CoworkSkillPlacement[] => {
  const placements: CoworkSkillPlacement[] = [];
  let offset = 0;
  const visit = (node: Node): void => {
    if (isKitNode(node)) return;
    if (isSkillNode(node)) {
      placements.push({
        skillId: node.getAttribute(SKILL_ATTRIBUTE) ?? '',
        offset,
      });
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      offset += (node.textContent ?? '').replace(/\u200b/g, '').length;
      return;
    }
    if (node instanceof HTMLBRElement) {
      offset += 1;
      return;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return placements.filter(placement => placement.skillId.length > 0);
};

const getNodeTextLength = (node: Node): number => {
  if (isContextNode(node)) return 0;
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').replace(/\u200b/g, '').length;
  if (node instanceof HTMLBRElement) return 1;
  return Array.from(node.childNodes).reduce((total, child) => total + getNodeTextLength(child), 0);
};

const getCaretOffset = (root: HTMLElement): number => {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return getPlainText(root).length;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) && range.startContainer !== root) return getPlainText(root).length;

  let offset = 0;
  const visit = (node: Node): boolean => {
    if (node === range.startContainer) {
      if (node.nodeType === Node.TEXT_NODE) {
        offset += Math.min(range.startOffset, (node.textContent ?? '').length);
      } else {
        Array.from(node.childNodes).slice(0, range.startOffset).forEach((child) => {
          offset += getNodeTextLength(child);
        });
      }
      return true;
    }
    if (isContextNode(node)) return false;
    if (node.nodeType === Node.TEXT_NODE || node instanceof HTMLBRElement) {
      offset += getNodeTextLength(node);
      return false;
    }
    return Array.from(node.childNodes).some(visit);
  };
  visit(root);
  return offset;
};

const findTextPosition = (root: HTMLElement, targetOffset: number): { node: Node; offset: number } => {
  let remaining = Math.max(0, targetOffset);
  const textNodes: Text[] = [];
  const collect = (node: Node): void => {
    if (isContextNode(node)) return;
    if (node.nodeType === Node.TEXT_NODE) {
      textNodes.push(node as Text);
      return;
    }
    node.childNodes.forEach(collect);
  };
  root.childNodes.forEach(collect);

  for (const node of textNodes) {
    const length = (node.textContent ?? '').replace(/\u200b/g, '').length;
    if (remaining <= length) return { node, offset: remaining };
    remaining -= length;
  }
  const tail = document.createTextNode('');
  root.appendChild(tail);
  return { node: tail, offset: 0 };
};

const createBadgeRemoveIcon = (): SVGSVGElement => {
  const icon = promptIconAssets[EmployeeIconName.Close];
  const element = document.createElementNS(SVG_NAMESPACE, 'svg');
  element.setAttribute('aria-hidden', 'true');
  element.setAttribute('viewBox', icon.viewBox);
  element.setAttribute('fill', 'currentColor');
  element.setAttribute('class', 'absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100');
  for (const pathData of icon.paths) {
    const path = document.createElementNS(SVG_NAMESPACE, 'path');
    path.setAttribute('d', pathData);
    element.appendChild(path);
  }
  return element;
};

const createSkillNode = (skill: InlineSkillEditorSkill): HTMLSpanElement => {
  const button = document.createElement('span');
  button.contentEditable = 'false';
  button.setAttribute(SKILL_ATTRIBUTE, skill.skillKey);
  button.className = PROMPT_SKILL_BADGE_CLASS;

  const iconWrap = document.createElement('button');
  iconWrap.type = 'button';
  iconWrap.setAttribute(REMOVE_ATTRIBUTE, 'true');
  iconWrap.setAttribute('aria-label', `${i18nService.t('clearSkill')}: ${skill.name}`);
  iconWrap.className = 'relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center';
  const skillIcon = document.createElementNS(SVG_NAMESPACE, 'svg');
  skillIcon.setAttribute('aria-hidden', 'true');
  skillIcon.setAttribute('fill', 'currentColor');
  skillIcon.setAttribute('viewBox', '0 0 1104 1024');
  skillIcon.setAttribute('class', 'icon-NW_icon_jineng1 absolute inset-0 h-3.5 w-3.5 transition-opacity group-hover:opacity-0 group-focus-within:opacity-0');
  const skillIconPath = document.createElementNS(SVG_NAMESPACE, 'path');
  skillIconPath.setAttribute('d', SKILL_SELECTION_ICON_PATH);
  skillIcon.appendChild(skillIconPath);
  iconWrap.append(skillIcon, createBadgeRemoveIcon());

  const label = document.createElement('span');
  label.className = 'min-w-0 truncate';
  label.textContent = skill.name;
  button.append(iconWrap, label);
  return button;
};

const createKitNode = (kit: InlineSkillEditorKit): HTMLSpanElement => {
  const button = document.createElement('span');
  button.contentEditable = 'false';
  button.setAttribute(KIT_ATTRIBUTE, kit.id);
  button.className = PROMPT_KIT_BADGE_CLASS;

  const iconWrap = document.createElement('button');
  iconWrap.type = 'button';
  iconWrap.setAttribute(REMOVE_ATTRIBUTE, 'true');
  iconWrap.setAttribute('aria-label', `${i18nService.t('clearKit')}: ${kit.name}`);
  iconWrap.className = 'relative inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center';
  const kitIcon = document.createElement('i');
  kitIcon.setAttribute('aria-hidden', 'true');
  kitIcon.className = 'iconfont icon-NW_icon_zhuanjiataojian absolute inset-0 inline-flex h-3.5 w-3.5 items-center justify-center transition-opacity group-hover:opacity-0 group-focus-within:opacity-0';
  kitIcon.style.fontSize = '14px';
  kitIcon.style.lineHeight = '1';
  iconWrap.append(kitIcon, createBadgeRemoveIcon());

  const label = document.createElement('span');
  label.className = 'min-w-0 truncate';
  label.textContent = kit.name;
  button.append(iconWrap, label);
  return button;
};

const InlineSkillEditor = forwardRef<InlineSkillEditorHandle, InlineSkillEditorProps>(({
  value,
  skills,
  kits = EMPTY_KITS,
  placeholder,
  disabled = false,
  className = '',
  placeholderClassName = '',
  wrapperClassName = 'relative w-full',
  style,
  onChange,
  onFocus,
  onKeyDown,
  onPaste,
  onRemoveSkill,
  onRemoveKit,
}, ref) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const initializedRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const emitChange = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    onChangeRef.current(getPlainText(editor), getCaretOffset(editor));
  }, []);

  const setCaretPosition = useCallback((offset: number) => {
    const editor = editorRef.current;
    if (!editor) return;
    const position = findTextPosition(editor, offset);
    const range = document.createRange();
    range.setStart(position.node, position.offset);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    savedRangeRef.current = range.cloneRange();
  }, []);

  const setCaretAtEditorEnd = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    savedRangeRef.current = range.cloneRange();
  }, []);

  const rebuild = useCallback((text: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    // Skills are visual context prefixes. Keep them before the editable prompt
    // so the prompt text and caret always remain on their right.
    editor.replaceChildren();
    kits.forEach((kit) => editor.appendChild(createKitNode(kit)));
    skills.forEach((skill) => editor.appendChild(createSkillNode(skill)));
    editor.appendChild(document.createTextNode(text));
  }, [kits, skills]);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (!initializedRef.current) {
      rebuild(value);
      initializedRef.current = true;
      setCaretAtEditorEnd();
      return;
    }

    const selectedSkills = new Map(skills.map(skill => [skill.skillKey, skill]));
    editor.querySelectorAll<HTMLElement>(`[${SKILL_ATTRIBUTE}]`).forEach((node) => {
      const skill = selectedSkills.get(node.getAttribute(SKILL_ATTRIBUTE) ?? '');
      if (!skill) {
        node.remove();
        return;
      }
      if (node.lastElementChild?.textContent !== skill.name) {
        node.lastElementChild!.textContent = skill.name;
      }
      node.querySelector('button')?.setAttribute('aria-label', `${i18nService.t('clearSkill')}: ${skill.name}`);
    });
    const existingIds = new Set(
      Array.from(editor.querySelectorAll<HTMLElement>(`[${SKILL_ATTRIBUTE}]`))
        .map(node => node.getAttribute(SKILL_ATTRIBUTE) ?? ''),
    );
    const selectedKits = new Map(kits.map(kit => [kit.id, kit]));
    editor.querySelectorAll<HTMLElement>(`[${KIT_ATTRIBUTE}]`).forEach(node => {
      const kit = selectedKits.get(node.getAttribute(KIT_ATTRIBUTE) ?? '');
      if (!kit) {
        node.remove();
        return;
      }
      if (node.lastElementChild?.textContent !== kit.name) {
        node.lastElementChild!.textContent = kit.name;
      }
      node.querySelector('button')?.setAttribute('aria-label', `${i18nService.t('clearKit')}: ${kit.name}`);
    });
    const existingKitIds = new Set(
      Array.from(editor.querySelectorAll<HTMLElement>(`[${KIT_ATTRIBUTE}]`))
        .map(node => node.getAttribute(KIT_ATTRIBUTE) ?? ''),
    );
    const additions = [
      ...kits.filter(kit => !existingKitIds.has(kit.id)).map(createKitNode),
      ...skills.filter(skill => !existingIds.has(skill.skillKey)).map(createSkillNode),
    ];
    if (additions.length > 0) {
      const activeRange = savedRangeRef.current;
      const canRestoreRange = activeRange && editor.contains(activeRange.commonAncestorContainer);
      const range = canRestoreRange ? activeRange.cloneRange() : document.createRange();
      if (!canRestoreRange) range.selectNodeContents(editor);
      range.collapse(false);
      additions.forEach((node) => {
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
      });
      const tail = document.createTextNode('');
      range.insertNode(tail);
      range.setStart(tail, 0);
      savedRangeRef.current = range.cloneRange();
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }

    if (getPlainText(editor) !== value) {
      rebuild(value);
      setCaretAtEditorEnd();
    }
  }, [kits, rebuild, setCaretAtEditorEnd, skills, value]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const handleSelectionChange = () => {
      const selection = window.getSelection();
      if (!selection || selection.rangeCount === 0) return;
      const range = selection.getRangeAt(0);
      if (editor.contains(range.commonAncestorContainer) || range.commonAncestorContainer === editor) {
        savedRangeRef.current = range.cloneRange();
      }
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, []);

  useImperativeHandle(ref, () => ({
    focus: () => editorRef.current?.focus(),
    getText: () => editorRef.current ? getPlainText(editorRef.current) : value,
    getSkillPlacements: () => editorRef.current ? getSkillPlacements(editorRef.current) : [],
    setCaretPosition,
    focusAtEnd: () => setCaretAtEditorEnd(),
    replaceTextRange: (start, end, text) => {
      const editor = editorRef.current;
      if (!editor) return;
      const startPosition = findTextPosition(editor, start);
      const endPosition = findTextPosition(editor, end);
      const range = document.createRange();
      range.setStart(startPosition.node, startPosition.offset);
      range.setEnd(endPosition.node, endPosition.offset);
      range.deleteContents();
      const textNode = document.createTextNode(text);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      savedRangeRef.current = range.cloneRange();
      emitChange();
    },
  }), [emitChange, setCaretAtEditorEnd, setCaretPosition, value]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.nativeEvent.isComposing) {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (range?.collapsed) {
        const container = range.startContainer;
        let adjacent: Node | null = null;
        if (container === event.currentTarget) {
          const index = event.key === 'Backspace' ? range.startOffset - 1 : range.startOffset;
          adjacent = event.currentTarget.childNodes[index] ?? null;
        } else if (container.nodeType === Node.TEXT_NODE) {
          if (event.key === 'Backspace' && range.startOffset === 0) adjacent = container.previousSibling;
          if (event.key === 'Delete' && range.startOffset === (container.textContent ?? '').length) adjacent = container.nextSibling;
        }
        adjacent = findAdjacentContentNode(adjacent, event.key === 'Backspace' ? 'previous' : 'next');
        if (isContextNode(adjacent)) {
          event.preventDefault();
          if (adjacent.hasAttribute(KIT_ATTRIBUTE)) {
            const kitId = adjacent.getAttribute(KIT_ATTRIBUTE) ?? '';
            adjacent.remove();
            onRemoveKit?.(kitId);
          } else {
            const skillId = adjacent.getAttribute(SKILL_ATTRIBUTE) ?? '';
            adjacent.remove();
            onRemoveSkill(skillId);
          }
          savedRangeRef.current = range.cloneRange();
          emitChange();
          return;
        }
      }
    }
    onKeyDown?.(event);
    if (event.key === 'Enter' && !event.defaultPrevented) {
      event.preventDefault();
      document.execCommand('insertText', false, '\n');
    }
  };

  const handleEditorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (disabled) return;
    const editor = event.currentTarget;
    const eventTarget = event.target instanceof Element ? event.target : null;
    if (eventTarget?.closest(`[${SKILL_ATTRIBUTE}], [${KIT_ATTRIBUTE}]`)
      && !eventTarget.closest(`[${REMOVE_ATTRIBUTE}]`)) return;
    const kitNode = eventTarget?.closest<HTMLElement>(`[${KIT_ATTRIBUTE}]`);
    if (kitNode) {
      event.preventDefault();
      const kitId = kitNode.getAttribute(KIT_ATTRIBUTE) ?? '';
      kitNode.remove();
      onRemoveKit?.(kitId);
      editor.focus();
      emitChange();
      return;
    }
    const skillNode = eventTarget?.closest<HTMLElement>(`[${SKILL_ATTRIBUTE}]`);
    if (skillNode) {
      event.preventDefault();
      const skillId = skillNode.getAttribute(SKILL_ATTRIBUTE) ?? '';
      skillNode.remove();
      onRemoveSkill(skillId);
      editor.focus();
      emitChange();
      return;
    }

    // Chromium may not create a caret when the empty area below the last line
    // of a contentEditable element is clicked. Keep the editor focused and
    // restore a valid selection so the next keystroke is inserted normally.
    const selection = window.getSelection();
    const hasEditorSelection = Boolean(
      selection?.rangeCount
      && selection.anchorNode
      && (selection.anchorNode === editor || editor.contains(selection.anchorNode)),
    );
    if (!hasEditorSelection) {
      setCaretAtEditorEnd();
    } else if (document.activeElement !== editor) {
      editor.focus();
    }
  };

  const handleWrapperMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (disabled || event.target !== event.currentTarget) return;
    event.preventDefault();
    setCaretAtEditorEnd();
  };

  return (
    <div className={wrapperClassName} onMouseDown={handleWrapperMouseDown}>
      {!value && skills.length === 0 && kits.length === 0 && (
        <div
          className={`${placeholderClassName} cowork-prompt-placeholder pointer-events-none absolute inset-0 text-secondary/60`}
          style={{ ...style, textIndent: undefined }}
        >
          {placeholder}
        </div>
      )}
      <div
        ref={editorRef}
        role="textbox"
        aria-multiline="true"
        aria-label={placeholder}
        contentEditable={!disabled}
        suppressContentEditableWarning
        data-onboarding-target="home-prompt-textarea"
        className={`${className} cowork-inline-skill-editor h-full whitespace-pre-wrap break-words overflow-y-auto`}
        style={{ ...style, textIndent: undefined }}
        onInput={emitChange}
        onMouseDown={event => {
          if (event.target instanceof Element && event.target.closest(`[${REMOVE_ATTRIBUTE}]`)) {
            event.preventDefault();
          }
        }}
        onFocus={onFocus}
        onBlur={() => {
          const selection = window.getSelection();
          if (selection?.rangeCount) savedRangeRef.current = selection.getRangeAt(0).cloneRange();
        }}
        onKeyDown={handleKeyDown}
        onPaste={(event) => {
          onPaste?.(event);
          if (event.defaultPrevented) return;
          event.preventDefault();
          document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
        }}
        onClick={handleEditorClick}
      />
    </div>
  );
});

InlineSkillEditor.displayName = 'InlineSkillEditor';

export default InlineSkillEditor;
