import React, { useEffect } from 'react';

import type { Artifact } from '@/types/artifact';

import type { ArtifactSelectedTextContext } from './artifactSelectedText';
import { usePreviewDiagnostics } from './PreviewDiagnosticsProvider';
import CodeRenderer from './renderers/CodeRenderer';
import DocumentRenderer from './renderers/DocumentRenderer';
import HtmlRenderer from './renderers/HtmlRenderer';
import ImageRenderer from './renderers/ImageRenderer';
import MarkdownRenderer from './renderers/MarkdownRenderer';
import MermaidRenderer from './renderers/MermaidRenderer';
import SvgRenderer from './renderers/SvgRenderer';
import TextRenderer from './renderers/TextRenderer';
import VideoRenderer from './renderers/VideoRenderer';

interface ArtifactRendererProps {
  artifact: Artifact;
  sessionArtifacts?: Artifact[];
  selectedTextContext?: ArtifactSelectedTextContext;
}

function getExtension(name: string): string {
  const lastDot = name.lastIndexOf('.');
  return lastDot === -1 ? '' : name.slice(lastDot).toLowerCase();
}

const ArtifactRenderer: React.FC<ArtifactRendererProps> = ({ artifact, selectedTextContext }) => {
  const diag = usePreviewDiagnostics();

  // 分发前的原始事实。type 和扩展名是两条独立的路：type 决定进哪个大类渲染器，
  // 扩展名决定 DocumentRenderer 内部再细分到 docx/pptx —— 而「我的文件」的候选
  // Artifact 用的 fileName 取自条目标题，标题不带扩展名时，word/ppt 会被静默降级
  // 成一张文件信息占位图。把两个值都记下来，这种降级才看得见。
  const ext = getExtension(artifact.fileName || artifact.filePath || '');
  useEffect(() => {
    diag.report('renderer.dispatch', 'info', {
      type: artifact.type,
      ext: ext || '(无扩展名)',
      fileName: artifact.fileName,
      filePath: artifact.filePath,
      hasInlineContent: Boolean(artifact.content),
      contentLength: artifact.content?.length ?? 0,
    });
  }, [diag, ext, artifact.type, artifact.fileName, artifact.filePath, artifact.content]);

  switch (artifact.type) {
    case 'html':
      return <HtmlRenderer artifact={artifact} />;
    case 'svg':
      return <SvgRenderer artifact={artifact} />;
    case 'image':
      return <ImageRenderer artifact={artifact} />;
    case 'video':
      return <VideoRenderer artifact={artifact} />;
    case 'mermaid':
      return <MermaidRenderer artifact={artifact} />;
    case 'markdown':
      return <MarkdownRenderer artifact={artifact} selectedTextContext={selectedTextContext} />;
    case 'text':
      return <TextRenderer artifact={artifact} selectedTextContext={selectedTextContext} />;
    case 'document':
      return <DocumentRenderer artifact={artifact} />;
    case 'code':
      return <CodeRenderer artifact={artifact} />;
    case 'local-service':
      return (
        <div className="flex h-full items-center justify-center p-4 text-center text-sm text-muted">
          {artifact.url || artifact.content}
        </div>
      );
    default:
      return (
        <div className="flex items-center justify-center h-full text-muted text-sm">
          Unsupported artifact type
        </div>
      );
  }
};

export default ArtifactRenderer;
