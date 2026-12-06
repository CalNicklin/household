import { HandlerKind } from "@household/contracts";
import { resolveWhen } from "../../rules/when.ts";
import { addLocalDays, longDate } from "../../time.ts";
import { Effects } from "../effects.ts";
import { oneLine } from "../in-view.ts";
import { type Ctx, type Handler, nothingDone, type Outcome, type ScheduleArgs, WhoKind } from "../handler.ts";

/** PRO-1 / PRO-2: a contact booked for a day ("Hannah's doing Thursday"): the babysitter warning for that night goes. */
async function schedule(ctx: Ctx, args: ScheduleArgs): Promise<Outcome> {
  const { scope } = ctx;
  const who = args.who?.[0];
  if (who === undefined || args.who?.length !== 1) return nothingDone("Who's booked?", { error: "A booking is for one contact: who is their number In view." });
  // PRO-2: never guess the day; a booking on the wrong day leaves the real night uncovered.
  const resolved = args.when.on === undefined ? null : resolveWhen({ on: args.when.on }, ctx.now, ctx.tz);
  if (resolved === null || !resolved.ok) return nothingDone(`Which day is ${who.name} doing?`, { error: "A booking needs its day in when.on." });
  const date = resolved.when.date;
  const booking = await scope.api.household.recordBooking({ contact: who.name, date });
  // PRO-2: the warning goes everywhere: today's plan, and the booked night's own if it is already saved
  // (today and tomorrow have saved plans; later days are planned the morning before).
  const replans = [...new Set([ctx.today, date])].filter((d) => d <= addLocalDays(ctx.today, 1));
  return {
    done: [{ ref: null, kind: HandlerKind.booking, what: `${booking.contact} ${date}` }],
    effects: [Effects.closeRef(`sitter:${date}`, "done"), ...replans.map(Effects.replan)],
    say: `Great, ${booking.contact} is down for ${longDate(date)}.`,
  };
}

export const bookingHandler: Handler = {
  kind: HandlerKind.booking,
  section: "Bookings",
  accepts: [WhoKind.contact],
  describe: { schedule: "a contact booked for a day ('Hannah's doing Thursday', 'Jess is babysitting tomorrow'): who is the contact's number In view, when.on the day." },
  examples: { schedule: [{ kind: HandlerKind.booking, who: [3], when: { on: "thu" } }] },
  async inView(ctx) {
    const all = await ctx.scope.rt.system("job").household.bookings({});
    return all.filter((b) => b.date >= ctx.today).map((b) => ({ id: `booking:${b.id}`, line: `${oneLine(b.contact)}, ${longDate(b.date)}` }));
  },
  schedule,
};
