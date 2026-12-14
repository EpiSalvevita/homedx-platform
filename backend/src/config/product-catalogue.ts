import { PrismaClient, Prisma, ProductCategory, ProductType } from '@prisma/client';

/**
 * Shop catalogue (server-authoritative prices), applied by
 * prisma/seed-products.ts (npm run seed:products). Upserts by sku, so it is
 * safe to run repeatedly.
 *
 * Prices are the ones the app showed before the catalogue moved to the backend
 * (formerly hard-coded in frontend/mobile/hdx_mobile/lib/services/shop_service.dart
 * and MobilePaymentService.getPaymentAmount). The migration
 * 20261214120300_add_products_and_refunds inserts the same rows once, so a fresh
 * deploy can take payments before the seed runs. Change prices here (and run
 * the seed), never in the app.
 */

/** Product charged by create-payment when no line items are sent (rapid-test payment). */
export const RAPID_TEST_FEE_SKU = 'rapid-test-fee';

export interface CatalogueEntry {
  sku: string;
  name: string;
  description: string | null;
  priceCents: number;
  listPriceCents?: number | null;
  currency: string;
  type: ProductType;
  category: ProductCategory;
  listedInShop: boolean;
  sortOrder: number;
  testTypeId?: string | null;
  metadata?: Prisma.InputJsonValue;
}

export const PRODUCT_CATALOGUE: CatalogueEntry[] = [
  {
    sku: 'test-strip-1',
    name: 'COVID-19 Schnelltest (5er Pack)',
    description: 'Schnelltest für COVID-19 Antigen. Enthält 5 Teststreifen.',
    priceCents: 2499,
    currency: 'EUR',
    type: 'PHYSICAL',
    category: 'TEST_STRIP',
    listedInShop: true,
    sortOrder: 10,
    metadata: { packSize: 5, testType: 'COVID-19' },
  },
  {
    sku: 'test-strip-2',
    name: 'RheumaCheck Teststreifen (10er Pack)',
    description: 'Teststreifen für RheumaCheck. Enthält 10 Teststreifen.',
    priceCents: 4999,
    currency: 'EUR',
    type: 'PHYSICAL',
    category: 'TEST_STRIP',
    listedInShop: true,
    sortOrder: 20,
    metadata: { packSize: 10, testType: 'RheumaCheck' },
  },
  {
    sku: 'test-strip-3',
    name: 'Vitamin D Teststreifen (3er Pack)',
    description: 'Teststreifen für Vitamin D Test. Enthält 3 Teststreifen.',
    priceCents: 1999,
    currency: 'EUR',
    type: 'PHYSICAL',
    category: 'TEST_STRIP',
    listedInShop: true,
    sortOrder: 30,
    metadata: { packSize: 3, testType: 'Vitamin D' },
  },
  {
    sku: 'test-device-1',
    name: 'HomeDX Testgerät Pro',
    description:
      'Professionelles Testgerät für zu Hause. Bluetooth-fähig, kompatibel mit allen HomeDX Teststreifen.',
    priceCents: 19999,
    currency: 'EUR',
    type: 'PHYSICAL',
    category: 'TEST_DEVICE',
    listedInShop: true,
    sortOrder: 40,
    metadata: { bluetooth: true, battery: 'rechargeable' },
  },
  {
    sku: 'test-device-2',
    name: 'HomeDX Testgerät Basic',
    description: 'Einfaches Testgerät für den Einstieg. Kompatibel mit allen HomeDX Teststreifen.',
    priceCents: 9999,
    currency: 'EUR',
    type: 'PHYSICAL',
    category: 'TEST_DEVICE',
    listedInShop: true,
    sortOrder: 50,
    metadata: { bluetooth: false, battery: 'AA' },
  },
  {
    // Former hard-coded get-payment-amount: amount 29.99, reducedAmount 24.99 (charged).
    sku: RAPID_TEST_FEE_SKU,
    name: 'Schnelltest-Gebühr',
    description: null,
    priceCents: 2499,
    listPriceCents: 2999,
    currency: 'EUR',
    type: 'SERVICE',
    category: 'SERVICE',
    listedInShop: false,
    sortOrder: 1000,
  },
];

export async function seedProducts(prisma: PrismaClient): Promise<number> {
  for (const p of PRODUCT_CATALOGUE) {
    const data = {
      name: p.name,
      description: p.description,
      priceCents: p.priceCents,
      listPriceCents: p.listPriceCents ?? null,
      currency: p.currency,
      type: p.type,
      category: p.category,
      listedInShop: p.listedInShop,
      sortOrder: p.sortOrder,
      testTypeId: p.testTypeId ?? null,
      metadata: p.metadata ?? Prisma.DbNull,
      active: true,
    };
    // id = sku keeps the product ids the app used before the catalogue existed.
    await prisma.product.upsert({
      where: { sku: p.sku },
      update: data,
      create: { id: p.sku, sku: p.sku, ...data },
    });
  }
  return PRODUCT_CATALOGUE.length;
}

