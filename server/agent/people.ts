import { HandlerKind, type Who as WhoInput } from "@household/contracts";
import { type InViewItem, type Who, WhoKind } from "./handler.ts";

/** The In view kinds that are people, and the kind of person each is. */
const PERSON_KINDS: Record<string, WhoKind> = { [HandlerKind.adult]: WhoKind.adult, [HandlerKind.contact]: WhoKind.contact };

/** A person's name from their In view line ("Priya (you)", "Hannah, babysitter"). */
const nameOf = (i: InViewItem) => i.line.replace(/ \(you\)$/, "").replace(/,.*$/, "").trim();

/**
 * GT-5: the one people resolver. `who` is "me", "us" or In-view numbers of adults or contacts; each comes
 * back as `{ kind, id, name }`. A number that names no person, or a kind of person the handler doesn't
 * take, is an error for the tool to return, never a guess.
 */
export function resolveWho(who: WhoInput, inView: readonly InViewItem[], asker: string | null, accepts: readonly WhoKind[]): { people: Who[] } | { error: string } {
  const adults = inView.filter((i) => i.kind === HandlerKind.adult);
  const out = new Map<string, Who>();
  const add = (w: Who) => out.set(`${w.kind}:${w.id}`, w);
  for (const w of who) {
    if (w === "me") {
      if (asker === null) return { error: "'me' is nobody here: the house itself is asking. Name the people by their numbers." };
      add({ kind: WhoKind.adult, id: asker, name: nameOf(adults.find((a) => a.id === asker) ?? { n: 0, kind: HandlerKind.adult, id: asker, line: asker, about: false }) });
      continue;
    }
    if (w === "us") {
      for (const a of adults) add({ kind: WhoKind.adult, id: a.id, name: nameOf(a) });
      continue;
    }
    const item = inView.find((i) => i.n === w);
    const kind = item === undefined ? undefined : PERSON_KINDS[item.kind];
    if (item === undefined || kind === undefined) return { error: `${w} isn't a person In view: give an adult's or a contact's number, 'me' or 'us'.` };
    add({ kind, id: item.id, name: nameOf(item) });
  }
  const people = [...out.values()];
  const wrong = people.filter((p) => !accepts.includes(p.kind));
  if (wrong.length > 0) return { error: `This can't be for ${wrong.map((p) => p.name).join(", ")}: it takes ${accepts.length === 0 ? "nobody" : accepts.map((k) => `${k}s`).join(" or ")}.` };
  return { people };
}
