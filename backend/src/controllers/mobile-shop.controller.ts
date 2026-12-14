import { Controller, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ProductService } from '../services/product.service';
import { sanitizeMobileError } from '../utils/mobile-error.util';
import { MOBILE_API_PATH, ProductListResponse } from './mobile.types';

@Controller(MOBILE_API_PATH)
export class MobileShopController {
  constructor(private readonly productService: ProductService) {}

  /** Active, shop-listed products. Same auth as the shop screen (logged-in users). */
  @Post('get-product-list')
  @UseGuards(JwtAuthGuard)
  async getProductList(): Promise<ProductListResponse> {
    try {
      const products = await this.productService.listActive();
      return { success: true, products };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to load products');
    }
  }
}
