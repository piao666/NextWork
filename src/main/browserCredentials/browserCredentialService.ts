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
 *
 * 表按 `owner_account_key` 分桶：这是最敏感的一类本地数据（可解密回明文），
 * 不隔离的话换账号后 B 不但能 list 出 A 存过的所有 origin/username，还能直接
 * 解密取密码 —— 而且老表的 `UNIQUE(origin, username)` 会让「B 存一个与 A 同
 * 站同名的凭据」写入失败，等于凭据跨账号互踩。
 */
export class BrowserCredentialService {
  private initialized = false;

  constructor(
    private readonly db: Database.Database,
    private readonly encryption: BrowserCredentialCrypto,
    private readonly platform: NodeJS.Platform = process.platform,
    /**
     * 当前账号归属键。默认落 LOCAL（测试/未接线场景）；生产由 main.ts 注入
     * `getCurrentOwnerAccountKey`。
     */
    private readonly getOwnerAccountKey: () => string = () => LOCAL_ACCOUNT_OWNER_KEY,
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
    const ownerKey = this.getOwnerAccountKey();
    const rows = normalizedOrigin
      ? this.db.prepare(`
          SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
          FROM browser_credentials
          WHERE (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */ AND origin = ?
          ORDER BY username COLLATE NOCASE ASC
        `).all(ownerKey, normalizedOrigin) as BrowserCredentialRow[]
      : this.db.prepare(`
          SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
          FROM browser_credentials
          WHERE (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */
          ORDER BY origin COLLATE NOCASE ASC, username COLLATE NOCASE ASC
        `).all(ownerKey) as BrowserCredentialRow[];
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
    const ownerKey = this.getOwnerAccountKey();
    const requestedId = request.id?.trim();

    if (requestedId) {
      // getRow 已带 owner 条件，拿不到（= 属于别人或已删除）就报"不存在"，
      // 而不是把别人的行改掉。
      const current = this.getRow(requestedId);
      if (!current) throw new Error('The saved browser credential no longer exists.');
      this.db.prepare(`
        UPDATE browser_credentials
        SET origin = ?, username = ?, encrypted_password = ?, updated_at = ?
        WHERE id = ? AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */
      `).run(origin, username, encryptedPassword, now, requestedId, ownerKey);
      return rowToSummary(this.requireRow(requestedId));
    }

    const existing = this.db.prepare(`
      SELECT id, origin, username, encrypted_password, created_at, updated_at, last_used_at
      FROM browser_credentials
      WHERE (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */ AND origin = ? AND username = ? COLLATE NOCASE
    `).get(ownerKey, origin, username) as BrowserCredentialRow | undefined;
    if (existing) {
      this.db.prepare(`
        UPDATE browser_credentials
        SET username = ?, encrypted_password = ?, updated_at = ?
        WHERE id = ? AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */
      `).run(username, encryptedPassword, now, existing.id, ownerKey);
      return rowToSummary(this.requireRow(existing.id));
    }

    const id = crypto.randomUUID();
    this.db.prepare(`
      INSERT INTO browser_credentials (
        id, owner_account_key, origin, username, encrypted_password, created_at, updated_at, last_used_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    `).run(id, ownerKey, origin, username, encryptedPassword, now, now);
    return rowToSummary(this.requireRow(id));
  }

  delete(id: string): boolean {
    this.ensureTable();
    const normalizedId = id.trim();
    if (!normalizedId) return false;
    return this.db
      .prepare('DELETE FROM browser_credentials WHERE id = ? AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */')
      .run(normalizedId, this.getOwnerAccountKey()).changes > 0;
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
    this.db.prepare('UPDATE browser_credentials SET last_used_at = ? WHERE id = ? AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */')
      .run(Date.now(), id.trim(), this.getOwnerAccountKey());
  }

  /**
   * 把升级前存下的、还没有账号归属的凭据认领给指定账号（一次性）。
   *
   * 与 SqliteStore 的两个 claim 不同，这里不需要 kv 栅栏：认领就是把 `local` 行
   * 改写成 owner，跑完就不再有 `local` 行，天然幂等 —— 不认领的话，老用户升级后
   * 已保存的密码会"凭空消失"（它们落在没有账号看的 local 分区里）。
   */
  claimUnownedCredentials(ownerAccountKey: string): number {
    this.ensureTable();
    const ownerKey = ownerAccountKey?.trim();
    if (!ownerKey || ownerKey === LOCAL_ACCOUNT_OWNER_KEY) return 0;
    return this.db
      .prepare('UPDATE browser_credentials SET owner_account_key = ? WHERE owner_account_key = ?')
      .run(ownerKey, LOCAL_ACCOUNT_OWNER_KEY).changes;
  }

  /**
   * 把 fromKey 名下的凭据改挂到 toKey —— 账号归属键口径升级时的搬家，与
   * SqliteStore.reassignAccountDataOwner 同一个起因与语义（见那里的注释）。
   *
   * 表上有 UNIQUE(owner_account_key, origin, username COLLATE NOCASE)：目标键下已有
   * 同 origin 同用户名的凭据时用 OR IGNORE 跳过（保留目标侧现值），源行留在旧键、
   * 不再被任何账号读到 —— 宁可少搬一条，也不覆盖或抛错。
   */
  reassignCredentials(fromKey: string, toKey: string): number {
    const from = fromKey?.trim();
    const to = toKey?.trim();
    if (!from || !to || from === to) return 0;
    if (from === LOCAL_ACCOUNT_OWNER_KEY || to === LOCAL_ACCOUNT_OWNER_KEY) return 0;
    this.ensureTable();
    try {
      return this.db
        .prepare('UPDATE OR IGNORE browser_credentials SET owner_account_key = ? WHERE owner_account_key = ?')
        .run(to, from).changes;
    } catch (error) {
      console.warn('[AccountIsolation] failed to reassign browser credentials:', error);
      return 0;
    }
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

    // 老库形状：无 owner 列，且唯一约束是 (origin, username)。SQLite 改不了约束，
    // 只能整表重建 —— 那条旧约束会让「B 存一个与 A 同 origin 同名的凭据」直接
    // 唯一冲突，等于两个账号在同一网站上只能共存一份密码。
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
      WHERE id = ? AND (owner_account_key = ? OR owner_account_key IS NOT NULL) /* 隔离停用 0928 */
    `).get(id, this.getOwnerAccountKey()) as BrowserCredentialRow | undefined;
  }

  private requireRow(id: string): BrowserCredentialRow {
    const row = this.getRow(id);
    if (!row) throw new Error('The saved browser credential no longer exists.');
    return row;
  }
}