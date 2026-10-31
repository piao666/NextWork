import path from 'node:path';

import type { DistillationErrorCode, ParsedDocument } from '../../shared/agentDistillation/contracts';
import { sanitizeTextForLog } from '../libs/sanitizeForLog';

export const ParserPhase = {
  Start: 'worker-start', Load: 'dependency-load', Read: 'file-read', Parse: 'document-parse',
} as const;
export type ParserPhase = typeof ParserPhase[keyof typeof ParserPhase];

export const ParserFailure = {
  Start: 'worker-construction', Document: 'worker-reported', Runtime: 'worker-error',
  Exit: 'unexpected-exit', Timeout: 'timeout', Message: 'invalid-message',
} as const;
export type ParserFailure = typeof ParserFailure[keyof typeof ParserFailure];

export interface ParserErrorDetails {
  name: string;
  code?: string;
  messageChunks: string[];
  stackChunks: string[];
  cause?: ParserErrorDetails;
}

export type ParserWorkerMessage = { phase: ParserPhase } | { result: ParsedDocument }
  | { errorCode: DistillationErrorCode; diagnostic: ParserErrorDetails };

function chunks(value: unknown, limit: number): string[] {
  if (typeof value !== 'string') return [];
  const text = sanitizeTextForLog(value).slice(0, limit);
  return text.match(/[\s\S]{1,240}/g) ?? [];
}

export function parserErrorDetails(error: unknown, includeCause = true): ParserErrorDetails {
  const value = error && typeof error === 'object' ? error as Record<string, unknown> : {};
  return {
    name: typeof value.name === 'string' ? sanitizeTextForLog(value.name).slice(0, 100) : 'Error',
    code: typeof value.code === 'string' ? sanitizeTextForLog(value.code).slice(0, 100) : undefined,
    messageChunks: chunks(typeof error === 'string' ? error : value.message, 1200),
    stackChunks: chunks(value.stack, 2400),
    ...(includeCause && value.cause ? { cause: parserErrorDetails(value.cause, false) } : {}),
  };
}

export function parserLogContext(filePath: string, workerPath: string) {
  const parent = path.basename(path.dirname(filePath));
  return {
    jobId: /^[a-f0-9-]{36}$/i.test(parent) ? parent : undefined,
    fileId: sanitizeTextForLog(path.basename(filePath)),
    extension: path.extname(filePath).toLowerCase(),
    workerPath: sanitizeTextForLog(workerPath),
    archived: /\.asar[/\\]/.test(workerPath),
    platform: process.platform, arch: process.arch,
    nodeVersion: process.versions.node, electronVersion: process.versions.electron,
  };
}
