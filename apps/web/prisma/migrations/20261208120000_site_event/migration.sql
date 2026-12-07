-- The Latest Updates feed on the home page: one row per event, with a unique key for each writer.
-- CreateTable
CREATE TABLE "site_event" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "modelKey" TEXT,
    "evalSlug" TEXT,
    "evalVersion" TEXT,
    "methodSlug" TEXT,
    "variantSlug" TEXT,
    "title" TEXT NOT NULL,
    "summary" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "site_event_key_key" ON "site_event"("key");

-- CreateIndex
CREATE INDEX "site_event_occurredAt_idx" ON "site_event"("occurredAt");
