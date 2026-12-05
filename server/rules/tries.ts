/**
 * PLT-12: a sliding-window allowance: the times of earlier tries, and whether one more is allowed now.
 * Tries older than the window drop out; so does any stamped after `now` (a clock set back).
 */
export function allowTry(times: readonly number[], now: number, limit: number, windowMs: number): { allowed: boolean; times: number[] } {
  const recent = times.filter((t) => t <= now && now - t < windowMs);
  const allowed = recent.length < limit;
  return { allowed, times: allowed ? [...recent, now] : recent };
}
