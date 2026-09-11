// Resolves inbound attachment text-extraction limits for media-understanding.
import { asPositiveFiniteNumber as positiveExtractionLimit } from "@openclaw/normalization-core/number-coercion";
import { resolveInputFileLimits, } from "../media/input-files.js";
// Inbound channel/UI attachments are managed media already accepted under the
// agent's media size cap (chat.send's mediaMaxMb / DEFAULT_CHAT_ATTACHMENT_MAX_MB).
// Size inbound file extraction to that cap and the agent's PDF page budget rather
// than the smaller OpenResponses input_file defaults (5 MB / 4 pages); otherwise
// large managed PDFs reach text-only/locked-down agents as a bare attachment
// marker instead of bounded document text. An explicit `responses.files` operator
// config still wins per-field, and the byte/page ceilings bound host-side cost.
const INBOUND_FILE_EXTRACTION_DEFAULT_MAX_MB = 20;
const INBOUND_FILE_EXTRACTION_MAX_BYTES_CAP = 25 * 1024 * 1024;
const INBOUND_FILE_EXTRACTION_DEFAULT_MAX_PAGES = 20;
const INBOUND_FILE_EXTRACTION_MAX_PAGES_CAP = 150;
function resolveInboundFileExtractionMaxBytes(defaults) {
    const maxMb = positiveExtractionLimit(defaults?.mediaMaxMb) ?? INBOUND_FILE_EXTRACTION_DEFAULT_MAX_MB;
    return Math.min(Math.floor(maxMb * 1024 * 1024), INBOUND_FILE_EXTRACTION_MAX_BYTES_CAP);
}
function resolveInboundFileExtractionMaxPages(defaults) {
    const pages = positiveExtractionLimit(defaults?.pdfMaxPages) ?? INBOUND_FILE_EXTRACTION_DEFAULT_MAX_PAGES;
    return Math.min(Math.trunc(pages), INBOUND_FILE_EXTRACTION_MAX_PAGES_CAP);
}
/** Builds inbound attachment extraction limits, sized to the agent's media/PDF config. */
export function resolveFileExtractionLimits(cfg) {
    const files = cfg.gateway?.http?.endpoints?.responses?.files;
    const allowedMimesConfigured = Boolean(files?.allowedMimes?.length);
    const defaults = cfg.agents?.defaults;
    const inboundFiles = {
        ...files,
        maxBytes: files?.maxBytes ?? resolveInboundFileExtractionMaxBytes(defaults),
        pdf: {
            ...files?.pdf,
            maxPages: files?.pdf?.maxPages ?? resolveInboundFileExtractionMaxPages(defaults),
        },
    };
    return {
        ...resolveInputFileLimits(inboundFiles),
        allowedMimesConfigured,
    };
}
