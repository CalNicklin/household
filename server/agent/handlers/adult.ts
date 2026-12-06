import { HandlerKind } from "@household/contracts";
import { adultsOf } from "../../rules/day.ts";
import type { Handler } from "../handler.ts";

/** GT-4 / GT-5: the house's adults, In view so `who` can name them by number. */
export const adultHandler: Handler = {
  kind: HandlerKind.adult,
  section: "People",
  describe: {},
  async inView(ctx) {
    const people = await ctx.scope.rt.system("job").household.people();
    return adultsOf(people).map((p) => ({ id: p.id, line: p.id === ctx.scope.person ? `${p.name} (you)` : p.name }));
  },
};
