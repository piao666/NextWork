// Leaf contract for the config hot-reload watcher's terminal status.
// Kept separate from config-reload.ts so callers that only need the status
// shape (health summaries, request context, runtime handles) do not pull in
// the full config-reload implementation.
export {};
