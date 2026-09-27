import { IsEnum, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { Plan } from '@prisma/client';

export class ActivateTrialDto {
  @IsEnum(Plan)
  @IsNotEmpty()
  plan: Plan;
}

export class InitiatePaymentDto {
  @IsEnum(Plan)
  @IsNotEmpty()
  plan: Plan;

  @IsString()
  @IsNotEmpty()
  phone: string;

  @IsString()
  @IsNotEmpty()
  operator: string;

  @IsString()
  @IsNotEmpty()
  country: string;
}

export class SebPayWebhookDto {
  transaction_id?: string;
  external_reference?: string;
  status?: string;
  amount?: number;
  currency?: string;
  customer_phone?: string;
  created_at?: string;
  updated_at?: string;
}
