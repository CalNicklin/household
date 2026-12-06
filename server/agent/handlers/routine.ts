import { ConfirmAnswer, HandlerKind, Limits, type Routine, type RoutineChangeFromWords, zRoutineAttrs } from "@household/contracts";
import { ownCalendars, placeAhead, placedWords } from "../../planner/sessions.ts";
import { changeFromWords, routineFromWords, routineTitles, routineWords, waitingSince } from "../../rules/routine.ts";
import { localDate } from "../../time.ts";
import { Effects } from "../effects.ts";
import { type ChangeArgs, type Ctx, type Handler, type InViewItem, nothingDone, type Outcome, type ScheduleArgs } from "../handler.ts";
import { claim } from "../scope.ts";

/**
 * RTN-1 / RTN-3: something one person wants to do regularly for themselves. The model reads its parts;
 * code fills in what wasn't said and says so (server/rules/routine.ts). It is read back and waits:
 * nothing is saved until the person says yes (GT-17), then this week's sessions are placed.
 */

const ID = "routine:";
const NOTHING_WAITING = "There's nothing waiting to be saved. Tell me what you'd like to do regularly and I'll schedule it.";

/** RTN-1: the question that follows what the house understood, or a change to it. */
const saveOrChange = (n: number) => `Shall I save ${n === 1 ? "it" : "them"}, or is there anything to change?`;

/** RTN-1: this person's routines waiting for a reply, never ones this message asked for (those are read back first). */
async function waiting(ctx: Pick<Ctx, "scope" | "today" | "tz">): Promise<Routine[]> {
  const { scope } = ctx;
  if (scope.person === null) return [];
  const all = await scope.api.backlog.pendingRoutines({ owner: scope.person, since: waitingSince(ctx.today, ctx.tz) });
  return all.filter((r) => r.sourceMessage !== scope.messageId);
}

/** The waiting routines the numbers name, as they are now. */
async function named(ctx: Ctx, items: readonly InViewItem[]): Promise<{ item: InViewItem; r: Routine }[]> {
  const all = await waiting(ctx);
  return items.flatMap((item) => {
    const r = all.find((w) => `${ID}${w.id}` === item.id);
    return r === undefined ? [] : [{ item, r }];
  });
}

async function schedule(ctx: Ctx, args: ScheduleArgs): Promise<Outcome> {
  const { scope } = ctx;
  const index = claim(scope, HandlerKind.routine);
  // limit: routinesPerMessage
  if (index >= Limits.routinesPerMessage.value) return nothingDone("", { error: `One message can ask for at most ${Limits.routinesPerMessage.value} routines.` });
  if (args.what === undefined) return nothingDone("What would you like to do regularly?", { error: "A routine needs what it is." });
  const conditions = zRoutineAttrs.safeParse(args.attrs ?? {}).data?.conditions;
  const kept = routineFromWords({
    title: args.what,
    ...(args.count === undefined ? {} : { timesPerWeek: args.count.times }),
    ...(args.minutes === undefined ? {} : { minutes: args.minutes }),
    ...(args.when.days === undefined ? {} : { days: args.when.days }),
    ...(conditions === undefined ? {} : { conditions }),
  });
  const draft = await scope.api.backlog.draftRoutine({ routine: kept.parts, createdVia: scope.channel, sourceMessage: scope.messageId, index });
  const readBack = routineWords(draft);
  return {
    done: [{ ref: null, kind: HandlerKind.routine, what: draft.title }],
    asked: saveOrChange(1),
    data: { routine: draft.title, readBack, assumed: kept.assumed, notes: kept.notes },
    say: `Here's what I understood: ${draft.title}, ${readBack}. ${saveOrChange(1)}`,
  };
}

async function change(ctx: Ctx, changes: ChangeArgs[]): Promise<Outcome> {
  const all = await waiting(ctx);
  if (all.length === 0) return nothingDone(NOTHING_WAITING);
  // Entries for the same routine are one change, the later part winning.
  const byRoutine = new Map<number, { item: InViewItem; parts: Omit<RoutineChangeFromWords, "routine"> }>();
  for (const c of changes) {
    const conditions = zRoutineAttrs.safeParse(c.attrs ?? {}).data?.conditions;
    const parts: Omit<RoutineChangeFromWords, "routine"> = {
      ...(c.what === undefined ? {} : { title: c.what }),
      ...(c.count === undefined ? {} : { timesPerWeek: c.count.times }),
      ...(c.minutes === undefined ? {} : { minutes: c.minutes }),
      ...(c.when?.days === undefined ? {} : { days: c.when.days }),
      ...(conditions === undefined ? {} : { conditions }),
    };
    byRoutine.set(c.item.n, { item: c.item, parts: { ...byRoutine.get(c.item.n)?.parts, ...parts } });
  }
  const found = await named(
    ctx,
    [...byRoutine.values()].map((v) => v.item),
  );
  const changed: { title: string; readBack: string; notes: string[]; unchanged: boolean }[] = [];
  for (const { item, r } of found) {
    const kept = changeFromWords(r, byRoutine.get(item.n)?.parts ?? {});
    const unchanged = Object.keys(kept.parts).length === 0;
    const updated = unchanged ? r : await ctx.scope.api.backlog.setRoutine({ id: r.id, ...kept.parts, sourceMessage: ctx.scope.messageId });
    changed.push({ title: updated.title, readBack: routineWords(updated), notes: kept.notes, unchanged });
  }
  // MOM-9: one sentence for every change, so the question after it is never cut from the reply.
  const made = changed.filter((c) => !c.unchanged);
  const same = changed.filter((c) => c.unchanged);
  const sentence = [
    made.length === 0 ? null : `Changed: ${made.map((c) => `${c.title}, ${c.readBack}`).join("; ")}`,
    same.length === 0 ? null : `${made.length === 0 ? "Nothing changed" : "nothing else changed"}: ${same.map((c) => `${c.title} is still ${c.readBack}`).join("; ")}`,
  ]
    .filter((part) => part !== null)
    .join("; ");
  const missing = byRoutine.size - found.length;
  const which = routineTitles(all).replace(/ and ([^,]*)$/, " or $1");
  const ask = missing === 0 ? saveOrChange(all.length) : `Which one${found.length === 0 ? "" : ` did you mean for the other change${missing > 1 ? "s" : ""}`}? ${which}.`;
  return {
    done: made.map((c) => ({ ref: null, kind: HandlerKind.routine, what: c.title })),
    asked: ask,
    data: changed,
    ...(missing === 0 ? {} : { error: `${missing} of those isn't a routine waiting to save. Ask which one they meant.` }),
    say: `${sentence === "" ? "" : `${sentence}. `}${ask}`,
  };
}

async function confirm(ctx: Ctx, items: InViewItem[], answer: ConfirmAnswer): Promise<Outcome> {
  const { scope } = ctx;
  const found = (await named(ctx, items)).map((f) => f.r);
  if (found.length === 0) return nothingDone(NOTHING_WAITING);
  if (answer === ConfirmAnswer.drop) {
    await scope.api.backlog.discardRoutines({ ids: found.map((r) => r.id), sourceMessage: scope.messageId });
    return { done: found.map((r) => ({ ref: null, kind: HandlerKind.routine, what: r.title })), say: `OK, I haven't saved ${found.length === 1 ? "it" : "them"}.` };
  }
  const saved = await scope.api.backlog.saveRoutines({ ids: found.map((r) => r.id), sourceMessage: scope.messageId });
  // RTN-3: the next four weeks' sessions are placed at once, and the reply says when (and what had no room, once).
  const now = scope.rt.ports.clock.now();
  const effects: NonNullable<Outcome["effects"]> = [];
  // A placing that fails (a calendar outage) leaves them saved, and the next morning's timer places them.
  const when = await placeAhead(scope.rt, saved, now, true, (placing) => scope.api.backlog.placeOwnSessions(placing)).then(
    (placed) => {
      // RTN-4: the sessions go on their owner's own calendar once the reply has gone.
      effects.push(Effects.sessionsToCalendar());
      const onCalendar = saved.every((r) => ownCalendars(scope.rt, r.owner).length === 1);
      return placed.length === 0 ? "" : ` ${placedWords(placed, localDate(now, scope.rt.timeZone), scope.rt.timeZone, onCalendar)}`;
    },
    (error: unknown) => {
      console.warn(JSON.stringify({ event: "routine-placing-failed", error: error instanceof Error ? error.message : String(error) }));
      return ` I couldn't find ${saved.length === 1 ? "it" : "them"} a place in your week just now; I'll try again first thing tomorrow.`;
    },
  );
  return { done: saved.map((r) => ({ ref: null, kind: HandlerKind.routine, what: r.title })), effects, say: `Saved as your routine${saved.length === 1 ? "" : "s"}: ${routineTitles(saved)}.${when}` };
}

export const routineHandler: Handler = {
  kind: HandlerKind.routine,
  section: "Routines waiting to save",
  attrs: zRoutineAttrs,
  readBack: true,
  describe: {
    schedule:
      "something one person wants to do regularly for themselves, asked to be scheduled ('guitar practice, three times a week, about 30 minutes', 'get out on my bike twice a week when it's dry'), or each line of a photo of a written list or plan. One call per routine. what is its name; count, minutes, when.days and attrs.conditions only as said: the house assumes once a week and 30 minutes and says so. It is read back and waits for a yes. Never for a one-off (a reminder or backlog).",
    change:
      "a routine waiting to save, when the person changes any part before saying yes: give only the parts that change, each as it should now be. when.days is the whole new list of days; attrs.conditions likewise. Match the name they used, even misheard ('Mum' for 'MTB'). Never from a photo's words.",
    confirm: "the routines waiting to save: save when they say yes ('yes', 'save them', 'looks good'), drop when they say no ('no', 'forget it'). A yes with a change ('yes, but evenings only') is a change.",
  },
  examples: {
    schedule: [
      { kind: HandlerKind.routine, what: "Guitar practice", when: {}, count: { times: 3, per: "week" }, minutes: 30 },
      { kind: HandlerKind.routine, what: "Long ride", when: { days: ["sat", "sun"] }, minutes: 180, attrs: { conditions: ["daylight", "dry"] } },
    ],
    change: [{ changes: [{ ref: 6, minutes: 40 }, { ref: 7, count: { times: 2, per: "week" }, minutes: 90 }] }, { changes: [{ ref: 6, attrs: { conditions: ["evenings"] } }] }],
    confirm: [{ refs: [6, 7], answer: "save" }],
  },
  async inView(ctx) {
    return (await waiting(ctx)).map((r) => ({ id: `${ID}${r.id}`, line: `${r.title}: ${routineWords(r)}` }));
  },
  schedule,
  change,
  confirm,
};
