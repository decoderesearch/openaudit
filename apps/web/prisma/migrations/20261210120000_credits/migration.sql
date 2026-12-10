-- Who made an eval version, method or variant, for Latest Updates: `Credit[]` from the spec.
-- AlterTable
ALTER TABLE "eval_version" ADD COLUMN "credits" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "method" ADD COLUMN "credits" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "method_variant" ADD COLUMN "credits" JSONB NOT NULL DEFAULT '[]';
