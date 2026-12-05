import { Limits } from "@household/contracts";
import { allowTry } from "../rules/tries.ts";
import type { Runtime } from "../runtime.ts";

const HOUR_MS = 3_600_000;
const tries = new WeakMap<Runtime, Map<string, number[]>>();

/**
 * PLT-12: each try of a new AI key is a real provider call, so a person gets a few an hour. Timed with
 * the real clock, not the house's: it guards the provider budget, and the practice clock is set back.
 */
export function mayTryKey(rt: Runtime, person: string): boolean {
  const mine = tries.get(rt) ?? new Map<string, number[]>();
  tries.set(rt, mine);
  // limit: modelKeyChecksPerHour
  const { allowed, times } = allowTry(mine.get(person) ?? [], Date.now(), Limits.modelKeyChecksPerHour.value, HOUR_MS);
  mine.set(person, times);
  return allowed;
}

/** FB-5: a fresh practice household starts with no tries counted. */
export function forgetKeyTries(rt: Runtime): void {
  tries.delete(rt);
}
