import { normalizeStringifiedEntries } from "@openclaw/normalization-core/string-coerce";
import { createKeyedFifoLeaseRegistry, } from "../../shared/keyed-fifo-lease.js";
export const REPLY_ADMISSION_TICKET = Symbol("openclaw.replyAdmissionTicket");
const replyAdmissionTickets = createKeyedFifoLeaseRegistry(Symbol.for("openclaw.replyAdmissionTickets"));
/** Briefly orders queue publication across a command's source and target sessions. */
export function reserveReplyAdmissionTicket(sessionKeys) {
    return replyAdmissionTickets.reserve(normalizeStringifiedEntries(sessionKeys));
}
