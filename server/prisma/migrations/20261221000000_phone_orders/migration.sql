-- 0.18: phone orders (a store calls, texts or messages the agent; booked on the tablet or by office staff on the web).
-- Additive only: two enums, four nullable/defaulted columns (existing orders become source = 'visit'), an index and an FK.
-- CreateEnum
CREATE TYPE "OrderSource" AS ENUM ('visit', 'phone');

-- CreateEnum
CREATE TYPE "ContactVia" AS ENUM ('call', 'text', 'viber', 'messenger');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "booked_by_id" INTEGER,
ADD COLUMN     "contact_name" TEXT,
ADD COLUMN     "contact_via" "ContactVia",
ADD COLUMN     "source" "OrderSource" NOT NULL DEFAULT 'visit';

-- CreateIndex
CREATE INDEX "orders_source_ordered_at_idx" ON "orders"("source", "ordered_at");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_booked_by_id_fkey" FOREIGN KEY ("booked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
