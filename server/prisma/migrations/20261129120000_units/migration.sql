-- CreateTable
CREATE TABLE "units" (
    "id" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "plural" TEXT NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "units_code_key" ON "units"("code");

-- The units that used to be hard-coded in items.js / client format.js.
INSERT INTO "units" ("code", "name", "plural", "sort") VALUES
    ('pc', 'Piece', 'pcs', 1),
    ('pack', 'Pack', 'packs', 2),
    ('kg', 'Kilogram', 'kg', 3),
    ('sack', 'Sack', 'sacks', 4),
    ('box', 'Box', 'boxes', 5),
    ('bottle', 'Bottle', 'bottles', 6),
    ('can', 'Can', 'cans', 7);

-- Safety net: keep any other unit already stored on an item usable.
INSERT INTO "units" ("code", "name", "plural", "sort")
SELECT DISTINCT i."unit", i."unit", i."unit", 100
FROM "items" i
WHERE NOT EXISTS (SELECT 1 FROM "units" u WHERE u."code" = i."unit");
