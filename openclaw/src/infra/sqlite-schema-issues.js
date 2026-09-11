function defaultIssueMessage(code, objectName) {
    const tableName = objectName.split(".", 1)[0];
    switch (code) {
        case "missing-table":
            return `missing table ${objectName}`;
        case "missing-column":
        case "unexpected-column":
        case "column-definition-drift":
            return `column definitions differ for ${tableName}`;
        case "table-constraint-drift":
            return `table constraints differ for ${objectName}`;
        case "table-definition-drift":
            return `table definition differs for ${objectName}`;
        case "missing-or-drifted-index":
            return `missing or drifted index ${objectName}`;
        case "unexpected-unique-index":
            return `unexpected unique index ${objectName}`;
        case "missing-or-drifted-trigger":
            return `missing or drifted trigger ${objectName}`;
        case "unexpected-trigger":
            return `unexpected trigger ${objectName}`;
        case "virtual-table-definition-drift":
            return `virtual table definition differs for ${objectName}`;
        case "table-options-drift":
            return `table options differ for ${objectName}`;
    }
    const exhaustiveCode = code;
    throw new Error("Unsupported SQLite schema issue code", { cause: exhaustiveCode });
}
export function createSqliteSchemaIssue(code, objectName, message) {
    return { code, objectName, message: message ?? defaultIssueMessage(code, objectName) };
}
export function legacySqliteSchemaIssueMessages(issues) {
    const isColumnIssue = (issue) => issue.code === "column-definition-drift" ||
        issue.code === "missing-column" ||
        issue.code === "unexpected-column";
    const columnIssueTables = new Set(issues.filter(isColumnIssue).map((issue) => issue.objectName.split(".", 1)[0]));
    return [
        ...new Set(issues
            .filter((issue) => issue.code !== "table-constraint-drift" || !columnIssueTables.has(issue.objectName))
            .map((issue) => issue.message)),
    ];
}
export function throwSqliteSchemaMismatches(databaseLabel, mismatches) {
    const shown = mismatches.slice(0, 8);
    if (mismatches.length > shown.length) {
        shown.push(`${mismatches.length - shown.length} additional mismatch(es)`);
    }
    throw new Error(`SQLite schema is incomplete or noncanonical for ${databaseLabel}: ${shown.join("; ")}`);
}
