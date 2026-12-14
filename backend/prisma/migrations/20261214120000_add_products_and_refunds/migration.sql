-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RefundProvider" AS ENUM ('STRIPE', 'PAYPAL');

-- CreateEnum
CREATE TYPE "ProductType" AS ENUM ('PHYSICAL', 'DIGITAL', 'SERVICE');

-- CreateEnum
CREATE TYPE "ProductCategory" AS ENUM ('TEST_STRIP', 'TEST_DEVICE', 'ACCESSORY', 'SERVICE', 'OTHER');

-- AlterEnum
ALTER TYPE "PaymentStatus" ADD VALUE 'PARTIALLY_REFUNDED';

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "paypalCaptureId" TEXT,
ADD COLUMN     "refundedAmountCents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "Refund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "RefundStatus" NOT NULL DEFAULT 'PENDING',
    "provider" "RefundProvider" NOT NULL,
    "providerRefundId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "reason" TEXT,
    "failureReason" TEXT,
    "requestedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "priceCents" INTEGER NOT NULL,
    "listPriceCents" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "type" "ProductType" NOT NULL DEFAULT 'PHYSICAL',
    "category" "ProductCategory" NOT NULL DEFAULT 'OTHER',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "listedInShop" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "testTypeId" TEXT,
    "imageUrl" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Refund_providerRefundId_key" ON "Refund"("providerRefundId");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_idempotencyKey_key" ON "Refund"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Refund_paymentId_idx" ON "Refund"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "Product_sku_key" ON "Product"("sku");

-- CreateIndex
CREATE INDEX "Product_active_listedInShop_sortOrder_idx" ON "Product"("active", "listedInShop", "sortOrder");

-- CreateIndex
CREATE INDEX "Payment_stripePaymentIntentId_idx" ON "Payment"("stripePaymentIntentId");

-- CreateIndex
CREATE INDEX "Payment_paypalOrderId_idx" ON "Payment"("paypalOrderId");

-- CreateIndex
CREATE INDEX "Payment_paypalCaptureId_idx" ON "Payment"("paypalCaptureId");

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Initial catalogue (same rows as src/config/product-catalogue.ts, which stays the source
-- for later price changes). Prices unchanged from the former hard-coded values.
-- ON CONFLICT keeps this safe if the seed already ran.
INSERT INTO "Product" ("id", "sku", "name", "description", "priceCents", "listPriceCents", "currency", "type", "category", "active", "listedInShop", "sortOrder", "metadata", "updatedAt") VALUES
  ('test-strip-1', 'test-strip-1', 'COVID-19 Schnelltest (5er Pack)', 'Schnelltest für COVID-19 Antigen. Enthält 5 Teststreifen.', 2499, NULL, 'EUR', 'PHYSICAL', 'TEST_STRIP', true, true, 10, '{"packSize": 5, "testType": "COVID-19"}', CURRENT_TIMESTAMP),
  ('test-strip-2', 'test-strip-2', 'RheumaCheck Teststreifen (10er Pack)', 'Teststreifen für RheumaCheck. Enthält 10 Teststreifen.', 4999, NULL, 'EUR', 'PHYSICAL', 'TEST_STRIP', true, true, 20, '{"packSize": 10, "testType": "RheumaCheck"}', CURRENT_TIMESTAMP),
  ('test-strip-3', 'test-strip-3', 'Vitamin D Teststreifen (3er Pack)', 'Teststreifen für Vitamin D Test. Enthält 3 Teststreifen.', 1999, NULL, 'EUR', 'PHYSICAL', 'TEST_STRIP', true, true, 30, '{"packSize": 3, "testType": "Vitamin D"}', CURRENT_TIMESTAMP),
  ('test-device-1', 'test-device-1', 'HomeDX Testgerät Pro', 'Professionelles Testgerät für zu Hause. Bluetooth-fähig, kompatibel mit allen HomeDX Teststreifen.', 19999, NULL, 'EUR', 'PHYSICAL', 'TEST_DEVICE', true, true, 40, '{"bluetooth": true, "battery": "rechargeable"}', CURRENT_TIMESTAMP),
  ('test-device-2', 'test-device-2', 'HomeDX Testgerät Basic', 'Einfaches Testgerät für den Einstieg. Kompatibel mit allen HomeDX Teststreifen.', 9999, NULL, 'EUR', 'PHYSICAL', 'TEST_DEVICE', true, true, 50, '{"bluetooth": false, "battery": "AA"}', CURRENT_TIMESTAMP),
  ('rapid-test-fee', 'rapid-test-fee', 'Schnelltest-Gebühr', NULL, 2499, 2999, 'EUR', 'SERVICE', 'SERVICE', true, false, 1000, NULL, CURRENT_TIMESTAMP)
ON CONFLICT ("sku") DO NOTHING;
