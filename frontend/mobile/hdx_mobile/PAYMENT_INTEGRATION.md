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
- **Provider ids are server-set.** `stripePaymentIntentId` / `paypalOrderId` are written only by `create-stripe-payment-intent` / `create-paypal-order` (payment must be `PENDING`), are unique per payment, and are frozen once the payment is settled. `update-payment` never writes them.
- **Completion is verified against the payment.** Stripe (confirm and webhook): `intent.metadata.paymentId` must be the payment id, `amount_received` must equal the amount in cents, currency must match. PayPal (capture and webhooks): only the server-stored order is captured; the captured amount, currency and `custom_id` must match (`custom_id` is required for orders created by this release, flag `Payment.paypalCustomIdSet`; optional for older orders). A mismatch leaves the payment `PENDING` with `failureReason` `PROVIDER_<reason>`. A verified completion sets `Payment.providerVerifiedAt`.
- **Refund before success never completes.** Completion runs under the payment row lock. It is refused when a `PENDING`/`SUCCEEDED` `Refund` row exists for the payment or the Stripe charge (`intent.latest_charge`) reports `amount_refunded > 0` or `disputed` (Stripe leaves `intent.status` and `amount_received` unchanged after a refund). The payment stays `PENDING` with `failureReason` `PROVIDER_REFUNDED_WHILE_PENDING` / `PROVIDER_DISPUTED` and an id-only error log; finance resolves it.
- **Provider alerts are record-and-alert, no status change.** Disputes (Stripe `charge.dispute.*`), PayPal `PAYMENT.CAPTURE.DENIED` / `REVERSED`, and a second succeeded Stripe intent for an already settled payment append to `Payment.providerAlert` (`STRIPE_DISPUTE_<STATUS>`, `PAYPAL_CAPTURE_DENIED`, `PAYPAL_CAPTURE_REVERSED`, `DUPLICATE_CAPTURE:<intentId or captureId>`; last 10 distinct alerts, `;`-separated; the error log holds the full history) and log an error with ids only. A completed PayPal capture on an already settled payment, or on an order no payment is bound to (matched by `custom_id`), raises `DUPLICATE_CAPTURE`. We deliberately did not add a `DISPUTED` payment status: it would need app, refund and reporting changes, and the money outcome of a dispute is decided by the provider and finance, not by this server. Monitor `SELECT id, "providerAlert" FROM "Payment" WHERE "providerAlert" IS NOT NULL;`.
- **Legacy payments are re-verified before their first refund.** A settled payment without `providerVerifiedAt` (completed before this release) is checked against the provider first: Stripe intent `metadata.paymentId`, `amount_received` and currency; PayPal capture order, amount and currency. A mismatch returns `LEGACY_PAYMENT_VERIFICATION_FAILED` and creates no refund; a provider read failure returns `LEGACY_VERIFICATION_UNAVAILABLE`.

## Shop catalogue

Products live in the `Product` table (`sku` unique, `priceCents`, `currency`, `active`, `listedInShop`, `sortOrder`, `type`, `category`, optional `testTypeId`, `metadata`).

- Source of truth for prices: `backend/src/config/product-catalogue.ts`. Apply with `cd backend && npm run seed:products` (idempotent upsert by sku).
- The migration `20261214120300_add_products_and_refunds` inserts the same rows once, so a fresh `prisma migrate deploy` can take payments before the seed runs.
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
2. App calls `POST create-paypal-order` with `paymentId`, optional `returnUrl` / `cancelUrl` (without `paymentId` the server creates a rapid-test-fee payment and returns its `paymentId`; orders are never unbound)
3. User completes checkout in PayPal WebView
4. App calls `POST capture-paypal-order` with `paymentId` (server captures the stored order and checks the amount)
5. PayPal webhook (`CHECKOUT.ORDER.APPROVED`) can also complete after signature verification

**Setup:**

```env
PAYPAL_CLIENT_ID=...
PAYPAL_CLIENT_SECRET=...
PAYPAL_WEBHOOK_ID=...
PAYPAL_MODE=sandbox
# Optional: allowed returnUrl/cancelUrl (comma-separated; "/" suffix = prefix). Default https://homedx.app/paypal/
PAYPAL_REDIRECT_URL_ALLOWLIST=https://homedx.app/paypal/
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
  "returnUrl": "https://homedx.app/paypal/return",
  "cancelUrl": "https://homedx.app/paypal/cancel"
}
```

- `returnUrl` / `cancelUrl` must match `PAYPAL_REDIRECT_URL_ALLOWLIST` (comma-separated; an entry ending in `/` is a URL prefix, otherwise an exact URL). Default when unset: `https://homedx.app/paypal/`. Otherwise `REDIRECT_URL_NOT_ALLOWED`.
- Without `paymentId`, the user's latest unbound `PENDING` rapid-test-fee PayPal payment is reused, or a new one is created; if PayPal rejects the order, a payment created by this call is deleted again (no orphans).
- The order carries `custom_id` = payment id; the payment is flagged `paypalCustomIdSet` so captures must carry it.
- The normalised URL that passed the allowlist is what is sent to PayPal.
- Both `create-paypal-order` and `create-stripe-payment-intent` refuse a payment with a capture in flight (`PAYMENT_CAPTURE_PENDING`) or a blocked one (`PAYMENT_BLOCKED`: refunded or disputed while pending, or any `providerAlert`) until finance has resolved it.

### Capture PayPal order (server-side)

`POST /gg-homedx-json/gg-api/v1/capture-paypal-order`

```json
{
  "paymentId": "payment-uuid",
  "paypalOrderId": "optional-if-not-stored"
}
```

- If the capture call fails (for example `422 ORDER_ALREADY_CAPTURED` after the webhook or a second tap captured it), the order is read back and used when it carries a capture.
- A `PENDING` capture (eCheck, risk review) keeps the payment `PENDING` and stores the capture id; `PAYMENT.CAPTURE.COMPLETED` completes it later.

### Update payment (legacy, read-only)

`POST /gg-homedx-json/gg-api/v1/update-payment`

```json
{
  "paymentId": "payment-uuid",
  "paymentIntentId": "optional",
  "paypalOrderId": "optional"
}
```

Provider ids are server-managed. A value that differs from the stored one returns `PROVIDER_ID_SERVER_MANAGED`; nothing is written.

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
- `idempotencyKey` is required (8-128 chars, `[A-Za-z0-9_.-]`; `:` is reserved for webhook-created keys). The same key with the same request (`paymentId` and `amountCents`, or "full") returns the same refund with `replayed: true` and no second provider call; any other reuse returns `IDEMPOTENCY_KEY_REUSED`. Replaying a failed refund returns `REFUND_FAILED`. The provider call also carries an idempotency key (Stripe `Idempotency-Key`, PayPal `PayPal-Request-Id`).
- The provider comes from the server-stored id that completed the payment (`transactionId` = intent id or order id), not `payment.method`.
- Stripe: `refunds.create` on the PaymentIntent with `metadata.refundId`. PayPal: `refundCapturedPayment` on the capture with `custom_id` / `invoice_id` = Refund id (capture id stored at capture time in `Payment.paypalCaptureId`; looked up from the order for older payments).
- A definitive provider rejection (4xx) marks the refund `FAILED` and returns `REFUND_PROVIDER_FAILED`. An ambiguous error (timeout, 5xx, network) keeps it `PENDING` and still reserving its amount, and returns `{ success: false, error: "REFUND_PENDING_RECONCILIATION", refundId }` (pass `refundId` to `reconcile-refund`).
- A provider `pending` state leaves the refund `PENDING` until the webhook converges it.
- `AuditLog` gets metadata only (refund id, amount, currency, provider, status). The reason text is stored on the `Refund` row and never logged.
- Response: `{ success, refund: { id, amountCents, status, provider, … }, payment: { id, status, refundedAmountCents, … }, replayed }`.

### Reconcile refund (ADMIN only)

`POST /gg-homedx-json/gg-api/v1/reconcile-refund` with `{ "refundId": "..." }`

Re-reads the refund from the provider and applies it. Stripe: by refund id, else by `metadata.refundId` among the intent's refunds (a `PENDING` refund not found after 15 minutes becomes `FAILED` / `NOT_FOUND_AT_PROVIDER`). PayPal: by refund id, else among the order's refunds by `invoice_id`; if it is not there and the refund is younger than 45 days (PayPal's `PayPal-Request-Id` retention) the refund call is repeated with the same request id; after 45 days it is never re-issued and becomes `FAILED` / `NOT_FOUND_AT_PROVIDER`.

- A failed provider read (any status, including 401/403/404) keeps the refund `PENDING` and returns `REFUND_RECONCILE_FAILED`. Only a definitive 4xx from the PayPal re-issue counts as a rejection (`PROVIDER_REJECTED`).
- Verdicts the server derives itself (`NOT_FOUND_AT_PROVIDER`, `PROVIDER_REJECTED`) apply only if, under the lock, the refund is still `PENDING` without a provider refund id; a webhook that settled it meanwhile wins, and `SUCCEEDED` never becomes `FAILED` this way.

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
| Stripe | `charge.refunded` | Lists the PaymentIntent's refunds and syncs each. On a `PENDING` payment the refunds are recorded and block completion; nothing is completed |
| Stripe | `charge.dispute.created`, `charge.dispute.closed` | Record and alert: `providerAlert = STRIPE_DISPUTE_<STATUS>`, no status change |
| PayPal | `CHECKOUT.ORDER.APPROVED` | Captures and marks `COMPLETED` |
| PayPal | `PAYMENT.CAPTURE.COMPLETED` | Completes a payment whose capture was `PENDING`: capture must belong to the stored order (`supplementary_data.related_ids.order_id`) and match `custom_id`, amount and currency |
| PayPal | `PAYMENT.CAPTURE.DENIED`, `PAYMENT.CAPTURE.REVERSED` | Record and alert: `providerAlert = PAYPAL_CAPTURE_DENIED / REVERSED`, no status change |
| PayPal | `PAYMENT.CAPTURE.REFUNDED` | Upserts the `Refund` (by PayPal refund id, capture id from the `up` link), recomputes the payment |

All refund handlers are idempotent: replays converge on one `Refund` row per provider refund id. Transitions run under the payment row lock: a late `pending` never overwrites a finished refund, and a webhook cannot move `FAILED` to `SUCCEEDED` without the server re-fetching the refund from the provider. Our own refunds are matched by Stripe `metadata.refundId` or PayPal `custom_id` (the PayPal capture must belong to that refund's payment, and a refund already bound to another provider refund id is never rebound); a webhook that recorded our provider refund as an external row first is merged into our row; PayPal refunds of payments captured before `paypalCaptureId` existed are matched via capture -> order. Refunds in another currency than the payment are ignored. Subscribe the Stripe endpoint to `payment_intent.succeeded`, the refund events, `charge.refunded` and `charge.dispute.created|closed`, and the PayPal webhook to `CHECKOUT.ORDER.APPROVED` and `PAYMENT.CAPTURE.COMPLETED|DENIED|REVERSED|REFUNDED`.

## Testing

- Stripe test cards: https://stripe.com/docs/testing
- PayPal sandbox: https://developer.paypal.com
- Backend e2e: `backend/test/payments-mobile.e2e-spec.ts`, `backend/test/shop-catalog-refunds.e2e-spec.ts` (real Postgres, Stripe/PayPal mocked: catalogue, server-side pricing, refunds, refund webhooks)

## Resources

- [Stripe Flutter SDK](https://pub.dev/packages/flutter_stripe)
- [PayPal Checkout](https://developer.paypal.com/docs/checkout/)
