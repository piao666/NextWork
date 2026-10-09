import type { ToolCallRecord } from "../logging/diagnostic-session-state.js";

export type PingPongStreak = {
  count: number;
  pairedToolName?: string;
  pairedSignature?: string;
  noProgressEvidence: boolean;
};

/**
 * Detect ping-pong alternation by filtering instead of tail-scanning.
 *
 * Upstream only scans the strictly contiguous tail and treats the nearest call
 * with a different hash as the partner. Both break once a fixed verification
 * step (exec/read) is interleaved between the two real sides: the partner
 * resolves to the verification call, and the tail scan stops at the first gap.
 * So enumerate the signatures that repeat in the window and, for each pair,
 * filter the history down to just those two and require a strict alternation
 * that the caller is about to continue.
 */
export function getPingPongStreak(
  history: readonly ToolCallRecord[],
  currentSignature: string,
): PingPongStreak {
  const none: PingPongStreak = { count: 0, noProgressEvidence: false };
  if (history.length < 2) {
    return none;
  }

  const frequency = new Map<string, number>();
  for (const call of history) {
    if (call) {
      frequency.set(call.argsHash, (frequency.get(call.argsHash) ?? 0) + 1);
    }
  }
  // A signature only matters if it repeats (enough to alternate at least once)
  // or is the one the caller is about to use.
  const signatures = [...frequency]
    .filter(([, seen]) => seen >= 2)
    .map(([signature]) => signature);
  if (!signatures.includes(currentSignature)) {
    signatures.push(currentSignature);
  }
  if (signatures.length < 2) {
    return none;
  }

  let best = none;
  for (let left = 0; left < signatures.length; left += 1) {
    for (let right = left + 1; right < signatures.length; right += 1) {
      const signatureA = signatures[left];
      const signatureB = signatures[right];
      // The current call must be one of the two sides; a pair of assistant calls
      // that merely both repeat is not an alternation the caller is continuing.
      if (
        signatureA === undefined ||
        signatureB === undefined ||
        (currentSignature !== signatureA && currentSignature !== signatureB)
      ) {
        continue;
      }
      const candidate = evaluatePingPongPair(history, currentSignature, signatureA, signatureB);
      if (!candidate) {
        continue;
      }
      // No-progress evidence outranks raw count: a longer pair without stable
      // outcomes must not mask a shorter pair that is provably stuck.
      const better =
        candidate.noProgressEvidence === best.noProgressEvidence
          ? candidate.count > best.count
          : candidate.noProgressEvidence;
      if (better) {
        best = candidate;
      }
    }
  }
  return best;
}

function evaluatePingPongPair(
  history: readonly ToolCallRecord[],
  currentSignature: string,
  signatureA: string,
  signatureB: string,
): PingPongStreak | undefined {
  // Ignore every interleaved call and keep only the two sides of this pair.
  const pair: ToolCallRecord[] = [];
  for (const call of history) {
    if (call && (call.argsHash === signatureA || call.argsHash === signatureB)) {
      pair.push(call);
    }
  }
  const tail = pair[pair.length - 1];
  // The filtered sequence must be a strict alternation, and its last call must
  // be the opposite side so the current call continues it.
  if (pair.length < 2 || !tail || tail.argsHash === currentSignature) {
    return undefined;
  }
  for (let index = 1; index < pair.length; index += 1) {
    const call = pair[index];
    const previous = pair[index - 1];
    if (call && previous && call.argsHash === previous.argsHash) {
      return undefined;
    }
  }

  // No-progress needs a stable outcome on each side: every call of a signature
  // returned the same result hash, and both sides actually appeared.
  let hashA: string | undefined;
  let hashB: string | undefined;
  let stable = true;
  for (const call of pair) {
    if (!call.resultHash) {
      stable = false;
      break;
    }
    if (call.argsHash === signatureA) {
      if (hashA === undefined) {
        hashA = call.resultHash;
      } else if (hashA !== call.resultHash) {
        stable = false;
        break;
      }
    } else if (hashB === undefined) {
      hashB = call.resultHash;
    } else if (hashB !== call.resultHash) {
      stable = false;
      break;
    }
  }

  return {
    count: pair.length + 1,
    pairedToolName: tail.toolName,
    pairedSignature: tail.argsHash,
    noProgressEvidence: stable && hashA !== undefined && hashB !== undefined,
  };
}