import type Database from 'better-sqlite3';
import crypto from 'crypto';

import { LOCAL_ACCOUNT_OWNER_KEY } from '../accountOwner';
import {
  type BrowserCredentialAvailability,
  BrowserCredentialAvailabilityReason,
  type BrowserCredentialSaveRequest,
  type BrowserCredentialSummary,
} from '../../shared/browserCredentials/constants';

const MAX_ORIGIN_LENGTH = 2_048;
const MAX_USERNAME_LENGTH = 512;
const MAX_PASSWORD_LENGTH = 8_192;

interface BrowserCredentialRow {
  id: string;
  origin: string;
  username: string;
  encrypted_password: Buffer;
  created_at: number;
  updated_at: number;
  last_used_at: number | null;
}
export interface BrowserCredentialCrypto {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface BrowserCredentialSecret {
  summary: BrowserCredentialSummary;
  password: string;
}

const isLoopbackHostname = (hostname: string): boolean => {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalized === 'localhost' || normalized === '::1') return true;
  return /^127(?:\.\d{1,3}){3}$/.test(normalized);
};

export const normalizeBrowserCredentialOrigin = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_ORIGIN_LENGTH) {
    throw new Error('A valid website origin is required.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
  } catch {
    throw new Error('A valid website origin is required.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('The website origin must not include credentials.');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname))) {
    throw new Error('Saved browser credentials require HTTPS, except for localhost.');
  }
  return parsed.origin;
};

const normalizeUsername = (value: string): string => {
  const username = value.trim();
  if (!username || username.length > MAX_USERNAME_LENGTH) {
    throw new Error('A valid username is required.');
  }
  return username;
};

const validatePassword = (value: string): string => {
  if (!value || value.length > MAX_PASSWORD_LENGTH) {
    throw new Error('A valid password is required.');
  }
  return value;
};

const rowToSummary = (row: BrowserCredentialRow): BrowserCredentialSummary => ({
  id: row.id,
  origin: row.origin,
  username: row.username,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...(row.last_used_at ? { lastUsedAt: row.last_used_at } : {}),
});

/**
 * 保存的网站账号密码。
 */
export class BrowserCredentialService {
  private initialized = false;

  constructor(
    private readonly db: Database.Database,
    private readonly encryption: BrowserCredentialCrypto,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  getAvailability(): BrowserCredentialAvailability {
    if (!this.encryption.isEncryptionAvailable()) {
      return {
        available: false,
        reason: BrowserCredentialAvailabilityReason.EncryptionUnavailable,
      };
    }

    if (this.platform === 'linux') {
      const backend = this.encryption.getSelectedStorageBackend();
      if (backend === 'basic_text' || backend === 'unknown') {
        return {
          available: false,
          reason: BrowserCredentialAvailabilityReason.InsecureStorageBackend,
        };
      }
    }

    return { available: true };
  }

  list(origin?: string): BrowserCredentialSummary[] {
    this.ensureTable();
    const normalizedOrigin = origin ? normalizeBrowserCredentialOrigin(origin) : undefined;
    const rows = normalizedOrigin
      ? this.db.prepare(`
          SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
          FROM browser_credentials
          WHERE origin = ?
          ORDER BY username COLLATE NOCASE ASC
        `).all(normalizedOrigin) as BrowserCredentialRow[]
      : this.db.prepare(`
          SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
          FROM browser_credentials
          ORDER BY origin COLLATE NOCASE ASC, username COLLATE NOCASE ASC
        `).all() as BrowserCredentialRow[];
    return rows.map(rowToSummary);
  }

  save(request: BrowserCredentialSaveRequest): BrowserCredentialSummary {
    this.assertAvailable();
    this.ensureTable();
    const origin = normalizeBrowserCredentialOrigin(request.origin);
    const username = normalizeUsername(request.username);
    const password = validatePassword(request.password);
    const encryptedPassword = this.encryption.encryptString(password);
    const now = Date.now();
    const requestedId = request.id?.trim();

    if (requestedId) {
      // getRow 拿不到（已删除）就报"不存在"，而不是凭空插入。
      const current = this.getRow(requestedId);
      if (!current) throw new Error('The saved browser credential no longer exists.');
      this.db.prepare(`
        UPDATE browser_credentials
        SET origin = ?, username = ?, encrypted_password = ?, updated_at = ?
        WHERE id = ?
      `).run(origin, username, encryptedPassword, now, requestedId);
      return rowToSummary(this.requireRow(requestedId));
    }

    const existing = this.db.prepare(`
      SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
      FROM browser_credentials
      WHERE origin = ? AND username = ? COLLATE NOCASE
    `).get(origin, username) as BrowserCredentialRow | undefined;
    if (existing) {
      this.db.prepare(`
        UPDATE browser_credentials
        SET username = ?, encrypted_password = ?, updated_at = ?
        WHERE id = ?
      `).run(username, encryptedPassword, now, existing.id);
      return rowToSummary(this.requireRow(existing.id));
    }

    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO browser_credentials (
        id, origin, username, encrypted_password, created_at, updated_at, last_used_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL)
    `).run(id, origin, username, encryptedPassword, now, now);
    return rowToSummary(this.requireRow(id));
  }

  delete(id: string): boolean {
    this.ensureTable();
    const normalizedId = id.trim();
    if (!normalizedId) return false;
    return this.db
      .prepare('DELETE FROM browser_credentials WHERE id = ?')
      .run(normalizedId).changes > 0;
  }

  getSecret(id: string, expectedOrigin: string): BrowserCredentialSecret {
    this.assertAvailable();
    this.ensureTable();
    const row = this.requireRow(id.trim());
    const origin = normalizeBrowserCredentialOrigin(expectedOrigin);
    if (row.origin !== origin) {
      throw new Error('The saved browser credential does not match the current website.');
    }
    return {
      summary: rowToSummary(row),
      password: this.encryption.decryptString(row.encrypted_password),
    };
  }

  markUsed(id: string): void {
    this.ensureTable();
    this.db.prepare('UPDATE browser_credentials SET last_used_at = ? WHERE id = ?')
      .run(Date.now(), id.trim());
  }

  private assertAvailable(): void {
    const availability = this.getAvailability();
    if (!availability.available) {
      throw new Error('Secure browser credential storage is unavailable on this device.');
    }
  }

  private ensureTable(): void {
    if (this.initialized) return;
    const createSql = `
      CREATE TABLE IF NOT EXISTS browser_credentials (
        id TEXT PRIMARY KEY,
        owner_account_key TEXT NOT NULL DEFAULT '${LOCAL_ACCOUNT_OWNER_KEY}',
        origin TEXT NOT NULL,
        username TEXT NOT NULL,
        encrypted_password BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_used_at INTEGER,
        UNIQUE(owner_account_key, origin, username COLLATE NOCASE)
      );
    `;
    this.db.exec(createSql);

    // 老库形状：无 owner 列，唯一约束是 (origin, username)。SQLite 改不了约束，
    // 只能整表重建。owner_account_key 列保留（恒为默认值），但代码已不读写它。
    const columns = this.db.pragma('table_info(browser_credentials)') as Array<{ name: string }>;
    if (columns.length > 0 && !columns.some(column => column.name === 'owner_account_key')) {
      // 索引会随 RENAME 留在旧表上，改名后 DROP TABLE 会把它一起带走，
      // 所以先删掉、建完新表再重建。
      this.db.exec('DROP INDEX IF EXISTS idx_browser_credentials_origin;');
      this.db.exec('ALTER TABLE browser_credentials RENAME TO browser_credentials_legacy;');
      this.db.exec(createSql);
      this.db.exec(`
        INSERT INTO browser_credentials (
          id, owner_account_key, origin, username, encrypted_password, created_at, updated_at, last_used_at
        )
        SELECT id, '${LOCAL_ACCOUNT_OWNER_KEY}', origin, username, encrypted_password,
               created_at, updated_at, last_used_at
        FROM browser_credentials_legacy;
      `);
      this.db.exec('DROP TABLE browser_credentials_legacy;');
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_browser_credentials_origin
        ON browser_credentials(origin);
    `);
    this.initialized = true;
  }

  private getRow(id: string): BrowserCredentialRow | undefined {
    return this.db.prepare(`
      SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
      FROM browser_credentials
      WHERE id = ?
    `).get(id) as BrowserCredentialRow | undefined;
  }

  private requireRow(id: string): BrowserCredentialRow {
    const row = this.getRow(id);
    if (!row) throw new Error('The saved browser credential no longer exists.');
    return row;
  }
}