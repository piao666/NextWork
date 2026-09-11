// v19 qualifies immutable creator namespaces without deriving authority from sandbox policy.
// v18 separates participant identity namespaces and preserves unknown historical times.
// v17 retires the tenant-free per-agent state lease table.
// v16 retires legacy top-level Media* transcript fields. It is a downgrade
// guard only; the physical schema is unchanged and Doctor owns the data rewrite.
// v15 makes board and session-sharing tables part of the canonical agent schema.
// v14 = logical session nodes, generation windows, and node-owned artifact FKs.
// v13 = one durable rewrite watermark per raw session transcript.
// v12 = session-owned ACP parent-stream events.
// v11 = durable delivery operations, canonical external conversation addresses,
// and bounded per-session heartbeat outcome context.
// v10 = materialized active transcript paths.
// v9 = SQLite STRICT tables.
// v8 added per-transcript session provenance. v7 added per-entry lifecycle status projection.
// v6 added session/transcript hot-path indexes.
// v5 added transcript mutation watermarks.
// The v4 session/transcript flip and main's v2 memory-identity
// change is folded in structure-gated migrations, so v2 main DBs and
// pre-merge v4 flip DBs both converge on this schema.
export const OPENCLAW_AGENT_SCHEMA_VERSION = 19;
export const AGENT_MEDIA_SCHEMA_VERSION = 17;
