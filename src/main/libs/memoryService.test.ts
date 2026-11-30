import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, test, vi } from 'vitest';

import { MemoryErrorCode, MemoryWrite } from '../../shared/memory/constants';
import { createMemoryService } from './memoryService';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getLocale: () => 'en' } }));

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function fixture(enabled = true) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-gate-'));
  directories.push(directory);
  const authorize = vi.fn(() => ({ agentId: 'main', identityVerified: true, channelAllowed: true, memberAuthorized: true }));
  const service = createMemoryService({ getStateDir: () => directory, isEnabled: () => enabled, authorize });
  const filePath = path.join(directory, 'workspace-main', MemoryWrite.FileName);
  return { directory, filePath, service, authorize };
}

const request = { text: 'Use Chinese', agentId: 'main', sessionKey: 'agent:main:lobsterai:session' };

describe('controlled memory gate', () => {
  test('agent writes recover an expired lock while preserving existing entries', () => {
    const { service, filePath } = fixture();
    service.create({ text: 'existing' });
    fs.writeFileSync(filePath + '.lock', JSON.stringify({ token: 'stale', pid: process.pid, createdAt: Date.now() - MemoryWrite.LockTimeoutMs }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(service.writeFromAgent(request)).toMatchObject({ success: true });
    const raw = service.readRaw();
    expect(raw).toMatchObject({ success: true, content: expect.stringContaining('existing') });
    expect(raw).toMatchObject({ content: expect.stringContaining(request.text) });
    expect(fs.existsSync(filePath + '.lock')).toBe(false);
  });

  test('settings raw saves recover an expired lock even when agent memory is disabled', () => {
    const { service, filePath } = fixture(false);
    service.create({ text: 'existing' });
    fs.writeFileSync(filePath + '.lock', JSON.stringify({ token: 'stale', pid: process.pid, createdAt: Date.now() - MemoryWrite.LockTimeoutMs }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(service.writeFromAgent(request)).toMatchObject({ code: MemoryErrorCode.Disabled });
    expect(fs.existsSync(filePath + '.lock')).toBe(true);
    const raw = service.readRaw();
    if (!raw.success) throw new Error('Expected snapshot');
    expect(service.writeRaw({ content: '- saved manually\n', revision: raw.revision })).toMatchObject({ success: true });
    expect(service.readRaw()).toMatchObject({ content: '- saved manually\n' });
    expect(fs.existsSync(filePath + '.lock')).toBe(false);
  });

  test('retains section-based search and physical entry references', () => {
    const { service, filePath } = fixture();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, '## Work\n- First fact\n\n## Personal\n- Second fact\n');
    const result = service.list({ query: 'PERSONAL' });
    expect(result).toMatchObject({ success: true, entries: [{ text: 'Second fact', section: 'Personal', entryRef: 1 }] });
    if (!result.success) throw new Error('Expected snapshot');
    expect(result.entries).toHaveLength(1);
  });

  test('memory off refuses agent writes while preserving manual CRUD and raw editing', () => {
    const { service, authorize } = fixture(false);
    expect(service.writeFromAgent(request)).toMatchObject({ success: false, code: MemoryErrorCode.Disabled });
    expect(authorize).not.toHaveBeenCalled();
    expect(service.create({ text: 'hello' }).success).toBe(true);
    const snapshot = service.list({});
    if (!snapshot.success) throw new Error('Expected snapshot');
    expect(service.update({ ...snapshot.entries[0], text: 'world' }).success).toBe(true);
    const raw = service.readRaw();
    if (!raw.success) throw new Error('Expected raw snapshot');
    expect(service.writeRaw({ content: '- replaced\n', revision: raw.revision }).success).toBe(true);
    const updated = service.list({});
    if (!updated.success) throw new Error('Expected updated snapshot');
    expect(service.remove(updated.entries[0]).success).toBe(true);
    expect(service.stats()).toEqual({ success: true, stats: { total: 0 } });
  });

  test.each(['identityVerified', 'channelAllowed', 'memberAuthorized'] as const)('denies unverified %s', field => {
    const { service, authorize, filePath } = fixture();
    authorize.mockReturnValue({ agentId: 'main', identityVerified: true, channelAllowed: true, memberAuthorized: true, [field]: false });
    expect(service.writeFromAgent(request)).toMatchObject({ success: false, code: MemoryErrorCode.Unauthorized });
    expect(fs.existsSync(filePath)).toBe(false);
  });

  test('rejects forged agents, absent context, path traversal and excessive text', () => {
    const { service, authorize } = fixture();
    expect(service.writeFromAgent({ text: 'hello' }).success).toBe(false);
    expect(service.writeFromAgent({ ...request, agentId: 'other' })).toMatchObject({ code: MemoryErrorCode.Unauthorized });
    authorize.mockReturnValue({ agentId: '../escape', identityVerified: true, channelAllowed: true, memberAuthorized: true });
    expect(service.writeFromAgent({ ...request, agentId: '../escape' })).toMatchObject({ code: MemoryErrorCode.Unauthorized });
    expect(service.create({ text: '中'.repeat(MemoryWrite.MaxTextBytes) })).toMatchObject({ code: MemoryErrorCode.TooLarge });
  });

  test('writes only the authorized agent workspace', () => {
    const { service, authorize, directory, filePath } = fixture();
    authorize.mockReturnValue({ agentId: 'designer', identityVerified: true, channelAllowed: true, memberAuthorized: true });
    expect(service.writeFromAgent({ ...request, agentId: 'designer' }).success).toBe(true);
    expect(fs.readFileSync(path.join(directory, 'workspace-designer', MemoryWrite.FileName), 'utf8')).toContain(request.text);
    expect(fs.existsSync(filePath)).toBe(false);
  });

  test('supersedes an active memory and keeps the old value only in audit history', () => {
    const { service, directory, filePath } = fixture();
    service.create({ text: 'The user works in Beijing' });
    const result = service.writeFromAgent({
      ...request,
      text: 'The user works in Shanghai',
      supersedes: 'The user works in Beijing',
    });
    expect(result).toMatchObject({
      success: true,
      entry: { text: 'The user works in Shanghai', replaced: true },
    });
    const active = fs.readFileSync(filePath, 'utf8');
    expect(active).toContain('The user works in Shanghai');
    expect(active).not.toContain('The user works in Beijing');
    const historyPath = path.join(directory, MemoryWrite.HistoryDirectoryName, 'main.jsonl');
    const events = fs.readFileSync(historyPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      phase: 'prepared',
      source: 'agent',
      superseded: { text: 'The user works in Beijing' },
      replacement: { text: 'The user works in Shanghai' },
    });
    expect(events[1]).toMatchObject({ phase: 'committed', eventId: events[0].eventId });
  });

  test('fails closed when the exact memory to supersede is unavailable', () => {
    const { service, directory, filePath } = fixture();
    service.create({ text: 'The user works in Beijing' });
    expect(service.writeFromAgent({
      ...request,
      text: 'The user works in Shanghai',
      supersedes: 'works in Beijing',
    })).toMatchObject({ success: false, code: MemoryErrorCode.Conflict });
    const active = fs.readFileSync(filePath, 'utf8');
    expect(active).toContain('The user works in Beijing');
    expect(active).not.toContain('The user works in Shanghai');
    expect(fs.existsSync(path.join(directory, MemoryWrite.HistoryDirectoryName, 'main.jsonl'))).toBe(false);
  });

  test('removes the old memory when its replacement already exists', () => {
    const { service } = fixture();
    service.create({ text: 'Preferred language is English' });
    service.create({ text: 'Preferred language is Chinese' });
    expect(service.writeFromAgent({
      ...request,
      text: 'Preferred language is Chinese',
      supersedes: 'Preferred language is English',
    })).toMatchObject({ success: true, entry: { duplicate: true, replaced: true } });
    const snapshot = service.list({});
    if (!snapshot.success) throw new Error('Expected snapshot');
    expect(snapshot.entries.map(entry => entry.text)).toEqual(['Preferred language is Chinese']);
  });

  test('rejects stale edits, deletes and raw replacement without losing concurrent entries', () => {
    const { service } = fixture();
    service.create({ text: 'alpha' });
    const snapshot = service.list({});
    const raw = service.readRaw();
    if (!snapshot.success || !raw.success) throw new Error('Expected snapshot');
    service.writeFromAgent(request);
    expect(service.update({ ...snapshot.entries[0], text: 'changed' })).toMatchObject({ code: MemoryErrorCode.Conflict });
    expect(service.remove(snapshot.entries[0])).toMatchObject({ code: MemoryErrorCode.Conflict });
    expect(service.writeRaw({ content: raw.content, revision: raw.revision })).toMatchObject({ code: MemoryErrorCode.Conflict });
    expect(service.readRaw()).toMatchObject({ success: true, content: expect.stringContaining(request.text) });
  });

  test('duplicate IDs can be targeted by ordinal without affecting siblings', () => {
    const { service, filePath } = fixture();
    fs.mkdirSync(path.dirname(filePath));
    fs.writeFileSync(filePath, '# Memory\n\n## First\n- same\n\n## Second\n- same\n');
    const snapshot = service.list({});
    if (!snapshot.success) throw new Error('Expected snapshot');
    expect(snapshot.entries[0].id).toBe(snapshot.entries[1].id);
    expect(service.remove(snapshot.entries[1]).success).toBe(true);
    const remaining = service.list({});
    if (!remaining.success) throw new Error('Expected snapshot');
    expect(remaining.entries).toHaveLength(1);
    expect(remaining.entries[0].section).toBe('First');
  });

  test('editing to an existing value removes the superseded entry', () => {
    const { service } = fixture();
    service.create({ text: 'yes' });
    service.create({ text: 'no' });
    const snapshot = service.list({});
    if (!snapshot.success) throw new Error('Expected snapshot');
    expect(service.update({ ...snapshot.entries[1], text: 'yes' })).toMatchObject({
      success: true,
      entry: { duplicate: true, replaced: true },
    });
    expect(service.stats()).toEqual({ success: true, stats: { total: 1 } });
  });

  test('backup failures do not block reads, queries or permitted writes', () => {
    const { service, filePath } = fixture();
    service.create({ text: 'alpha' });
    fs.mkdirSync(filePath + '.bak');
    fs.mkdirSync(filePath + '.bak.1');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(service.create({ text: 'beta' }).success).toBe(true);
    expect(service.writeFromAgent(request).success).toBe(true);
    expect(service.list({ query: 'alpha' }).success).toBe(true);
    expect(service.readRaw().success).toBe(true);
    const snapshot = service.list({});
    if (!snapshot.success) throw new Error('Expected snapshot');
    expect(service.update({ ...snapshot.entries[0], text: 'changed' }).success).toBe(true);
    const updated = service.list({});
    if (!updated.success) throw new Error('Expected snapshot');
    expect(service.remove(updated.entries[0]).success).toBe(true);
    const raw = service.readRaw();
    if (!raw.success) throw new Error('Expected raw snapshot');
    expect(service.writeRaw({ content: '- manually replaced\n', revision: raw.revision }).success).toBe(true);
  });

  test('unchanged and oversized raw saves do not rotate inspection backups', () => {
    const { service, filePath } = fixture();
    service.create({ text: 'alpha' });
    const raw = service.readRaw();
    if (!raw.success) throw new Error('Expected raw snapshot');
    expect(service.writeRaw(raw).success).toBe(true);
    expect(service.writeRaw({ content: 'x'.repeat(MemoryWrite.MaxFileBytes + 1), revision: raw.revision })).toMatchObject({ code: MemoryErrorCode.TooLarge });
    expect(fs.existsSync(filePath + '.bak')).toBe(false);
    expect(service.readRaw()).toEqual(raw);
  });
});
