// Disposable migration spool: never registered, resumed, or read by the runtime.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openNodeSqliteDatabase } from "../../infra/node-sqlite.js";
import { createPrivateSqliteTempDirectorySync } from "../../infra/sqlite-private-directory.js";
export function withSqliteSessionImportStage(run) {
    const directory = createPrivateSqliteTempDirectorySync(os.tmpdir(), "openclaw-session-import-");
    let database;
    try {
        const filename = path.join(directory, "transcripts.sqlite");
        fs.closeSync(fs.openSync(filename, "wx", 0o600));
        database = openNodeSqliteDatabase(filename);
        // The spool is discarded even on failure. Keep SQLite's page cache and temporary
        // work on disk; transcript bytes must not move from a JS array to a native heap.
        database.exec(`
      PRAGMA cache_size = -2048;
      PRAGMA temp_store = FILE;
      CREATE TABLE rows (
        source INTEGER NOT NULL, seq INTEGER NOT NULL, event_json TEXT NOT NULL,
        created_at INTEGER, PRIMARY KEY (source, seq)
      ) WITHOUT ROWID;
      CREATE TABLE seen (hash BLOB NOT NULL, event_json TEXT NOT NULL);
      CREATE INDEX seen_hash ON seen(hash);
      BEGIN;
    `);
        return run(new SqliteSessionImportStage(database));
    }
    finally {
        try {
            database?.close();
        }
        finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }
}
export class SqliteSessionImportStage {
    database;
    insert;
    read;
    findSeen;
    insertSeen;
    constructor(database) {
        this.database = database;
        this.insert = database.prepare("INSERT INTO rows VALUES (?, ?, ?, ?)");
        this.read = database.prepare("SELECT seq, event_json AS eventJson, created_at AS createdAt FROM rows WHERE source = ? ORDER BY seq");
        this.findSeen = database.prepare("SELECT 1 FROM seen WHERE hash = ? AND event_json = ? LIMIT 1");
        this.insertSeen = database.prepare("INSERT INTO seen VALUES (?, ?)");
    }
    append(source, seq, eventJson, createdAt) {
        this.insert.run(source, seq, eventJson, createdAt);
    }
    rows(source) {
        // SAFETY: this private table is written only by append; the projection preserves its row types.
        return this.read.iterate(source);
    }
    resetSeen() {
        this.database.exec("DELETE FROM seen");
    }
    hasSeen(eventJson) {
        // Hash narrows the lookup; exact bytes decide equality even under a hash collision.
        return (this.findSeen.get(createHash("sha256").update(eventJson).digest(), eventJson) !== undefined);
    }
    addSeen(eventJson) {
        this.insertSeen.run(createHash("sha256").update(eventJson).digest(), eventJson);
    }
}
