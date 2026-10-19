/**
 * Disk-persisted secrets for loopback services whose values end up (via env
 * substitution of `${VAR}` placeholders) inside the engine's resolved config.
 *
 * Why persistence: the engine's startup migration checkpoint hashes the
 * *resolved* config (env-substituted), not the file bytes. The OpenAI-compat
 * proxy auth token and the MCP bridge secret are injected as
 * `LOBSTER_PROXY_TOKEN` / `LOBSTER_MCP_BRIDGE_SECRET` and substituted into
 * `apiKey` / plugin `secret` fields — when they were random per boot, every
 * boot changed the resolved-config hash and re-triggered the full startup
 * preflight (~13-22s), defeating the fixed-port work in loopbackFixedPort.ts.
 * Persisting them (same pattern as the engine's gateway-token file) keeps the
 * resolved hash stable across restarts. See
 * docs/development/2026-09-11-coldboot-analysis-app-config-sync.md (§7-8).
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const SECRET_BYTES = 24;

/**
 * Read the hex secret stored at `filePath`, generating and persisting a new
 * one (24 random bytes, hex) if the file is missing or empty. Any non-empty
 * content is returned as-is (same semantics as the engine's gateway-token
 * reader) — a wrong-but-present value is user state, not something to
 * silently rotate. Same trust boundary as gateway-token: plain file inside
 * the engine state dir, loopback-only services.
 */
export function getOrCreateStableLoopbackSecret(filePath: string): string {
  try {
    const existing = fs.readFileSync(filePath, 'utf8').trim();
    if (existing) {
      return existing;
    }
  } catch {
    // missing or unreadable — fall through to regeneration
  }

  const secret = crypto.randomBytes(SECRET_BYTES).toString('hex');
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, secret, 'utf8');
  return secret;
}
