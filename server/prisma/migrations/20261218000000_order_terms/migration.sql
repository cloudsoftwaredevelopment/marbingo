-- 0.15: order discounts (5/10/20 %) and payment terms (30/60 days), decided by a MANAGER; payments for invoices on terms.
-- Additive only: new enums, nullable/defaulted columns, the payments table, and a backfill of subtotal.
-- CreateEnum
CREATE TYPE "OrderApproval" AS ENUM ('none', 'pending', 'approved', 'declined');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('cash', 'check', 'bank', 'ewallet', 'other');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "approval" "OrderApproval" NOT NULL DEFAULT 'none',
ADD COLUMN     "approval_note" TEXT,
ADD COLUMN     "approved_at" TIMESTAMPTZ,
ADD COLUMN     "approved_by_id" INTEGER,
ADD COLUMN     "discount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "discount_pct" INTEGER,
ADD COLUMN     "discount_requested" INTEGER,
ADD COLUMN     "subtotal" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "terms_days" INTEGER,
ADD COLUMN     "terms_requested" INTEGER;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN     "discount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "discount_pct" INTEGER,
ADD COLUMN     "due_on" DATE,
ADD COLUMN     "subtotal" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "terms_days" INTEGER;

-- CreateTable
CREATE TABLE "payments" (
    "id" SERIAL NOT NULL,
    "sale_id" INTEGER NOT NULL,
    "amount" INTEGER NOT NULL,
    "paid_on" DATE NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'cash',
    "reference" TEXT,
    "note" TEXT,
    "received_by_id" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ,
    "voided_by_id" INTEGER,
    "void_reason" TEXT,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payments_sale_id_idx" ON "payments"("sale_id");

-- CreateIndex
CREATE INDEX "orders_approval_idx" ON "orders"("approval");

-- CreateIndex
CREATE INDEX "sales_due_on_idx" ON "sales"("due_on");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_received_by_id_fkey" FOREIGN KEY ("received_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill: rows before 0.15 had no discount, so subtotal = total.
UPDATE "orders" SET "subtotal" = "total";
UPDATE "sales" SET "subtotal" = "total";
