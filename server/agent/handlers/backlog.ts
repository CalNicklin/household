import { BacklogTag, HandlerKind, zBacklogAttrs } from "@household/contracts";
import { deadlineOf, neededByAt } from "../../rules/deadline.ts";
import { Effects } from "../effects.ts";
import type { AddArgs, Ctx, Handler, Outcome } from "../handler.ts";
import { claim } from "../scope.ts";

const TAGS = Object.values(BacklogTag).join(", ");

/**
 * CAP-1 / CAP-2 / CAP-3: a thought on the shared backlog: a job with no date. Its tags and the moment it
 * is needed by come typed from the model, which read them from the words; nothing here reads the text.
 */
async function add(ctx: Ctx, args: AddArgs): Promise<Outcome> {
  const { scope } = ctx;
  const read = args.items.map((item) => ({ item, attrs: zBacklogAttrs.safeParse(item.attrs) }));
  const untagged = read.filter((r) => !r.attrs.success).map((r) => r.item.text);
  // CAP-3: every item has its tags, so the chips are never blank; the model sends them, never a guess from code.
  if (untagged.length > 0) return { done: [], error: `Nothing added. Give each item attrs.tags (at least one of ${TAGS}) for: ${untagged.join("; ")}.`, say: "" };
  const outcomes: Outcome[] = [];
  for (const { item, attrs } of read) {
    // HOU-148: each claims its position before awaiting anything, so parallel calls get distinct ones.
    const index = claim(scope, HandlerKind.backlog);
    const tags = attrs.data?.tags ?? [];
    const neededBy = attrs.data?.neededBy === undefined ? null : neededByAt(attrs.data.neededBy, ctx.now, ctx.tz);
    const created = await scope.api.backlog.create({
      text: item.text,
      tags,
      ...(neededBy?.ok === true ? { neededBy: neededBy.at.toISOString() } : {}),
      createdVia: scope.channel,
      sourceMessage: scope.messageId,
      index,
    });
    const deadline = deadlineOf(created, ctx.tz);
    const by = deadline === null ? "" : ` It's needed ${deadline.words}, so I'll only suggest it before then.`;
    const skipped = neededBy?.ok === false ? ` I've left out when it's needed by: ${neededBy.error}` : "";
    outcomes.push({ done: [{ ref: null, kind: HandlerKind.backlog, what: created.text }], data: { id: created.id, tags: created.tags, neededBy: created.neededBy }, say: `Added to the backlog: ${created.text}.${by}${skipped}` });
  }
  // HOU-149: today's plan says whether the backlog is empty ("Getting started"), so redraw it now.
  return { done: outcomes.flatMap((o) => o.done), data: outcomes.map((o) => o.data), effects: [Effects.replan(ctx.today)], say: outcomes.map((o) => o.say).join(" ") };
}

export const backlogHandler: Handler = {
  kind: HandlerKind.backlog,
  attrs: zBacklogAttrs,
  describe: {
    add: "a thought on the shared backlog: a job with no date, including fixing, setting up, booking or buying anything that is not groceries ('get the printer working', 'buy a new kettle'). One sentence is one item unless it clearly lists separate jobs. Each item needs attrs.tags; attrs.neededBy only when the words say when it's needed by.",
  },
  examples: {
    add: [
      { kind: HandlerKind.backlog, items: [{ text: "Get the canon printer working", attrs: { tags: [BacklogTag.short] } }] },
      { kind: HandlerKind.backlog, items: [{ text: "Get the fridge part fitted by Friday lunchtime", attrs: { tags: [BacklogTag.short, BacklogTag.officeHours], neededBy: { on: "fri", part: "midday" } } }] },
    ],
  },
  add,
};
