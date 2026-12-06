import { HandlerKind } from "@household/contracts";
import { guessTags } from "../../rules/tags.ts";
import { Effects } from "../effects.ts";
import type { AddArgs, Ctx, Handler, Outcome } from "../handler.ts";
import { claim } from "../scope.ts";

/** CAP-1 / CAP-3: a thought on the shared backlog: a job with no date. */
async function add(ctx: Ctx, args: AddArgs): Promise<Outcome> {
  const { scope } = ctx;
  const outcomes: Outcome[] = [];
  for (const item of args.items) {
    // HOU-148: each claims its position before awaiting anything, so parallel calls get distinct ones.
    const index = claim(scope, HandlerKind.backlog);
    // CAP-3: the model sends tags; only when it sends none are they guessed, so the chips are never blank.
    const tags = item.tags !== undefined && item.tags.length > 0 ? item.tags : guessTags(item.text, await scope.rt.system("tags").household.tagHints());
    const created = await scope.api.backlog.create({ text: item.text, tags, createdVia: scope.channel, sourceMessage: scope.messageId, index });
    outcomes.push({ done: [{ ref: null, kind: HandlerKind.backlog, what: created.text }], data: { id: created.id, tags: created.tags }, say: `Added to the backlog: ${created.text}.` });
  }
  // HOU-149: today's plan says whether the backlog is empty ("Getting started"), so redraw it now.
  return { done: outcomes.flatMap((o) => o.done), data: outcomes.map((o) => o.data), effects: [Effects.replan(ctx.today)], say: outcomes.map((o) => o.say).join(" ") };
}

export const backlogHandler: Handler = {
  kind: HandlerKind.backlog,
  describe: {
    add: "a thought on the shared backlog: a job with no date, including fixing, setting up, booking or buying anything that is not groceries ('get the printer working', 'buy a new kettle'). One sentence is one item unless it clearly lists separate jobs. Give tags for what it needs, only from the allowed list.",
  },
  examples: { add: [{ kind: HandlerKind.backlog, items: [{ text: "Get the canon printer working", tags: ["at-home"] }] }] },
  add,
};
