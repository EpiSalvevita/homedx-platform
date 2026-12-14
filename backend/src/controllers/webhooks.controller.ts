import {
  Controller,
  Post,
  Req,
  Headers,
  HttpCode,
  Logger,
  BadRequestException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/public.decorator';
import { StripeService } from '../services/stripe.service';
import { PayPalService } from '../services/paypal.service';
import { MobilePaymentService } from '../services/mobile-payment.service';
import { RefundService } from '../services/refund.service';
import Stripe from 'stripe';

@SkipThrottle()
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly stripeService: StripeService,
    private readonly paypalService: PayPalService,
    private readonly mobilePaymentService: MobilePaymentService,
    private readonly refundService: RefundService,
  ) {}

  @Public()
  @Post('stripe')
  @HttpCode(200)
  async handleStripeWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ): Promise<{ received: boolean }> {
    const rawBody = req.rawBody;
    if (!rawBody) {
      throw new BadRequestException('Missing raw body for Stripe webhook');
    }

    let event: Stripe.Event;
    try {
      event = this.stripeService.constructWebhookEvent(rawBody, signature ?? '');
    } catch (error) {
      this.logger.warn(`Stripe webhook rejected: ${error?.message ?? error}`);
      throw new BadRequestException('Invalid Stripe webhook signature');
    }

    if (event.type === 'payment_intent.succeeded') {
      const intent = event.data.object as Stripe.PaymentIntent;
      await this.mobilePaymentService.markPaymentCompletedFromStripeIntent(intent);
      this.logger.log(`Stripe payment_intent.succeeded handled for ${intent.id}`);
    } else if (
      event.type === 'refund.created' ||
      event.type === 'refund.updated' ||
      event.type === 'refund.failed'
    ) {
      const refund = event.data.object as Stripe.Refund;
      await this.refundService.syncStripeRefund(refund);
      this.logger.log(`Stripe ${event.type} handled for ${refund.id}`);
    } else if (event.type === 'charge.refunded') {
      const charge = event.data.object as Stripe.Charge;
      // Also on PENDING payments: the refund is recorded and blocks a later
      // completion (refund-before-success); it never completes anything.
      await this.refundService.syncStripeChargeRefunded(charge);
      this.logger.log(`Stripe charge.refunded handled for ${charge.id}`);
    } else if (event.type === 'charge.dispute.created' || event.type === 'charge.dispute.closed') {
      const dispute = event.data.object as Stripe.Dispute;
      await this.mobilePaymentService.recordStripeDispute(dispute);
      this.logger.log(`Stripe ${event.type} handled for ${dispute.id}`);
    }

    return { received: true };
  }

  @Public()
  @Post('paypal')
  @HttpCode(200)
  async handlePayPalWebhook(
    @Req() req: Request,
    @Headers() headers: Record<string, string | undefined>,
  ): Promise<{ received: boolean }> {
    const body = req.body as Record<string, unknown>;
    const verified = await this.paypalService.verifyWebhookSignature(headers, body);
    if (!verified) {
      this.logger.warn('PayPal webhook rejected: invalid signature');
      throw new BadRequestException('Invalid PayPal webhook signature');
    }

    const eventType = body?.event_type as string | undefined;
    const resource = body?.resource as Record<string, unknown> | undefined;
    const resourceId = resource?.id as string | undefined;

    if (eventType === 'CHECKOUT.ORDER.APPROVED' && resourceId) {
      await this.mobilePaymentService.markPaymentCompletedFromPayPalOrder(resourceId);
      this.logger.log(`PayPal order approved handled for order ${resourceId}`);
    } else if (eventType === 'PAYMENT.CAPTURE.REFUNDED' && resource) {
      await this.refundService.syncPayPalRefund(resource);
      this.logger.log(`PayPal PAYMENT.CAPTURE.REFUNDED handled for refund ${resourceId ?? 'unknown'}`);
    } else if (eventType === 'PAYMENT.CAPTURE.COMPLETED' && resource) {
      await this.mobilePaymentService.completeFromPayPalCapture(resource);
      this.logger.log(`PayPal PAYMENT.CAPTURE.COMPLETED handled for capture ${resourceId ?? 'unknown'}`);
    } else if ((eventType === 'PAYMENT.CAPTURE.DENIED' || eventType === 'PAYMENT.CAPTURE.REVERSED') && resource) {
      await this.mobilePaymentService.flagPayPalCaptureEvent(
        resource,
        eventType === 'PAYMENT.CAPTURE.DENIED' ? 'DENIED' : 'REVERSED',
      );
      this.logger.log(`PayPal ${eventType} handled for ${resourceId ?? 'unknown'}`);
    }

    return { received: true };
  }
}
