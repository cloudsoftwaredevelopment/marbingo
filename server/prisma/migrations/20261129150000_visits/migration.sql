-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "visit_client_uuid" TEXT;

-- CreateTable
CREATE TABLE "visits" (
    "id" SERIAL NOT NULL,
    "client_uuid" TEXT NOT NULL,
    "agent_id" INTEGER NOT NULL,
    "customer_id" INTEGER NOT NULL,
    "started_at" TIMESTAMPTZ NOT NULL,
    "day" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "accuracy" DOUBLE PRECISION,
    "expected_photos" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_photos" (
    "id" SERIAL NOT NULL,
    "client_uuid" TEXT NOT NULL,
    "visit_id" INTEGER NOT NULL,
    "taken_at" TIMESTAMPTZ NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "accuracy" DOUBLE PRECISION,
    "path" TEXT,
    "thumb_path" TEXT,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "deleted_at" TIMESTAMPTZ,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_photos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "visits_client_uuid_key" ON "visits"("client_uuid");

-- CreateIndex
CREATE INDEX "visits_agent_id_day_idx" ON "visits"("agent_id", "day");

-- CreateIndex
CREATE INDEX "visits_customer_id_started_at_idx" ON "visits"("customer_id", "started_at");

-- CreateIndex
CREATE INDEX "visits_day_idx" ON "visits"("day");

-- CreateIndex
CREATE UNIQUE INDEX "visit_photos_client_uuid_key" ON "visit_photos"("client_uuid");

-- CreateIndex
CREATE INDEX "visit_photos_visit_id_idx" ON "visit_photos"("visit_id");

-- CreateIndex
CREATE INDEX "visit_photos_taken_at_idx" ON "visit_photos"("taken_at");

-- CreateIndex
CREATE INDEX "orders_visit_client_uuid_idx" ON "orders"("visit_client_uuid");

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

