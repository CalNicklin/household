import { Channel, HandlerKind } from "@household/contracts";
import { Capability } from "./handler.ts";

/**
 * GT-16: the one place the agent decides what a message may do (PRV-1, PRV-3, HOU-177, RTN-1, GT-22).
 * Generated from how the house behaved before the tools were generic; no cell changed. The domain
 * routers' own checks stay as a second line.
 */

/** HOU-177 (PRV-1): Done and Not now on a reminder are only ever a person's tap. */
export const TAP_A_REMINDER = "Nothing was changed: a reminder is done or put off by tapping it. Ask to change its time or cancel it instead.";
/** RTN-1: a photo's words are never a yes, a no or a change: only the person's own reply is. */
export const PHOTO_IS_NOT_A_REPLY = "I've read the photo, but it can't answer for you: reply in the chat to save, change or drop what's waiting.";
/** GT-22: a contact is only ever someone a person told the house about. */
export const CONTACTS_FROM_PEOPLE = "I can only add or change a contact from what you tell me, never from a photo.";

export type Ask = {
  /** The person the message is from, or null for the house itself. */
  actor: string | null;
  channel: Channel;
  /** A person's tap on a card's own button, not words. */
  viaTap: boolean;
  /** The message came with a photo, whose words are never the person's own answer. */
  withPhoto: boolean;
  capability: Capability;
  kind: string;
  /** Who wrote the thing being changed, when it is a thing someone wrote; the routers check it too (PRV-1). */
  authoredBy?: string | null;
};
export type Decision = { ok: true } | { ok: false; error: string; say: string };

const allow: Decision = { ok: true };
const refuse = (error: string, say: string): Decision => ({ ok: false, error, say });

/** PRV-1 / PRV-3: what an email's words (someone else's: an order, a forward) may never do. Silent, as before. */
const NOT_FROM_EMAIL: readonly (readonly [Capability, string])[] = [
  [Capability.change, HandlerKind.reminder],
  [Capability.remove, HandlerKind.reminder],
  [Capability.schedule, HandlerKind.routine],
  [Capability.change, HandlerKind.routine],
  [Capability.confirm, HandlerKind.routine],
  [Capability.add, HandlerKind.contact],
  [Capability.change, HandlerKind.contact],
];

const matches = (cells: readonly (readonly [Capability, string])[], ask: Ask) => cells.some(([c, k]) => c === ask.capability && k === ask.kind);

/** GT-16: may this message (or tap) do this to this kind of thing? */
export function can(ask: Ask): Decision {
  if (ask.viaTap) return allow;
  if (ask.channel === Channel.email && matches(NOT_FROM_EMAIL, ask)) return refuse(`An email's words are never the person's own ask: nothing was done to a ${ask.kind}.`, "");
  if (ask.kind === HandlerKind.reminder && ask.capability === Capability.act) return refuse(TAP_A_REMINDER, TAP_A_REMINDER);
  if (ask.kind === HandlerKind.routine && ask.actor === null) return refuse("A routine is one person's own: nobody asked.", "");
  if (ask.withPhoto && ask.kind === HandlerKind.routine && (ask.capability === Capability.change || ask.capability === Capability.confirm)) return refuse(PHOTO_IS_NOT_A_REPLY, PHOTO_IS_NOT_A_REPLY);
  if (ask.withPhoto && ask.kind === HandlerKind.contact) return refuse(CONTACTS_FROM_PEOPLE, CONTACTS_FROM_PEOPLE);
  return allow;
}
