-- Payment provider ids are server-set and must identify exactly one payment.
-- PRE-MIGRATION CHECK (production): this migration fails if duplicates exist.
-- Run first and resolve any rows with finance before deploying:
--   SELECT "stripePaymentIntentId", count(*) FROM "Payment" WHERE "stripePaymentIntentId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
--   SELECT "paypalOrderId", count(*) FROM "Payment" WHERE "paypalOrderId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
-- ("paypalCaptureId" is new in 20261214120300 and cannot hold duplicates yet.)

-- DropIndex
DROP INDEX "Payment_paypalCaptureId_idx";

-- DropIndex
DROP INDEX "Payment_paypalOrderId_idx";

-- DropIndex
DROP INDEX "Payment_stripePaymentIntentId_idx";

-- CreateIndex
CREATE UNIQUE INDEX "Payment_stripePaymentIntentId_key" ON "Payment"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_paypalOrderId_key" ON "Payment"("paypalOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_paypalCaptureId_key" ON "Payment"("paypalCaptureId");

-- AlterTable: fingerprint of the original refund request, checked on idempotent replay.
ALTER TABLE "Refund" ADD COLUMN     "requestFingerprint" TEXT;

-- Defence in depth (not modelled by Prisma).
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_refundedAmountCents_nonnegative" CHECK ("refundedAmountCents" >= 0);
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_amountCents_positive" CHECK ("amountCents" > 0);
