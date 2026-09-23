import React, { useEffect, useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import MarkdownContent from '../MarkdownContent';

interface DocumentModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  documentPath: string;
}

const preserveSingleLineBreaks = (markdown: string): string => (
  markdown.replace(/([^\n])\n(?=[^\n])/g, '$1  \n')
);

const DocumentModal: React.FC<DocumentModalProps> = ({ isOpen, onClose, title, documentPath }) => {
  const [content, setContent] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (isOpen && documentPath) {
      setLoading(true);
      
      // Extract filename from path (e.g., '/UserAgreement.md' -> 'UserAgreement.md')
      const filename = documentPath.startsWith('/') ? documentPath.slice(1) : documentPath;
      
      // Use Electron IPC to read the document
      window.electron.readDocument(filename)
        .then((result: { success: boolean; content?: string; error?: string }) => {
          if (result.success && result.content) {
            setContent(result.content);
          } else {
            console.error('Error loading document:', result.error);
            setContent('加载文档失败');
          }
          setLoading(false);
        })
        .catch(error => {
          console.error('Error loading document:', error);
          setContent('加载文档失败');
          setLoading(false);
        });
    }
  }, [isOpen, documentPath]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center" style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)' }} onClick={onClose}>
      <div 
        className="w-full max-w-4xl max-h-[85vh] mx-4 bg-surface rounded-2xl shadow-xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-surface-raised">
          <h2 className="text-xl font-semibold text-foreground">
            {title}
          </h2>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-gray-200 transition-colors"
          >
            <XMarkIcon className="h-5 w-5 text-secondary" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-8 py-6 bg-surface">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <div className="text-secondary">加载中...</div>
            </div>
          ) : (
            <div
              className="text-foreground"
              style={{
                fontFamily: 'PingFang SC, Microsoft YaHei, -apple-system, BlinkMacSystemFont, sans-serif',
              }}
            >
              <MarkdownContent
                content={preserveSingleLineBreaks(content)}
                spacing="compact"
                className="text-[14px] leading-7 text-justify"
                style={{
                  textAlign: 'justify',
                  textJustify: 'inter-ideograph',
                } as unknown as React.CSSProperties}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-6 py-4 border-t border-border bg-surface-raised">
          <button
            onClick={onClose}
            className="px-6 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors font-medium"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};

export default DocumentModal;
