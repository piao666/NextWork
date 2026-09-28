import { execFileSync } from 'child_process';

/**
 * Whether `pid` names a live process — reliably, on Windows too.
 *
 * `process.kill(pid, 0)` is the obvious test and it is correct on POSIX, but
 * its Windows mapping is lossy in the one direction that matters here: a pid
 * that no longer exists can still raise EPERM (the number has been recycled by
 * a process we may not query, e.g. a protected/system one) instead of ESRCH.
 * Reading EPERM as "alive" therefore strands exactly the entries we must
 * reclaim. On 2026-09-24 a stale gateway lock recorded pid 34704, `tasklist`
 * and `Get-CimInstance` both reported that pid gone, `process.kill(34704, 0)`
 * raised EPERM, and every gateway restart died on
 * "gateway already running (pid 34704); lock timeout after 5000ms" until the
 * app hit its 5-attempt breaker.
 *
 * So on Windows an EPERM answer is confirmed against the OS process list — and
 * the confirmation asks whether the listed row is *ours*, not merely whether
 * the number is taken (see `isPidListedAsOursOnWindows`; the 2026-09-28
 * svchost case is why "listed" on its own was not enough).
 *
 * Every caller in this app probes a process this app spawned itself, which
 * always runs at our own privilege level: a real one is listed in our session,
 * and anything else — a gone number, or a service host holding the recycled
 * one — is not ours to protect.
 *
 * The EPERM branch is rare — it needs a stale lock to exist in the first place
 * — so the one `tasklist` call it costs (measured ~0.7s) never lands on the
 * ordinary boot. If the confirmation itself fails we answer "alive": callers
 * act by deleting locks and killing pids, so the safe default is the timid one.
 */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Anything other than EPERM (ESRCH, EINVAL) means the pid is not running.
    if (code !== 'EPERM') {
      return false;
    }
    // POSIX: EPERM really is "exists, but not yours to signal".
    if (process.platform !== 'win32') {
      return true;
    }
    return isPidListedAsOursOnWindows(pid);
  }
}

/**
 * Whether the Windows process list contains `pid` **as a process of ours**.
 *
 * A listed pid prints `"node.exe","6312","Console",…`; a missing one prints a
 * localised "no tasks match" notice. The pid digits are ASCII in both, so a
 * mojibake'd notice (the console codepage may not be UTF-8) can never match.
 *
 * Being listed is not sufficient on its own. The number can be recycled by a
 * Windows service, and then every part of the OS answers "yes, that pid exists"
 * about a process that has nothing to do with us. 2026-09-28 is exactly that:
 * the stale lock recorded pid 25836, `svchost.exe` had taken the number in
 * Session 0, `tasklist` listed it, `process.kill` raised EPERM because a
 * service-host pid is not ours to signal — and the lock stayed
 * `KeptAliveOwner` through all five gateway restarts. (2026-09-24 was the
 * easier half of the same bug: there the number was simply gone, which the
 * listing check does catch.)
 *
 * Everything this app spawns runs in the interactive session, so a Session-0
 * row cannot be ours and must not be read as "the owner is alive". The session
 * name is the third CSV field; it is localised, hence the two spellings.
 */
function isPidListedAsOursOnWindows(pid: number): boolean {
  try {
    const out = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      timeout: 5_000,
      windowsHide: true,
    });
    const row = out.split(/\r?\n/).find((line) => line.includes(`"${pid}"`));
    if (!row) {
      return false;
    }
    return !/,"(?:Services|服务)",/.test(row);
  } catch {
    // Could not ask the OS: assume alive rather than reclaim something live.
    return true;
  }
}