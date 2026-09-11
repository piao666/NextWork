export function tableHasColumn(db, tableName, columnName) {
    return tableHasColumns(db, tableName, [columnName]);
}
export function tableHasColumns(db, tableName, columnNames) {
    const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
    const existing = new Set(rows.flatMap((row) => (typeof row.name === "string" ? [row.name] : [])));
    return columnNames.every((columnName) => existing.has(columnName));
}
export function tablePrimaryKeyColumns(db, tableName) {
    const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return rows
        .filter((row) => Number(row.pk ?? 0) > 0 && typeof row.name === "string")
        .toSorted((left, right) => Number(left.pk ?? 0) - Number(right.pk ?? 0))
        .map((row) => row.name);
}
export function tableExists(db, tableName) {
    const row = db
        .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(tableName);
    return row?.ok === 1;
}
export function ensureColumn(db, tableName, columnSql) {
    const columnName = columnSql.trim().split(/\s+/, 1)[0];
    if (!columnName || !tableExists(db, tableName) || tableHasColumn(db, tableName, columnName)) {
        return false;
    }
    // State migrations are additive here; destructive or shape-changing repairs belong in doctor.
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnSql};`);
    return true;
}
