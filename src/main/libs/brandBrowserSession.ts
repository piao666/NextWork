import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Chromium state must not be open inside a directory the migration publishes by rename.
// Keep this sibling path stable on later launches (including safeStorage's Local State).
export const CHROMIUM_PROFILE_ITEMS = new Set([
  'Local State', 'Preferences', 'Secure Preferences', 'Network', 'Cookies', 'Cookies-journal',
  'Local Storage', 'Session Storage', 'IndexedDB', 'WebStorage', 'Storage', 'File System',
  'Service Worker', 'Partitions', 'shared_proto_db', 'Shared Dictionary', 'blob_storage',
  'DIPS', 'DIPS-wal', 'DIPS-shm', 'TransportSecurity', 'Trust Tokens', 'Trust Tokens-journal',
  'SharedStorage', 'SharedStorage-wal', 'SharedStorage-shm', 'BrowserMetrics', 'VideoDecodeStats', 'MediaDeviceSalts', 'MediaDeviceSalts-journal',
]);
const SESSION_MARKER = '.konikoni-browser-profile.json';

export function prepareBrandBrowserSession(target: string, source: string | null): string {
  const destination = `${target}.chromium`;
  if (fs.existsSync(destination)) {
    if (fs.lstatSync(destination).isSymbolicLink() || !fs.existsSync(path.join(destination, SESSION_MARKER))) {
      throw new Error(`Unrecognized browser profile directory; preserved without changes: ${destination}`);
    }
    const record = JSON.parse(fs.readFileSync(path.join(destination, SESSION_MARKER), 'utf8')) as { version: number; target: string };
    if (record.version !== 1 || record.target !== target) throw new Error('Browser profile marker does not match the target');
    return destination;
  }
  if (!source) return target;
  if (fs.lstatSync(source).isSymbolicLink()) throw new Error('Refusing to copy a linked browser profile');
  const stage = `${destination}.stage-${crypto.randomUUID()}`;
  fs.mkdirSync(stage, { recursive: true });
  for (const item of CHROMIUM_PROFILE_ITEMS) {
    const from = path.join(source, item);
    if (!fs.existsSync(from)) continue;
    fs.cpSync(from, path.join(stage, item), {
      recursive: true,
      filter: entry => {
        if (fs.lstatSync(entry).isSymbolicLink()) throw new Error(`Linked browser state was not copied: ${entry}`);
        return true;
      },
    });
  }
  fs.writeFileSync(path.join(stage, SESSION_MARKER), JSON.stringify({ version: 1, source, target }));
  fs.renameSync(stage, destination);
  return destination;
}
