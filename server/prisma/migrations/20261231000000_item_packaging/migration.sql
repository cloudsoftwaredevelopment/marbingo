-- How an item is packed. Both sizes are in base units (pieces); NULL = the item has no such level.
ALTER TABLE "items" ADD COLUMN "case_pcs" INTEGER,
ADD COLUMN "inner_pcs" INTEGER;

-- Built-in pack types: CS = case, IB = inner box. Their prices are ordinary item_packs rows.
ALTER TABLE "pack_types" ADD COLUMN "code" TEXT;
CREATE UNIQUE INDEX "pack_types_code_key" ON "pack_types"("code");

UPDATE "pack_types" SET "code" = 'CS', "active" = true WHERE lower("name") = 'case';
UPDATE "pack_types" SET "code" = 'IB', "active" = true WHERE lower("name") = 'inner box';
INSERT INTO "pack_types" ("name", "code", "sort")
SELECT v."name", v."code", (SELECT COALESCE(MAX("sort"), 0) FROM "pack_types") + v."n"
FROM (VALUES ('Case', 'CS', 1), ('Inner box', 'IB', 2)) AS v("name", "code", "n")
WHERE NOT EXISTS (SELECT 1 FROM "pack_types" p WHERE p."code" = v."code");

-- Items that already sell by the case are packed by the case.
UPDATE "items" i SET "case_pcs" = p."size"
FROM "item_packs" p JOIN "pack_types" t ON t."id" = p."pack_type_id"
WHERE p."item_id" = i."id" AND t."code" = 'CS';
