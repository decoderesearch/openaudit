-- The triage of an incident item (scripts/watch.ts triage): decision, kind, reason and model.
ALTER TABLE "watch_item" ADD COLUMN "triage" JSONB;
