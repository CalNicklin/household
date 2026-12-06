import { type Contact, ContactRole, HandlerKind, type Weekday, WeekdayLabel, WeekdayOrder, zContactAttrs } from "@household/contracts";
import type { z } from "zod";
import { type AddArgs, type ChangeArgs, type Ctx, type Handler, type Outcome } from "../handler.ts";
import { oneLine } from "../in-view.ts";

/**
 * GT-20..GT-22: the people outside the house it knows, each with a role (a babysitter, anyone else) and
 * what that role keeps (a sitter's usual free days). Added or changed only from what a person tells the
 * house (the policy refuses an email's or a photo's words); never an identity, which only Settings adds.
 */

type Attrs = z.infer<typeof zContactAttrs>;
const ID = "contact:";
const roleWords = (role: ContactRole) => (role === ContactRole.sitter ? "babysitter" : "contact");
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const plural = (days: readonly Weekday[]) => WeekdayOrder.filter((d) => days.includes(d)).map((d) => `${WeekdayLabel[d]}s`);
const andList = (words: readonly string[]) => (words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`);

/** How the house describes a contact back: "Hannah, a babysitter, free Tuesdays and Fridays". */
function described(c: Contact): string {
  const free = c.role === ContactRole.sitter && c.metadata.freeDays.length > 0 ? `, free ${andList(plural(c.metadata.freeDays))}` : "";
  return `${c.name}, ${c.role === ContactRole.sitter ? "a babysitter" : "a contact"}${free}`;
}

/** A name someone else here already has, worded for the person; null when it is free. */
async function nameTaken(ctx: Ctx, name: string, self: string | null): Promise<string | null> {
  const api = ctx.scope.rt.system("job").household;
  if ((await api.people()).some((p) => sameName(p.name, name))) return `${name} is one of you, so I can't add them as a contact.`;
  if ((await api.contacts({})).some((c) => c.id !== self && sameName(c.name, name))) return `I already know someone called ${name}.`;
  return null;
}

/** A role and its metadata from what was said; a sitter's free days only when said (none otherwise, and said so). */
function roleAndMetadata(attrs: Attrs | undefined, fallback: Contact | null) {
  const role = attrs?.role ?? (attrs?.freeDays === undefined ? (fallback?.role ?? ContactRole.other) : ContactRole.sitter);
  if (role === ContactRole.other) return { role, metadata: {} };
  const kept = fallback?.role === ContactRole.sitter ? fallback.metadata.freeDays : [];
  return { role, metadata: { freeDays: attrs?.freeDays ?? kept } };
}

async function add(ctx: Ctx, args: AddArgs): Promise<Outcome> {
  const says: string[] = [];
  const done: Outcome["done"] = [];
  for (const item of args.items) {
    const name = item.text.trim();
    const taken = await nameTaken(ctx, name, null);
    if (taken !== null) {
      says.push(taken);
      continue;
    }
    const attrs = item.attrs === undefined ? undefined : zContactAttrs.parse(item.attrs);
    const contact = await ctx.scope.api.household.addContact({ name, ...roleAndMetadata(attrs, null), sourceMessage: ctx.scope.messageId });
    done.push({ ref: null, kind: HandlerKind.contact, what: contact.name });
    const assumed = attrs?.role === undefined && attrs?.freeDays === undefined ? " Tell me if they babysit, and which days they're usually free." : "";
    says.push(`I've added ${described(contact)}.${assumed}`);
  }
  return { done, say: says.join(" ") };
}

async function change(ctx: Ctx, changes: ChangeArgs[]): Promise<Outcome> {
  const all = await ctx.scope.rt.system("job").household.contacts({});
  const says: string[] = [];
  const done: Outcome["done"] = [];
  for (const c of changes) {
    const current = all.find((k) => `${ID}${k.id}` === c.item.id);
    if (current === undefined) {
      says.push("I can't find that contact any more.");
      continue;
    }
    const name = c.what?.trim();
    const taken = name === undefined ? null : await nameTaken(ctx, name, current.id);
    if (taken !== null) {
      says.push(taken);
      continue;
    }
    const attrs = c.attrs === undefined ? undefined : zContactAttrs.parse(c.attrs);
    const changed = await ctx.scope.api.household.changeContact({ id: current.id, ...(name === undefined ? {} : { name }), ...roleAndMetadata(attrs, current), sourceMessage: ctx.scope.messageId });
    done.push({ ref: c.item.n, kind: HandlerKind.contact, what: changed.name });
    says.push(`Okay, ${described(changed)}.`);
  }
  return { done, say: says.join(" ") };
}

export const contactHandler: Handler = {
  kind: HandlerKind.contact,
  section: "Contacts",
  attrs: zContactAttrs,
  describe: {
    add: "someone outside the house they tell you about ('Hannah's a babysitter, she's free Tuesdays', 'add Jess as a sitter'): each item's text is their name; attrs.role sitter for a babysitter, otherwise other; attrs.freeDays only when said. Never one of the adults.",
    change: "a contact In view, when they say something new about them ('Hannah's free Fridays now', 'Jess doesn't babysit any more'): attrs.role and attrs.freeDays as now said; what only if they're renamed.",
  },
  examples: {
    add: [
      { kind: HandlerKind.contact, items: [{ text: "Hannah", attrs: { role: ContactRole.sitter, freeDays: ["tue", "fri"] } }] },
      { kind: HandlerKind.contact, items: [{ text: "Mrs Patel", attrs: { role: ContactRole.other } }] },
    ],
    change: [{ changes: [{ ref: 3, attrs: { freeDays: ["fri"] } }] }],
  },
  async inView(ctx) {
    const contacts = await ctx.scope.rt.system("job").household.contacts({});
    return contacts.map((c) => ({ id: `${ID}${c.id}`, line: `${oneLine(c.name)}, ${roleWords(c.role)}` }));
  },
  add,
  change,
};
