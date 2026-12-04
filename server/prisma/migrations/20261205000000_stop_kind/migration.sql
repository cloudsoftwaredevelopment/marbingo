-- AlterTable
ALTER TABLE "agent_stops" ADD COLUMN     "confidence" TEXT NOT NULL DEFAULT 'low',
ADD COLUMN     "features" JSONB,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'stop',
ADD COLUMN     "label" TEXT,
ADD COLUMN     "place_id" INTEGER,
ADD COLUMN     "reasons" JSONB,
ADD COLUMN     "traffic_score" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "stop_labels" (
    "id" SERIAL NOT NULL,
    "agent_id" INTEGER NOT NULL,
    "day" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ NOT NULL,
    "ended_at" TIMESTAMPTZ NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "kind" TEXT NOT NULL,
    "place_id" INTEGER,
    "labeled_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stop_labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stop_places" (
    "id" SERIAL NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "stops" INTEGER NOT NULL DEFAULT 0,
    "distinct_days" INTEGER NOT NULL DEFAULT 0,
    "distinct_agents" INTEGER NOT NULL DEFAULT 0,
    "traffic_labels" INTEGER NOT NULL DEFAULT 0,
    "real_labels" INTEGER NOT NULL DEFAULT 0,
    "last_seen_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "stop_places_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stop_labels_agent_id_day_idx" ON "stop_labels"("agent_id", "day");

-- CreateIndex
CREATE INDEX "stop_labels_place_id_idx" ON "stop_labels"("place_id");

-- CreateIndex
CREATE INDEX "stop_places_lat_lng_idx" ON "stop_places"("lat", "lng");

-- CreateIndex
CREATE INDEX "agent_stops_agent_id_day_kind_idx" ON "agent_stops"("agent_id", "day", "kind");

-- CreateIndex
CREATE INDEX "agent_stops_place_id_idx" ON "agent_stops"("place_id");

-- AddForeignKey
ALTER TABLE "agent_stops" ADD CONSTRAINT "agent_stops_place_id_fkey" FOREIGN KEY ("place_id") REFERENCES "stop_places"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stop_labels" ADD CONSTRAINT "stop_labels_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stop_labels" ADD CONSTRAINT "stop_labels_place_id_fkey" FOREIGN KEY ("place_id") REFERENCES "stop_places"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stop_labels" ADD CONSTRAINT "stop_labels_labeled_by_id_fkey" FOREIGN KEY ("labeled_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

