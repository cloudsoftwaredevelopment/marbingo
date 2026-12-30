-- Who edited an item's details, when and what changed (item card on the web Items page). Additive only.
CREATE TABLE "item_events" (
    "id" SERIAL NOT NULL,
    "item_id" INTEGER NOT NULL,
    "by" INTEGER,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changes" JSONB NOT NULL,

    CONSTRAINT "item_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "item_events_item_id_at_idx" ON "item_events"("item_id", "at");

-- Finding the last store that ordered an item (order_lines only had its primary key).
CREATE INDEX "order_lines_item_id_idx" ON "order_lines"("item_id");

-- AddForeignKey
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "item_events" ADD CONSTRAINT "item_events_by_fkey" FOREIGN KEY ("by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
