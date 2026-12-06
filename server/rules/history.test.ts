import { describe, expect, test } from "vitest";
import { ActionKind, HandlerKind } from "@household/contracts";
import { chatHistory, notKept, shownInChat } from "./history.ts";

const day = [
  { id: "m1", said: "Schedule bike rides twice a week", reply: "Here's what I understood: Bike ride, twice a week. Shall I save it?" },
  { id: "m2", said: "No three times not 2!!!", reply: "Which routine should be three times a week?" },
  { id: "m3", said: "Bike!!!", reply: null },
];

const tap = (action: ActionKind, toolCalls: { tool: string; kind?: string; input: unknown }[] = []) => ({ tap: true, action, job: { toolCalls } });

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
    expect(chatHistory([{ id: "s", said: "book Wednesday", reply: null }, { id: "t", said: null, reply: "Pencilled in for Wednesday." }, { id: "q", said: "and Thursday?", reply: null }, { id: "now", said: "hi", reply: null }], "now", 10_000)).toEqual([
      { role: "user", text: "book Wednesday" },
      { role: "assistant", text: "Pencilled in for Wednesday." },
      { role: "user", text: "and Thursday?" },
    ]);
  });

  test("[MOM-10] past the limit, whole exchanges drop from the oldest end", () => {
    const turns = chatHistory([long("a"), long("b"), long("c"), { id: "now", said: "?", reply: null }], "now", 200);
    expect(turns).toHaveLength(4);
    expect(turns[0]).toEqual({ role: "user", text: "x".repeat(40) });
  });

  test("[MOM-10] a message not in today's list (a retry after midnight) gets nothing: its day is over", () => {
    expect(chatHistory(day, "elsewhere", 10_000)).toEqual([]);
  });

  test("[MOM-10] turns alternate and start with the person: a leading reply drops, neighbours of one side join", () => {
    expect(chatHistory([{ id: "t", said: null, reply: "Pencilled in." }, { id: "a", said: "milk", reply: null }, { id: "b", said: "and eggs", reply: "Both on the list." }, { id: "c", said: null, reply: "Moved to Friday." }, { id: "now", said: "thanks", reply: null }], "now", 10_000)).toEqual([
      { role: "user", text: "milk\n\nand eggs" },
      { role: "assistant", text: "Both on the list.\n\nMoved to Friday." },
    ]);
  });

  test("[MOM-10] with messages not kept (PRV-5), the house's replies still reach the model, after a stand-in for what was said", () => {
    expect(chatHistory([{ id: "a", said: notKept, reply: "Which routine should be three times a week?" }, { id: "now", said: notKept, reply: null }], "now", 10_000)).toEqual([
      { role: "user", text: notKept },
      { role: "assistant", text: "Which routine should be three times a week?" },
    ]);
  });

  test("[MOM-10] the model reads the taps the chat shows and no others", () => {
    expect(shownInChat({ tap: false, action: null, job: null })).toBe(true);
    expect(shownInChat(tap(ActionKind.accept))).toBe(true);
    expect(shownInChat(tap(ActionKind.retime))).toBe(true);
    expect(shownInChat(tap(ActionKind.cancel))).toBe(true);
    expect(shownInChat(tap(ActionKind.done, [{ tool: "tap", kind: "card", input: { ref: "backlog:b1" } }]))).toBe(true);
    expect(shownInChat(tap(ActionKind.done, [{ tool: "tap", kind: "reminder", input: { ref: "reminder:r1" } }]))).toBe(false);
    expect(shownInChat(tap(ActionKind.notToday))).toBe(false);
    expect(shownInChat(tap(ActionKind.snooze))).toBe(false);
  });
});

describe("GT-19: the chat reads a tool call's kind, never an old tool name", () => {
  test("[GT-19][HOU-179] a Done on a card shows when its call's kind is card and its ref a backlog item; an untyped call never does", () => {
    expect(shownInChat(tap(ActionKind.done, [{ tool: "tap", kind: HandlerKind.card, input: { ref: "backlog:1" } }]))).toBe(true);
    expect(shownInChat(tap(ActionKind.done, [{ tool: "tap", kind: HandlerKind.card, input: { ref: "event:1" } }]))).toBe(false);
    expect(shownInChat(tap(ActionKind.done, [{ tool: "respond", input: { ref: "backlog:1" } }]))).toBe(false);
  });
});
