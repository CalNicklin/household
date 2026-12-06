import { Channel, Limits } from "@household/contracts";
import { localDate } from "../time.ts";
import type { Ctx, InViewItem } from "./handler.ts";
import type { Registry } from "./registry.ts";
import type { JobScope } from "./scope.ts";

/**
 * GT-4: one "In view" list for every app and Telegram prompt: what a person can name right now, from every
 * registered handler, numbered once. The ids are kept on the job (`scope.inView`), so the prompt and the
 * tools number it the same way. Never for an email (PRV-3): its words are someone else's.
 */

/**
 * Words someone wrote, on one line, with no look-alike of a mark: so nobody's words (an email's, a list
 * item's) can pass for a new prompt line, a section, the next item or the house's own "(About)".
 */
export const oneLine = (text: string) =>
  text
    // Look-alikes ("（About）", "；") first become the characters they look like; invisible ones go.
    .normalize("NFKC")
    .replace(/\p{Cf}+/gu, "")
    .replace(/[\p{Cc}\u2028\u2029]+/gu, " ")
    .replace(/;/g, ",")
    .replace(/\(/g, "[")
    .replace(/\)/g, "]")
    .trim();

/** GT-4: build what is In view for this job and keep it on the job. */
export async function buildInView(scope: JobScope, registry: Registry): Promise<InViewItem[]> {
  if (scope.channel === Channel.email || scope.person === null) {
    scope.inView = [];
    return [];
  }
  const now = scope.rt.ports.clock.now();
  const ctx: Omit<Ctx, "inView"> = { scope, now, today: localDate(now, scope.rt.timeZone), tz: scope.rt.timeZone };
  const items: InViewItem[] = [];
  const seen = new Set<string>();
  for (const h of registry.all()) {
    if (h.inView === undefined) continue;
    for (const e of await h.inView(ctx)) {
      // limit: inView
      if (items.length >= Limits.inView.value || seen.has(e.id)) continue;
      seen.add(e.id);
      items.push({ n: items.length + 1, kind: e.kind ?? h.kind, id: e.id, line: e.line, about: e.about === true, section: h.section });
    }
  }
  scope.inView = items;
  return items;
}

/** GT-4: the prompt's In view lines: each section, then each thing on its own numbered line. */
export function inViewWords(items: readonly InViewItem[]): string | null {
  if (items.length === 0) return null;
  const lines: string[] = [];
  let section: string | undefined;
  for (const item of items) {
    const s = item.section;
    if (s !== section) {
      section = s;
      lines.push(`[${s ?? item.kind}]`);
    }
    lines.push(`${item.n}. ${item.line}${item.about ? " (About)" : ""}`);
  }
  return lines.join("\n");
}

/** GT-8: the thing a number names, or undefined. */
export const inViewItem = (inView: readonly InViewItem[], n: number) => inView.find((i) => i.n === n);
