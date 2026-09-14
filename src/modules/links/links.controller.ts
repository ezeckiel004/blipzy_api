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
  Req,
  Res,
  UseGuards,
  Headers,
  Query,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { LinksService } from './links.service.js';
import { CreateLinkDto, UpdateLinkDto } from './dto/link.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('links')
export class LinksController {
  constructor(private readonly linksService: LinksService) {}

  @UseGuards(JwtAuthGuard)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateLinkDto,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const link = await this.linksService.create(userId, dto, queryWsId || headerWsId);
    return {
      message: 'Lien court créé avec succès !',
      link,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  async findAll(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const links = await this.linksService.findAll(userId, queryWsId || headerWsId);
    return { links };
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findOne(
    @CurrentUser('id') userId: string,
    @Param('id') linkId: string,
  ) {
    return await this.linksService.findOneWithAnalytics(userId, linkId);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async update(
    @CurrentUser('id') userId: string,
    @Param('id') linkId: string,
    @Body() dto: UpdateLinkDto,
  ) {
    const link = await this.linksService.update(userId, linkId, dto);
    return {
      message: 'Lien mis à jour avec succès.',
      link,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  async delete(
    @CurrentUser('id') userId: string,
    @Param('id') linkId: string,
  ) {
    return await this.linksService.delete(userId, linkId);
  }

  /**
   * Route publique de redirection rapide (< 200ms)
   */
  @Public()
  @Get('r/:slug')
  async redirect(
    @Param('slug') slug: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const rawIp =
      (req.headers['x-real-ip'] as string) ||
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      (req.headers['cf-connecting-ip'] as string) ||
      req.socket.remoteAddress ||
      '127.0.0.1';

    const ip = rawIp.replace(/^::ffff:/, ''); // Nettoyer le préfixe IPv6 local
    const userAgent = req.headers['user-agent'];
    const referrer = req.headers['referer'] || (req.headers['referrer'] as string);

    const originalUrl = await this.linksService.recordClick(slug, {
      ip,
      userAgent,
      referrer,
    });

    if (!originalUrl) {
      return res.status(404).send('Lien introuvable, inactif ou expiré.');
    }

    return res.redirect(302, originalUrl);
  }
}
