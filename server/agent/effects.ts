import type { LocalDate, LongStep, NotifyInput } from "@household/contracts";

/**
 * GT-15: what a handler (or a tap, or a long step) leaves for its job to do once the agent step is over,
 * durably and in order (PLT-10). Typed and serialisable, so they cross DBOS's checkpoint as data. Handlers
 * return them; the one runner (`server/jobs/effects.ts`) applies them. Nothing else writes a job's effects.
 */
export type Effect =
  | { type: "replan"; date: LocalDate }
  /** PLT-10: a tool's long step, run in a child workflow that reports back to this job. */
  | { type: "long"; step: LongStep }
  | { type: "notify"; notify: NotifyInput }
  /** PRO-9: a ref's open notifications close. */
  | { type: "closeRef"; ref: string; status: "dismissed" | "done" }
  /** PRV-8: the only outside people the app may message are sitter-role contacts, and only from a person's tap. */
  | { type: "sitterAsk"; sitter: string; date: LocalDate; from: string }
  /** Memory to keep in Hindsight, for this person only (PLT-6). */
  | { type: "remember"; text: string }
  /** RTN-4: routine sessions were placed; put them on their owners' calendars. */
  | { type: "sessionsToCalendar" };

export const Effects = {
  replan: (date: LocalDate): Effect => ({ type: "replan", date }),
  long: (step: LongStep): Effect => ({ type: "long", step }),
  notify: (notify: NotifyInput): Effect => ({ type: "notify", notify }),
  closeRef: (ref: string, status: "dismissed" | "done"): Effect => ({ type: "closeRef", ref, status }),
  sitterAsk: (sitter: string, date: LocalDate, from: string): Effect => ({ type: "sitterAsk", sitter, date, from }),
  remember: (text: string): Effect => ({ type: "remember", text }),
  sessionsToCalendar: (): Effect => ({ type: "sessionsToCalendar" }),
};

/** The days a list of effects re-plans, once each, in order. */
export const replanned = (effects: readonly Effect[]): LocalDate[] => [...new Set(effects.flatMap((e) => (e.type === "replan" ? [e.date] : [])))];
