import React from 'react';

import MarkdownContent from '../MarkdownContent';

const MARKDOWN_IMAGE_LINE_RE = /^\s*!\[[^\]]*\]\((?:file|localfile|https?|data|blob):[^)]+\)\s*$/i;

const flushText = (
  nodes: React.ReactNode[],
  buffer: string[],
  keyPrefix: string,
  leadingContent?: React.ReactNode,
  onScroll?: React.UIEventHandler<HTMLDivElement>,
): void => {
  if (buffer.length === 0) return;
  const text = buffer.join('\n');
  buffer.length = 0;
  if (!text.trim() && !leadingContent) return;
  nodes.push(
    <div
      key={`${keyPrefix}-${nodes.length}`}
      onScroll={onScroll}
      className="cowork-user-message-text cowork-scrollbar whitespace-pre-wrap break-words dark:text-foreground/90"
    >
      {leadingContent}{text}
    </div>
  );
};

const renderUserMessageParts = (
  content: string,
  onImageClick?: (image: { src: string; alt?: string | null }) => void,
  leadingContent?: React.ReactNode,
  onScroll?: React.UIEventHandler<HTMLDivElement>,
): React.ReactNode[] => {
  const nodes: React.ReactNode[] = [];
  const textBuffer: string[] = [];

  content.split('\n').forEach((line, index) => {
    if (!MARKDOWN_IMAGE_LINE_RE.test(line)) {
      textBuffer.push(line);
      return;
    }

    if (leadingContent && textBuffer.length === 0) textBuffer.push('');
    flushText(nodes, textBuffer, `text-${index}`, leadingContent, onScroll);
    leadingContent = undefined;
    nodes.push(
      <MarkdownContent
        key={`image-${index}`}
        content={line.trim()}
        spacing="compact"
        className="max-w-none"
        onImageClick={onImageClick}
      />
    );
  });

  flushText(nodes, textBuffer, 'text-tail', leadingContent, onScroll);
  return nodes;
};

interface UserMessageContentProps {
  content: string;
  className?: string;
  onImageClick?: (image: { src: string; alt?: string | null }) => void;
  leadingContent?: React.ReactNode;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
}

const UserMessageContent: React.FC<UserMessageContentProps> = ({
  content,
  className = '',
  onImageClick,
  leadingContent,
  onScroll,
}) => {
  return (
    <div className={`min-w-0 max-w-full text-markdown-body-compact ${className}`}>
      {renderUserMessageParts(content, onImageClick, leadingContent, onScroll)}
    </div>
  );
};

export default UserMessageContent;
