import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PaymentsService } from './payments.service.js';
import { ActivateTrialDto, InitiatePaymentDto, SebPayWebhookDto } from './dto/payment.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @UseGuards(JwtAuthGuard)
  @Post('trial')
  @HttpCode(HttpStatus.OK)
  async activateTrial(
    @CurrentUser('id') userId: string,
    @Body() dto: ActivateTrialDto,
  ) {
    return await this.paymentsService.activateTrial(userId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('downgrade-free')
  @HttpCode(HttpStatus.OK)
  async downgradeToFree(@CurrentUser('id') userId: string) {
    return await this.paymentsService.downgradeToFree(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Post('initiate')
  @HttpCode(HttpStatus.OK)
  async initiatePayment(
    @CurrentUser('id') userId: string,
    @Body() dto: InitiatePaymentDto,
  ) {
    return await this.paymentsService.initiatePayment(userId, dto);
  }

  @Public()
  @Post('webhook/sebpay')
  @HttpCode(HttpStatus.OK)
  async handleSebPayWebhook(
    @Body() payload: SebPayWebhookDto,
    @Headers('x-sebpay-signature') signature?: string,
  ) {
    return await this.paymentsService.handleSebPayWebhook(payload, signature);
  }

  @Public()
  @Get('my-ip')
  async getOutboundIp() {
    return await this.paymentsService.getOutboundIp();
  }

  @UseGuards(JwtAuthGuard)
  @Get('status/:reference')
  async checkPaymentStatus(
    @CurrentUser('id') userId: string,
    @Param('reference') reference: string,
  ) {
    return await this.paymentsService.checkPaymentStatus(userId, reference);
  }

  @UseGuards(JwtAuthGuard)
  @Post('sync-latest')
  @HttpCode(HttpStatus.OK)
  async syncLatestPaymentPost(@CurrentUser('id') userId: string) {
    return await this.paymentsService.syncLatestPayment(userId);
  }

  @UseGuards(JwtAuthGuard)
  @Get('sync-latest')
  async syncLatestPaymentGet(@CurrentUser('id') userId: string) {
    return await this.paymentsService.syncLatestPayment(userId);
  }
}
