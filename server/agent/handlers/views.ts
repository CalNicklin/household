import { Limits, ViewKind } from "@household/contracts";
import { gatherFacts, oneThingCandidates } from "../../planner/gather.ts";
import { inQuietHours } from "../../rules/budget.ts";
import { contextLine, eventsOn } from "../../rules/day.ts";
import { clock } from "../../time.ts";
import type { Ctx, Handler, Outcome } from "../handler.ts";

// limit: defaultQuietStartHour
// limit: defaultQuietEndHour
const personDefaults = { quietStartHour: Limits.defaultQuietStartHour.value, quietEndHour: Limits.defaultQuietEndHour.value };

const NOTHING_PRESSING = { title: "Nothing pressing today", why: "No rule, calendar entry or quick backlog job needs doing now." } as const;

/** MOM-2: the one thing worth doing now, with its reason; never a list, never a question. */
async function oneThing(ctx: Ctx): Promise<Outcome> {
  const { scope, today: date, now, tz } = ctx;
  const facts = await gatherFacts(scope.rt, date, 2);
  const closed = new Set((await scope.api.plans.responsesOn({ date })).map((r) => r.ref));
  const [first] = await oneThingCandidates(scope.rt, facts, date, now, closed, scope.person);
  // HOU-149: the thin-house fallback waits out the asker's quiet hours (PRO-7); nobody should be told to ring someone at 11pm.
  const quiet = inQuietHours(scope.person === null ? personDefaults : await scope.rt.system("what-now").household.personSettings({ person: scope.person }), now, tz);
  const best = first?.fallback === true && quiet ? undefined : first;
  // HOU-149: a thin house still gets one plain answer, never an error or a list.
  const pick = best === undefined ? { ref: null, title: NOTHING_PRESSING.title, why: NOTHING_PRESSING.why } : { ref: best.ref, title: best.title, why: best.why };
  return { done: [], data: pick, say: `${pick.title}. ${pick.why}` };
}

/** What today looks like: the context line and what's next on the calendar. */
async function day(ctx: Ctx): Promise<Outcome> {
  const { scope, today: date, now, tz } = ctx;
  const facts = await gatherFacts(scope.rt, date, 1);
  const next = eventsOn(facts, date).find((e) => new Date(e.start) > now);
  const nextText = next === undefined ? "Nothing else on the calendar today." : `Next: ${next.title} at ${clock(next.start, tz)}.`;
  return { done: [], say: `${contextLine(facts, date, now)}. ${nextText}` };
}

export const oneThingView: Handler = {
  kind: ViewKind.oneThing,
  describe: { look: "the one thing worth doing now, with its reason: for 'if I do one thing, what should it be?', 'what should I prioritise today?'. Answer with that ONE thing and its reason; never a list, never a question first." },
  examples: { look: [{ view: ViewKind.oneThing }] },
  look: oneThing,
};

export const dayView: Handler = {
  kind: ViewKind.day,
  describe: { look: "what today looks like ('what's on today?', 'who's home?'): the context line and what's next on the calendar." },
  examples: { look: [{ view: ViewKind.day }] },
  look: day,
};
