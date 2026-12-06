import { randomBytes } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ContactRole, Domain, Weekday } from "@household/contracts";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { z } from "zod";
import { describe, expect, inject, test } from "vitest";
import { closePool, connectDomain, databaseName, dropDatabases, ensureDatabase, migrateDomain, migrationsFolder } from "../../db/index.ts";
import * as schema from "./schema.ts";

const zJournal = z.object({ entries: z.array(z.object({ idx: z.number(), when: z.number(), tag: z.string() }).loose()) }).loose();

/** The household migrations as they were before contacts (up to and including `lastTag`), in a folder of their own. */
function migrationsUpTo(lastTag: string): string {
  const from = migrationsFolder(Domain.household);
  const journal = zJournal.parse(JSON.parse(readFileSync(path.join(from, "meta", "_journal.json"), "utf8")));
  const last = journal.entries.findIndex((e) => e.tag === lastTag);
  if (last < 0) throw new Error(`no migration ${lastTag}`);
  const entries = journal.entries.slice(0, last + 1);
  const dir = mkdtempSync(path.join(tmpdir(), "household-migrations-"));
  mkdirSync(path.join(dir, "meta"));
  writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const e of entries) copyFileSync(path.join(from, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

describe("GT-20: the contacts migration", () => {
  test("[GT-20] copies every sitter, their identities and bookings into contacts with the sitter role, keeping ids, and drops the old tables", async () => {
    const url = inject("databaseUrl");
    const prefix = `m${inject("runId")}${randomBytes(3).toString("hex")}`;
    await ensureDatabase(url, databaseName(prefix, Domain.household));
    const db = connectDomain(url, prefix, Domain.household, schema);
    const before = migrationsUpTo("0002_model-key");
    try {
      await migrate(db, { migrationsFolder: before });
      await db.execute(sql`insert into people (id, name, role) values ('tom', 'Tom', 'adult')`);
      await db.execute(sql`insert into sitters (id, name, known_free_days) values ('s-jess', 'Jess', '{tue,fri}'), ('s-marta', 'Marta', '{}')`);
      await db.execute(sql`insert into sitter_identities (id, sitter_id, channel, address) values ('i-jess', 's-jess', 'telegram', '2001')`);
      await db.execute(sql`insert into sitter_bookings (id, sitter_id, date, recorded_by) values ('b-jess', 's-jess', '2026-11-03', 'tom')`);

      await migrateDomain(db, Domain.household);

      const contacts = await db.query.contacts.findMany({ with: { identities: true, bookings: true }, orderBy: schema.contacts.name });
      expect(contacts).toEqual([
        {
          id: "s-jess",
          name: "Jess",
          role: ContactRole.sitter,
          metadata: { freeDays: [Weekday.tue, Weekday.fri] },
          identities: [{ id: "i-jess", contactId: "s-jess", channel: "telegram", address: "2001" }],
          bookings: [expect.objectContaining({ id: "b-jess", contactId: "s-jess", date: "2026-11-03", recordedBy: "tom" })],
        },
        { id: "s-marta", name: "Marta", role: ContactRole.sitter, metadata: { freeDays: [] }, identities: [], bookings: [] },
      ]);
      const left = await db.execute<{ name: string }>(sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_name like 'sitter%'`);
      expect(left.rows).toEqual([]);
    } finally {
      rmSync(before, { recursive: true, force: true });
      await closePool(db.$client);
      await dropDatabases(url, prefix);
    }
  });
});
