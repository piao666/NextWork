// Provider OAuth runtime helpers expose shared browser/OAuth flows for provider plugins.
import { toErrorObject } from "@openclaw/normalization-core/error-coercion";
import { positiveSecondsToSafeMilliseconds, resolveExpiresAtMsFromDurationMs, resolveTimerTimeoutMs, } from "../../packages/normalization-core/src/number-coercion.js";
import { escapeHtml } from "../shared/html-escape.js";
// Static OpenClaw lobster mascot; keep shapes in sync with ui/public/favicon.svg.
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" fill="none" aria-hidden="true"><defs><linearGradient id="lobster-gradient" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#ff4d4d"/><stop offset="100%" stop-color="#991b1b"/></linearGradient></defs><path fill="url(#lobster-gradient)" d="M60 10 C30 10 15 35 15 55 C15 75 30 95 45 100 L45 110 L55 110 L55 100 C55 100 60 102 65 100 L65 110 L75 110 L75 100 C90 95 105 75 105 55 C105 35 90 10 60 10Z"/><path fill="url(#lobster-gradient)" d="M20 45 C5 40 0 50 5 60 C10 70 20 65 25 55 C28 48 25 45 20 45Z"/><path fill="url(#lobster-gradient)" d="M100 45 C115 40 120 50 115 60 C110 70 100 65 95 55 C92 48 95 45 100 45Z"/><path stroke="#ff4d4d" stroke-width="3" stroke-linecap="round" d="M45 15 Q35 5 30 8"/><path stroke="#ff4d4d" stroke-width="3" stroke-linecap="round" d="M75 15 Q85 5 90 8"/><circle cx="45" cy="35" r="6" fill="#050810"/><circle cx="75" cy="35" r="6" fill="#050810"/><circle cx="46" cy="34" r="2.5" fill="#00e5cc"/><circle cx="76" cy="34" r="2.5" fill="#00e5cc"/></svg>`;
function renderOAuthPage(options) {
    const title = escapeHtml(options.title);
    const heading = escapeHtml(options.heading);
    const message = escapeHtml(options.message);
    const details = options.details ? escapeHtml(options.details) : undefined;
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    :root {
      --text: #fafafa;
      --text-dim: #a1a1aa;
      --page-bg: #09090b;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    * { box-sizing: border-box; }
    html { color-scheme: dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: var(--page-bg);
      color: var(--text);
      font-family: var(--font-sans);
      text-align: center;
    }
    main {
      width: 100%;
      max-width: 560px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .logo {
      width: 72px;
      height: 72px;
      display: block;
      margin-bottom: 24px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 28px;
      line-height: 1.15;
      font-weight: 650;
      color: var(--text);
    }
    p {
      margin: 0;
      line-height: 1.7;
      color: var(--text-dim);
      font-size: 15px;
    }
    .details {
      margin-top: 16px;
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--text-dim);
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <main>
    <div class="logo">${LOGO_SVG}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
  </main>
</body>
</html>`;
}
/**
 * Renders the local OAuth callback success page after provider authentication completes.
 */
export function oauthSuccessHtml(
/** Success message rendered in the local OAuth completion page. */
message) {
    return renderOAuthPage({
        title: "Authentication successful",
        heading: "Authentication successful",
        message,
    });
}
/**
 * Renders the local OAuth callback error page without exposing raw credential material.
 */
export function oauthErrorHtml(
/** Error message rendered in the local OAuth completion page. */
message, 
/** Optional provider-specific error details rendered below the message. */
details) {
    return renderOAuthPage({
        title: "Authentication failed",
        heading: "Authentication failed",
        message,
        details,
    });
}
function base64urlEncode(bytes) {
    let binary = "";
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/[=]/g, "");
}
/** Generates an OAuth PKCE verifier and SHA-256 challenge using base64url encoding. */
export async function generatePKCE() {
    const verifierBytes = new Uint8Array(32);
    crypto.getRandomValues(verifierBytes);
    const verifier = base64urlEncode(verifierBytes);
    const encoder = new TextEncoder();
    const data = encoder.encode(verifier);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const challenge = base64urlEncode(new Uint8Array(hashBuffer));
    return { verifier, challenge };
}
/** Generates a random base64url OAuth state value for CSRF protection. */
function generateBase64UrlOAuthState() {
    const stateBytes = new Uint8Array(32);
    crypto.getRandomValues(stateBytes);
    return base64urlEncode(stateBytes);
}
export { generateBase64UrlOAuthState as generateOAuthState };
/**
 * Parses callback URLs, raw query strings, `code#state`, or plain pasted codes.
 * Empty input returns an empty object so callers can keep prompting.
 */
export function parseOAuthAuthorizationInput(
/** Raw callback URL, query string, `code#state`, or pasted code. */
input) {
    const value = input.trim();
    if (!value) {
        return {};
    }
    try {
        const url = new URL(value);
        return {
            code: url.searchParams.get("code") ?? undefined,
            state: url.searchParams.get("state") ?? undefined,
        };
    }
    catch {
        // Plain pasted code or query-string input.
    }
    if (value.includes("#")) {
        const [code, state] = value.split("#", 2);
        return { code, state };
    }
    if (value.includes("code=")) {
        const params = new URLSearchParams(value);
        return {
            code: params.get("code") ?? undefined,
            state: params.get("state") ?? undefined,
        };
    }
    return { code: value };
}
/** Converts provider `expires_in` seconds into safe positive milliseconds. */
export function resolveOAuthTokenLifetimeMs(
/** Provider `expires_in` value in seconds. */
value) {
    return positiveSecondsToSafeMilliseconds(value);
}
/** Resolves provider token lifetime into an absolute expiry timestamp with optional refresh skew. */
export function resolveOAuthTokenExpiresAt(
/** Provider `expires_in` value in seconds. */
value, options = {}) {
    const lifetimeMs = resolveOAuthTokenLifetimeMs(value);
    return lifetimeMs === undefined
        ? undefined
        : resolveExpiresAtMsFromDurationMs(lifetimeMs, {
            nowMs: options.nowMs,
            bufferMs: options.refreshSkewMs,
        });
}
/**
 * Creates the shared cancellation error used by abortable OAuth login flows.
 */
export function createOAuthLoginCancelledError() {
    return new Error("Login cancelled");
}
/** Throws the shared OAuth cancellation error when a login signal is already aborted. */
export function throwIfOAuthLoginAborted(
/** Abort signal attached to the OAuth login flow. */
signal) {
    if (signal?.aborted) {
        throw createOAuthLoginCancelledError();
    }
}
/** Races a pending OAuth login step against the login abort signal and normalizes rejections. */
export function withOAuthLoginAbort(
/** Pending OAuth login operation to race against abort. */
promise, 
/** Abort signal attached to the OAuth login flow. */
signal, 
/** Optional cleanup hook called when the login is aborted. */
onAbort) {
    if (!signal) {
        return promise;
    }
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            signal.removeEventListener("abort", abort);
        };
        const abort = () => {
            cleanup();
            onAbort?.();
            reject(createOAuthLoginCancelledError());
        };
        if (signal.aborted) {
            abort();
            return;
        }
        signal.addEventListener("abort", abort, { once: true });
        promise.then((value) => {
            // The login step won the race; remove abort listeners so long-lived prompts do not leak.
            cleanup();
            resolve(value);
        }, (error) => {
            // Preserve Error rejections but wrap non-Error provider/prompt values for lint-safe callers.
            cleanup();
            reject(toErrorObject(error, "Non-Error rejection"));
        });
    });
}
/** Combines a caller abort signal with a bounded timeout signal for OAuth HTTP requests. */
export function buildOAuthRequestSignal(options) {
    const timeoutSignal = AbortSignal.timeout(resolveTimerTimeoutMs(options.timeoutMs, 0, 0));
    if (!options.signal) {
        return timeoutSignal;
    }
    return AbortSignal.any([options.signal, timeoutSignal]);
}
