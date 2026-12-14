import { Injectable } from '@nestjs/common';
import { describeProviderError } from '../utils/provider-error.util';
import {
  Client,
  OrdersController,
  PaymentsController,
  Environment,
  OrderApplicationContextUserAction,
  CheckoutPaymentIntent,
  OrderApplicationContextLandingPage,
} from '@paypal/paypal-server-sdk';

export interface PayPalCaptureInfo {
  id?: string;
  status?: string;
  orderId?: string;
  amountCents?: number;
  currency?: string;
  customId?: string;
}

@Injectable()
export class PayPalService {
  private ordersController: OrdersController | null = null;
  private paymentsController: PaymentsController | null = null;

  constructor() {
    const clientId = process.env.PAYPAL_CLIENT_ID;
    const clientSecret = process.env.PAYPAL_CLIENT_SECRET;
    const mode = process.env.PAYPAL_MODE || 'sandbox';

    if (!clientId || !clientSecret) {
      console.warn('PayPal credentials not found in environment variables. PayPal functionality will be disabled.');
      return;
    }

    try {
      const client = new Client({
        environment: mode === 'live' ? Environment.Production : Environment.Sandbox,
        clientCredentialsAuthCredentials: {
          oAuthClientId: clientId,
          oAuthClientSecret: clientSecret,
        },
      });
      this.ordersController = new OrdersController(client);
      this.paymentsController = new PaymentsController(client);
    } catch (error) {
      console.error(`Failed to initialize PayPal client: ${describeProviderError(error)}`);
    }
  }

  /**
   * Create a PayPal order
   * @param amount Amount in the currency
   * @param currency Three-letter ISO currency code (e.g., 'EUR', 'USD')
   * @param returnUrl URL to redirect after payment approval
   * @param cancelUrl URL to redirect if payment is cancelled
   * @param metadata Optional metadata; metadata.paymentId is sent as the purchase unit custom_id
   * @returns Order with approval URL and order ID
   */
  async createOrder(
    amount: number,
    currency: string = 'EUR',
    returnUrl?: string,
    cancelUrl?: string,
    metadata?: Record<string, string>,
  ): Promise<{ orderId: string; approvalUrl: string }> {
    if (!this.ordersController) {
      throw new Error('PayPal is not configured. Please set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET in environment variables.');
    }

    try {
      const response = await this.ordersController.createOrder({
        body: {
          intent: CheckoutPaymentIntent.Capture,
          purchaseUnits: [
            {
              amount: {
                currencyCode: currency.toUpperCase(),
                value: amount.toFixed(2),
              },
              description: `Zahlung über ${amount} ${currency}`,
              ...(metadata?.paymentId ? { customId: metadata.paymentId } : {}),
            },
          ],
          applicationContext: {
            brandName: 'HomeDX',
            landingPage: OrderApplicationContextLandingPage.Billing,
            userAction: OrderApplicationContextUserAction.PayNow,
            returnUrl: returnUrl || `${process.env.APP_URL || 'http://localhost:4000'}/paypal/return`,
            cancelUrl: cancelUrl || `${process.env.APP_URL || 'http://localhost:4000'}/paypal/cancel`,
          },
        },
        prefer: 'return=representation',
      });

      if (response.statusCode !== 201) {
        throw new Error(`PayPal order creation failed with status ${response.statusCode}`);
      }

      const order = response.result;
      if (!order.id) {
        throw new Error('PayPal order creation failed: order ID is missing');
      }

      // Find the approval URL
      const approvalLink = order.links?.find((link) => link.rel === 'approve');
      if (!approvalLink || !approvalLink.href) {
        throw new Error('PayPal order creation failed: approval URL is missing');
      }

      return {
        orderId: order.id,
        approvalUrl: approvalLink.href,
      };
    } catch (error) {
      console.error(`PayPal order creation error: ${describeProviderError(error)}`);
      throw new Error(`Failed to create PayPal order: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Capture a PayPal order (after user approval)
   * @param orderId PayPal order ID
   * @returns Captured order details
   */
  async captureOrder(orderId: string): Promise<any> {
    if (!this.ordersController) {
      throw new Error('PayPal is not configured.');
    }

    try {
      const response = await this.ordersController.captureOrder({
        id: orderId,
        // Full order in the response (captures with status, amount, custom_id).
        prefer: 'return=representation',
        body: {},
      });

      if (response.statusCode !== 201) {
        throw new Error(`PayPal order capture failed with status ${response.statusCode}`);
      }

      return response.result;
    } catch (error) {
      console.error(`PayPal order capture error: ${describeProviderError(error)}`);
      throw new Error(`Failed to capture PayPal order: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Get order details
   * @param orderId PayPal order ID
   */
  async getOrder(orderId: string): Promise<any> {
    if (!this.ordersController) {
      throw new Error('PayPal is not configured.');
    }

    try {
      const response = await this.ordersController.getOrder({
        id: orderId,
      });

      if (response.statusCode !== 200) {
        throw new Error(`PayPal order retrieval failed with status ${response.statusCode}`);
      }

      return response.result;
    } catch (error) {
      console.error(`PayPal order retrieval error: ${describeProviderError(error)}`);
      throw new Error(`Failed to get PayPal order: ${error instanceof Error ? error.message : 'Unknown error'}`);
    }
  }

  /**
   * Refund (part of) a captured payment. amountCents is in the smallest currency unit.
   * requestId is sent as PayPal-Request-Id, so a retried call cannot refund twice.
   */
  async refundCapture(params: {
    captureId: string;
    amountCents: number;
    currency: string;
    requestId: string;
    /** Our Refund id, sent as custom_id and invoice_id so webhooks can match it. */
    refundId: string;
  }): Promise<{ id?: string; status?: string }> {
    if (!this.paymentsController) {
      throw new Error('PayPal is not configured.');
    }

    const response = await this.paymentsController.refundCapturedPayment({
      captureId: params.captureId,
      paypalRequestId: params.requestId,
      prefer: 'return=representation',
      body: {
        amount: {
          currencyCode: params.currency.toUpperCase(),
          value: (params.amountCents / 100).toFixed(2),
        },
        customId: params.refundId,
        invoiceId: params.refundId,
      },
    });

    if (response.statusCode !== 201 && response.statusCode !== 200) {
      throw new Error(`PayPal refund failed with status ${response.statusCode}`);
    }

    return { id: response.result?.id, status: response.result?.status };
  }

  /** Current state of a refund (reconciliation, webhook re-fetch). */
  async getRefund(refundId: string): Promise<{ id?: string; status?: string }> {
    if (!this.paymentsController) {
      throw new Error('PayPal is not configured.');
    }
    const response = await this.paymentsController.getRefund({ refundId });
    return { id: response.result?.id, status: response.result?.status };
  }

  /**
   * Capture details: status (COMPLETED, PARTIALLY_REFUNDED, REFUNDED, ...),
   * the order it belongs to, amount in cents, currency and custom_id.
   */
  async getCapture(captureId: string): Promise<PayPalCaptureInfo> {
    if (!this.paymentsController) {
      throw new Error('PayPal is not configured.');
    }
    const response = await this.paymentsController.getCapturedPayment({ captureId });
    const r = response.result;
    const value = parseFloat(r?.amount?.value ?? '');
    return {
      id: r?.id ?? captureId,
      status: r?.status,
      orderId: r?.supplementaryData?.relatedIds?.orderId,
      amountCents: Number.isFinite(value) ? Math.round(value * 100) : undefined,
      currency: r?.amount?.currencyCode,
      customId: r?.customId,
    };
  }

  /** Capture id from a refund/reversal resource's rel "up" link. */
  static captureIdFromLinks(links: unknown): string | undefined {
    if (!Array.isArray(links)) return undefined;
    const up = links.find((l) => l && typeof l === 'object' && (l as { rel?: string }).rel === 'up') as
      | { href?: string }
      | undefined;
    return up?.href?.match(/\/captures\/([^/?#]+)/)?.[1];
  }

  /** Parses a PAYMENT.CAPTURE.* webhook resource (snake_case REST payload). */
  static captureFromResource(resource: Record<string, unknown>): PayPalCaptureInfo {
    const amount = resource.amount as { value?: string; currency_code?: string } | undefined;
    const value = parseFloat(amount?.value ?? '');
    const supplementary = resource.supplementary_data as { related_ids?: { order_id?: string } } | undefined;
    return {
      id: typeof resource.id === 'string' ? resource.id : undefined,
      status: typeof resource.status === 'string' ? resource.status : undefined,
      orderId: supplementary?.related_ids?.order_id,
      amountCents: Number.isFinite(value) ? Math.round(value * 100) : undefined,
      currency: amount?.currency_code,
      customId: typeof resource.custom_id === 'string' ? resource.custom_id : undefined,
    };
  }

  /**
   * First capture of an order with amount in cents (camelCase SDK model or
   * snake_case REST payload). customId is read from the capture or purchase unit.
   */
  static extractCapture(
    order: unknown,
  ): { id?: string; status?: string; amountCents?: number; currency?: string; customId?: string } | undefined {
    type Money = { value?: string; currencyCode?: string; currency_code?: string };
    type Capture = { id?: unknown; status?: unknown; amount?: Money; customId?: unknown; custom_id?: unknown };
    type Unit = { customId?: unknown; custom_id?: unknown; payments?: { captures?: Capture[] } };
    const o = order as { purchaseUnits?: Unit[]; purchase_units?: Unit[] } | null | undefined;
    const unit = (o?.purchaseUnits ?? o?.purchase_units)?.[0];
    const capture = unit?.payments?.captures?.[0];
    if (!capture) return undefined;
    const value = parseFloat(capture.amount?.value ?? '');
    const customId = capture.customId ?? capture.custom_id ?? unit?.customId ?? unit?.custom_id;
    return {
      id: typeof capture.id === 'string' ? capture.id : undefined,
      status: typeof capture.status === 'string' ? capture.status : undefined,
      amountCents: Number.isFinite(value) ? Math.round(value * 100) : undefined,
      currency: capture.amount?.currencyCode ?? capture.amount?.currency_code,
      customId: typeof customId === 'string' ? customId : undefined,
    };
  }

  /**
   * First capture id of an order (SDK models are camelCase; raw REST payloads
   * are snake_case, so both are accepted).
   */
  static extractCaptureId(order: unknown): string | undefined {
    const capture = PayPalService.firstCapture(order);
    return typeof capture?.id === 'string' ? capture.id : undefined;
  }

  static extractCaptureStatus(order: unknown): string | undefined {
    const capture = PayPalService.firstCapture(order);
    return typeof capture?.status === 'string' ? capture.status : undefined;
  }

  private static firstCapture(order: unknown): { id?: unknown; status?: unknown } | undefined {
    type Units = Array<{ payments?: { captures?: Array<{ id?: unknown; status?: unknown }> } }>;
    const o = order as { purchaseUnits?: Units; purchase_units?: Units } | null | undefined;
    const units = o?.purchaseUnits ?? o?.purchase_units;
    return units?.[0]?.payments?.captures?.[0];
  }

  /**
   * Verify PayPal webhook signature via REST API.
   */
  async verifyWebhookSignature(
    headers: Record<string, string | undefined>,
    body: Record<string, unknown>,
  ): Promise<boolean> {
    const webhookId = process.env.PAYPAL_WEBHOOK_ID;
    if (!webhookId) {
      console.warn('PAYPAL_WEBHOOK_ID not set — rejecting PayPal webhook');
      return false;
    }

    const transmissionId = headers['paypal-transmission-id'];
    const transmissionTime = headers['paypal-transmission-time'];
    const transmissionSig = headers['paypal-transmission-sig'];
    const certUrl = headers['paypal-cert-url'];
    const authAlgo = headers['paypal-auth-algo'];

    if (!transmissionId || !transmissionTime || !transmissionSig || !certUrl || !authAlgo) {
      return false;
    }

    const accessToken = await this.getAccessToken();
    if (!accessToken) {
      return false;
    }

    const mode = process.env.PAYPAL_MODE || 'sandbox';
    const baseUrl =
      mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

    const response = await fetch(`${baseUrl}/v1/notifications/verify-webhook-signature`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        auth_algo: authAlgo,
        cert_url: certUrl,
        transmission_id: transmissionId,
        transmission_sig: transmissionSig,
        transmission_time: transmissionTime,
        webhook_id: webhookId,
        webhook_event: body,
      }),
    });

    if (!response.ok) {
      return false;
    }

    const result = (await response.json()) as { verification_status?: string };
    return result.verification_status === 'SUCCESS';
  }

  private async getAccessToken(): Promise<string | null> {
    const clientId = process.env.PAYPAL_CLIENT_ID;
    const clientSecret = process.env.PAYPAL_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return null;
    }

    const mode = process.env.PAYPAL_MODE || 'sandbox';
    const baseUrl =
      mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

    const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const response = await fetch(`${baseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as { access_token?: string };
    return data.access_token ?? null;
  }
}
