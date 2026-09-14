import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  Headers,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { QrCodesService } from './qr-codes.service.js';
import { CreateQrCodeDto, UpdateQrCodeDto, VerifyQrPasswordDto } from './dto/qr-code.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('qr-codes')
export class QrCodesController {
  constructor(private readonly qrCodesService: QrCodesService) {}

  @UseGuards(JwtAuthGuard)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateQrCodeDto,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const qr = await this.qrCodesService.create(userId, dto, queryWsId || headerWsId);
    return {
      message: 'QR Code créé avec succès !',
      qr,
      id: qr.id,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  async findAll(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const qrCodes = await this.qrCodesService.findAll(userId, queryWsId || headerWsId);
    return { qrCodes };
  }

  @Public()
  @Get('public/:slug')
  async getPublicInfo(@Param('slug') slug: string) {
    return await this.qrCodesService.getPublicInfo(slug);
  }

  @Public()
  @Post('public/:slug/verify-password')
  @HttpCode(HttpStatus.OK)
  async verifyPassword(
    @Param('slug') slug: string,
    @Body() dto: VerifyQrPasswordDto,
  ) {
    return await this.qrCodesService.verifyPassword(slug, dto.password);
  }

  @Public()
  @Get('scan/:slug')
  async handleScan(
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawIp =
      (req.headers['x-real-ip'] as string) ||
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.socket.remoteAddress ||
      '127.0.0.1';

    const ip = rawIp.replace(/^::ffff:/, '');
    const userAgent = req.headers['user-agent'];
    const referrer = req.headers['referer'] || (req.headers['referrer'] as string);

    const result = await this.qrCodesService.recordScan(slug, {
      ip,
      userAgent,
      referrer,
    });

    if (!result) {
      return res.status(404).send('QR Code introuvable ou désactivé.');
    }

    const frontendUrl = process.env.FRONTEND_URL || 'https://blipzy-ecru.vercel.app';

    if (result.type === 'URL' && result.destinationUrl && !result.hasPassword) {
      let dest = result.destinationUrl.trim();
      if (!/^https?:\/\//i.test(dest)) {
        dest = `https://${dest}`;
      }
      return res.redirect(302, dest);
    }

    return res.redirect(302, `${frontendUrl}/qr/view/${slug}`);
  }

  @Public()
  @Get(':id/render')
  async renderImage(
    @Param('id') id: string,
    @Query('format') format: 'png' | 'svg' = 'png',
    @Query('size') size?: string,
    @Res() res?: Response,
  ) {
    const parsedSize = size ? parseInt(size, 10) : 512;
    const image = await this.qrCodesService.renderImage(id, format, { size: parsedSize });

    if (format === 'svg') {
      res?.setHeader('Content-Type', 'image/svg+xml');
      res?.setHeader('Content-Disposition', `inline; filename="qrcode-${id}.svg"`);
      return res?.send(image);
    }

    res?.setHeader('Content-Type', 'image/png');
    res?.setHeader('Content-Disposition', `inline; filename="qrcode-${id}.png"`);
    return res?.send(image);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findOne(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ) {
    return await this.qrCodesService.findOneWithAnalytics(userId, id);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateQrCodeDto,
  ) {
    const qr = await this.qrCodesService.update(userId, id, dto);
    return {
      message: 'QR Code mis à jour avec succès.',
      qr,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  async delete(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ) {
    return await this.qrCodesService.delete(userId, id);
  }
}
