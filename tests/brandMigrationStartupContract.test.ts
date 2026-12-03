import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

const read = (file: string) => readFileSync(path.join(process.cwd(), file), 'utf8');

test('bootstrap isolates browser state before Electron ready and starts business modules only after the worker', () => {
  const bootstrap = read('src/main/brandBootstrap.ts');
  expect(bootstrap.indexOf("app.setPath('sessionData', browserPath)")).toBeLessThan(bootstrap.indexOf('await app.whenReady()'));
  expect(bootstrap.indexOf("worker.once('exit'")).toBeLessThan(bootstrap.indexOf("await import('./main')"));
  expect(bootstrap).toContain('hasBrandMigrationWindow()');
  expect(bootstrap).toContain('BrandMigrationPhase.Failed');
});

test('main adopts the same window and still executes ready-time tray and cron setup', () => {
  const main = read('src/main/main.ts');
  expect(main).toContain('const migrationWindow = takeBrandMigrationWindow()');
  expect(main).toContain('mainWindow = migrationWindow ?? new BrowserWindow');
  expect(main).toMatch(/onMainWindowLoaded\(\);\s+onMainWindowReady\(\);/);
  expect(main).toContain("mainWindow.webContents.on('did-finish-load', onMainWindowLoaded)");
  expect(main).toContain('else mainWindow.once(\'ready-to-show\', onMainWindowReady)');
  expect(main).toContain('app.hasSingleInstanceLock() || app.requestSingleInstanceLock()');
});

test('renderer migration entry never eagerly imports App or the Redux store', () => {
  const entry = read('src/renderer/main.tsx');
  expect(entry).not.toMatch(/import .* from ['"]\.\/App['"]/);
  expect(entry).not.toMatch(/import .* from ['"]\.\/store['"]/);
  expect(entry).toContain("await import('./mountApplication')");
  expect(entry).toContain('url.searchParams.delete(BRAND_MIGRATION_QUERY)');
  expect(entry).toContain('history.replaceState');
});

test('normal home and migration gate reuse the same presentation components', () => {
  const migration = read('src/renderer/components/BrandMigrationPage.tsx');
  const sidebar = read('src/renderer/components/Sidebar.tsx');
  const home = read('src/renderer/components/cowork/CoworkView.tsx');
  const prompt = read('src/renderer/components/cowork/CoworkPromptInput.tsx');
  expect(sidebar).toContain('<SidebarView');
  expect(home).toContain('<CoworkHomeContent');
  expect(home).toContain('<CoworkHomeHeader');
  expect(prompt).toContain('<CoworkHomePromptView');
  for (const component of ['SidebarView', 'CoworkHomeContent', 'CoworkHomeHeader']) {
    expect(migration).toContain(`<${component}`);
  }
  expect(migration).not.toContain('MigrationNavItem');
  expect(migration).not.toContain('MigrationIcon');
  expect(migration).not.toContain("from '../store'");
  expect(migration).not.toContain("from '../App'");
});
