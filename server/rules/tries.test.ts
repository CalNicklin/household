import { describe, expect, test } from "vitest";
import { allowTry } from "./tries.ts";

const HOUR = 3_600_000;

function run(count: number, at: (i: number) => number, limit = 3): { allowed: boolean[]; times: number[] } {
  let times: number[] = [];
  const allowed: boolean[] = [];
  for (let i = 0; i < count; i++) {
    const r = allowTry(times, at(i), limit, HOUR);
    allowed.push(r.allowed);
    times = r.times;
  }
  return { allowed, times };
}

describe("PLT-12: a few tries of a new AI key an hour", () => {
  test("[PLT-12] exactly the limit is allowed within the hour, then none", () => {
    expect(run(5, (i) => i * 1000).allowed).toEqual([true, true, true, false, false]);
  });

  test("[PLT-12] a try an hour old no longer counts", () => {
    const { times } = run(3, (i) => i * 1000);
    expect(allowTry(times, HOUR - 1, 3, HOUR).allowed).toBe(false);
    expect(allowTry(times, 1000 + HOUR, 3, HOUR)).toEqual({ allowed: true, times: [2000, 1000 + HOUR] });
  });

  test("[PLT-12] a refused try isn't counted, and a clock set back doesn't keep tries forever", () => {
    expect(allowTry([10, 20, 30], 40, 3, HOUR).times).toEqual([10, 20, 30]);
    expect(allowTry([HOUR * 5, HOUR * 5 + 1, HOUR * 5 + 2], 0, 3, HOUR)).toEqual({ allowed: true, times: [0] });
  });
});
