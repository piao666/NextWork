export const MarkdownFileIpc = {
  Read: 'artifact:markdown:read',
  Save: 'artifact:markdown:save',
  Relocate: 'artifact:markdown:relocate',
  SetUnsafeEdits: 'artifact:markdown:setUnsafeEdits',
} as const;

export const MarkdownFileError = {
  InvalidFile: 'invalid_file',
  TooLarge: 'too_large',
  InvalidEncoding: 'invalid_encoding',
  Conflict: 'conflict',
  Missing: 'missing',
  Io: 'io',
} as const;
export type MarkdownFileError = typeof MarkdownFileError[keyof typeof MarkdownFileError];

// 10 MB 以下完整可编辑是产品底线（用户原话：财务一个表好几 M）。编辑器侧的
// 全量重解析成本已经消除（markdownPreviewReferences 行级增量扫描 +
// CodeMirror 自带视口懒解析），这个闸现在只兜「文本本身撑爆内存」的病态输入，
// 不再承担性能保护。
export const MAX_EDITABLE_MARKDOWN_BYTES = 10 * 1024 * 1024;

export interface MarkdownFileSnapshot {
  filePath: string;
  content: string;
  version: string;
}

export type MarkdownFileResult =
  | { success: true; file: MarkdownFileSnapshot }
  | { success: false; code: MarkdownFileError; error: string };

export interface SaveMarkdownFileRequest {
  filePath: string;
  content: string;
  expectedVersion: string;
}

export interface RelocateMarkdownFileRequest {
  filePath: string;
  newFilePath: string;
  expectedVersion: string;
}

export interface MarkdownFileApi {
  read: (filePath: string) => Promise<MarkdownFileResult>;
  save: (request: SaveMarkdownFileRequest) => Promise<MarkdownFileResult>;
  relocate: (request: RelocateMarkdownFileRequest) => Promise<MarkdownFileResult>;
}

export interface MarkdownFileBridge extends MarkdownFileApi {
  setHasUnsafeEdits: (hasUnsafeEdits: boolean) => void;
}
