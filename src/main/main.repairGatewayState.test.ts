import fs from 'fs';
import path from 'path';
import { describe, expect, test } from 'vitest';

// main.ts is the Electron entry point: importing it boots the whole app, so these
// assertions read the source instead (same approach as
// openclawPatches/v20260801UpgradeDecisions.test.ts).
//
// 2026-10-09: "开始修复" hung for the full GATEWAY_BOOT_TIMEOUT_MS (300s) and then
// failed with the gateway's "Restarting OpenClaw gateway..." placeholder text
// (rendered as "Restarting NextWork gateway..."). repairOpenClawGatewayState used
// stopGateway({ restarting: true }), which leaves phase at Starting even though
// nothing is booting; its own bootstrapOpenClawEngine -> syncOpenClawConfig then
// read that as an in-flight startup and waited it out. Both edits below are load
// bearing — reverting either one brings the 5-minute false error back.
const mainSource = fs.readFileSync(path.resolve('src/main/main.ts'), 'utf8');

const repairBody = (() => {
  const start = mainSource.indexOf('const repairOpenClawGatewayState = (');
  const end = mainSource.indexOf('const bindCoworkRuntimeForwarder = ');
  if (start < 0 || end <= start) {
    return '';
  }
  return mainSource.slice(start, end);
})();

describe('OpenClaw gateway repair path', () => {
  test('reads the repair implementation out of main.ts', () => {
    expect(repairBody).not.toBe('');
  });

  test('stops the gateway with a plain stop, not restarting:true', () => {
    expect(repairBody).toContain('await manager.stopGateway();');
    expect(repairBody).not.toContain('stopGateway({ restarting: true })');
  });

  test('ignores a pending deferred restart, which repair itself supersedes', () => {
    expect(repairBody).toContain("waitForOpenClawConfigApply('manual OpenClaw repair', {");
    expect(repairBody).toContain('ignoreDeferredRestart: true');
  });
});