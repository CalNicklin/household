import type { LocalDate } from "@household/contracts";
import { addLocalDays, weekdayOf } from "../time.ts";

/**
 * The practice model's reading of an order confirmation (QA-9, PRV-3): what a real model reads from the
 * email into a delivery's typed fields: the shop, the day, a time window, and whether someone must be in.
 * Nothing else is kept. Only the practice model uses this; the tools and the rules never parse language.
 */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

export type ReadOrder = { shop: string; on: LocalDate; window: { from: string; to: string } | null; needsSomeoneIn: boolean };

const pad = (n: number) => String(n).padStart(2, "0");

/** "8am", "1:30pm", "7" (the half of the day of the time after it): as HH:MM. */
function hhmm(said: string, half: "am" | "pm" | null): { time: string; half: "am" | "pm" | null } | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(said.trim());
  if (m?.[1] === undefined) return null;
  const marked = m[3]?.toLowerCase();
  const own = marked === "am" || marked === "pm" ? marked : null;
  const meridiem = own ?? half;
  const hour = Number(m[1]);
  const h24 = meridiem === null ? hour : (hour % 12) + (meridiem === "pm" ? 12 : 0);
  if (h24 > 23) return null;
  return { time: `${pad(h24)}:${m[2] ?? "00"}`, half: meridiem };
}

/** The shop, the expected day, a time window, and whether someone must be in. Nothing else is kept. */
export function readOrder(text: string, today: LocalDate): ReadOrder | null {
  const from = /^from:\s*(?:"?([^"<\n]+?)"?\s*<|([^<\n@]+?)\s*$)/im.exec(text);
  const subjectShop = /your\s+([A-Z][\w&' ]{1,30}?)\s+order/i.exec(text);
  const shop = (from?.[1] ?? from?.[2] ?? subjectShop?.[1] ?? "").replace(/\b(orders?|no-?reply|customer services?)\b/gi, "").trim();
  if (shop === "") return null;
  const on = findDate(text, today);
  if (on === null) return null;
  const said = /\b(?:between\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|to|and)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm))/i.exec(text);
  const end = said?.[2] === undefined ? null : hhmm(said[2], null);
  const start = said?.[1] === undefined || end === null ? null : hhmm(said[1], end.half);
  const left = /\b(safe ?place|letterbox|leave (it|your parcel)|can be left|no signature)\b/i.test(text);
  const needs = /\b(signature (is )?required|sign for|someone (will )?(needs?|must) to be (in|home|available)|must be (in|home)|need to be (in|home)|hand it to you|in person)\b/i.test(text);
  return { shop, on, window: start === null || end === null ? null : { from: start.time, to: end.time }, needsSomeoneIn: needs && !left };
}

function findDate(text: string, today: LocalDate): LocalDate | null {
  const lower = text.toLowerCase();
  const iso = /\b(20\d{2})-(\d{2})-(\d{2})\b/.exec(lower);
  if (iso !== null) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dm = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS.join("|")})\\b`).exec(lower);
  if (dm?.[1] !== undefined && dm[2] !== undefined) {
    const year = Number(today.slice(0, 4));
    const month = MONTHS.indexOf(dm[2]) + 1;
    const candidate = `${year}-${pad(month)}-${dm[1].padStart(2, "0")}`;
    return candidate < today ? `${year + 1}${candidate.slice(4)}` : candidate;
  }
  if (/\btomorrow\b/.test(lower)) return addLocalDays(today, 1);
  if (/\btoday\b/.test(lower)) return today;
  const day = new RegExp(`\\b(${DAYS.join("|")})\\b`).exec(lower);
  if (day?.[1] !== undefined) {
    for (let i = 0; i < 7; i++) {
      const d = addLocalDays(today, i);
      if (DAYS[["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(weekdayOf(d))] === day[1]) return d;
    }
  }
  return null;
}
