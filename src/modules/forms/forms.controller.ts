import {
  BadRequestException,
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
  UploadedFile,
  UseGuards,
  UseInterceptors,
  Headers,
  Query,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { FormsService } from './forms.service.js';
import { CreateFormDto, SubmitFormDto, UpdateFormDto } from './dto/form.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('forms')
export class FormsController {
  constructor(private readonly formsService: FormsService) {}

  @UseGuards(JwtAuthGuard)
  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateFormDto,
    @Req() req: Request,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const rawFields = req.body?.fieldsConfig || dto.fieldsConfig;
    const form = await this.formsService.create(
      userId,
      {
        ...dto,
        fieldsConfig: rawFields,
      },
      queryWsId || headerWsId,
    );
    return {
      message: 'Formulaire créé avec succès !',
      form,
      id: form.id,
      slug: form.slug,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Get('quotas')
  async getQuotas(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    return await this.formsService.getUserQuotas(userId, queryWsId || headerWsId);
  }

  @UseGuards(JwtAuthGuard)
  @Get()
  async findAll(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const forms = await this.formsService.findAll(userId, queryWsId || headerWsId);
    return { forms };
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findOne(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return await this.formsService.findOne(userId, id);
  }

  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateFormDto,
    @Req() req: Request,
  ) {
    const rawFields =
      req.body?.fieldsConfig !== undefined ? req.body.fieldsConfig : dto.fieldsConfig;
    const form = await this.formsService.update(userId, id, {
      ...dto,
      fieldsConfig: rawFields,
    });
    return {
      message: 'Formulaire mis à jour avec succès.',
      form,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  async delete(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return await this.formsService.delete(userId, id);
  }

  @UseGuards(JwtAuthGuard)
  @Get(':id/export')
  async exportCsv(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const { filename, csv } = await this.formsService.exportCsv(userId, id);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  }

  // ==========================================
  // ENDPOINTS PUBLICS (POUR LES RÉPONDANTS)
  // ==========================================

  @Public()
  @Get('public/:slug')
  async getPublicForm(@Param('slug') slug: string) {
    return await this.formsService.getPublicForm(slug);
  }

  @Public()
  @Post('public/:slug/submit')
  @HttpCode(HttpStatus.OK)
  async submit(
    @Param('slug') slug: string,
    @Body() dto: SubmitFormDto,
    @Req() req: Request,
  ) {
    const reqInfo = {
      ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress,
      userAgent: req.headers['user-agent'],
    };

    const submissionData = req.body?.data || dto.data || {};
    const examMetrics = req.body?.examMetrics || dto.examMetrics;
    return await this.formsService.submit(
      slug,
      { data: submissionData, examMetrics },
      reqInfo,
    );
  }

  @Public()
  @Post('public/:slug/upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 50 * 1024 * 1024, // 50 Mo max
      },
    }),
  )
  @HttpCode(HttpStatus.CREATED)
  async uploadMedia(
    @Param('slug') slug: string,
    @UploadedFile() file: any,
  ) {
    const result = await this.formsService.uploadFormMedia(slug, file);
    return {
      message: 'Fichier audio/média téléversé avec succès sur Cloudflare R2 !',
      data: result,
      ...result,
    };
  }

  @Public()
  @Get('public/uploads/stream')
  async streamMedia(
    @Query('key') key: string,
    @Res() res: Response,
  ) {
    if (!key) {
      throw new BadRequestException('La Clé du fichier est requise.');
    }
    const { stream, contentLength, contentType } = await this.formsService.getFormMediaStream(key);

    if (contentType) {
      res.setHeader('Content-Type', contentType);
    } else {
      res.setHeader('Content-Type', 'audio/webm');
    }
    if (contentLength) {
      res.setHeader('Content-Length', contentLength);
    }
    res.setHeader('Accept-Ranges', 'bytes');
    return stream.pipe(res);
  }
}
