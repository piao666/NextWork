/**
 * 天问知识库检索召回结果展示卡片（能力三）。
 *
 * Agent 调 search_knowledge 工具后，检索到的切片通过此卡片展示来源。
 */

import { DocumentTextIcon } from '@heroicons/react/24/outline';
import React from 'react';

interface TianwenRecallCardProps {
  /** 检索到的切片列表。 */
  chunks: {
    content: string;
    document_title?: string;
    score?: number;
  }[];
  /** 原始查询。 */
  query?: string;
}

const TianwenRecallCard: React.FC<TianwenRecallCardProps> = ({ chunks, query }) => {
  if (!chunks || chunks.length === 0) return null;

  return (
    <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3">
      <div className="mb-2 flex items-center gap-2">
        <DocumentTextIcon className="h-4 w-4 text-neutral-400" />
        <span className="text-xs font-medium text-neutral-600">
          知识库检索结果{query ? ` · "${query}"` : ''}
        </span>
        <span className="text-xs text-neutral-400">{chunks.length} 条</span>
      </div>
      <div className="space-y-2">
        {chunks.map((chunk, i) => (
          <div key={i} className="rounded-md bg-white px-3 py-2">
            {chunk.document_title && (
              <div className="mb-1 flex items-center gap-1 text-xs text-neutral-400">
                <DocumentTextIcon className="h-3 w-3" />
                <span>{chunk.document_title}</span>
                {chunk.score !== undefined && (
                  <span className="ml-auto text-neutral-300">
                    相关度 {(chunk.score * 100).toFixed(0)}%
                  </span>
                )}
              </div>
            )}
            <p className="text-sm text-neutral-700 line-clamp-3">{chunk.content}</p>
          </div>
        ))}
      </div>
    </div>
  );
};

export default TianwenRecallCard;
