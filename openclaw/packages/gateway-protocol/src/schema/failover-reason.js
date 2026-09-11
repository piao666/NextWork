import { Type } from "typebox";
import { FAILOVER_REASONS } from "../failover-reasons.js";
// Array.map widens tuples, so retain the one-to-one literal schema types after
// deriving the runtime anyOf list from the canonical frozen vocabulary.
const failoverReasonLiteralSchemas = FAILOVER_REASONS.map((reason) => Type.Literal(reason));
/** Closed failure reasons shared by model fallback producers and protocol consumers. */
export const FailoverReasonSchema = Type.Union(failoverReasonLiteralSchemas);
