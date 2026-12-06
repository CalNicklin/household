import { describe, expect, test } from "vitest";
import { clampReply } from "./reply.ts";

describe("MOM-9: a reply is at most three sentences", () => {
  test("[MOM-9] a longer reply is cut to three; one asked for more is not", () => {
    expect(clampReply("One. Two. Three. Four.", false)).toBe("One. Two. Three.");
    expect(clampReply("One. Two. Three. Four.", true)).toBe("One. Two. Three. Four.");
    expect(clampReply("One. Two.", false)).toBe("One. Two.");
  });

  test("[MOM-9][RTN-1] a reply ending in a question keeps the question as its third sentence, so what they're asked is never cut", () => {
    expect(clampReply("Here's what I understood: Workout, 3 times a week. I assumed 30 minutes. A session is kept under 4 hours. Shall I save it, or is there anything to change?", false)).toBe(
      "Here's what I understood: Workout, 3 times a week. I assumed 30 minutes. Shall I save it, or is there anything to change?",
    );
  });

  test("[MOM-9] a number like 1.5 is never taken for the end of a sentence", () => {
    expect(clampReply("Changed: MTB, 1.5 hours. Changed: Run. Changed: Walk. Shall I make it 2.5 hours?", false)).toBe("Changed: MTB, 1.5 hours. Changed: Run. Shall I make it 2.5 hours?");
    expect(clampReply("It's 1.5 hours.", false)).toBe("It's 1.5 hours.");
  });
});
