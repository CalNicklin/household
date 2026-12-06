import type { ActAction, AddInput, ChangeEntry, ConfirmAnswer, Done, LocalDate, ScheduleInput, When } from "@household/contracts";
import type { z } from "zod";
import type { Effect } from "./effects.ts";
import type { JobScope } from "./scope.ts";

/**
 * GT-12: what a handler is. A handler is one kind of thing the house keeps (a reminder, a day status, a
 * contact…). It registers what it is and implements only the capabilities it has; the seven tools look
 * it up by kind (or by the kind of the thing a ref names) and never name a kind themselves.
 */

export const Capability = { add: "add", schedule: "schedule", change: "change", remove: "remove", act: "act", look: "look", confirm: "confirm" } as const;
export type Capability = (typeof Capability)[keyof typeof Capability];

/** GT-5: the kinds of people `who` can name. */
export const WhoKind = { adult: "adult", contact: "contact" } as const;
export type WhoKind = (typeof WhoKind)[keyof typeof WhoKind];
export type Who = { kind: WhoKind; id: string; name: string };

/** GT-4: one thing a handler puts In view: its id (a ref the house knows it by), its line, and its own kind if not the handler's. */
export type InViewEntry = { id: string; line: string; kind?: string; about?: boolean };
/** GT-4: a thing In view, by the number the prompt and the tools both use, under the section of the handler that listed it. */
export type InViewItem = { n: number; kind: string; id: string; line: string; about: boolean; section?: string | undefined };

/** What a handler gets: the job it runs in, the time, and what is In view. */
export type Ctx = {
  scope: JobScope;
  now: Date;
  today: LocalDate;
  tz: string;
  inView: readonly InViewItem[];
};

/** GT-11: what a handler did. `effects` are for the job to apply afterwards (GT-15). */
export type Outcome = { done: Done[]; asked?: string; error?: string; say: string; data?: unknown; effects?: Effect[] };

export type AddArgs = { to: InViewItem | null; items: AddInput["items"] };
export type ScheduleArgs = Omit<ScheduleInput, "kind" | "who"> & { who: Who[] | null };
export type ChangeArgs = Omit<ChangeEntry, "ref" | "who"> & { item: InViewItem; who: Who[] | null };

export interface Addable {
  add(ctx: Ctx, args: AddArgs): Promise<Outcome>;
}
export interface Schedulable {
  schedule(ctx: Ctx, args: ScheduleArgs): Promise<Outcome>;
}
export interface Changeable {
  /** Every change one call made to things of this kind, in order (a handler may merge two to one thing). */
  change(ctx: Ctx, changes: ChangeArgs[]): Promise<Outcome>;
}
export interface Removable {
  remove(ctx: Ctx, items: InViewItem[]): Promise<Outcome>;
}
export interface Actionable {
  act(ctx: Ctx, item: InViewItem, action: ActAction): Promise<Outcome>;
}
export interface Viewable {
  look(ctx: Ctx, when: When | undefined): Promise<Outcome>;
}
export interface Confirmable {
  confirm(ctx: Ctx, items: InViewItem[], answer: ConfirmAnswer): Promise<Outcome>;
}

/** GT-12: what every handler registers. */
export type Registration = {
  kind: string;
  /** The In view section its things are listed under. */
  section?: string;
  /** Fragments for each tool's description: when to use this kind with it. */
  describe: Partial<Record<Capability, string>>;
  /** Realistic examples of each tool's input for this kind. */
  examples?: Partial<Record<Capability, Record<string, unknown>[]>>;
  /** Its own `attrs` (GT-7), checked by the tool before the handler sees them. */
  attrs?: z.ZodType;
  /** GT-5: the kinds of people its `who` may name; none means it takes no `who`. */
  accepts?: readonly WhoKind[];
  /** GT-17: what it schedules waits for a read-back before it is saved. */
  readBack?: boolean;
  /** GT-4: what a person can name right now. */
  inView?(ctx: Omit<Ctx, "inView">): Promise<InViewEntry[]>;
};

export type Handler = Registration & Partial<Addable & Schedulable & Changeable & Removable & Actionable & Viewable & Confirmable>;

/** Which capabilities a handler has: the methods it implements. */
export function capabilitiesOf(h: Handler): Capability[] {
  return Object.values(Capability).filter((c) => typeof h[c] === "function");
}

export const nothingDone = (say: string, extra: Partial<Outcome> = {}): Outcome => ({ done: [], say, ...extra });
