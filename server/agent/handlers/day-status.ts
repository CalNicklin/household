import { HandlerKind, ModeKind, ModeLabel, zDayStatusAttrs } from "@household/contracts";
import { resolveWhen } from "../../rules/when.ts";
import { addLocalDays, atLocal, localDate, longDate, startOfLocalDay } from "../../time.ts";
import { Effects } from "../effects.ts";
import { type Ctx, type Handler, nothingDone, type Outcome, type ScheduleArgs } from "../handler.ts";

/**
 * MOM-1 / MOM-4 / HOU-156: the house's day: slow, sick, away or normal, for the whole house. Now, until
 * midnight; or set ahead for a later day or days, never "say it again on the day".
 */

const WHICH_DAY = "Which day do you mean? Say a day, like Saturday or 7 November.";

async function schedule(ctx: Ctx, args: ScheduleArgs): Promise<Outcome> {
  const { scope, today: date, tz, now } = ctx;
  const attrs = zDayStatusAttrs.safeParse(args.attrs);
  if (!attrs.success) return nothingDone("", { error: "A day status needs attrs.status: slow, sick, away or normal." });
  const mode = attrs.data.status;
  const resolved = resolveWhen({ ...(args.when.on === undefined ? {} : { on: args.when.on }), ...(args.when.until === undefined ? {} : { until: args.when.until }) }, now, tz);
  if (!resolved.ok) return nothingDone(WHICH_DAY, { error: resolved.error });
  const span = { from: resolved.when.date, to: resolved.when.last };
  const last = span.to;
  const ahead = span.from > date;
  const startsAt = ahead ? startOfLocalDay(span.from, tz) : now;
  // Every mode, normal included, clears to the midnight after its last day; a mode set ahead that
  // runs past it carries on from there (the household router keeps its later days).
  const endsAt = startOfLocalDay(addLocalDays(last, 1), tz);
  await scope.api.household.setMode({ mode, ...(ahead ? { startsAt: startsAt.toISOString() } : {}), endsAt: endsAt.toISOString() });
  // Today and tomorrow have saved plans the home screen shows; later days are planned the morning before.
  const effects = [date, addLocalDays(date, 1)].filter((d) => d >= span.from && d <= last).map(Effects.replan);
  const done = [{ ref: null, kind: HandlerKind.dayStatus, what: mode }];
  if (!ahead) {
    // HOU-156: a mode set ahead that carries on afterwards is said, so nobody thinks it went.
    const next = addLocalDays(last, 1);
    const noon = atLocal(next, 12, 0, tz).toISOString();
    const later = (await scope.api.household.modesBetween({ from: noon, to: noon })).find((m) => m.mode !== ModeKind.normal && m.startsAt <= noon);
    const still = later === undefined ? "" : ` ${last === date ? "Tomorrow" : longDate(next)} is still ${ModeLabel[later.mode].toLowerCase()}.`;
    if (mode === ModeKind.normal) return { done, effects, say: `Back to a normal day.${still}` };
    const until = last === date ? "midnight" : last === addLocalDays(date, 1) ? "the end of tomorrow" : `the end of ${longDate(last)}`;
    return { done, effects, say: `${ModeLabel[mode]} until ${until}. I've made today smaller.${still}` };
  }
  const days = span.from === last ? longDate(span.from) : `${longDate(span.from)} to ${longDate(last)}`;
  if (mode === ModeKind.normal) return { done, effects, say: `${days}: back to normal days.` };
  return { done, effects, say: `${ModeLabel[mode]}: ${days}. I'll make ${span.from === last ? "that day" : "those days"} smaller.` };
}

export const dayStatusHandler: Handler = {
  kind: HandlerKind.dayStatus,
  section: "Days set ahead",
  attrs: zDayStatusAttrs,
  describe: {
    schedule:
      "the house's day, for the whole house: attrs.status slow, sick, away or normal ('slow day', 'we're away', 'back to normal'). With no when.on it is today, until midnight. For a later day ('slow day on Friday', 'we're away this weekend': on 'sat' until 'sun', 'not away on Saturday after all': normal on 'sat') set it now with when.on, and when.until for more than one day; never tell them to say it again on the day. when.until alone runs on from today ('until tomorrow').",
  },
  examples: {
    schedule: [
      { kind: HandlerKind.dayStatus, when: {}, attrs: { status: "slow" } },
      { kind: HandlerKind.dayStatus, when: { on: "sat", until: "sun" }, attrs: { status: "away" } },
      { kind: HandlerKind.dayStatus, when: { until: "tomorrow" }, attrs: { status: "slow" } },
      { kind: HandlerKind.dayStatus, when: { on: "sat" }, attrs: { status: "normal" } },
    ],
  },
  async inView(ctx) {
    const from = startOfLocalDay(addLocalDays(ctx.today, 1), ctx.tz).toISOString();
    const to = startOfLocalDay(addLocalDays(ctx.today, 14), ctx.tz).toISOString();
    const modes = await ctx.scope.rt.system("job").household.modesBetween({ from, to });
    return modes
      .filter((m) => m.mode !== ModeKind.normal && m.startsAt >= from)
      .map((m) => ({ id: `mode:${m.startsAt}`, line: `${longDate(localDate(new Date(m.startsAt), ctx.tz))}: ${ModeLabel[m.mode].toLowerCase()}` }));
  },
  schedule,
};
