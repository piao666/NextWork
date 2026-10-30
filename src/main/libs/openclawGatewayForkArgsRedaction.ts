/**
 * Redacts sensitive flag values from gateway fork arguments before logging.
 *
 * The fork args carry the gateway bearer token in plain `--token <value>` form.
 * Logging the raw array (JSON.stringify) would print the live token into
 * main-process logs, which ship inside user-exported diagnostic archives.
 * Callers must pass every argv through this helper before any print; the raw
 * array stays untouched for the actual spawn.
 */

const REDACTED = '<redacted>';
// Substring match on the flag name: `--token`, `--gateway-token`,
// `--api-key`, `--apiKey=…`, `--secret`, `--password` and future
// same-family flags are all covered without enumerating exact spellings.
const SENSITIVE_FLAG_RE = /(?:token|secret|password|api[-_]?key)/i;

function isSensitiveFlagName(possibleFlagName: string): boolean {
  return SENSITIVE_FLAG_RE.test(possibleFlagName);
}

export function redactGatewayForkArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    // Form 1: `--flag=value`.
    const eq = arg.indexOf('=');
    if (eq > 0) {
      const name = arg.slice(0, eq);
      const bareName = name.startsWith('--') || name.startsWith('-') ? name.replace(/^-+/, '') : '';
      if (bareName && isSensitiveFlagName(bareName)) {
        return `${name}=${REDACTED}`;
      }
      return arg;
    }
    // Form 2: `-?--flag` followed by a separate value token.
    const isFlag = arg.startsWith('-') && arg.length > 1;
    if (!isFlag) return arg;
    const following = args[index + 1];
    const nextLooksLikeValue = following !== undefined && !following.startsWith('-');
    if (nextLooksLikeValue && isSensitiveFlagName(arg)) {
      // The value is redacted by its own index on the next iteration.
      return arg;
    }
    return arg;
  }).map((arg, index) => {
    // Second pass: redact value tokens whose predecessor is a sensitive flag.
    if (arg.startsWith('-')) return arg;
    const prev = args[index - 1];
    if (prev === undefined) return arg;
    const prevIsFlag = prev.startsWith('-') && prev.length > 1 && !prev.includes('=');
    if (prevIsFlag && isSensitiveFlagName(prev)) {
      return REDACTED;
    }
    return arg;
  });
}
