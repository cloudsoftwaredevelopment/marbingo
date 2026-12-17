-- The tablet app version each user last used (0.16+ sends X-App-Version-* headers). Additive only.
ALTER TABLE "users"
  ADD COLUMN "app_version_code" INTEGER,
  ADD COLUMN "app_version_name" TEXT,
  ADD COLUMN "app_device" TEXT,
  ADD COLUMN "app_seen_at" TIMESTAMPTZ;
