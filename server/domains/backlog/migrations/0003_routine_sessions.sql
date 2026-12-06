CREATE TABLE "routine_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"routine_id" text NOT NULL,
	"week" date NOT NULL,
	"status" text NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"told_in_chat" boolean NOT NULL,
	"decided_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "routine_sessions" ADD CONSTRAINT "routine_sessions_routine_id_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."routines"("id") ON DELETE no action ON UPDATE no action;