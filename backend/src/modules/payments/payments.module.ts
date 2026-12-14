import { Module } from '@nestjs/common';
import { PaymentService } from '../../services/payment.service';
import { MobilePaymentService } from '../../services/mobile-payment.service';
import { StripeService } from '../../services/stripe.service';
import { PayPalService } from '../../services/paypal.service';
import { ProductService } from '../../services/product.service';
import { RefundService } from '../../services/refund.service';
import { MobilePaymentController } from '../../controllers/mobile-payment.controller';
import { MobileShopController } from '../../controllers/mobile-shop.controller';
import { WebhooksController } from '../../controllers/webhooks.controller';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [MobilePaymentController, MobileShopController, WebhooksController],
  providers: [
    PaymentService,
    MobilePaymentService,
    StripeService,
    PayPalService,
    ProductService,
    RefundService,
  ],
  exports: [PaymentService, MobilePaymentService, StripeService, PayPalService, ProductService],
})
export class PaymentsModule {}
