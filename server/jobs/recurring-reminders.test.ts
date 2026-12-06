import { ActionKind, ActorKind, type Block, BlockType, Channel, NotificationStatus, ReminderStatus, Section, TimerKind } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { acceptTimer } from "../coordinator/accept.ts";
import { resolveWhen } from "../rules/when.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { addLocalDays, atLocal } from "../time.ts";
import { screenView } from "../views/screen.ts";
import { waitForJob } from "./launch.ts";

let h: TestHousehold;
const TZ = "Europe/London";
const SUN = "2026-11-01";
const MON = "2026-11-02";
const MON2 = "2026-11-09";
const MON3 = "2026-11-16";
const MON4 = "2026-11-23";
const BINS = "0 7 * * 1";
const TOM_PHONE = "1002";
const tom = () => h.rt.as({ kind: ActorKind.person, person: "tom" });
const replyTo = async (a: { messageId: string }) => (await h.rt.system("t").jobs.replyFor({ id: a.messageId }))?.text ?? "";
const timer = async (kind: TimerKind, date: string, hour: number, minute = 0) => {
  h.ports.clock.set(atLocal(date, hour, minute, TZ), true);
  await waitForJob((await acceptTimer(h.rt, kind, atLocal(date, hour, minute, TZ))).jobId);
};
const reminderBlocks = async (date: string) => (await screenView(h.rt, "tom", date)).blocks.filter((b): b is Extract<Block, { type: "reminder" }> => b.type === BlockType.reminder);
const binsMessages = () => h.ports.messenger.sent.filter((m) => m.address === TOM_PHONE && m.text === "Reminder: Put the bins out");
const reminder = async (id: string) => {
  const r = await h.rt.system("t").backlog.getReminder({ id });
  if (r === null) throw new Error("no reminder");
  return r;
};

beforeAll(async () => {
  h = await testHousehold();
  await timer(TimerKind.morningPlan, SUN, 5, 30);
  h.ports.clock.set(atLocal(SUN, 18, 0, TZ), true);
});
afterAll(async () => h.close());

describe("GT-14: the reminders router keeps a repeating reminder's cron", () => {
  test("[GT-14][CAP-10] a reminder with a cron is stored with it, at its first occurrence; a one-off has none", async () => {
    const first = resolveWhen({ cron: BINS }, h.ports.clock.now(), TZ);
    if (!first.ok) throw new Error(first.error);
    const r = await tom().backlog.remind({ text: "Put the bins out", for: ["tom"], date: first.when.date, time: first.when.time, createdVia: Channel.telegram, sourceMessage: "router:bins", cron: BINS });
    expect(r).toMatchObject({ date: MON, time: "07:00", cron: BINS, status: ReminderStatus.open });
    const once = await tom().backlog.remind({ text: "Ring the plumber", for: ["tom"], date: MON, time: "09:00", createdVia: Channel.telegram, sourceMessage: "router:once" });
    expect(once.cron).toBeNull();
    await tom().backlog.cancelReminder({ id: once.id, sourceMessage: "router:once" });
    // PRV-7: a person's export carries the cron.
    expect((await h.rt.system("t").backlog.exportPerson({ person: "tom" }))["reminders"]?.find((x) => x.id === r.id)?.cron).toBe(BINS);
    // A retried job finds it again rather than making a second.
    expect((await tom().backlog.remind({ text: "Put the bins out", for: ["tom"], date: MON, time: "07:00", createdVia: Channel.telegram, sourceMessage: "router:bins", cron: BINS })).id).toBe(r.id);
  });

  test("[GT-14][GT-2] a cron that isn't standard, or a first occurrence that isn't one of its times, is refused", async () => {
    const base = { text: "Water the plants", for: ["tom"], date: MON, time: "07:00", createdVia: Channel.telegram };
    await expect(tom().backlog.remind({ ...base, sourceMessage: "router:bad1", cron: "* 7 * * 1" })).rejects.toThrow(/give a time/);
    await expect(tom().backlog.remind({ ...base, sourceMessage: "router:bad2", cron: "@weekly" })).rejects.toThrow(/macro/);
    await expect(tom().backlog.remind({ ...base, sourceMessage: "router:bad3", cron: "0 7 * * 1 2026" })).rejects.toThrow(/five fields/);
    await expect(tom().backlog.remind({ ...base, sourceMessage: "router:bad4", cron: "0 8 * * 1" })).rejects.toThrow(/GT-14/);
    await expect(tom().backlog.remind({ ...base, time: null, sourceMessage: "router:bad5", cron: BINS })).rejects.toThrow(/GT-14/);
    expect((await h.rt.system("t").backlog.upcomingReminders({ from: SUN })).map((r) => r.text)).not.toContain("Water the plants");
  });

  test("[GT-14][PRV-1] only the house's timer moves one on, only from where it is, and only to a later one of its own times", async () => {
    const r = await tom().backlog.remind({ text: "Take the vitamins", for: ["tom"], date: MON, time: "08:00", createdVia: Channel.telegram, sourceMessage: "router:vitamins", cron: "0 8 * * *" });
    const sys = h.rt.system("t").backlog;
    const from = { date: MON, time: "08:00" };
    await expect(tom().backlog.advanceReminder({ id: r.id, from, to: { date: "2026-11-03", time: "08:00" } })).rejects.toThrow(/PRV-1/);
    await expect(sys.advanceReminder({ id: r.id, from, to: { date: "2026-11-03", time: "09:00" } })).rejects.toThrow(/GT-14/);
    await expect(sys.advanceReminder({ id: r.id, from, to: { date: SUN, time: "08:00" } })).rejects.toThrow(/GT-14/);
    expect(await sys.advanceReminder({ id: r.id, from, to: { date: "2026-11-03", time: "08:00" } })).toMatchObject({ date: "2026-11-03", time: "08:00" });
    // A step run again, from where it was: nothing moves twice.
    expect(await sys.advanceReminder({ id: r.id, from, to: { date: "2026-11-04", time: "08:00" } })).toBeNull();
    expect(await reminder(r.id)).toMatchObject({ date: "2026-11-03", time: "08:00" });
    // Done on it needs its next occurrence, which must be one of its own times; a tap on one already past changes nothing.
    await expect(tom().backlog.reminderDone({ id: r.id, sourceMessage: "router:vitamins" })).rejects.toThrow(/GT-14/);
    await expect(tom().backlog.reminderDone({ id: r.id, sourceMessage: "router:vitamins", next: { date: "2026-11-04", time: "09:00" } })).rejects.toThrow(/GT-14/);
    expect(await tom().backlog.reminderDone({ id: r.id, sourceMessage: "router:vitamins", occurrence: from, next: { date: "2026-11-04", time: "08:00" } })).toMatchObject({ date: "2026-11-03", status: ReminderStatus.open });
    // A job may close an occurrence only from the message it is handling (PRV-1), as for a one-off.
    const other = h.rt.as({ kind: ActorKind.agent, job: "j", onBehalfOf: "tom", message: "another-message" });
    await expect(other.backlog.reminderDone({ id: r.id, sourceMessage: "router:vitamins", next: { date: "2026-11-04", time: "08:00" } })).rejects.toThrow(/PRV-1/);
    // Cancelling it cancels it whole.
    expect((await tom().backlog.cancelReminder({ id: r.id, sourceMessage: "router:vitamins" })).status).toBe(ReminderStatus.cancelled);
    expect(await sys.advanceReminder({ id: r.id, from: { date: "2026-11-03", time: "08:00" }, to: { date: "2026-11-04", time: "08:00" } })).toBeNull();
    expect((await sys.repeatingReminders({ to: MON4 })).map((x) => x.id)).not.toContain(r.id);
  });
});

describe("GT-14: 'remind me every Monday at 7 to put the bins out'", () => {
  let id = "";

  test("[GT-14][CAP-10] it shows on the day before under Tomorrow, then on its Monday, and messages at 07:00 with Done and Later, once", async () => {
    id = (await reminder((await h.rt.system("t").backlog.upcomingReminders({ from: SUN })).find((r) => r.text === "Put the bins out")?.id ?? "")).id;
    await timer(TimerKind.hourlyRefresh, SUN, 19, 0);
    expect((await reminderBlocks(SUN)).find((b) => b.ref === `reminder:${id}`)?.section).toBe(Section.tomorrow);
    await timer(TimerKind.morningPlan, MON, 5, 30);
    const block = (await reminderBlocks(MON)).find((b) => b.ref === `reminder:${id}`);
    expect(block).toMatchObject({ section: Section.later, time: "07:00", title: "Put the bins out", reason: "Tom asked to be reminded at 07:00, repeating" });
    expect(block?.actions.map((a) => [a.label, a.value])).toEqual([
      ["Done", "2026-11-02T07:00"],
      ["Not now", "2026-11-02T07:00"],
    ]);
    await timer(TimerKind.reminders, MON, 6, 45);
    expect(binsMessages()).toHaveLength(0);
    await timer(TimerKind.hourlyRefresh, MON, 7, 0);
    expect(binsMessages()).toHaveLength(1);
    expect(binsMessages()[0]?.buttons.map((b) => b.label)).toEqual(["Done", "Later"]);
    // Under Now while its day lasts, like a one-off, and messaged once.
    expect((await reminderBlocks(MON)).find((b) => b.ref === `reminder:${id}`)?.section).toBe(Section.now);
    await timer(TimerKind.reminders, MON, 7, 15);
    await timer(TimerKind.reminders, MON, 21, 45);
    expect(binsMessages()).toHaveLength(1);
    expect(await reminder(id)).toMatchObject({ date: MON, time: "07:00", status: ReminderStatus.open });
  });

  test("[GT-14][CAP-10] once its day is over it moves on to next Monday, still open, and nothing is sent in between", async () => {
    await timer(TimerKind.reminders, "2026-11-03", 0, 15);
    expect(await reminder(id)).toMatchObject({ date: MON2, time: "07:00", status: ReminderStatus.open });
    for (let d = 1; d < 7; d++) await timer(TimerKind.reminders, addLocalDays(MON, d), 7, 15);
    expect(binsMessages()).toHaveLength(1);
    await timer(TimerKind.reminders, MON2, 6, 45);
    expect(binsMessages()).toHaveLength(1);
    await timer(TimerKind.hourlyRefresh, MON2, 7, 0);
    await timer(TimerKind.reminders, MON2, 7, 15);
    expect(binsMessages()).toHaveLength(2);
    expect((await reminderBlocks(MON2)).find((b) => b.ref === `reminder:${id}`)?.section).toBe(Section.now);
  });

  test("[GT-14][CAP-10] Done on one occurrence closes it only: the next is still to come, and a tap on one already past changes nothing", async () => {
    const note = (await h.rt.system("t").jobs.notifications({ statuses: Object.values(NotificationStatus) })).find((n) => n.key === `reminder:${id}:${MON2}T07:00` && n.person === "tom");
    const done = note?.actions.find((a) => a.kind === ActionKind.done);
    expect(done?.value).toBe(`${MON2}T07:00`);
    const tap = await h.tap(`reminder:${id}`, ActionKind.done, { person: "tom", channel: Channel.telegram, value: done?.value ?? "" });
    await h.wait(tap);
    expect(await replyTo(tap)).toBe("Done: Put the bins out.");
    expect(await reminder(id)).toMatchObject({ date: MON3, time: "07:00", status: ReminderStatus.open });
    expect((await reminderBlocks(MON2)).some((b) => b.ref === `reminder:${id}`)).toBe(false);
    // The same Done again (a second tap), or last week's: that one has passed, and the next stays.
    for (const value of [`${MON2}T07:00`, `${MON}T07:00`]) {
      const again = await h.tap(`reminder:${id}`, ActionKind.done, { person: "tom", channel: Channel.telegram, value });
      await h.wait(again);
      expect(await replyTo(again)).toBe("That one has passed. The next is at 07:00 Monday 16 November: Put the bins out.");
    }
    expect(await reminder(id)).toMatchObject({ date: MON3, time: "07:00", status: ReminderStatus.open });
    await timer(TimerKind.reminders, MON3, 7, 0);
    expect(binsMessages()).toHaveLength(3);
  });

  test("[GT-14][CAP-10] Delete cancels it: no occurrence comes again", async () => {
    const tap = await h.tap(`reminder:${id}`, ActionKind.cancel, { person: "tom", channel: Channel.app });
    await h.wait(tap);
    expect(await replyTo(tap)).toBe("Cancelled the 07:00 reminder today: Put the bins out.");
    expect((await reminder(id)).status).toBe(ReminderStatus.cancelled);
    for (const date of [addLocalDays(MON3, 1), MON4]) {
      await timer(TimerKind.reminders, date, 0, 15);
      await timer(TimerKind.reminders, date, 7, 0);
    }
    expect(binsMessages()).toHaveLength(3);
    expect((await reminder(id)).status).toBe(ReminderStatus.cancelled);
    expect((await h.rt.system("t").backlog.upcomingReminders({ from: MON3 })).some((r) => r.id === id)).toBe(false);
  });
});
