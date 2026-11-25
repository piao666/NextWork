// Normalizes direct cron payloads before TTS, custody, transport, or mirroring.
import { copyReplyPayloadMetadata, type ReplyPayload } from "../../auto-reply/reply-payload.js";
import type { NormalizeReplyOutcome } from "../../auto-reply/reply/normalize-reply.js";
import { hasReplyPayloadContent } from "../../interactive/payload.js";
import { findCodeRegions } from "../../shared/text/code-regions.js";
import {
  resolveDirectCronFallbackSourceIndex,
  resolveDirectCronSummaryFallbackText,
  shouldAttachDirectCronFallbackText,
} from "./delivery-dispatch-awareness.js";
import { normalizeSilentReplyText } from "./delivery-dispatch-policy.js";

type CronChannelTransform = {
  apply: (payload: ReplyPayload) => ReplyPayload | null;
};

// Cron deliveries land in external IM inboxes. Loopback URLs reference the
// sender's own machine, so model output that leaks one (e.g. a local bridge
// server probed mid-run) delivers a dead link plus its 404 filler to people
// who can never open it. Strip them from delivered text; code spans and the
// operator-facing transcript keep the original.
// Charsets exclude \u0000 so masked code-region placeholders survive stripping.
const LOOPBACK_URL_TOKEN_RE = /https?:\/\/[^\s<>"'`\u0000]+/gi;
const LOOPBACK_MARKDOWN_LINK_RE =
  /\[([^\]\n]*)\]\(\s*<?((?:https?:\/\/)[^\s<>)\u0000]+)>?\s*(?:"[^"\n]*")?\s*\)/gi;
const LOOPBACK_ANGLE_AUTOLINK_RE = /<((?:https?:\/\/)[^<>\s\u0000]+)>/gi;
const URL_TRAILING_PUNCTUATION = ".,;:!?)]}」』）】》»";

/** Loopback hosts resolve to the machine that rendered the link, not its reader. */
function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

function isLoopbackUrlToken(token: string): boolean {
  try {
    return isLoopbackHostname(new URL(token).hostname);
  } catch {
    return false;
  }
}
function stripLoopbackUrlsOutsideCode(text: string): string {
  // Markdown links keep their label: `[label](http://127.0.0.1:8923/)` → `label`.
  const withoutMarkdownLinks = text.replace(
    LOOPBACK_MARKDOWN_LINK_RE,
    (match, label: string, rawUrl: string) => (isLoopbackUrlToken(rawUrl) ? label : match),
  );
  const withoutAutolinks = withoutMarkdownLinks.replace(LOOPBACK_ANGLE_AUTOLINK_RE, (match, rawUrl: string) =>
    isLoopbackUrlToken(rawUrl) ? "" : match,
  );
  const withoutBareUrls = withoutAutolinks.replace(LOOPBACK_URL_TOKEN_RE, (token) => {
    let end = token.length;
    while (end > 0 && URL_TRAILING_PUNCTUATION.includes(token[end - 1]!)) {
      end--;
    }
    const url = token.slice(0, end);
    return isLoopbackUrlToken(url) ? token.slice(end) : token;
  });
  return withoutBareUrls
    .replace(/ {2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

/** Strips loopback URLs from cron delivery text while leaving code regions intact. */
export function stripLoopbackUrlsFromCronDeliveryText(
  text: string | undefined,
): string | undefined {
  if (text === undefined || !/https?:\/\//i.test(text)) {
    return text;
  }
  const codeRegions = findCodeRegions(text);
  if (codeRegions.length === 0) {
    return stripLoopbackUrlsOutsideCode(text);
  }
  const CODE_ESCAPE = "\u0000e";
  const CODE_PLACEHOLDER = "\u0000p";
  const preservedCode: string[] = [];
  let masked = "";
  let cursor = 0;
  for (const region of codeRegions) {
    masked += text.slice(cursor, region.start).replaceAll("\u0000", CODE_ESCAPE);
    masked += CODE_PLACEHOLDER;
    preservedCode.push(text.slice(region.start, region.end));
    cursor = region.end;
  }
  masked += text.slice(cursor).replaceAll("\u0000", CODE_ESCAPE);
  const stripped = stripLoopbackUrlsOutsideCode(masked);
  let restored = "";
  cursor = 0;
  for (const code of preservedCode) {
    const placeholder = stripped.indexOf(CODE_PLACEHOLDER, cursor);
    restored += stripped.slice(cursor, placeholder).replaceAll(CODE_ESCAPE, "\u0000");
    restored += code;
    cursor = placeholder + CODE_PLACEHOLDER.length;
  }
  return restored + stripped.slice(cursor).replaceAll(CODE_ESCAPE, "\u0000");
}

function normalizeDirectPayload(payload: ReplyPayload): ReplyPayload {
  if (payload.text === undefined) {
    return payload;
  }
  const normalized = normalizeSilentReplyText(stripLoopbackUrlsFromCronDeliveryText(payload.text));
  return copyReplyPayloadMetadata(payload, {
    ...payload,
    text: normalized.strippedTrailingSilentToken ? undefined : normalized.text,
  });
}

export function normalizeDirectCronDeliveryPayloads(params: {
  deliveryPayloads: ReplyPayload[];
  outputText?: string;
  summary?: string;
  synthesizedText?: string;
  channelTransform?: CronChannelTransform;
}): NormalizeReplyOutcome<ReplyPayload[]> {
  const fallback = normalizeSilentReplyText(
    stripLoopbackUrlsFromCronDeliveryText(resolveDirectCronSummaryFallbackText(params)),
  );
  const fallbackText = fallback.strippedTrailingSilentToken ? undefined : fallback.text;
  const candidates = params.deliveryPayloads
    .map(normalizeDirectPayload)
    .filter((payload) => hasReplyPayloadContent(payload, { trimText: true }));
  if (candidates.length === 0 && fallbackText) {
    candidates.push({ text: fallbackText });
  }
  let fallbackSourceIndex = resolveDirectCronFallbackSourceIndex(candidates, fallbackText);
  if (
    fallbackText &&
    fallbackSourceIndex === undefined &&
    candidates.some(shouldAttachDirectCronFallbackText)
  ) {
    candidates.unshift({ text: fallbackText });
    fallbackSourceIndex = 0;
  }
  const prepared = candidates.map((payload) =>
    shouldAttachDirectCronFallbackText(payload) && fallbackText && fallbackSourceIndex !== undefined
      ? copyReplyPayloadMetadata(
          payload,
          Object.assign({}, payload, {
            fallbackText: { text: fallbackText, replacesPayloadIndex: fallbackSourceIndex },
          }),
        )
      : payload,
  );
  const accepted: Array<{ payload: ReplyPayload; sourceIndex: number }> = [];
  let fallbackSourceSuppressed = false;
  let channelSuppressed = false;
  for (const [index, candidate] of prepared.entries()) {
    const transformed = params.channelTransform
      ? params.channelTransform.apply(candidate)
      : candidate;
    if (transformed === null) {
      channelSuppressed = true;
      fallbackSourceSuppressed ||= index === fallbackSourceIndex;
    } else {
      accepted.push({ payload: transformed, sourceIndex: index });
    }
  }
  if (accepted.length === 0) {
    return { kind: "suppress", reason: channelSuppressed ? "channel_transform" : "empty" };
  }

  const acceptedFallbackIndex = accepted.findIndex(
    ({ sourceIndex }) => sourceIndex === fallbackSourceIndex,
  );
  const payloads = accepted.map(({ payload }) => {
    const fallbackMeta = payload.fallbackText;
    if (!fallbackMeta || fallbackMeta.replacesPayloadIndex !== fallbackSourceIndex) {
      return payload;
    }
    return copyReplyPayloadMetadata(
      payload,
      Object.assign({}, payload, {
        fallbackText:
          fallbackSourceSuppressed || acceptedFallbackIndex < 0
            ? undefined
            : { ...fallbackMeta, replacesPayloadIndex: acceptedFallbackIndex },
      }),
    );
  });

  return { kind: "deliver", payload: payloads };
}

/**
 * Appends the Control UI run-inspection link to the last visible payload.
 * Callers invoke this only after silent-reply suppression so a link cannot turn
 * a silent or empty run into a visible announcement; the payload is replaced
 * rather than mutated because payload objects can be aliased by the caller.
 */
export function appendCronRunInspectionLink(
  payloads: ReplyPayload[],
  inspectionUrl: string | undefined,
): ReplyPayload[] {
  const index = payloads.findLastIndex((payload) => payload.text?.trim());
  if (!inspectionUrl || index < 0) {
    return payloads;
  }
  const payload = payloads[index]!;
  const linked = copyReplyPayloadMetadata(payload, {
    ...payload,
    text: `${payload.text}\nInspect: ${inspectionUrl}`,
  });
  return payloads.map((entry, at) => (at === index ? linked : entry));
}
