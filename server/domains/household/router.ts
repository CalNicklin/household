import {
  ActorKind,
  Channel,
  type Contact,
  type ContactMetadata,
  ContactRole,
  type Mode,
  ModeKind,
  type ModelKeyStatus,
  PersonRole,
  type PersonSettings,
  zBooking,
  zBookingInput,
  zContact,
  zContactAddInput,
  zContactAddressInput,
  zContactChangeInput,
  zContactMetadataFor,
  zContactsInput,
  zDateRangeInput,
  zHouseholdSettings,
  zHouseholdSettingsPatch,
  zIdInput,
  zLoginInput,
  zMode,
  zModelKeyStatus,
  zNurseryEvent,
  zNurseryEventInput,
  zNurseryTerm,
  zPerson,
  zPersonInput,
  zPersonSettings,
  zPersonSettingsPatch,
  zResolveIdentityInput,
  zRule,
  zRuleCreateInput,
  zRuleUpdateInput,
  zSetModeRequest,
  zSetTelegramIdInput,
  zSetTelegramIdResult,
  zStoreModelKeyInput,
  zWellbeingIdea,
  zWellbeingIdeaInput,
} from "@household/contracts";
import { and, desc, eq, gt, inArray, lt, lte } from "drizzle-orm";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { DomainDb } from "../../db/index.ts";
import { iso } from "../../db/map.ts";
import { actingPerson, type Actor, actorProcedure, forbid, personProcedure, readProcedure, router, systemProcedure } from "../../trpc.ts";
import * as schema from "./schema.ts";

export type HouseholdDb = DomainDb<typeof schema>;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${scryptSync(password, salt, 32).toString("hex")}`;
}

function checkPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (salt === undefined || hash === undefined) return false;
  const candidate = scryptSync(password, salt, 32);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

const toMode = (r: typeof schema.modes.$inferSelect): Mode => ({ id: r.id, mode: r.mode, setBy: r.setBy, setAt: iso(r.setAt), startsAt: iso(r.startsAt), endsAt: iso(r.endsAt) });
const toSettings = (r: typeof schema.personSettings.$inferSelect): PersonSettings => ({
  person: r.personId,
  dailyMessageBudget: r.dailyMessageBudget,
  quietStartHour: r.quietStartHour,
  quietEndHour: r.quietEndHour,
  routing: r.routing,
  wellbeingEnabled: r.wellbeingEnabled,
  healthInScore: r.healthInScore,
});

const toModelKeyStatus = (r: typeof schema.modelKeys.$inferSelect): ModelKeyStatus => ({ last4: r.last4, changedAt: iso(r.changedAt), changedBy: r.changedBy ?? "" });

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** GT-20: a stored contact, its metadata checked against its role. */
function toContact(r: typeof schema.contacts.$inferSelect): Contact {
  return zContact.parse({ id: r.id, name: r.name, role: r.role, metadata: r.metadata });
}

/** GT-22: a role's metadata: what was given, or that role's empty metadata, checked against the role. */
function contactMetadata(role: ContactRole, given: unknown): ContactMetadata {
  if (given === undefined) return role === ContactRole.sitter ? { freeDays: [] } : {};
  const parsed = zContactMetadataFor[role].safeParse(given);
  if (!parsed.success) forbid(role === ContactRole.sitter ? "a sitter's metadata is their free days: { freeDays: ['tue', 'fri'] }" : "a contact who isn't a sitter has no metadata: send {}");
  return parsed.data;
}

/** GT-22, PRV-1: a contact is written by a person, or by a job acting for one from the message it is handling. */
function checkContactWriter(actor: Actor, sourceMessage: string | undefined): void {
  if (actingPerson(actor) === null) forbid("PRV-1: only a person can add or change a contact");
  if (actor.kind === ActorKind.agent && actor.message !== sourceMessage) forbid("PRV-1: a job can only add or change a contact from the message it is handling");
}

export function householdRouter(db: HouseholdDb) {
  /** GT-22: a contact's name is never an adult's or another contact's, so a name never means two people. */
  const nameIsFree = async (name: string, self: string | null) => {
    const adults = await db.select({ name: schema.people.name }).from(schema.people).where(eq(schema.people.role, PersonRole.adult));
    if (adults.some((a) => sameName(a.name, name))) forbid(`${name.trim()} is one of the adults here, so a contact can't have that name`);
    const others = await db.select({ id: schema.contacts.id, name: schema.contacts.name }).from(schema.contacts);
    if (others.some((c) => c.id !== self && sameName(c.name, name))) forbid(`there is already a contact called ${name.trim()}`);
  };

  return router({
    settings: readProcedure.output(zHouseholdSettings).query(async () => {
      const row = await db.query.settings.findFirst();
      if (row === undefined) throw new Error("household not seeded");
      return row;
    }),
    /** PRV-5: one setting turns message retention off completely. */
    updateSettings: personProcedure.input(zHouseholdSettingsPatch).output(zHouseholdSettings).mutation(async ({ ctx, input }) => {
      const [row] = await db.update(schema.settings).set(input).returning();
      if (row === undefined) throw new Error("household not seeded");
      ctx.publish("settings");
      return row;
    }),

    people: readProcedure.output(z.array(zPerson)).query(async () => db.select().from(schema.people)),
    adults: readProcedure.output(z.array(zPerson)).query(async () => db.select().from(schema.people).where(eq(schema.people.role, PersonRole.adult))),

    /** CH-3: a channel address maps to a person at the edge; unknown addresses return null. */
    resolveIdentity: readProcedure.input(zResolveIdentityInput).output(z.string().nullable()).query(async ({ input }) => {
      const row = await db.query.identities.findFirst({ where: and(eq(schema.identities.channel, input.channel), eq(schema.identities.address, input.address)) });
      return row?.personId ?? null;
    }),
    addressesFor: readProcedure.input(zPersonInput).output(z.array(z.object({ channel: z.string(), address: z.string() }))).query(async ({ input }) =>
      db.select({ channel: schema.identities.channel, address: schema.identities.address }).from(schema.identities).where(eq(schema.identities.personId, input.person)),
    ),
    /**
     * CH-3: an adult's Telegram user ID, set after setup by `household-telegram set` on the server. It
     * replaces any Telegram ID that adult had, and refuses an ID that is already someone else's.
     */
    setTelegramId: systemProcedure.input(zSetTelegramIdInput).output(zSetTelegramIdResult).mutation(async ({ input }) =>
      db.transaction(async (tx) => {
        const person = await tx.query.people.findFirst({ where: eq(schema.people.id, input.person) });
        if (person?.role !== PersonRole.adult) forbid(`${input.person} is not one of the adults`);
        const taken = await tx.query.identities.findFirst({ where: and(eq(schema.identities.channel, Channel.telegram), eq(schema.identities.address, input.telegram)) });
        if (taken !== undefined && taken.personId !== input.person) forbid(`that Telegram ID is already ${taken.personId}'s`);
        const old = await tx.delete(schema.identities).where(and(eq(schema.identities.personId, input.person), eq(schema.identities.channel, Channel.telegram))).returning({ address: schema.identities.address });
        await tx.insert(schema.identities).values({ personId: input.person, channel: Channel.telegram, address: input.telegram });
        return { person: input.person, telegram: input.telegram, replaced: old.map((r) => r.address).filter((a) => a !== input.telegram) };
      }),
    ),
    /** PRV-8: everyone the app may ever message: the household's adults and the named sitters (sitter-role contacts only). */
    allowedRecipients: readProcedure.output(z.array(z.object({ channel: z.string(), address: z.string() }))).query(async () => [
      ...(await db.select({ channel: schema.identities.channel, address: schema.identities.address }).from(schema.identities)),
      ...(await db
        .select({ channel: schema.contactIdentities.channel, address: schema.contactIdentities.address })
        .from(schema.contactIdentities)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.contactIdentities.contactId))
        .where(eq(schema.contacts.role, ContactRole.sitter))),
    ]),
    login: readProcedure.input(zLoginInput).output(z.string().nullable()).query(async ({ input }) => {
      const row = await db.query.logins.findFirst({ where: eq(schema.logins.username, input.username) });
      if (row === undefined || !checkPassword(input.password, row.passwordHash)) return null;
      return row.personId;
    }),

    personSettings: readProcedure.input(zPersonInput).output(zPersonSettings).query(async ({ input }) => {
      const row = await db.query.personSettings.findFirst({ where: eq(schema.personSettings.personId, input.person) });
      if (row === undefined) forbid(`no settings for ${input.person}`);
      return toSettings(row);
    }),
    /** PRO-7 / CH-7 / WB-6: each of us changes our own settings. */
    updateMySettings: personProcedure.input(zPersonSettingsPatch).output(zPersonSettings).mutation(async ({ ctx, input }) => {
      const [row] = await db.update(schema.personSettings).set(input).where(eq(schema.personSettings.personId, ctx.actor.person)).returning();
      if (row === undefined) forbid("no settings");
      ctx.publish("settings");
      return toSettings(row);
    }),

    /** MOM-1/3/4: one mode for the whole house; it ends at `endsAt` (midnight unless extended). */
    activeMode: readProcedure.output(zMode.nullable()).query(async ({ ctx }) => {
      const row = await db.query.modes.findFirst({ where: and(lte(schema.modes.startsAt, ctx.now), gt(schema.modes.endsAt, ctx.now)), orderBy: desc(schema.modes.setAt) });
      return row === undefined ? null : toMode(row);
    }),
    /** HOU-156: every mode in effect at some point in the range, including those set ahead. */
    modesBetween: readProcedure.input(zDateRangeInput).output(z.array(zMode)).query(async ({ input }) => {
      const rows = await db.select().from(schema.modes).where(and(lt(schema.modes.startsAt, new Date(input.to)), gt(schema.modes.endsAt, new Date(input.from)), gt(schema.modes.endsAt, schema.modes.startsAt)));
      return rows.map(toMode);
    }),
    /**
     * MOM-3/4, HOU-156: a mode starts now, or at a later `startsAt` ("we're away this weekend"). It
     * replaces only its own span: a mode on when it starts carries on after it if it was set ahead,
     * or if this one is; a mode set for now ends there, as it always did. Modes set ahead inside the
     * span start when it ends, or go if they end inside it. `normal` only clears the span.
     */
    setMode: actorProcedure.input(zSetModeRequest).output(zMode).mutation(async ({ ctx, input }) => {
      const by = actingPerson(ctx.actor);
      if (by === null) forbid("a mode is set by a person");
      const asked = input.startsAt === undefined ? null : new Date(input.startsAt);
      const ahead = asked !== null && asked > ctx.now;
      const start = ahead ? asked : ctx.now;
      const end = new Date(input.endsAt);
      if (input.mode !== ModeKind.normal && end <= start) forbid("a mode ends after it starts");
      const row = await db.transaction(async (tx) => {
        const m = schema.modes;
        const inEffect = and(lte(m.startsAt, start), gt(m.endsAt, start));
        // Set ahead, it replaces only the days it covers: what was on before it carries on after it.
        // Set now, it ends what is on, as it always did, except the later days of a mode set ahead
        // ("we're away this weekend", then "slow day" on the Saturday leaves Sunday away).
        const after = (await tx.select().from(m).where(and(inEffect, gt(m.endsAt, end)))).filter((r) => ahead || r.startsAt > r.setAt);
        const resumes = after.map((r) => ({ mode: r.mode, setBy: r.setBy, setAt: r.setAt, startsAt: end, endsAt: r.endsAt }));
        await tx.update(m).set({ endsAt: start }).where(inEffect);
        if (resumes.length > 0) await tx.insert(m).values(resumes);
        if (end > start) {
          await tx.update(m).set({ endsAt: m.startsAt }).where(and(gt(m.startsAt, start), lt(m.startsAt, end), lte(m.endsAt, end)));
          await tx.update(m).set({ startsAt: end }).where(and(gt(m.startsAt, start), lt(m.startsAt, end), gt(m.endsAt, end)));
        }
        const [inserted] = await tx.insert(m).values({ mode: input.mode, setBy: by, setAt: ctx.now, startsAt: start, endsAt: input.mode === ModeKind.normal ? start : end }).returning();
        return inserted;
      });
      if (row === undefined) throw new Error("insert failed");
      ctx.publish("mode");
      return toMode(row);
    }),

    /** Rules are written by a person. A job can read them but never create, change or delete them (PRV-1). */
    rules: readProcedure.output(z.array(zRule)).query(async () => (await db.select().from(schema.rules)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }))),
    createRule: personProcedure.input(zRuleCreateInput).output(zRule).mutation(async ({ ctx, input }) => {
      const [row] = await db.insert(schema.rules).values({ kind: input.spec.kind, spec: input.spec, createdBy: ctx.actor.person, createdAt: ctx.now }).returning();
      if (row === undefined) throw new Error("insert failed");
      ctx.publish("plan");
      return { ...row, createdAt: iso(row.createdAt) };
    }),
    updateRule: personProcedure.input(zRuleUpdateInput).output(zRule).mutation(async ({ ctx, input }) => {
      const [row] = await db.update(schema.rules).set({ spec: input.spec, kind: input.spec.kind }).where(eq(schema.rules.id, input.id)).returning();
      if (row === undefined) forbid("no such rule");
      ctx.publish("plan");
      return { ...row, createdAt: iso(row.createdAt) };
    }),
    deleteRule: personProcedure.input(zIdInput).mutation(async ({ ctx, input }) => {
      await db.delete(schema.rules).where(eq(schema.rules.id, input.id));
      ctx.publish("plan");
    }),

    nurseryTerms: readProcedure.output(z.array(zNurseryTerm)).query(async () => db.select().from(schema.nurseryTerms)),
    nurseryEvents: readProcedure.output(z.array(zNurseryEvent)).query(async () => db.select().from(schema.nurseryEvents)),
    addNurseryEvent: personProcedure.input(zNurseryEventInput).output(zNurseryEvent).mutation(async ({ ctx, input }) => {
      const [row] = await db.insert(schema.nurseryEvents).values(input).returning();
      if (row === undefined) throw new Error("insert failed");
      ctx.publish("plan");
      return row;
    }),

    /** GT-21: the people outside the house we know by name, all of them or one role's. Never their identities. */
    contacts: readProcedure
      .input(zContactsInput)
      .output(z.array(zContact))
      .query(async ({ input }) => (await db.select().from(schema.contacts).where(input?.role === undefined ? undefined : eq(schema.contacts.role, input.role))).map(toContact)),
    /** PRV-8: a sitter's address on a channel, by name; null for anyone else. Only a sitter-role contact is ever messaged. */
    contactAddress: readProcedure
      .input(zContactAddressInput)
      .output(z.string().nullable())
      .query(async ({ input }) => {
        const rows = await db.query.contacts.findMany({ where: eq(schema.contacts.role, ContactRole.sitter), with: { identities: true } });
        const contact = rows.find((r) => sameName(r.name, input.name));
        return contact?.identities.find((i) => i.channel === input.channel)?.address ?? null;
      }),
    /** PRO-2: who is booked for which day, all bookings or those of one role's contacts. */
    bookings: readProcedure
      .input(zContactsInput)
      .output(z.array(zBooking))
      .query(async ({ input }) =>
        (await db.query.bookings.findMany({ with: { contact: true } }))
          .filter((b) => input?.role === undefined || b.contact.role === input.role)
          .map((b) => ({ id: b.id, contactId: b.contactId, contact: b.contact.name, date: b.date, recordedBy: b.recordedBy })),
      ),
    /** PRO-2: "Hannah's doing Thursday" — recording a booking a person told us about. Only a named sitter is booked. */
    recordBooking: actorProcedure.input(zBookingInput).output(zBooking).mutation(async ({ ctx, input }) => {
      const by = actingPerson(ctx.actor);
      if (by === null) forbid("a booking is recorded for a person");
      const contact = (await db.select().from(schema.contacts).where(eq(schema.contacts.role, ContactRole.sitter))).find((c) => sameName(c.name, input.contact));
      if (contact === undefined) forbid(`${input.contact} is not a named sitter`);
      const existing = await db.query.bookings.findFirst({ where: and(eq(schema.bookings.contactId, contact.id), eq(schema.bookings.date, input.date)) });
      const row = existing ?? (await db.insert(schema.bookings).values({ contactId: contact.id, date: input.date, recordedBy: by, createdAt: ctx.now }).returning())[0];
      if (row === undefined) throw new Error("insert failed");
      ctx.publish("plan");
      return { id: row.id, contactId: contact.id, contact: contact.name, date: row.date, recordedBy: row.recordedBy };
    }),
    /**
     * GT-22: a person adds someone they told us about ("Hannah's a babysitter, she's free Tuesdays"); a
     * job only from the message it is handling (PRV-1). Never an identity (PRV-8): those come only from
     * the seed or Settings. A name like an adult's is refused, so a name never means two people.
     */
    addContact: actorProcedure.input(zContactAddInput).output(zContact).mutation(async ({ ctx, input }) => {
      checkContactWriter(ctx.actor, input.sourceMessage);
      await nameIsFree(input.name, null);
      const [row] = await db.insert(schema.contacts).values({ name: input.name, role: input.role, metadata: input.metadata }).returning();
      if (row === undefined) throw new Error("insert failed");
      ctx.publish("plan");
      return toContact(row);
    }),
    /** GT-22: a change to a contact's name, role or metadata, as for adding one. Never their identities. */
    changeContact: actorProcedure.input(zContactChangeInput).output(zContact).mutation(async ({ ctx, input }) => {
      checkContactWriter(ctx.actor, input.sourceMessage);
      const current = await db.query.contacts.findFirst({ where: eq(schema.contacts.id, input.id) });
      if (current === undefined) forbid(`no contact ${input.id}`);
      if (input.name !== undefined) await nameIsFree(input.name, current.id);
      const role = input.role ?? current.role;
      const metadata = contactMetadata(role, input.metadata ?? (role === current.role ? current.metadata : undefined));
      const [row] = await db
        .update(schema.contacts)
        .set({ name: input.name ?? current.name, role, metadata })
        .where(eq(schema.contacts.id, current.id))
        .returning();
      if (row === undefined) forbid(`no contact ${input.id}`);
      ctx.publish("plan");
      return toContact(row);
    }),

    wellbeingIdeas: readProcedure.output(z.array(zWellbeingIdea)).query(async () => db.select().from(schema.wellbeingIdeas)),
    addWellbeingIdea: personProcedure.input(zWellbeingIdeaInput).output(zWellbeingIdea).mutation(async ({ ctx, input }) => {
      const [row] = await db.insert(schema.wellbeingIdeas).values({ text: input.text, createdBy: ctx.actor.person }).returning();
      if (row === undefined) throw new Error("insert failed");
      return row;
    }),
    removeWellbeingIdea: personProcedure.input(zIdInput).mutation(async ({ input }) => {
      await db.delete(schema.wellbeingIdeas).where(eq(schema.wellbeingIdeas.id, input.id));
    }),

    /** PLT-12: when the key set in the app was last changed, and by whom. Never the key. */
    modelKeyStatus: readProcedure.output(zModelKeyStatus.nullable()).query(async () => {
      const row = await db.query.modelKeys.findFirst();
      return row === undefined ? null : toModelKeyStatus(row);
    }),
    /** PLT-12: the sealed key, for the job that opens it with the server's storage key. Only the system reads it. */
    sealedModelKey: systemProcedure.output(z.string().nullable()).query(async () => (await db.query.modelKeys.findFirst())?.sealed ?? null),
    /** PLT-12: an adult replaces the house's AI provider key. It arrives sealed; this domain never sees it in plain text. */
    storeModelKey: personProcedure
      .input(zStoreModelKeyInput)
      .output(zModelKeyStatus)
      .mutation(async ({ ctx, input }) => {
        const person = await db.query.people.findFirst({ where: eq(schema.people.id, ctx.actor.person) });
        if (person?.role !== PersonRole.adult) forbid("PLT-12: only an adult can change the house's AI key");
        const house = await db.query.settings.findFirst();
        if (house === undefined) throw new Error("household not seeded");
        const row = { household: house.household, sealed: input.sealed, last4: input.last4, changedBy: person.id, changedAt: ctx.now };
        const [saved] = await db
          .insert(schema.modelKeys)
          .values(row)
          .onConflictDoUpdate({ target: schema.modelKeys.household, set: { sealed: row.sealed, last4: row.last4, changedBy: row.changedBy, changedAt: row.changedAt } })
          .returning();
        if (saved === undefined) throw new Error("model key not saved");
        ctx.publish("settings");
        return toModelKeyStatus(saved);
      }),

    tagHints: readProcedure.output(z.array(z.object({ word: z.string(), tag: z.string() }))).query(async () => db.select({ word: schema.tagHints.word, tag: schema.tagHints.tag }).from(schema.tagHints)),

    exportPerson: systemProcedure.input(zPersonInput).query(async ({ input }) => ({
      person: await db.query.people.findFirst({ where: eq(schema.people.id, input.person) }),
      identities: await db.select().from(schema.identities).where(eq(schema.identities.personId, input.person)),
      settings: await db.query.personSettings.findFirst({ where: eq(schema.personSettings.personId, input.person) }),
      modes: (await db.select().from(schema.modes).where(eq(schema.modes.setBy, input.person))).map(toMode),
      rules: await db.select().from(schema.rules).where(eq(schema.rules.createdBy, input.person)),
      wellbeingIdeas: await db.select().from(schema.wellbeingIdeas).where(eq(schema.wellbeingIdeas.createdBy, input.person)),
      // GT-21: the bookings they recorded, with whom; deletePerson forgets them.
      bookings: (await db.query.bookings.findMany({ where: eq(schema.bookings.recordedBy, input.person), with: { contact: true } })).map((b) => ({ contact: b.contact.name, date: b.date, createdAt: iso(b.createdAt) })),
      // PLT-12: that they changed the house's AI key, and when; never the key itself.
      modelKeyChanges: (await db.select().from(schema.modelKeys).where(eq(schema.modelKeys.changedBy, input.person))).map(toModelKeyStatus),
    })),
    /** PRV-7: forget a person's own records; the person row itself stays so the house still works. */
    deletePerson: systemProcedure.input(zPersonInput).mutation(async ({ ctx, input }) => {
      if (ctx.actor.kind !== ActorKind.system) forbid("system only");
      await db.delete(schema.modes).where(eq(schema.modes.setBy, input.person));
      await db.delete(schema.wellbeingIdeas).where(eq(schema.wellbeingIdeas.createdBy, input.person));
      await db.delete(schema.bookings).where(eq(schema.bookings.recordedBy, input.person));
      const ruleIds = (await db.select({ id: schema.rules.id }).from(schema.rules).where(eq(schema.rules.createdBy, input.person))).map((r) => r.id);
      if (ruleIds.length > 0) await db.delete(schema.rules).where(inArray(schema.rules.id, ruleIds));
      await db.update(schema.nurseryEvents).set({ coveredBy: null }).where(eq(schema.nurseryEvents.coveredBy, input.person));
      // PLT-12: the house keeps its AI key; only who changed it is forgotten.
      await db.update(schema.modelKeys).set({ changedBy: null }).where(eq(schema.modelKeys.changedBy, input.person));
    }),
  });
}
