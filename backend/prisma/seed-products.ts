import { PrismaClient } from '@prisma/client';
import { seedProducts } from '../src/config/product-catalogue';

/**
 * Upserts the shop catalogue (src/config/product-catalogue.ts) by sku.
 * Idempotent. Run with: npm run seed:products
 */
const prisma = new PrismaClient();

seedProducts(prisma)
  .then((n) => console.log(`Upserted ${n} products`))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
