import { Body, Controller, Post, Request, UseGuards } from '@nestjs/common';
import { MobilePaymentService } from '../services/mobile-payment.service';
import { RefundPendingReconciliation, RefundService } from '../services/refund.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import {
  CapturePayPalOrderDto,
  CreatePaymentDto,
  PayPalOrderDto,
  PaymentIdDto,
  ReconcileRefundDto,
  RefundPaymentDto,
  StripeIntentDto,
  UpdatePaymentDto,
} from '../dto/mobile/payment.dto';
import { sanitizeMobileError } from '../utils/mobile-error.util';
import {
  MOBILE_API_PATH,
  PaymentAmountResponse,
  PaymentRecordResponse,
  PayPalOrderResponse,
  RefundPaymentResponse,
  StripeIntentResponse,
} from './mobile.types';

@Controller(MOBILE_API_PATH)
export class MobilePaymentController {
  constructor(
    private readonly mobilePaymentService: MobilePaymentService,
    private readonly refundService: RefundService,
  ) {}

  @Post('get-payment-amount')
  @UseGuards(JwtAuthGuard)
  async getPaymentAmount(): Promise<PaymentAmountResponse> {
    try {
      const amount = await this.mobilePaymentService.getPaymentAmount();
      return { success: true, ...amount };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get payment amount');
    }
  }

  @Post('create-payment')
  @UseGuards(JwtAuthGuard)
  async createPayment(
    @Request() req: { user?: { sub: string } },
    @Body() body: CreatePaymentDto,
  ): Promise<PaymentRecordResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const payment = await this.mobilePaymentService.createPayment(userId, body);
      return { success: true, payment };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to create payment');
    }
  }

  @Post('get-payment')
  @UseGuards(JwtAuthGuard)
  async getPayment(
    @Request() req: { user?: { sub: string } },
    @Body() body: PaymentIdDto,
  ): Promise<PaymentRecordResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const payment = await this.mobilePaymentService.getPayment(userId, body.paymentId);
      return { success: true, payment };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to get payment');
    }
  }

  @Post('create-stripe-payment-intent')
  @UseGuards(JwtAuthGuard)
  async createStripePaymentIntent(
    @Request() req: { user?: { sub: string } },
    @Body() body: StripeIntentDto,
  ): Promise<StripeIntentResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const result = await this.mobilePaymentService.createStripePaymentIntent(userId, body);
      return { success: true, ...result };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to create Stripe payment intent');
    }
  }

  @Post('confirm-stripe-payment')
  @UseGuards(JwtAuthGuard)
  async confirmStripePayment(
    @Request() req: { user?: { sub: string } },
    @Body() body: PaymentIdDto,
  ): Promise<PaymentRecordResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const payment = await this.mobilePaymentService.confirmStripePayment(userId, body.paymentId);
      return { success: true, payment };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to confirm Stripe payment');
    }
  }

  @Post('create-paypal-order')
  @UseGuards(JwtAuthGuard)
  async createPayPalOrder(
    @Request() req: { user?: { sub: string } },
    @Body() body: PayPalOrderDto,
  ): Promise<PayPalOrderResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const result = await this.mobilePaymentService.createPayPalOrder(userId, body);
      return { success: true, ...result };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to create PayPal order');
    }
  }

  @Post('capture-paypal-order')
  @UseGuards(JwtAuthGuard)
  async capturePayPalOrder(
    @Request() req: { user?: { sub: string } },
    @Body() body: CapturePayPalOrderDto,
  ): Promise<PaymentRecordResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const payment = await this.mobilePaymentService.capturePayPalOrder(
        userId,
        body.paymentId,
        body.paypalOrderId,
      );
      return { success: true, payment };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to capture PayPal order');
    }
  }

  @Post('update-payment')
  @UseGuards(JwtAuthGuard)
  async updatePayment(
    @Request() req: { user?: { sub: string } },
    @Body() body: UpdatePaymentDto,
  ): Promise<PaymentRecordResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const payment = await this.mobilePaymentService.updatePayment(userId, body);
      return { success: true, payment };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to update payment');
    }
  }

  /**
   * ADMIN only. Refunds a captured payment in full (no amountCents) or in part.
   * Never exceeds the captured amount; the same idempotencyKey returns the same refund.
   */
  @Post('refund-payment')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  async refundPayment(
    @Request() req: { user?: { sub: string } },
    @Body() body: RefundPaymentDto,
  ): Promise<RefundPaymentResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const result = await this.refundService.refundPayment(userId, body);
      return { success: true, ...result };
    } catch (error) {
      if (error instanceof RefundPendingReconciliation) {
        return { success: false, error: 'REFUND_PENDING_RECONCILIATION', refundId: error.refundId };
      }
      return sanitizeMobileError(error, 'Failed to refund payment');
    }
  }

  /** ADMIN only. Re-reads a refund from Stripe/PayPal and applies the provider state. */
  @Post('reconcile-refund')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  async reconcileRefund(
    @Request() req: { user?: { sub: string } },
    @Body() body: ReconcileRefundDto,
  ): Promise<RefundPaymentResponse> {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const result = await this.refundService.reconcileRefund(userId, body.refundId);
      return { success: true, ...result };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to reconcile refund');
    }
  }

  @Post('list-payments')
  @UseGuards(JwtAuthGuard)
  async listPayments(@Request() req: { user?: { sub: string } }) {
    try {
      const userId = req.user?.sub;
      if (!userId) {
        return { success: false, error: 'Invalid token' };
      }
      const payments = await this.mobilePaymentService.listByUserId(userId);
      return { success: true, payments };
    } catch (error) {
      return sanitizeMobileError(error, 'Failed to list payments');
    }
  }
}
