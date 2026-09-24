/**
 * 文件预览链路的现场诊断。
 *
 * 「我的文件」预览能不能出图，取决于一条很长的链路：
 *
 *   列表项 ──→ Artifact 候选 ──→ 落盘校验 / 读文件 ──→ 类型分发 ──→ 具体渲染器 ──→ 渲染库
 *
 * 这条链上几乎每一环都是「静默失败」：载荷缺字段、文件读不到、扩展名认不出来、
 * 渲染库抛错、iframe 内部的本地服务 404 —— 用户看到的都只是预览区一块空白，
 * 或者一个「无法预览」的占位图。用户说不清、我们这边也拿不到任何现场。
 *
 * 这个模块按时间线记下每一环的**实际值**（路径、类型、扩展名、字节数、错误原文），
 * 让用户点一下按钮就能把现场复制出来发回给我们。
 *
 * 记录只发生在诊断桶已经建立的 key 上；没开诊断的预览不会有任何开销。
 */

export type PreviewDiagLevel = 'info' | 'warn' | 'error';

export interface PreviewDiagEvent {
  /** 相对本次诊断开始的时间偏移，时间线按它递增 */
  offsetMs: number;
  at: string;
  stage: string;
  level: PreviewDiagLevel;
  detail?: Record<string, unknown>;
}

export interface PreviewDiagSnapshot {
  key: string;
  label: string;
  startedAt: string;
  events: PreviewDiagEvent[];
}

interface PreviewDiagSession {
  key: string;
  label: string;
  startedAt: number;
  events: PreviewDiagEvent[];
}

/** 单次诊断最多保留的事件数：够还原链路，又不至于把报告撑爆 */
const MAX_EVENTS = 300;
/** 同时保留的诊断桶数量：超出的按「最久没动静」淘汰 */
const MAX_SESSIONS = 20;
/** 单个字符串字段的截断长度：data URL、HTML 源码这类巨物必须挡在这里 */
const MAX_STRING_LENGTH = 200;
const MAX_ARRAY_ITEMS = 20;
const MAX_DEPTH = 4;

const sessions = new Map<string, PreviewDiagSession>();
const listeners = new Set<() => void>();

/** 最近一次真正建立/重置的桶。见 beginPreviewDiagnostics 的重入判断。 */
let activeKey: string | null = null;

function notify(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 订阅者的异常不能影响其它订阅者，更不能影响正在跑的业务链路。
    }
  }
}

function summarizeString(text: string): string {
  if (text.startsWith('data:')) return `<data-url ${text.length} chars>`;
  if (text.length > MAX_STRING_LENGTH) {
    return `${text.slice(0, MAX_STRING_LENGTH)}…(+${text.length - MAX_STRING_LENGTH})`;
  }
  return text;
}

/**
 * 把任意值压成「人一眼能看懂、又不会撑爆报告」的形态。
 * 报告最终要经用户的手复制粘贴，几十 MB 的 data URL 必须在源头就挡住。
 */
export function summarizeDiagValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;

  const primitive = typeof value;
  if (primitive === 'string') return summarizeString(value as string);
  if (primitive === 'number' || primitive === 'boolean') return value;
  if (primitive === 'bigint') return `${String(value)}n`;
  if (primitive === 'function') return '<function>';

  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack ? summarizeString(value.stack) : undefined,
    };
  }
  if (value instanceof ArrayBuffer) return `<ArrayBuffer ${value.byteLength}B>`;
  if (ArrayBuffer.isView(value)) {
    return `<${value.constructor?.name ?? 'TypedArray'} ${value.byteLength}B>`;
  }
  if (value instanceof Date) return value.toISOString();

  if (Array.isArray(value)) {
    if (depth >= MAX_DEPTH) return `<Array(${value.length})>`;
    const head = value.slice(0, MAX_ARRAY_ITEMS).map(item => summarizeDiagValue(item, depth + 1));
    if (value.length > MAX_ARRAY_ITEMS) head.push(`…(+${value.length - MAX_ARRAY_ITEMS})`);
    return head;
  }

  if (primitive === 'object') {
    if (depth >= MAX_DEPTH) return '<object>';
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      result[key] = summarizeDiagValue(item, depth + 1);
    }
    return result;
  }

  return String(value);
}

function summarizeDetail(detail: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    result[key] = summarizeDiagValue(value);
  }
  return result;
}

/**
 * 建立一个诊断桶：换到新的 key 就重置时间线，每次打开预览都是一份干净现场。
 * 返回 key，方便直接挂在 useMemo 上。
 */
export function beginPreviewDiagnostics(key: string, label: string): string {
  // 重入保护：调用点挂在 Provider 的 useMemo 上，而 useMemo 并不保证不被 React
  // 重算。重算时如果无脑清空，已经记下的时间线会被抹掉。同一个 key 直接沿用。
  if (activeKey === key && sessions.has(key)) {
    const existing = sessions.get(key)!;
    if (label && existing.label !== label) existing.label = label;
    return key;
  }
  activeKey = key;

  sessions.delete(key);
  sessions.set(key, { key, label, startedAt: Date.now(), events: [] });

  if (sessions.size > MAX_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (typeof oldestKey === 'string' && oldestKey !== key) sessions.delete(oldestKey);
  }

  // 这里刻意不通知订阅者：建桶发生在渲染期（Provider 的 useMemo），
  // 而通知会让面板在别的组件渲染过程中 setState。新桶本来就是空的，
  // 面板自己有 key 依赖的 effect 会重新读取。
  return key;
}

/** 未建立诊断桶的 key 一律丢弃：没开诊断的预览不该为此付出任何内存代价。 */
export function reportPreviewDiag(
  key: string | null | undefined,
  stage: string,
  level: PreviewDiagLevel,
  detail?: Record<string, unknown>,
): void {
  if (!key) return;
  const session = sessions.get(key);
  if (!session) return;

  const now = Date.now();
  session.events.push({
    offsetMs: now - session.startedAt,
    at: new Date(now).toISOString(),
    stage,
    level,
    detail: detail ? summarizeDetail(detail) : undefined,
  });

  if (session.events.length > MAX_EVENTS) {
    session.events.splice(0, session.events.length - MAX_EVENTS);
  }
  notify();
}

export function clearPreviewDiagnostics(key: string | null | undefined): void {
  if (!key) return;
  const session = sessions.get(key);
  // 只清事件、不删桶：删了桶，后续埋点会因为「没开诊断」而被丢弃，
  // 用户点完清空再复现问题时反而什么都记不下来。
  if (!session) return;
  session.events = [];
  session.startedAt = Date.now();
  notify();
}

export function readPreviewDiagEvents(key: string | null | undefined): PreviewDiagEvent[] {
  if (!key) return [];
  const session = sessions.get(key);
  return session ? [...session.events] : [];
}

export function readPreviewDiagSnapshot(key: string | null | undefined): PreviewDiagSnapshot | null {
  if (!key) return null;
  const session = sessions.get(key);
  if (!session) return null;
  return {
    key: session.key,
    label: session.label,
    startedAt: new Date(session.startedAt).toISOString(),
    events: [...session.events],
  };
}

export function subscribePreviewDiagnostics(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const LEVEL_TAG: Record<PreviewDiagLevel, string> = {
  info: 'INFO ',
  warn: 'WARN ',
  error: 'ERROR',
};

export interface PreviewDiagReportInput {
  snapshot: PreviewDiagSnapshot | null;
  /** 面板采集的环境字段（版本、平台、UA…） */
  environment?: Record<string, unknown>;
}

/**
 * 生成最终要交给用户复制的那段文本。
 * 上半段是给人看的链路时间线，下半段是给机器解析的原始 JSON —— 两条路都留着，
 * 免得用户只截了个屏、而我们还得反过来问格式。
 */
export function formatPreviewDiagReport({ snapshot, environment }: PreviewDiagReportInput): string {
  const lines: string[] = [];

  lines.push('=== 文件预览诊断报告 ===');
  if (snapshot) {
    lines.push(`诊断对象: ${snapshot.label}`);
    lines.push(`诊断 key: ${snapshot.key}`);
    lines.push(`开始时间: ${snapshot.startedAt}`);
    lines.push(`事件数: ${snapshot.events.length}`);
  } else {
    lines.push('诊断对象: (无)');
  }

  if (environment && Object.keys(environment).length > 0) {
    lines.push('');
    lines.push('--- 环境 ---');
    for (const [key, value] of Object.entries(environment)) {
      lines.push(`${key}: ${typeof value === 'string' ? value : JSON.stringify(summarizeDiagValue(value))}`);
    }
  }

  lines.push('');
  lines.push('--- 预览链路 ---');
  if (!snapshot || snapshot.events.length === 0) {
    lines.push('(无事件：预览链路还没有走到任何埋点)');
  } else {
    for (const event of snapshot.events) {
      const detail = event.detail ? ` ${JSON.stringify(event.detail)}` : '';
      lines.push(`+${String(event.offsetMs).padStart(5, ' ')}ms [${LEVEL_TAG[event.level]}] ${event.stage}${detail}`);
    }
  }

  lines.push('');
  lines.push('--- 原始 JSON ---');
  lines.push(JSON.stringify({ snapshot, environment }, null, 2));

  return lines.join('\n');
}