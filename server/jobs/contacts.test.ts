import { ActorKind, Channel, ContactRole, HandlerKind, Weekday, zContactAddInput, zContactChangeInput } from "@household/contracts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { messageSitter } from "../notify/notify.ts";
import { testHousehold, type TestHousehold } from "../testing/household.ts";
import { agentTools } from "../testing/tools.ts";

let h: TestHousehold;
beforeAll(async () => {
  h = await testHousehold({ jobs: false });
});
afterAll(async () => h.close());

const person = (p = "priya") => h.rt.as({ kind: ActorKind.person, person: p }).household;
const job = (message: string, onBehalfOf: string | null = "priya") => h.rt.as({ kind: ActorKind.agent, job: "j-contacts", onBehalfOf, message }).household;
const read = () => h.rt.system("t").household;
const byName = async (name: string) => (await read().contacts()).find((c) => c.name === name);

describe("GT-20/21: the practice sitters are contacts with the sitter role", () => {
  test("[GT-21] the seed's sitters are sitter-role contacts with their free days, and the babysitter rule's reads see them", async () => {
    const sitters = await read().contacts({ role: ContactRole.sitter });
    expect(sitters.map((s) => ({ name: s.name, role: s.role, metadata: s.metadata }))).toEqual([
      { name: "Jess", role: ContactRole.sitter, metadata: { freeDays: [Weekday.tue, Weekday.fri] } },
      { name: "Marta", role: ContactRole.sitter, metadata: { freeDays: [] } },
    ]);
    expect(await read().contacts({ role: ContactRole.other })).toEqual([]);
    expect(await read().contactAddress({ name: "jess", channel: Channel.telegram })).toBe("2001");
  });
});

describe("GT-22: a contact is added or changed by a person, never with an identity", () => {
  test("[GT-22] a person adds a contact with their role's metadata; it has no identity, so it can't be messaged (PRV-8)", async () => {
    const hannah = await person().addContact({ name: " Hannah ", role: ContactRole.sitter, metadata: { freeDays: [Weekday.tue] } });
    expect(hannah).toMatchObject({ name: "Hannah", role: ContactRole.sitter, metadata: { freeDays: [Weekday.tue] } });
    expect((await read().contacts({ role: ContactRole.sitter })).map((c) => c.name)).toContain("Hannah");
    expect(await read().contactAddress({ name: "Hannah", channel: Channel.telegram })).toBeNull();
    const plumber = await person("tom").addContact({ name: "Dave", role: ContactRole.other, metadata: {} });
    expect(plumber).toMatchObject({ name: "Dave", role: ContactRole.other, metadata: {} });
    expect((await read().contacts({ role: ContactRole.sitter })).map((c) => c.name)).not.toContain("Dave");
  });

  test("[GT-22] a job adds one only for a person and from the message it is handling; the system never does (PRV-1)", async () => {
    const added = await job("m-sam").addContact({ name: "Sam", role: ContactRole.other, metadata: {}, sourceMessage: "m-sam" });
    expect(added.name).toBe("Sam");
    await expect(job("m-ali").addContact({ name: "Ali", role: ContactRole.other, metadata: {}, sourceMessage: "another-message" })).rejects.toThrow(/PRV-1: a job can only add or change a contact from the message it is handling/);
    await expect(job("m-ali").addContact({ name: "Ali", role: ContactRole.other, metadata: {} })).rejects.toThrow(/PRV-1/);
    await expect(job("m-ali", null).addContact({ name: "Ali", role: ContactRole.other, metadata: {}, sourceMessage: "m-ali" })).rejects.toThrow(/PRV-1: only a person/);
    await expect(read().addContact({ name: "Ali", role: ContactRole.other, metadata: {} })).rejects.toThrow(/needs a person/);
    await expect(job("m-sam").changeContact({ id: added.id, name: "Samira", sourceMessage: "another-message" })).rejects.toThrow(/PRV-1/);
    await expect(read().changeContact({ id: added.id, name: "Samira" })).rejects.toThrow(/needs a person/);
    expect(await byName("Ali")).toBeUndefined();
    expect((await byName("Sam"))?.name).toBe("Sam");
  });

  test("[GT-22] a contact named like an adult is refused, whatever the case, so a name never means two people", async () => {
    await expect(person().addContact({ name: "tom", role: ContactRole.sitter, metadata: { freeDays: [] } })).rejects.toThrow("tom is one of the adults here, so a contact can't have that name");
    await expect(person().addContact({ name: " PRIYA ", role: ContactRole.other, metadata: {} })).rejects.toThrow(/PRIYA is one of the adults here/);
    await expect(person().addContact({ name: "jess", role: ContactRole.other, metadata: {} })).rejects.toThrow("there is already a contact called jess");
    const marta = await byName("Marta");
    if (marta === undefined) throw new Error("Marta is seeded");
    await expect(person().changeContact({ id: marta.id, name: "Tom" })).rejects.toThrow(/Tom is one of the adults here/);
    expect((await byName("Marta"))?.name).toBe("Marta");
  });

  test("[GT-22] metadata is checked against the role it ends up with; a new role with none starts empty", async () => {
    // The router's own input schema: a role's metadata is checked with it before anything is written.
    expect(zContactAddInput.safeParse({ name: "Kim", role: ContactRole.sitter, metadata: {} }).success).toBe(false);
    expect(zContactAddInput.safeParse({ name: "Kim", role: ContactRole.other, metadata: { freeDays: [Weekday.mon] } }).success).toBe(false);
    expect(zContactAddInput.safeParse({ name: "", role: ContactRole.other, metadata: {} }).success).toBe(false);
    const kim = await person().addContact({ name: "Kim", role: ContactRole.other, metadata: {} });
    const sitter = await person().changeContact({ id: kim.id, role: ContactRole.sitter });
    expect(sitter).toMatchObject({ name: "Kim", role: ContactRole.sitter, metadata: { freeDays: [] } });
    const freeDays = await person().changeContact({ id: kim.id, metadata: { freeDays: [Weekday.sat] } });
    expect(freeDays.metadata).toEqual({ freeDays: [Weekday.sat] });
    await expect(person().changeContact({ id: kim.id, metadata: {} })).rejects.toThrow(/a sitter's metadata is their free days/);
    const renamed = await person().changeContact({ id: kim.id, name: "Kimberley" });
    expect(renamed).toMatchObject({ name: "Kimberley", role: ContactRole.sitter, metadata: { freeDays: [Weekday.sat] } });
    const other = await person().changeContact({ id: kim.id, role: ContactRole.other });
    expect(other).toMatchObject({ role: ContactRole.other, metadata: {} });
    await expect(person().changeContact({ id: kim.id, role: ContactRole.other, metadata: { freeDays: [] } })).rejects.toThrow(/has no metadata/);
    await expect(person().changeContact({ id: "nobody", name: "X" })).rejects.toThrow("no contact nobody");
  });

  test("[GT-22] adding or changing a contact never adds or changes an identity: those come only from the seed or Settings", async () => {
    expect(Object.keys(zContactChangeInput.shape).sort()).toEqual(["id", "metadata", "name", "role", "sourceMessage"]);
    const before = await read().allowedRecipients();
    const jess = await byName("Jess");
    if (jess === undefined) throw new Error("Jess is seeded");
    await person().changeContact({ id: jess.id, name: "Jessica" });
    await person().addContact({ name: "Rowan", role: ContactRole.sitter, metadata: { freeDays: [] } });
    expect(await read().allowedRecipients()).toEqual(before);
    expect(await read().contactAddress({ name: "Jessica", channel: Channel.telegram })).toBe("2001");
    await person().changeContact({ id: jess.id, name: "Jess" });
  });
});

describe("GT-21/23, PRV-8: only a sitter-role contact may be messaged", () => {
  test("[PRV-8] an identity of a contact who isn't a sitter is not an allowed recipient, and messaging them is refused", async () => {
    const marta = await byName("Marta");
    if (marta === undefined) throw new Error("Marta is seeded");
    const allowed = async () => (await read().allowedRecipients()).filter((a) => a.channel === Channel.telegram).map((a) => a.address);
    expect(await allowed()).toEqual(expect.arrayContaining(["1001", "1002", "2001", "2002"]));
    await person().changeContact({ id: marta.id, role: ContactRole.other });
    expect(await allowed()).toContain("2001");
    expect(await allowed()).not.toContain("2002");
    expect(await read().contactAddress({ name: "Marta", channel: Channel.telegram })).toBeNull();
    await expect(messageSitter(h.rt, "Marta", "hi")).rejects.toThrow(/PRV-8/);
    expect(h.ports.messenger.sent.some((m) => m.address === "2002")).toBe(false);
    await person().changeContact({ id: marta.id, role: ContactRole.sitter });
    expect(await allowed()).toContain("2002");
  });

  test("[PRO-2] a booking is recorded only for a named sitter, and lists by role", async () => {
    const booked = await job("m-book", "tom").recordBooking({ contact: "jess", date: "2026-11-20" });
    expect(booked).toMatchObject({ contact: "Jess", date: "2026-11-20", recordedBy: "tom" });
    expect((await read().bookings({ role: ContactRole.sitter })).map((b) => b.date)).toContain("2026-11-20");
    await expect(person().recordBooking({ contact: "Dave", date: "2026-11-21" })).rejects.toThrow("Dave is not a named sitter");
    await expect(read().recordBooking({ contact: "Jess", date: "2026-11-21" })).rejects.toThrow(/needs a person/);
  });
});

describe("GT-22: a name the house doesn't know is asked about, never added as a guess", () => {
  test("[GT-22] adding a contact by name alone (or with no free days) adds no one and asks who they are; with a role it adds them", async () => {
    const { call } = await agentTools(h.rt, "priya", { job: "job-unknown", message: "msg-unknown" });
    const alone = await call("add", { kind: HandlerKind.contact, items: [{ text: "Zara" }] });
    expect(alone.done).toEqual([]);
    expect(alone.say).toBe("I don't know who Zara is yet, so I haven't added them. Is Zara a babysitter (and which days are they usually free), or someone else?");
    expect(alone.asked).toBe("Is Zara a babysitter (and which days are they usually free), or someone else?");
    expect(await byName("Zara")).toBeUndefined();
    // No free days is nothing said either.
    expect((await call("add", { kind: HandlerKind.contact, items: [{ text: "Zara", attrs: { freeDays: [] } }] })).done).toEqual([]);
    expect(await byName("Zara")).toBeUndefined();
    // One said with a role is added beside one that wasn't; the ask names only the unknown one.
    const mixed = await call("add", { kind: HandlerKind.contact, items: [{ text: "Zara" }, { text: "Ola", attrs: { role: ContactRole.sitter } }] });
    expect(mixed.done.map((d) => d.what)).toEqual(["Ola"]);
    expect(mixed.asked).toBe("Is Zara a babysitter (and which days are they usually free), or someone else?");
    expect(await byName("Zara")).toBeUndefined();
    expect(await byName("Ola")).toMatchObject({ role: ContactRole.sitter });
    // Free days alone say they babysit.
    await call("add", { kind: HandlerKind.contact, items: [{ text: "Zara", attrs: { freeDays: [Weekday.mon] } }] });
    expect(await byName("Zara")).toMatchObject({ role: ContactRole.sitter, metadata: { freeDays: [Weekday.mon] } });
  });
});
