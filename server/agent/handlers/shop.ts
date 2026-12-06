import { HandlerKind, LongTool } from "@household/contracts";
import { Effects } from "../effects.ts";
import type { AddArgs, Ctx, Handler, Outcome } from "../handler.ts";

/** AUT-1: groceries for the weekly supermarket shop, one item each; the helper adds them afterwards (PLT-10). */
async function add(ctx: Ctx, args: AddArgs): Promise<Outcome> {
  const { scope } = ctx;
  const effects: NonNullable<Outcome["effects"]> = [];
  const names = args.items.map((i) => i.text);
  for (const item of names) {
    const request = await scope.api.shopping.request({ item, sourceMessage: `${scope.messageId}:${item}` });
    effects.push(Effects.long({ tool: LongTool.shop, requestId: request.id, sku: null }));
  }
  const done = names.map((what) => ({ ref: null, kind: HandlerKind.shop, what }));
  // HOU-148: with no helper connected nothing will be looked for, so it says the request is saved.
  if (!scope.rt.ports.shopping.connected) return { done, effects, data: { added: false, saved: true }, say: `Saved ${names.join(" and ")} for when shopping is connected.` };
  // Nothing is in the basket yet: the helper adds it afterwards, or asks if there's no exact match (AUT-3).
  return { done, effects, data: { added: false }, say: `I'll put ${names.join(" and ")} in the next shop. The home screen will show which product once it's in.` };
}

export const shopHandler: Handler = {
  kind: HandlerKind.shop,
  describe: {
    add: "groceries for the weekly supermarket shop with no list named ('we're out of oat milk and bread', 'add it to the shop'), one item each. Never a job, a repair or a set-up, and never pieces of a sentence about something to do: that is backlog.",
  },
  examples: { add: [{ kind: HandlerKind.shop, items: [{ text: "oat milk" }, { text: "bread" }] }] },
  add,
};
