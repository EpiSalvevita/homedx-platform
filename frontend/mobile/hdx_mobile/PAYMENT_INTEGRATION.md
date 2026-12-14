# Payment Integration Guide

Payments use the **mobile REST API** and payment-provider SDKs on the client. Card data never touches your servers.

**Flutter client:** `lib/services/payment_service.dart`  
**Backend:** `MobilePaymentService` + `mobile-payment.controller.ts`  
**Webhooks:** `POST /webhooks/stripe`, `POST /webhooks/paypal`

All mobile payment routes require JWT auth (`Authorization: Bearer …` or `x-auth-token`). `refund-payment` additionally requires the `ADMIN` role.

Base path: `/gg-homedx-json/gg-api/v1`

## Security model

- **Server computes charge amount** — clients cannot set arbitrary prices. `create-payment` prices the cart from the `Product` table; only `productId` (Product id or sku) and `quantity` are read from each item. Client-sent `name` / `unitPrice` are ignored, and a top-level `amount` is rejected by validation. Unknown, inactive or unlisted products fail the request (no fallback price).
- **Only the server marks payments `COMPLETED`, `PARTIALLY_REFUNDED` or `REFUNDED`** — via Stripe webhook / `confirm-stripe-payment`, PayPal `capture-paypal-order` / verified webhook, or an admin `refund-payment`. Refund status is always recomputed from `Refund` rows, so a late `payment_intent.succeeded` cannot reset a refunded payment.
- **`update-payment` does not accept `status`** — only links provider IDs before capture.

## Shop catalogue

Products live in the `Product` table (`sku` unique, `priceCents`, `currency`, `active`, `listedInShop`, `sortOrder`, `type`, `category`, optional `testTypeId`, `metadata`).

- Source of truth for prices: `backend/src/config/product-catalogue.ts`. Apply with `cd backend && npm run seed:products` (idempotent upsert by sku).
- The migration `20261214120000_add_products_and_refunds` inserts the same rows once, so a fresh `prisma migrate deploy` can take payments before the seed runs.
- `rapid-test-fee` (24.99 EUR, list price 29.99) is charged when `create-payment` has no items and backs `get-payment-amount`. It is `listedInShop: false`, so it is not in `get-product-list` and cannot be put in a cart. If it is missing or inactive, payments without items fail with `PRICE_NOT_CONFIGURED` (fail closed).
- To change a price: edit the catalogue file, run the seed. Never in the app.

## Payment methods

### 1. Credit card (Stripe)

**Package:** `flutter_stripe` (PaymentSheet — no custom PAN fields)

**Flow:**

1. App calls `POST create-payment` → payment record (`PENDING`, server amount)
2. App calls `POST create-stripe-payment-intent` with `paymentId` → `clientSecret`
3. Stripe PaymentSheet confirms on device
4. App calls `POST confirm-stripe-payment` with `paymentId` (or polls `get-payment` until webhook completes)

**Setup:**

Backend `backend/.env`:

```env
STRIPE_SECRET_KEY=sk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

Flutter `frontend/mobile/hdx_mobile/.env` (bundled asset — **publishable key only**):

```env
STRIPE_PUBLISHABLE_KEY=pk_test_...
```

### 2. PayPal

**Package:** `webview_flutter` (navigation restricted to PayPal hosts)

**Flow:**

1. App calls `POST create-payment`
2. App calls `POST create-paypal-order` with `paymentId`, optional `returnUrl` / `cancelUrl`
3. User completes checkout in PayPal WebView
4. App calls `POST capture-paypal-order` with `paymentId` (server captures funds)
5. PayPal webhook (`CHECKOUT.ORDER.APPROVED`) can also complete after signature verification

**Setup:**

```env
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_MODE=sandbox
```

### 3. SEPA bank transfer

Manual flow: payment stays `PENDING` until admin confirms bank receipt.

## REST endpoints

### Get product list

`POST /gg-homedx-json/gg-api/v1/get-product-list` (JWT, same as the shop screen)

Returns active products with `listedInShop = true`, ordered by `sortOrder`:

```json
{ "success": true, "products": [{ "id": "test-strip-1", "sku": "test-strip-1", "name": "…", "description": "…", "price": 24.99, "priceCents": 2499, "currency": "EUR", "type": "PHYSICAL", "category": "TEST_STRIP", "imageUrl": "", "testTypeId": null, "metadata": { "packSize": 5 } }] }
```

`price` is display-only; orders are always priced server-side.

### Get payment amount

`POST /gg-homedx-json/gg-api/v1/get-payment-amount`

Rapid-test fee from the `rapid-test-fee` product: `amount` (list price, 29.99), `reducedAmount` (charged, 24.99), `discount` (5.0), `discountType` (`"percentage"`, kept for backwards compatibility although the discount is absolute), `currency`.

### Create payment

`POST /gg-homedx-json/gg-api/v1/create-payment`

```json
{
  "paymentMethod": "CREDIT_CARD",
  "rapidTestId": "optional-rapid-test-id",
  "items": [{ "productId": "test-strip-1", "quantity": 2 }]
}
```

Amount and currency are set server-side: from the items' `Product` prices, or the `rapid-test-fee` product when `items` is empty. Older app builds also send `name` and `unitPrice` per item; both are ignored. Max 100 per product per order; mixed currencies are rejected.

Payment records returned by `get-payment` / `list-payments` include `refundedAmountCents` and `refundedAmount`.

### Get payment status

`POST /gg-homedx-json/gg-api/v1/get-payment`

```json
{ "paymentId": "payment-uuid" }
```

### Create Stripe PaymentIntent

`POST /gg-homedx-json/gg-api/v1/create-stripe-payment-intent`

```json
{ "paymentId": "payment-uuid" }
```

### Confirm Stripe payment (server checks PaymentIntent)

`POST /gg-homedx-json/gg-api/v1/confirm-stripe-payment`

```json
{ "paymentId": "payment-uuid" }
```

### Create PayPal order

`POST /gg-homedx-json/gg-api/v1/create-paypal-order`

```json
{
  "paymentId": "payment-uuid",
  "returnUrl": "https://example.com/paypal/return",
  "cancelUrl": "https://example.com/paypal/cancel"
}
```

### Capture PayPal order (server-side)

`POST /gg-homedx-json/gg-api/v1/capture-paypal-order`

```json
{
  "paymentId": "payment-uuid",
  "paypalOrderId": "optional-if-not-stored"
}
```

### Update payment (metadata only)

`POST /gg-homedx-json/gg-api/v1/update-payment`

```json
{
  "paymentId": "payment-uuid",
  "paymentIntentId": "optional",
  "paypalOrderId": "optional"
}
```

### Refund payment (ADMIN only)

`POST /gg-homedx-json/gg-api/v1/refund-payment`

```json
{
  "paymentId": "payment-id",
  "amountCents": 1000,
  "reason": "optional, max 500 chars",
  "idempotencyKey": "client-generated-uuid"
}
```

- Omit `amountCents` for a full refund of the remaining amount.
- Allowed only for `COMPLETED` / `PARTIALLY_REFUNDED` payments paid by card (Stripe) or PayPal.
- The amount never exceeds captured minus already pending/succeeded refunds (`REFUND_EXCEEDS_CAPTURED`). Requests for one payment are serialised with a row lock.
- `idempotencyKey` is required (8-128 chars, `[A-Za-z0-9_:.-]`). The same key returns the same refund with `replayed: true` and no second provider call; reusing it for another payment or amount returns `IDEMPOTENCY_KEY_REUSED`. The provider call also carries an idempotency key (Stripe `Idempotency-Key`, PayPal `PayPal-Request-Id`).
- Stripe: `refunds.create` on the PaymentIntent. PayPal: `refundCapturedPayment` on the capture (capture id stored at capture time in `Payment.paypalCaptureId`; looked up from the order for older payments).
- A provider error marks the refund `FAILED` and returns `REFUND_PROVIDER_FAILED`; the payment is unchanged.
- A provider `pending` state leaves the refund `PENDING` until the webhook converges it.
- `AuditLog` gets metadata only (refund id, amount, currency, provider, status). The reason text is stored on the `Refund` row and never logged.
- Response: `{ success, refund: { id, amountCents, status, provider, … }, payment: { id, status, refundedAmountCents, … }, replayed }`.

## Webhooks (backend)

| Provider | URL | Verification |
|----------|-----|--------------|
| Stripe | `https://your-host/webhooks/stripe` | `STRIPE_WEBHOOK_SECRET` |
| PayPal | `https://your-host/webhooks/paypal` | `PAYPAL_WEBHOOK_ID` + transmission headers |

The Nest app uses `rawBody: true` for Stripe signature verification.

Handled events:

| Provider | Event | Effect |
|----------|-------|--------|
| Stripe | `payment_intent.succeeded` | Marks a `PENDING` payment `COMPLETED` (never resets a refunded one) |
| Stripe | `refund.created`, `refund.updated`, `refund.failed` | Upserts the `Refund` (by Stripe id, or our `metadata.refundId`), records dashboard refunds, recomputes the payment |
| Stripe | `charge.refunded` | Lists the PaymentIntent's refunds and syncs each |
| PayPal | `CHECKOUT.ORDER.APPROVED` | Captures and marks `COMPLETED` |
| PayPal | `PAYMENT.CAPTURE.REFUNDED` | Upserts the `Refund` (by PayPal refund id, capture id from the `up` link), recomputes the payment |

All refund handlers are idempotent: replays converge on one `Refund` row per provider refund id, and a late `pending` event never moves a finished refund backwards. Subscribe the Stripe endpoint to the refund events and the PayPal webhook to `PAYMENT.CAPTURE.REFUNDED`.

## Testing

- Stripe test cards: https://stripe.com/docs/testing
- PayPal sandbox: https://developer.paypal.com
- Backend e2e: `backend/test/payments-mobile.e2e-spec.ts`, `backend/test/shop-catalog-refunds.e2e-spec.ts` (real Postgres, Stripe/PayPal mocked: catalogue, server-side pricing, refunds, refund webhooks)

## Resources

- [Stripe Flutter SDK](https://pub.dev/packages/flutter_stripe)
- [PayPal Checkout](https://developer.paypal.com/docs/checkout/)
