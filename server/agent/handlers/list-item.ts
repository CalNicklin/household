import { HandlerKind, ListWriteOutcome } from "@household/contracts";
import type { AddArgs, Ctx, Handler, Outcome } from "../handler.ts";
import { oneLine } from "../in-view.ts";

/**
 * CAP-6: an item on one of the household's shared lists, named In view. The router lets a job only add,
 * from the message it is handling (PRV-1); it never creates a list or changes what is already there.
 */
async function add(ctx: Ctx, args: AddArgs): Promise<Outcome> {
  const { scope } = ctx;
  if (args.to === null || args.to.kind !== HandlerKind.list) return { done: [], error: "A list item needs to: the list's number In view.", say: "Which list should it go on?" };
  const listId = args.to.id.slice("list:".length);
  const lists = await scope.api.lists.list();
  const list = lists.find((l) => l.id === listId);
  if (list === undefined) return { done: [], error: "That list is gone.", say: "That list isn't there any more." };
  const outcomes: Outcome[] = [];
  for (const item of args.items) {
    const result = await scope.api.lists.addItem({ listId: list.id, text: item.text, sourceMessage: scope.messageId });
    if (result.outcome === ListWriteOutcome.duplicate) outcomes.push({ done: [], say: `${result.item.text} is already on ${list.name}${result.item.checked ? ", ticked" : ""}.` });
    else outcomes.push({ done: [{ ref: null, kind: HandlerKind.listItem, what: result.item.text }], say: `Added ${result.item.text} to ${list.name}.` });
  }
  return { done: outcomes.flatMap((o) => o.done), say: outcomes.map((o) => o.say).join(" ") };
}

export const listItemHandler: Handler = {
  kind: HandlerKind.listItem,
  section: "Lists",
  describe: {
    add: "an item on one of the household's shared lists, named by the person ('add batteries to the shopping list', 'add wrapping paper to the presents list'): to is the list's number In view. Groceries with no list named go to shop instead.",
  },
  examples: { add: [{ kind: HandlerKind.listItem, to: 9, items: [{ text: "batteries" }] }] },
  async inView(ctx) {
    const lists = await ctx.scope.api.lists.list();
    return lists.map((l) => ({ id: `list:${l.id}`, kind: HandlerKind.list, line: oneLine(l.name) }));
  },
  add,
};
