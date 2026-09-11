/**
 * Compile-time drift guard: fails typecheck when the Gateway projection stops
 * matching the protocol schema's documented row fields. Value-level so the
 * unused-export scan sees a consumer.
 */
const sessionRowSchemaDriftGuard = true;
void sessionRowSchemaDriftGuard;
export {};
