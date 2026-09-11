import { INVALID_PROJECT_ANNOTATION_KEY } from "./internal.js";
import { executeSqliteQuerySync, getNodeSqliteKysely } from "./openclaw-runtime-kysely.js";
export function readMemoryRecallMetadata(db, ids) {
    if (ids.length === 0) {
        return new Map();
    }
    const query = getNodeSqliteKysely(db)
        .selectFrom("memory_index_chunks as chunk")
        .leftJoin("memory_index_chunk_recall_metadata as metadata", "metadata.chunk_id", "chunk.id")
        .select([
        "chunk.id as id",
        "metadata.importance as importance",
        "metadata.triggers as triggers",
        "metadata.project_key as project_key",
    ])
        .where("chunk.id", "in", [...ids]);
    return new Map(executeSqliteQuerySync(db, query).rows.map((row) => [row.id, row]));
}
export function readCuratedMemoryTriggerCandidates(db, limit, activeProjectKeys) {
    return readCuratedMemoryCandidates({
        db,
        limit,
        activeProjectKeys,
        requireProject: false,
        requireTriggers: true,
    });
}
export function readCuratedProjectMemoryCandidates(db, limit, activeProjectKeys) {
    if (activeProjectKeys.length === 0) {
        return [];
    }
    return readCuratedMemoryCandidates({
        db,
        limit,
        activeProjectKeys,
        requireProject: true,
        requireTriggers: false,
    });
}
function readCuratedMemoryCandidates(params) {
    const { db, limit } = params;
    const active = params.activeProjectKeys
        ? new Set(params.activeProjectKeys.map((key) => key.trim()).filter(Boolean))
        : undefined;
    const results = [];
    let cursor;
    const batchSize = Math.max(64, limit);
    // Curated paths are constrained in SQL, while project eligibility is applied
    // across keyset batches before filling the caller's window so foreign rows cannot starve it.
    while (results.length < limit) {
        const rows = readCuratedCandidateBatch({
            db,
            limit: batchSize,
            cursor,
            requireProject: params.requireProject,
            requireTriggers: params.requireTriggers,
        });
        if (rows.length === 0) {
            break;
        }
        for (const row of rows) {
            const storedKeys = row.project_key
                ?.split(";")
                .map((key) => key.trim())
                .filter(Boolean);
            if (storedKeys?.includes(INVALID_PROJECT_ANNOTATION_KEY)) {
                continue;
            }
            if ((active === undefined && !params.requireProject) ||
                (row.project_key === null && !params.requireProject) ||
                (storedKeys &&
                    storedKeys.length > 0 &&
                    storedKeys.every((key) => active?.has(key) === true))) {
                results.push(row);
                if (results.length === limit) {
                    break;
                }
            }
        }
        const last = rows.at(-1);
        if (!last || rows.length < batchSize) {
            break;
        }
        cursor = { importance: last.importance, path: last.path, id: last.id };
    }
    return results;
}
function readCuratedCandidateBatch(params) {
    let query = getNodeSqliteKysely(params.db)
        .selectFrom("memory_index_chunks as chunk")
        .leftJoin("memory_index_chunk_recall_metadata as metadata", "metadata.chunk_id", "chunk.id")
        .innerJoin("memory_index_chunk_provenance as provenance", "provenance.chunk_id", "chunk.id")
        .select([
        "chunk.id as id",
        "chunk.path as path",
        "chunk.source as source",
        "chunk.start_line as start_line",
        "chunk.end_line as end_line",
        "chunk.text as text",
        "metadata.importance as importance",
        "metadata.triggers as triggers",
        "metadata.project_key as project_key",
        "provenance.origin_class as origin_class",
        "provenance.session_kind as session_kind",
        "provenance.observed_at as observed_at",
        "provenance.supersedes_key as supersedes_key",
    ])
        .where("chunk.source", "=", "memory")
        .where("chunk.path", "in", ["MEMORY.md", "USER.md"])
        .where("provenance.origin_class", "in", ["owner", "agent"]);
    if (params.requireProject) {
        query = query.where("metadata.project_key", "is not", null);
    }
    if (params.requireTriggers) {
        query = query.where("metadata.triggers", "is not", null);
    }
    if (params.cursor) {
        const cursor = params.cursor;
        query = query.where((eb) => {
            const importance = eb.fn.coalesce("metadata.importance", eb.val(0));
            const cursorImportance = cursor.importance ?? 0;
            return eb.or([
                eb(importance, "<", cursorImportance),
                eb.and([
                    eb(importance, "=", cursorImportance),
                    eb.or([
                        eb("chunk.path", ">", cursor.path),
                        eb.and([eb("chunk.path", "=", cursor.path), eb("chunk.id", ">", cursor.id)]),
                    ]),
                ]),
            ]);
        });
    }
    query = query
        .orderBy((eb) => eb.fn.coalesce("metadata.importance", eb.val(0)), "desc")
        .orderBy("chunk.path")
        .orderBy("chunk.id")
        .limit(params.limit);
    return executeSqliteQuerySync(params.db, query).rows;
}
