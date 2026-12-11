-- Who fitted or trained a method artifact's file: `Credit[]` from the spec.
-- AlterTable
ALTER TABLE "method_artifact" ADD COLUMN "credits" JSONB NOT NULL DEFAULT '[]';
