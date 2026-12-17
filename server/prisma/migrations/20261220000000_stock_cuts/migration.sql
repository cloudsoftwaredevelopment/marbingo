-- Lines cut (or dropped) from an order because they were out of stock when it reached the office (0.17). Additive only.
ALTER TABLE "orders" ADD COLUMN "stock_cuts" JSONB;
