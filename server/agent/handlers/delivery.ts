import { HandlerKind, zDeliveryAttrs } from "@household/contracts";
import { windowWords } from "../../rules/orders.ts";
import { resolveWhen } from "../../rules/when.ts";
import { addLocalDays, longDate } from "../../time.ts";
import { Effects } from "../effects.ts";
import { type Ctx, type Handler, nothingDone, type Outcome, type ScheduleArgs } from "../handler.ts";

/** CAP-9 / PRV-3: a delivery on its way, from an order confirmation: the shop and the day, and nothing else. */
async function schedule(ctx: Ctx, args: ScheduleArgs): Promise<Outcome> {
  const { scope } = ctx;
  const attrs = zDeliveryAttrs.safeParse(args.attrs);
  if (!attrs.success) return nothingDone("", { error: "A delivery needs attrs.shop." });
  const resolved = resolveWhen(args.when.on === undefined ? {} : { on: args.when.on }, ctx.now, ctx.tz);
  if (!resolved.ok || args.when.on === undefined) return nothingDone("", { error: "A delivery needs the day it arrives, in when.on." });
  const window = args.when.window === undefined ? null : windowWords(args.when.window);
  const arrival = await scope.api.parcels.record({ shop: attrs.data.shop, expectedDate: resolved.when.date, window, needsSomeoneIn: attrs.data.needsSomeoneIn ?? false, person: scope.person, sourceKey: scope.messageId });
  return {
    done: [{ ref: null, kind: HandlerKind.delivery, what: arrival.shop }],
    data: { shop: arrival.shop, expectedDate: arrival.expectedDate },
    effects: [arrival.expectedDate, addLocalDays(arrival.expectedDate, -1)].map(Effects.replan),
    say: `${arrival.shop} is arriving ${longDate(arrival.expectedDate)}.`,
  };
}

export const deliveryHandler: Handler = {
  kind: HandlerKind.delivery,
  section: "Deliveries coming",
  attrs: zDeliveryAttrs,
  describe: {
    schedule: "an order confirmation email: the shop (attrs.shop), the day it arrives (when.on), its time window if given (when.window), and attrs.needsSomeoneIn when someone must be in to take it. Keep nothing else from the email.",
  },
  examples: { schedule: [{ kind: HandlerKind.delivery, when: { on: "2026-11-05", window: { from: "08:00", to: "13:00" } }, attrs: { shop: "Screwfix", needsSomeoneIn: true } }] },
  async inView(ctx) {
    const all = await ctx.scope.rt.system("job").parcels.all();
    return all.filter((a) => a.expectedDate >= ctx.today).map((a) => ({ id: `arrival:${a.id}`, line: `${a.shop}, ${longDate(a.expectedDate)}${a.window === null ? "" : `, ${a.window}`}` }));
  },
  schedule,
};
