-- The research watch (scripts/watch.ts): pages that we fetch for changes, and the things to review.
CREATE TABLE "watch_page" (
    "url" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "org" TEXT,
    "hash" TEXT,
    "text" TEXT,
    "error" TEXT,
    "checkedAt" TIMESTAMPTZ(3) NOT NULL,
    "changedAt" TIMESTAMPTZ(3),

    CONSTRAINT "watch_page_pkey" PRIMARY KEY ("url")
);

CREATE TABLE "watch_item" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "org" TEXT,
    "title" TEXT NOT NULL,
    "url" TEXT,
    "note" TEXT,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "watch_item_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "watch_item_kind_check" CHECK ("kind" IN ('incident', 'commitment', 'model')),
    CONSTRAINT "watch_item_status_check" CHECK ("status" IN ('new', 'skipped', 'done'))
);

CREATE UNIQUE INDEX "watch_item_kind_key_key" ON "watch_item"("kind", "key");

CREATE INDEX "watch_item_status_createdAt_idx" ON "watch_item"("status", "createdAt");
