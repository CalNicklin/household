import { ActAction, ActionKind, HandlerKind, Urgency } from "@household/contracts";
import { adultsOf } from "../../rules/day.ts";
import { addLocalDays } from "../../time.ts";
import { Effects } from "../effects.ts";
import { type ChangeArgs, type Ctx, type Handler, type InViewItem, nothingDone, type Outcome, WhoKind } from "../handler.ts";
import { oneLine } from "../in-view.ts";
import { respond, subjectFor } from "../respond.ts";

/**
 * MOM-6 / MOM-7 / CH-8: a thing on the screen the message is about (a backlog pick, an event, a
 * suggestion): its card's own buttons, said instead of tapped, and handing it to another adult.
 */

async function act(ctx: Ctx, item: InViewItem, action: ActAction): Promise<Outcome> {
  const { scope, today } = ctx;
  const done = [{ ref: item.n, kind: HandlerKind.card, what: item.line }];
  if (action === ActAction.snooze) {
    const r = await respond(scope, item.id, ActionKind.snooze, addLocalDays(today, 1));
    return { done, effects: r.effects, say: `Moved "${await subjectFor(scope, item.id, today)}" to tomorrow.` };
  }
  const r = await respond(scope, item.id, action, null);
  return { done, effects: r.effects, say: r.say };
}

/** MOM-6: "Tom can do it": the thing goes to the other adult, who gets one message about it. */
async function change(ctx: Ctx, changes: ChangeArgs[]): Promise<Outcome> {
  const { scope, today } = ctx;
  const outcomes: Outcome[] = [];
  const people = await scope.rt.system("hand-over").household.people();
  const others = adultsOf(people).filter((p) => p.id !== scope.person);
  for (const c of changes) {
    const to = c.who?.[0];
    if (to === undefined || c.who?.length !== 1 || to.id === scope.person) {
      outcomes.push(nothingDone(`I can only hand things to ${others.map((p) => p.name).join(" or ")}.`, { error: "Hand a thing to one other adult: who is their number." }));
      continue;
    }
    const ref = c.item.id;
    const title = await subjectFor(scope, ref, today);
    await scope.api.plans.handOver({ ref, title, to: to.id });
    const from = people.find((p) => p.id === scope.person)?.name ?? "Someone";
    const notify = Effects.notify({
      person: to.id,
      message: `${from} handed this to you: ${title}`,
      urgency: Urgency.urgent,
      actions: [
        { kind: ActionKind.done, label: "Done", ref },
        { kind: ActionKind.notToday, label: "Not today", ref },
      ],
      key: `handover:${ref}:${today}`,
      countsTowardsBudget: true,
    });
    outcomes.push({ done: [{ ref: c.item.n, kind: HandlerKind.card, what: title }], effects: [Effects.closeRef(ref, "dismissed"), notify, Effects.replan(today)], say: `Okay, ${to.name} has it now, with one message about it.` });
  }
  return { done: outcomes.flatMap((o) => o.done), effects: outcomes.flatMap((o) => o.effects ?? []), ...(outcomes.some((o) => o.error !== undefined) ? { error: outcomes.flatMap((o) => o.error ?? []).join(" ") } : {}), say: outcomes.map((o) => o.say).join(" ") };
}

export const cardHandler: Handler = {
  kind: HandlerKind.card,
  section: "On the screen",
  accepts: [WhoKind.adult],
  describe: {
    act: "the thing on the screen the message is about, marked (About): 'done', 'not today', 'move this to tomorrow' (snooze), 'pencil it in' (accept).",
    change: "the thing on the screen the message is about, handed to the other adult ('Tom can do it', 'give this to Priya'): who is that adult's number. They get one message about it.",
  },
  examples: { act: [{ ref: 3, action: "snooze" }], change: [{ changes: [{ ref: 3, who: [2] }] }] },
  async inView(ctx) {
    const about = ctx.scope.about;
    // A reminder the message is about is listed with the reminders.
    if (about === null || about.startsWith("reminder:")) return [];
    return [{ id: about, line: oneLine(await subjectFor(ctx.scope, about, ctx.today)), about: true }];
  },
  act,
  change,
};
