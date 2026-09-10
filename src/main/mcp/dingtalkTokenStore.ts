import { app, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';

/**
 * DingTalk OAuth token store.
 *
 * Unlike the Qichacha flow (which persists only a long-lived API key inside the
 * MCP server config), DingTalk grants a short-lived access_token (~2h) plus a
 * long-lived refresh_token (~30d). The refresh token is a sensitive credential,
 * so it is encrypted with Electron safeStorage (OS keychain / DPAPI) and kept
 * in a dedicated file under userData — separate from the MCP server config.
 *
 * Mirrors the storage split described in dws' own keychain layer: token blob
 * encrypted at rest, non-secret metadata lives elsewhere.
 */

const TOKEN_FILE = 'dingtalk-token.enc';

export interface DingtalkTokenData {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  persistentCode?: string;
  corpId: string;
  corpName?: string;
  userId?: string;
  userName?: string;
  /** Absolute epoch ms when accessToken expires. */
  expiresAt: number;
  /** Absolute epoch ms when refreshToken expires. */
  refreshExpiresAt: number;
  /** 扫码后 PAT 组织数据权限是否拿到（undefined=旧 token 未记录）。
   *  false = 只有身份、写组织数据会缺权限，需要走 dws CLI 补齐。 */
  patGranted?: boolean;
}

function tokenFilePath(): string {
  return path.join(app.getPath('userData'), TOKEN_FILE);
}

export function loadDingtalkToken(): DingtalkTokenData | null {
  const file = tokenFilePath();
  let buf: Buffer;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return null;
  }
  try {
    const json = safeStorage.isEncryptionAvailable()
      ? safeStorage.decryptString(buf)
      : buf.toString('utf8');
    const parsed = JSON.parse(json) as DingtalkTokenData;
    if (!parsed.accessToken || !parsed.refreshToken || !parsed.clientId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** 只探测 token 文件是否存在（不读、不解密），供一键自检区分「没扫码/已扫码」。 */
export function hasDingtalkToken(): boolean {
  try {
    return fs.existsSync(tokenFilePath());
  } catch {
    return false;
  }
}

export function saveDingtalkToken(data: DingtalkTokenData): void {
  const json = JSON.stringify(data);
  const file = tokenFilePath();
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(json);
    fs.writeFileSync(file, encrypted, { mode: 0o600 });
  } else {
    // Keychain unavailable (e.g. some Linux headsless) — fall back to plaintext.
    // Matches the existing Qichacha apiKey storage posture (mcpStore config).
    fs.writeFileSync(file, json, { mode: 0o600 });
  }
}

export function clearDingtalkToken(): void {
  try {
    fs.unlinkSync(tokenFilePath());
  } catch {
    // ignore — file may not exist
  }
}

/** Token is considered expired slightly before the real expiry to avoid races. */
const EXPIRY_SAFETY_MARGIN_MS = 30_000;

export function isAccessTokenValid(token: DingtalkTokenData | null): boolean {
  return !!token && token.expiresAt - Date.now() > EXPIRY_SAFETY_MARGIN_MS;
}

export function isRefreshTokenValid(token: DingtalkTokenData | null): boolean {
  return !!token && token.refreshExpiresAt - Date.now() > 0;
}
