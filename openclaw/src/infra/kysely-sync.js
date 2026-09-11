import { InsertQueryNode, Kysely as KyselyInstance, SqliteDialect } from "kysely";
import { clearNodeSqliteKyselyCacheForDatabase, kyselyByDatabase, queryErrorHandlerByDatabase, statementCacheSymbol, } from "./kysely-sync-cache-state.js";
import { pruneMapToMaxSize } from "./map-size.js";
// Sync query helpers execute compiled Kysely SQL against node:sqlite without
// going through Kysely's async driver path.
export { clearNodeSqliteKyselyCacheForDatabase } from "./kysely-sync-cache-state.js";
const statementInvalidationSymbol = Symbol("openclaw.kyselySyncStatementInvalidation");
const statementCacheEnabledSymbol = Symbol("openclaw.kyselySyncStatementCacheEnabled");
const authorizerActiveSymbol = Symbol("openclaw.kyselySyncAuthorizerActive");
// Bound SQL plus variable-size bindings to about 2 MiB per enabled database.
// Process-wide retention scales with open handles; repeated variable SQL can enter.
const statementCacheCapacity = 32;
const statementCacheEntryBytes = 64 * 1024;
const compileOnlySqliteDialect = new SqliteDialect({
    // The lazy database factory leaves compilation usable while direct execution fails fast.
    database: async () => {
        throw new Error("getNodeSqliteKysely() returns a compile-only Kysely facade; use executeSqliteQuerySync() to execute node:sqlite queries.");
    },
});
export function getNodeSqliteKysely(db) {
    const existing = kyselyByDatabase.get(db);
    if (existing) {
        return existing;
    }
    const kysely = new KyselyInstance({
        dialect: compileOnlySqliteDialect,
    });
    kyselyByDatabase.set(db, kysely);
    return kysely;
}
function reportNodeSqliteKyselyQueryError(db, error) {
    try {
        queryErrorHandlerByDatabase.get(db)?.(error);
    }
    catch {
        // Lifecycle cleanup must never replace the database error seen by the caller.
    }
}
function installStatementInvalidation(owner) {
    if (owner[statementInvalidationSymbol]) {
        return;
    }
    if (typeof owner.setAuthorizer === "function") {
        const setAuthorizer = owner.setAuthorizer.bind(owner);
        Object.defineProperty(owner, "setAuthorizer", {
            configurable: true,
            writable: true,
            value(callback) {
                setAuthorizer(callback);
                this[authorizerActiveSymbol] = callback !== null;
                // Authorization is decided while compiling SQL. Drop all statements
                // after every successful transition, including removing an authorizer.
                delete this[statementCacheSymbol];
            },
        });
    }
    if (typeof owner.deserialize === "function") {
        const deserialize = owner.deserialize.bind(owner);
        Object.defineProperty(owner, "deserialize", {
            configurable: true,
            writable: true,
            value(...args) {
                try {
                    deserialize(...args);
                }
                finally {
                    // Node finalizes all statements before attempting deserialization,
                    // including failed attempts, so no cached object remains usable.
                    delete this[statementCacheSymbol];
                }
            },
        });
    }
    if (typeof owner.close === "function") {
        const close = owner.close.bind(owner);
        Object.defineProperty(owner, "close", {
            configurable: true,
            writable: true,
            value() {
                clearNodeSqliteKyselyCacheForDatabase(this);
                return close();
            },
        });
    }
    if (typeof owner[Symbol.dispose] === "function") {
        const dispose = owner[Symbol.dispose].bind(owner);
        Object.defineProperty(owner, Symbol.dispose, {
            configurable: true,
            writable: true,
            value() {
                clearNodeSqliteKyselyCacheForDatabase(this);
                return dispose();
            },
        });
    }
    Object.defineProperty(owner, statementInvalidationSymbol, {
        configurable: true,
        value: true,
    });
}
/**
 * Enable bounded statement caching for a lifecycle-owned database that has not
 * installed an authorizer before this call.
 */
export function enableNodeSqliteKyselyStatementCache(db) {
    const owner = db;
    installStatementInvalidation(owner);
    owner[statementCacheEnabledSymbol] = true;
}
function queryFitsStatementCache(sql, parameters) {
    let bytes = Buffer.byteLength(sql);
    if (bytes > statementCacheEntryBytes) {
        return false;
    }
    for (const parameter of parameters) {
        if (typeof parameter === "string") {
            bytes += Buffer.byteLength(parameter);
        }
        else if (ArrayBuffer.isView(parameter)) {
            bytes += parameter.byteLength;
        }
        if (bytes > statementCacheEntryBytes) {
            return false;
        }
    }
    return true;
}
function executeWithCachedStatement(db, sql, parameters, execute) {
    const owner = db;
    installStatementInvalidation(owner);
    if (!owner[statementCacheEnabledSymbol] ||
        owner[authorizerActiveSymbol] ||
        !queryFitsStatementCache(sql, parameters)) {
        return execute(db.prepare(sql));
    }
    let cache = owner[statementCacheSymbol];
    if (!cache) {
        cache = {
            statements: new Map(),
            candidates: new Set(),
            active: new WeakSet(),
        };
        Object.defineProperty(owner, statementCacheSymbol, {
            configurable: true,
            value: cache,
        });
    }
    const cached = cache.statements.get(sql);
    let statement;
    if (cached && !cache.active.has(cached)) {
        cache.statements.delete(sql);
        cache.statements.set(sql, cached);
        statement = cached;
    }
    else {
        // A user-defined SQLite callback can re-enter this helper synchronously.
        // Prepare a temporary statement rather than reset the active outer query.
        statement = db.prepare(sql);
        if (!cached && cache.candidates.delete(sql)) {
            cache.statements.set(sql, statement);
            pruneMapToMaxSize(cache.statements, statementCacheCapacity);
        }
        else if (!cached) {
            // Admit only on second use so variable placeholder counts cannot fill
            // the native statement cache with one-shot SQL strings.
            cache.candidates.add(sql);
            if (cache.candidates.size > statementCacheCapacity) {
                const oldestCandidate = cache.candidates.values().next().value;
                if (oldestCandidate !== undefined) {
                    cache.candidates.delete(oldestCandidate);
                }
            }
        }
    }
    cache.active.add(statement);
    try {
        return execute(statement);
    }
    finally {
        cache.active.delete(statement);
    }
}
/** Execute a compiled Kysely query synchronously against node:sqlite. */
function executeCompiledSqliteQuerySync(db, compiledQuery) {
    const parameters = compiledQuery.parameters;
    try {
        return executeWithCachedStatement(db, compiledQuery.sql, parameters, (statement) => {
            if (statement.columns().length > 0) {
                // Node's all() snapshots the column count before SQLite can reprepare
                // an expired statement. Eagerly consuming iterate() reads it after step.
                const iterator = statement.iterate(...parameters);
                try {
                    return { rows: [...iterator] };
                }
                catch (error) {
                    try {
                        iterator.return?.();
                    }
                    catch {
                        // Preserve the step error if iterator cleanup itself fails.
                    }
                    throw error;
                }
            }
            const { changes, lastInsertRowid } = statement.run(...parameters);
            const result = {
                numAffectedRows: BigInt(changes),
                rows: [],
            };
            if (InsertQueryNode.is(compiledQuery.query) && changes > 0) {
                return {
                    ...result,
                    insertId: BigInt(lastInsertRowid),
                };
            }
            return result;
        });
    }
    catch (error) {
        reportNodeSqliteKyselyQueryError(db, error);
        throw error;
    }
}
/** Compile and execute a Kysely query synchronously. */
export function executeSqliteQuerySync(db, query) {
    return executeCompiledSqliteQuerySync(db, query.compile());
}
/** Compile and lazily iterate a Kysely query synchronously against node:sqlite. */
export function* iterateSqliteQuerySync(db, query) {
    const compiledQuery = query.compile();
    try {
        // Iterators keep statement state across yields. A private statement prevents
        // nested iteration of identical SQL from resetting an earlier iterator.
        const statement = db.prepare(compiledQuery.sql);
        if (statement.columns().length === 0) {
            return;
        }
        const parameters = compiledQuery.parameters;
        const iterator = statement.iterate(...parameters);
        try {
            yield* iterator;
        }
        catch (error) {
            try {
                iterator.return?.();
            }
            catch {
                // Preserve the step error if iterator cleanup itself fails.
            }
            throw error;
        }
    }
    catch (error) {
        reportNodeSqliteKyselyQueryError(db, error);
        throw error;
    }
}
/** Execute a Kysely query synchronously and return its first row. */
export function executeSqliteQueryTakeFirstSync(db, query) {
    return executeSqliteQuerySync(db, query).rows[0];
}
