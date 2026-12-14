-- RECOVERY: if this migration fails part-way (for example on the unique indexes
-- because of duplicate provider ids), fix the data, then mark it rolled back and
-- deploy again:
--   npx prisma migrate resolve --rolled-back 20261214120400_payment_provider_hardening
--   npx prisma migrate deploy
-- Postgres runs the migration in one transaction, so a failed run leaves no
-- partial schema behind; only the _prisma_migrations row needs resolving.
--
-- Payment provider ids are server-set and must identify exactly one payment.
-- PRE-MIGRATION CHECK (production): this migration fails if duplicates exist.
-- Run first and resolve any rows with finance before deploying:
--   SELECT "stripePaymentIntentId", count(*) FROM "Payment" WHERE "stripePaymentIntentId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
--   SELECT "paypalOrderId", count(*) FROM "Payment" WHERE "paypalOrderId" IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
-- ("paypalCaptureId" is new in 20261214120300 and cannot hold duplicates yet.)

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

-- Verified-completion marker: set when the server checked the provider's amount,
-- currency and payment binding at completion. NULL = completed before this
-- release; such payments are re-verified with the provider before a refund.
ALTER TABLE "Payment" ADD COLUMN     "providerVerifiedAt" TIMESTAMP(3);
-- true when the PayPal order was created with custom_id = payment id; then the
-- capture must carry that custom_id.
ALTER TABLE "Payment" ADD COLUMN     "paypalCustomIdSet" BOOLEAN NOT NULL DEFAULT false;
-- Last provider alert that needs finance review (dispute, capture denied or
-- reversed, duplicate capture). Record and alert only: no status change.
ALTER TABLE "Payment" ADD COLUMN     "providerAlert" TEXT;
