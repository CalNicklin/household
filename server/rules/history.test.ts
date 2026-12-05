import { describe, expect, test } from "vitest";
import { chatHistory } from "./history.ts";

const day = [
  { id: "m1", said: "Schedule bike rides twice a week", reply: "Here's what I understood: Bike ride, twice a week. Shall I save it?" },
  { id: "m2", said: "No three times not 2!!!", reply: "Which routine should be three times a week?" },
  { id: "m3", said: "Bike!!!", reply: null },
];

const long = (id: string) => ({ id, said: "x".repeat(40), reply: "y".repeat(40) });

describe("MOM-10: the house reads all of today's chat before it answers", () => {
  test("[MOM-10] everything before the message being answered, oldest first, as alternating turns", () => {
    expect(chatHistory(day, "m3", 10_000)).toEqual([
      { role: "user", text: "Schedule bike rides twice a week" },
      { role: "assistant", text: "Here's what I understood: Bike ride, twice a week. Shall I save it?" },
      { role: "user", text: "No three times not 2!!!" },
      { role: "assistant", text: "Which routine should be three times a week?" },
    ]);
  });

  test("[MOM-10] a tap keeps only the house's reply; a message with no reply yet keeps only what was said", () => {
    expect(chatHistory([{ id: "t", said: null, reply: "Pencilled in for Wednesday." }, { id: "q", said: "and Thursday?", reply: null }, { id: "now", said: "hi", reply: null }], "now", 10_000)).toEqual([
      { role: "assistant", text: "Pencilled in for Wednesday." },
      { role: "user", text: "and Thursday?" },
    ]);
  });

  test("[MOM-10] past the limit, whole exchanges drop from the oldest end", () => {
    const turns = chatHistory([long("a"), long("b"), long("c"), { id: "now", said: "?", reply: null }], "now", 200);
    expect(turns).toHaveLength(4);
    expect(turns[0]).toEqual({ role: "user", text: "x".repeat(40) });
  });

  test("[MOM-10] a message not in today's list (a retry after midnight) gets the whole day", () => {
    expect(chatHistory(day, "elsewhere", 10_000)).toHaveLength(5);
  });
});
