import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

/**
 * Only productId (Product id or sku) and quantity are used. name and unitPrice
 * are still accepted from older app builds but ignored: the server prices the
 * cart from the Product catalogue.
 */
export class PaymentLineItemDto {
  @IsString()
  @MinLength(1)
  productId: string;

  @IsInt()
  @Min(1)
  quantity: number;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsNumber()
  unitPrice?: number;
}

export class CreatePaymentDto {
  @IsOptional()
  @IsString()
  rapidTestId?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  paymentMethod?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PaymentLineItemDto)
  items?: PaymentLineItemDto[];
}

export class StripeIntentDto {
  @IsString()
  @MinLength(1)
  paymentId: string;
}

export class PayPalOrderDto {
  @IsOptional()
  @IsString()
  paymentId?: string;

  @IsOptional()
  @IsString()
  returnUrl?: string;

  @IsOptional()
  @IsString()
  cancelUrl?: string;
}

export class PaymentIdDto {
  @IsString()
  @MinLength(1)
  paymentId: string;
}

export class CapturePayPalOrderDto {
  @IsString()
  @MinLength(1)
  paymentId: string;

  @IsOptional()
  @IsString()
  paypalOrderId?: string;
}

export class RefundPaymentDto {
  @IsString()
  @MinLength(1)
  paymentId: string;

  /** Partial refund in cents. Omit to refund the whole remaining amount. */
  @IsOptional()
  @IsInt()
  @Min(1)
  amountCents?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  /** Client-generated (e.g. UUID); the same key always returns the same refund. */
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  @Matches(/^[A-Za-z0-9_.-]+$/)
  idempotencyKey: string;
}

export class ReconcileRefundDto {
  @IsString()
  @MinLength(1)
  refundId: string;
}

export class UpdatePaymentDto {
  @IsString()
  @MinLength(1)
  paymentId: string;

  @IsOptional()
  @IsString()
  paymentIntentId?: string;

  @IsOptional()
  @IsString()
  paypalOrderId?: string;
}
