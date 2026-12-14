import { BadRequestException, Injectable } from '@nestjs/common';
import { Product } from '@prisma/client';
import { PrismaService } from './prisma.service';
import { RAPID_TEST_FEE_SKU } from '../config/product-catalogue';

export interface MobileProduct {
  id: string;
  sku: string;
  name: string;
  description: string;
  /** Display price in major units (e.g. 24.99). Derived from priceCents. */
  price: number;
  priceCents: number;
  currency: string;
  type: string;
  category: string;
  imageUrl: string;
  testTypeId: string | null;
  metadata: Record<string, unknown> | null;
}

export interface ResolvedLineItem {
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
  unitPriceCents: number;
}

export interface ServerPricing {
  amountCents: number;
  currency: string;
  lineItems: ResolvedLineItem[];
}

/** Only these metadata keys are exposed by get-product-list. */
const PUBLIC_METADATA_KEYS = ['packSize', 'testType', 'bluetooth', 'battery'];

/** Upper bound per line; protects against absurd totals from a tampered client. */
const MAX_QUANTITY_PER_LINE = 100;

@Injectable()
export class ProductService {
  constructor(private readonly prisma: PrismaService) {}

  async listActive(): Promise<MobileProduct[]> {
    const products = await this.prisma.product.findMany({
      where: { active: true, listedInShop: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return products.map((p) => this.toMobileProduct(p));
  }

  /**
   * Prices a cart from the catalogue. Only productId (id or sku) and quantity
   * are taken from the client; name and unit price always come from Product.
   * Unknown, inactive or unlisted products are rejected (fail closed).
   */
  async priceLineItems(
    items: Array<{ productId: string; quantity: number }>,
  ): Promise<ServerPricing> {
    const keys = [...new Set(items.map((i) => String(i.productId ?? '').trim()).filter(Boolean))];
    if (!keys.length) {
      throw new BadRequestException('PRODUCT_REQUIRED');
    }
    const products = await this.prisma.product.findMany({
      where: { OR: [{ id: { in: keys } }, { sku: { in: keys } }] },
    });
    const byKey = new Map<string, Product>();
    for (const p of products) {
      byKey.set(p.id, p);
      byKey.set(p.sku, p);
    }

    const merged = new Map<string, ResolvedLineItem>();
    for (const item of items) {
      const product = byKey.get(String(item.productId ?? '').trim());
      if (!product || !product.active || !product.listedInShop) {
        throw new BadRequestException('PRODUCT_NOT_AVAILABLE');
      }
      const quantity = Math.floor(Number(item.quantity));
      if (!Number.isFinite(quantity) || quantity < 1) {
        throw new BadRequestException('INVALID_QUANTITY');
      }
      const existing = merged.get(product.id);
      const total = (existing?.quantity ?? 0) + quantity;
      if (total > MAX_QUANTITY_PER_LINE) {
        throw new BadRequestException('INVALID_QUANTITY');
      }
      merged.set(product.id, {
        productId: product.id,
        sku: product.sku,
        name: product.name,
        quantity: total,
        unitPrice: product.priceCents / 100,
        unitPriceCents: product.priceCents,
      });
    }

    const lineItems = [...merged.values()];
    const currencies = new Set(
      lineItems.map((li) => byKey.get(li.productId)!.currency.toUpperCase()),
    );
    if (currencies.size !== 1) {
      throw new BadRequestException('MIXED_CURRENCY');
    }
    const amountCents = lineItems.reduce((sum, li) => sum + li.unitPriceCents * li.quantity, 0);
    return { amountCents, currency: [...currencies][0], lineItems };
  }

  /** The rapid-test fee charged when create-payment has no line items. */
  async getRapidTestFee(): Promise<Product> {
    const fee = await this.prisma.product.findUnique({ where: { sku: RAPID_TEST_FEE_SKU } });
    if (!fee || !fee.active) {
      // Fail closed: never fall back to a hard-coded price.
      throw new BadRequestException('PRICE_NOT_CONFIGURED');
    }
    return fee;
  }

  private static publicMetadata(raw: unknown): Record<string, unknown> | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const source = raw as Record<string, unknown>;
    const picked = Object.fromEntries(
      PUBLIC_METADATA_KEYS.filter((k) => k in source).map((k) => [k, source[k]]),
    );
    return Object.keys(picked).length ? picked : null;
  }

  private toMobileProduct(p: Product): MobileProduct {
    return {
      id: p.id,
      sku: p.sku,
      name: p.name,
      description: p.description ?? '',
      price: p.priceCents / 100,
      priceCents: p.priceCents,
      currency: p.currency,
      type: p.type,
      category: p.category,
      imageUrl: p.imageUrl ?? '',
      testTypeId: p.testTypeId,
      metadata: ProductService.publicMetadata(p.metadata),
    };
  }
}
