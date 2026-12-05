CREATE TABLE "routines" (
	"id" text PRIMARY KEY NOT NULL,
	"owner" text NOT NULL,
	"title" text NOT NULL,
	"times_per_week" integer NOT NULL,
	"minutes" integer NOT NULL,
	"conditions" text[] DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"created_via" text NOT NULL,
	"source_message" text NOT NULL,
	"position" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"saved_at" timestamp with time zone,
	CONSTRAINT "routines_source_position" UNIQUE("source_message","position")
);
