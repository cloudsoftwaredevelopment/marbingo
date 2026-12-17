-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "merged_at" TIMESTAMPTZ,
ADD COLUMN     "merged_by" INTEGER,
ADD COLUMN     "merged_into_id" INTEGER;

-- CreateTable
CREATE TABLE "store_distinct_pairs" (
    "id" SERIAL NOT NULL,
    "a_id" INTEGER NOT NULL,
    "b_id" INTEGER NOT NULL,
    "by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "store_distinct_pairs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "store_distinct_pairs_a_id_b_id_key" ON "store_distinct_pairs"("a_id", "b_id");

-- CreateIndex
CREATE INDEX "customers_merged_into_id_idx" ON "customers"("merged_into_id");

-- CreateIndex
CREATE INDEX "orders_customer_id_ordered_at_idx" ON "orders"("customer_id", "ordered_at");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_merged_by_fkey" FOREIGN KEY ("merged_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_distinct_pairs" ADD CONSTRAINT "store_distinct_pairs_a_id_fkey" FOREIGN KEY ("a_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_distinct_pairs" ADD CONSTRAINT "store_distinct_pairs_b_id_fkey" FOREIGN KEY ("b_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "store_distinct_pairs" ADD CONSTRAINT "store_distinct_pairs_by_id_fkey" FOREIGN KEY ("by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
