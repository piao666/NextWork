import fs from 'fs';
import path from 'path';

type MigrationSource = {
  appName: string;
  markerName: string;
};

export type UserDataMigrationResult =
  | { status: 'skipped-profile'; appName: string }
  | { status: 'skipped-existing-target-db' }
  | { status: 'skipped-no-source' }
  | { status: 'migrated'; sourceAppName: string; copiedItems: string[]; databaseCopied: boolean }
  | { status: 'failed'; sourceAppName: string; error: unknown };

const MIGRATION_SOURCES: MigrationSource[] = [
  {
    appName: 'NextClaw',
    markerName: '.migrated-from-nextclaw',
  },
];

const TRANSIENT_USER_DATA_ITEMS = new Set([
  'Cache',
  'Code Cache',
  'blob_storage',
  'Crashpad',
  'Dictionaries',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Local State',
  'Local Storage',
  'Network',
  'Preferences',
  'Service Worker',
  'Session Storage',
  'Shared Dictionary',
  'SharedStorage',
  'SharedStorage-shm',
  'SharedStorage-wal',
  'SingletonCookie',
  'SingletonLock',
  'SingletonSocket',
  'logs',
  'lockfile',
  'runtimes',
  'updates',
]);

function sourceDatabaseExists(sourcePath: string, dbFilename: string): boolean {
  return fs.existsSync(path.join(sourcePath, dbFilename));
}

export async function migrateLegacyUserDataToCurrentApp(input: {
  appName: string;
  appDataRoot: string;
  targetPath: string;
  dbFilename: string;
}): Promise<UserDataMigrationResult> {
  const { appName, appDataRoot, targetPath, dbFilename } = input;

  if (appName !== 'NextWork') {
    return { status: 'skipped-profile', appName };
  }

  const targetDbPath = path.join(targetPath, dbFilename);
  if (fs.existsSync(targetDbPath)) {
    fs.mkdirSync(targetPath, { recursive: true });
    for (const source of MIGRATION_SOURCES) {
      const markerPath = path.join(targetPath, source.markerName);
      if (!fs.existsSync(markerPath)) {
        try {
          fs.writeFileSync(markerPath, 'skipped-existing-target-db', 'utf-8');
        } catch {
          // Marker creation is best-effort; the existing DB is the source of truth.
        }
      }
    }
    return { status: 'skipped-existing-target-db' };
  }

  const existingSources = MIGRATION_SOURCES.filter(candidate => {
    const sourcePath = path.join(appDataRoot, candidate.appName);
    return sourcePath !== targetPath && fs.existsSync(sourcePath);
  });
  const source = existingSources.find(candidate => (
    sourceDatabaseExists(path.join(appDataRoot, candidate.appName), dbFilename)
  )) ?? existingSources[0];

  if (!source) {
    return { status: 'skipped-no-source' };
  }

  const sourcePath = path.join(appDataRoot, source.appName);
  const markerPath = path.join(targetPath, source.markerName);

  try {
    fs.mkdirSync(targetPath, { recursive: true });

    const copiedItems: string[] = [];
    const items = fs.readdirSync(sourcePath);
    const dataItems = items.filter(item => !TRANSIENT_USER_DATA_ITEMS.has(item));

    for (const item of dataItems) {
      const src = path.join(sourcePath, item);
      const dst = path.join(targetPath, item);

      if (fs.existsSync(dst)) {
        continue;
      }

      await fs.promises.cp(src, dst, { recursive: true });
      copiedItems.push(item);
    }

    await fs.promises.writeFile(markerPath, 'migrated', 'utf-8');

    return {
      status: 'migrated',
      sourceAppName: source.appName,
      copiedItems,
      databaseCopied: fs.existsSync(targetDbPath),
    };
  } catch (error) {
    return { status: 'failed', sourceAppName: source.appName, error };
  }
}
