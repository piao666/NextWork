import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceStateIdentity } from "../agents/workspace-state-identity.js";
import { openOpenClawStateDatabase } from "../state/openclaw-state-db.js";
import { acquireGatewayLock } from "./gateway-lock.js";
import {
  WORKSPACE_SETUP_QUARANTINE_DIRNAME,
  WORKSPACE_SETUP_RECOVERY_RESOLUTION,
} from "./state-migrations.workspace-setup-recovery.js";
import { migrateLegacyWorkspaceState } from "./state-migrations.workspace-setup.js";
import { useWorkspaceMigrationTestFixture } from "./state-migrations.workspace-setup.test-support.js";

const INITIAL = {
  version: 1,
  bootstrapSeededAt: "2026-08-09T11:04:21.963Z",
  setupCompletedAt: "2026-08-09T11:06:10.877Z",
};
const REAPPEARED = Buffer.from(
  '{\n  "version": 1,\n  "setupCompletedAt": "2026-09-17T08:37:39.987Z"\n}\n',
);
const CLAIM_SUFFIX = ".doctor-importing";
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe("reappeared workspace setup recovery", () => {
  const { setup, detect, migrate } = useWorkspaceMigrationTestFixture();

  async function fixture(nested = true, alias = false) {
    const context = setup();
    const identity = resolveWorkspaceStateIdentity(context.workspaceDir);
    const db = openOpenClawStateDatabase({ env: context.env }).db;
    db.prepare(
      "INSERT INTO workspace_setup_state (workspace_key, workspace_path, version, bootstrap_seeded_at, updated_at) VALUES (?, ?, 1, ?, 1)",
    ).run(identity.workspaceKey, identity.workspacePath, INITIAL.bootstrapSeededAt);
    const marker = path.join(
      identity.workspacePath,
      ...(nested ? [".openclaw", "workspace-state.json"] : ["openclaw-workspace-state.json"]),
    );
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, JSON.stringify(INITIAL));
    const contentPath = path.join(context.workspaceDir, "MEMORY.md");
    fs.writeFileSync(contentPath, "Keep the user's memory and bootstrap files.\n");
    if (alias) {
      const link = path.join(context.homeDir, "workspace-main");
      fs.symlinkSync(context.workspaceDir, link, process.platform === "win32" ? "junction" : "dir");
      context.cfg.agents.defaults.workspace = link;
    }
    expect((await migrate(context)).warnings).toEqual([]);
    const receipt = () =>
      db
        .prepare("SELECT * FROM migration_sources WHERE target_table='workspace_setup_state'")
        .get()!;
    expect(JSON.parse(receipt().report_json as string)).toMatchObject({
      authoritative: false,
      resolution: "merged",
    });
    expect(receipt().removed_source).toBe(1);
    const state = () =>
      db
        .prepare("SELECT * FROM workspace_setup_state WHERE workspace_key=?")
        .get(identity.workspaceKey);
    const before = state();
    fs.writeFileSync(marker, REAPPEARED);
    return {
      ...context,
      db,
      marker,
      contentPath,
      receipt,
      state,
      before,
      identity,
    };
  }

  it.each([
    [true, false],
    [false, false],
    [true, true],
  ])(
    "archives the new generation without changing SQLite (nested=%s, alias=%s)",
    async (nested, alias) => {
      const context = await fixture(nested, alias);
      const result = await migrate(context);
      expect(result.warnings).toEqual([]);
      expect(result.changes.join(" ")).toContain("backup:");
      expect(context.state()).toEqual(context.before);
      expect(fs.readFileSync(context.contentPath, "utf8")).toBe(
        "Keep the user's memory and bootstrap files.\n",
      );
      const receipt = context.receipt();
      const report = JSON.parse(receipt.report_json as string);
      expect(report).toMatchObject({
        resolution: WORKSPACE_SETUP_RECOVERY_RESOLUTION,
        authoritative: false,
        imported: false,
      });
      expect(receipt.source_sha256).toBe(hash(REAPPEARED));
      expect(receipt.removed_source).toBe(1);
      expect(fs.readFileSync(report.backupPath)).toEqual(REAPPEARED);
      expect(
        report.backupPath.startsWith(
          path.join(context.stateDir, WORKSPACE_SETUP_QUARANTINE_DIRNAME),
        ),
      ).toBe(true);
      expect(detect(context).hasLegacy).toBe(false);
      expect((await migrate(context)).changes).toEqual([]);
      fs.writeFileSync(context.marker, REAPPEARED);
      expect((await migrate(context)).warnings).toEqual([]);
      expect(JSON.parse(context.receipt().report_json as string).backupPath).toBe(
        report.backupPath,
      );
      expect(context.state()).toEqual(context.before);
    },
  );

  it("preserves a UTF-8 BOM and whitespace in the independent backup", async () => {
    const context = await fixture();
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), REAPPEARED]);
    fs.writeFileSync(context.marker, bytes);
    expect((await migrate(context)).warnings).toEqual([]);
    expect(fs.readFileSync(JSON.parse(context.receipt().report_json as string).backupPath)).toEqual(
      bytes,
    );
  });

  it("recovers a new generation already claimed before interruption", async () => {
    const context = await fixture();
    fs.renameSync(context.marker, context.marker + CLAIM_SUFFIX);
    expect((await migrate(context)).warnings).toEqual([]);
    expect(context.receipt().removed_source).toBe(1);
    expect(context.state()).toEqual(context.before);
    expect(detect(context).hasLegacy).toBe(false);
    expect(fs.readFileSync(JSON.parse(context.receipt().report_json as string).backupPath)).toEqual(
      REAPPEARED,
    );
  });

  it.each([
    "missing receipt",
    "unfinished receipt",
    "wrong fingerprint",
    "changed canonical",
    "wrong path",
    "wrong version",
  ])("retains an unverified conflict: %s", async (reason) => {
    const context = await fixture();
    if (reason === "missing receipt") {
      context.db.exec("DELETE FROM migration_sources WHERE target_table='workspace_setup_state'");
    }
    if (reason === "unfinished receipt") {
      context.db.exec(
        "UPDATE migration_sources SET removed_source=0 WHERE target_table='workspace_setup_state'",
      );
    }
    if (reason === "wrong fingerprint") {
      const report = JSON.parse(context.receipt().report_json as string);
      report.canonicalFingerprint = "0".repeat(64);
      context.db
        .prepare(
          "UPDATE migration_sources SET report_json=? WHERE target_table='workspace_setup_state'",
        )
        .run(JSON.stringify(report));
    }
    if (reason === "changed canonical") {
      context.db.exec(
        "UPDATE workspace_setup_state SET setup_completed_at='2026-09-15T00:00:00.000Z' WHERE version=1",
      );
    }
    if (reason === "wrong path") {
      context.db
        .prepare("UPDATE workspace_setup_state SET workspace_path=? WHERE version=1")
        .run(path.join(context.homeDir, "other"));
    }
    if (reason === "wrong version") {
      context.db.exec("UPDATE workspace_setup_state SET version=2");
    }
    const before = context.state();
    expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(context.state()).toEqual(before);
    expect(fs.existsSync(path.join(context.stateDir, WORKSPACE_SETUP_QUARANTINE_DIRNAME))).toBe(
      false,
    );
  });

  it.each([
    '{"version":2,"setupCompletedAt":"2026-09-17T08:37:39.987Z"}',
    '{"version":1,"setupCompletedAt":"invalid"}',
    '{"version":1,"setupCompletedAt":"2026-09-17T08:37:39.987Z","extra":"data"}',
    '{"version":1,"setupCompletedAt":"2026-09-17T08:37:39.987Z","onboardingCompletedAt":"2026-09-18T00:00:00.000Z"}',
    "{broken",
  ])("preserves invalid legacy JSON %#", async (value) => {
    const context = await fixture();
    fs.writeFileSync(context.marker, value);
    expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
    expect(fs.readFileSync(context.marker, "utf8")).toBe(value);
    expect(context.state()).toEqual(context.before);
  });

  it("restores the original when backup fails and completes a later retry", async () => {
    const context = await fixture();
    const quarantine = path.join(context.stateDir, WORKSPACE_SETUP_QUARANTINE_DIRNAME);
    fs.writeFileSync(quarantine, "unrelated file");
    const before = context.receipt();
    expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
    expect(context.receipt()).toEqual(before);
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(fs.existsSync(context.marker + CLAIM_SUFFIX)).toBe(false);
    fs.unlinkSync(quarantine);
    expect((await migrate(context)).warnings).toEqual([]);
  });

  it.each(["source", "claim", "removed"])(
    "resumes a committed receipt after interruption with %s",
    async (remaining) => {
      const context = await fixture();
      const result = await migrateLegacyWorkspaceState({
        detected: detect(context),
        stateDir: context.stateDir,
        env: context.env,
        removeSource: (file) => {
          if (remaining === "removed") {
            fs.unlinkSync(file);
          }
          throw new Error("simulated interruption");
        },
      });
      expect(result.warnings.length).toBeGreaterThan(0);
      expect(context.receipt().removed_source).toBe(0);
      const backup = JSON.parse(context.receipt().report_json as string).backupPath;
      if (remaining === "claim") {
        fs.renameSync(context.marker, context.marker + CLAIM_SUFFIX);
      }
      expect(detect(context).hasLegacy).toBe(true);
      expect((await migrate(context)).warnings).toEqual([]);
      expect(context.receipt().removed_source).toBe(1);
      expect(fs.readFileSync(backup)).toEqual(REAPPEARED);
      expect(context.state()).toEqual(context.before);
      expect(detect(context).hasLegacy).toBe(false);
    },
  );

  it("does not clean a pending recovery if its backup is damaged", async () => {
    const context = await fixture();
    await migrateLegacyWorkspaceState({
      detected: detect(context),
      stateDir: context.stateDir,
      env: context.env,
      removeSource: () => {
        throw new Error("interrupted");
      },
    });
    fs.writeFileSync(JSON.parse(context.receipt().report_json as string).backupPath, "damaged");
    expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(context.receipt().removed_source).toBe(0);
  });

  it.each(["canonical", "source"])(
    "preserves a pending recovery after %s changes",
    async (changed) => {
      const context = await fixture();
      await migrateLegacyWorkspaceState({
        detected: detect(context),
        stateDir: context.stateDir,
        env: context.env,
        removeSource: () => {
          throw new Error("interrupted");
        },
      });
      if (changed === "canonical") {
        context.db.exec(
          "UPDATE workspace_setup_state SET setup_completed_at='2026-09-15T00:00:00.000Z'",
        );
      } else {
        fs.appendFileSync(context.marker, " ");
      }
      const before = context.state();
      const original = fs.readFileSync(context.marker);
      expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
      expect(context.state()).toEqual(before);
      expect(fs.readFileSync(context.marker)).toEqual(original);
      expect(context.receipt().removed_source).toBe(0);
      expect(
        fs.readFileSync(JSON.parse(context.receipt().report_json as string).backupPath),
      ).toEqual(REAPPEARED);
    },
  );

  it("refuses a redirected backup directory without touching its target", async () => {
    const context = await fixture();
    const outside = path.join(context.homeDir, "outside");
    fs.mkdirSync(outside);
    fs.symlinkSync(
      outside,
      path.join(context.stateDir, WORKSPACE_SETUP_QUARANTINE_DIRNAME),
      process.platform === "win32" ? "junction" : "dir",
    );
    const receipt = context.receipt();
    expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(context.receipt()).toEqual(receipt);
  });

  it("retains the old workspace source when its configured alias moves before claim", async () => {
    const context = await fixture(true, true);
    const alias = context.cfg.agents.defaults.workspace;
    const other = path.join(context.homeDir, "different-workspace");
    fs.mkdirSync(other);
    const result = await migrateLegacyWorkspaceState({
      detected: detect(context),
      stateDir: context.stateDir,
      env: context.env,
      beforeClaim: () => {
        fs.unlinkSync(alias);
        fs.symlinkSync(other, alias, process.platform === "win32" ? "junction" : "dir");
      },
    });
    expect(result.warnings.join(" ")).toContain("workspace identity changed");
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(context.state()).toEqual(context.before);
    expect(fs.readdirSync(other)).toEqual([]);
  });

  it("retains both files when a source and claim coexist", async () => {
    const context = await fixture();
    fs.writeFileSync(context.marker + CLAIM_SUFFIX, "another generation");
    expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(fs.readFileSync(context.marker + CLAIM_SUFFIX, "utf8")).toBe("another generation");
  });

  it("rechecks canonical state after claiming and restores the source on drift", async () => {
    const context = await fixture();
    const result = await migrateLegacyWorkspaceState({
      detected: detect(context),
      stateDir: context.stateDir,
      env: context.env,
      beforeClaim: () => {
        context.db.exec(
          "UPDATE workspace_setup_state SET setup_completed_at='2026-09-15T00:00:00.000Z' WHERE version=1",
        );
      },
    });
    expect(result.warnings.join(" ")).toContain("recovery state changed");
    expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
    expect(context.receipt().removed_source).toBe(1);
  });

  it("restores a source that changed while being claimed", async () => {
    const context = await fixture();
    const result = await migrateLegacyWorkspaceState({
      detected: detect(context),
      stateDir: context.stateDir,
      env: context.env,
      beforeClaim: () => {
        fs.appendFileSync(context.marker, " ");
      },
    });
    expect(result.warnings.join(" ")).toContain("changed before recovery could claim");
    expect(fs.readFileSync(context.marker, "utf8")).toBe(REAPPEARED.toString() + " ");
    expect(fs.existsSync(context.marker + CLAIM_SUFFIX)).toBe(false);
  });

  it("refuses repair while a gateway owns the same state", async () => {
    const context = await fixture();
    const lock = await acquireGatewayLock({
      env: context.env,
      allowInTests: true,
    });
    try {
      expect((await migrate(context)).warnings.length).toBeGreaterThan(0);
      expect(fs.readFileSync(context.marker)).toEqual(REAPPEARED);
      expect(context.state()).toEqual(context.before);
    } finally {
      await lock?.release();
    }
  });
});
