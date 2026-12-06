CREATE TABLE "bookings" (
	"id" text PRIMARY KEY NOT NULL,
	"contact_id" text NOT NULL,
	"date" date NOT NULL,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contact_identities" (
	"id" text PRIMARY KEY NOT NULL,
	"contact_id" text NOT NULL,
	"channel" text NOT NULL,
	"address" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"metadata" jsonb NOT NULL,
	CONSTRAINT "contacts_name_unique" UNIQUE("name")
);
--> statement-breakpoint
-- GT-20: every sitter becomes a sitter-role contact with the same id, so their identities and bookings keep pointing at them.
INSERT INTO "contacts" ("id", "name", "role", "metadata") SELECT "id", "name", 'sitter', jsonb_build_object('freeDays', to_jsonb("known_free_days")) FROM "sitters";--> statement-breakpoint
INSERT INTO "contact_identities" ("id", "contact_id", "channel", "address") SELECT "id", "sitter_id", "channel", "address" FROM "sitter_identities";--> statement-breakpoint
INSERT INTO "bookings" ("id", "contact_id", "date", "recorded_by", "created_at") SELECT "id", "sitter_id", "date", "recorded_by", "created_at" FROM "sitter_bookings";--> statement-breakpoint
DROP TABLE "sitter_bookings" CASCADE;--> statement-breakpoint
DROP TABLE "sitter_identities" CASCADE;--> statement-breakpoint
DROP TABLE "sitters" CASCADE;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_recorded_by_people_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."people"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_identities" ADD CONSTRAINT "contact_identities_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;