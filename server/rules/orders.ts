/** PRV-3: does this look like an order confirmation? Anything else is never read further. */
export function looksLikeOrder(subject: string, body: string): boolean {
  const text = `${subject}\n${body}`.toLowerCase();
  return /\b(order (confirmation|confirmed|number|no\.?)|your order|thanks for your order|has been dispatched|out for delivery|delivery (date|slot)|arriving|will be delivered)\b/.test(text);
}

/** "19:00" → "7" in the pm. */
function clockPart(t: string): { words: string; half: "am" | "pm" } {
  const [h = 0, m = 0] = t.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return { words: `${hour}${m === 0 ? "" : `:${String(m).padStart(2, "0")}`}`, half: h < 12 ? "am" : "pm" };
}

/** CAP-9: a delivery's window as the screen says it: "8am–1pm", or "7–8pm" when both ends are the same half of the day. */
export function windowWords(window: { from: string; to: string }): string {
  const from = clockPart(window.from);
  const to = clockPart(window.to);
  return from.half === to.half ? `${from.words}–${to.words}${to.half}` : `${from.words}${from.half}–${to.words}${to.half}`;
}
