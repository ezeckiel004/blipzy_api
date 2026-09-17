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
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
  Headers,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { FilesService } from './files.service.js';
import {
  UpdateAlbumDto,
  UpdateFileDto,
  UploadAlbumDto,
  UploadedFilePayload,
  UploadFileDto,
  VerifyFilePasswordDto,
} from './dto/file.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('files')
export class FilesController {
  constructor(private readonly filesService: FilesService) {}

  /**
   * Upload d'un fichier avec gestion de quotas et stockage Cloudflare R2
   */
  @UseGuards(JwtAuthGuard)
  @Post('upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 1024 * 1024 * 1024, // 1 Go max supporté par NestJS
      },
    }),
  )
  @HttpCode(HttpStatus.CREATED)
  async upload(
    @CurrentUser('id') userId: string,
    @UploadedFile() file: any,
    @Body() dto: UploadFileDto,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const sharedFile = await this.filesService.upload(
      userId,
      file as UploadedFilePayload,
      dto,
      queryWsId || headerWsId,
    );
    return {
      message: 'Fichier uploadé et partagé avec succès !',
      file: sharedFile,
      id: sharedFile.id,
      slug: sharedFile.slug,
    };
  }

  /**
   * Upload d'un album multi-fichiers
   */
  @UseGuards(JwtAuthGuard)
  @Post('album/upload')
  @UseInterceptors(
    FilesInterceptor('files', 250, {
      limits: {
        fileSize: 1024 * 1024 * 1024,
      },
    }),
  )
  @HttpCode(HttpStatus.CREATED)
  async uploadAlbum(
    @CurrentUser('id') userId: string,
    @UploadedFiles() files: any[],
    @Body() dto: UploadAlbumDto,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const album = await this.filesService.uploadAlbum(
      userId,
      files as UploadedFilePayload[],
      dto,
      queryWsId || headerWsId,
    );
    return {
      message: 'Album créé et partagé avec succès !',
      album,
      id: album.id,
      slug: album.slug,
    };
  }

  /**
   * Quotas de fichiers de l'utilisateur
   */
  @UseGuards(JwtAuthGuard)
  @Get('quotas')
  async getQuotas(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    return await this.filesService.getUserQuotas(userId, queryWsId || headerWsId);
  }

  /**
   * Liste des fichiers et albums de l'utilisateur
   */
  @UseGuards(JwtAuthGuard)
  @Get()
  async findAll(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const { files, albums } = await this.filesService.findAll(userId, queryWsId || headerWsId);
    return { files, albums };
  }

  /**
   * Détails d'un album et ses fichiers
   */
  @UseGuards(JwtAuthGuard)
  @Get('album/:id')
  async findOneAlbum(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return await this.filesService.getAlbum(userId, id);
  }

  /**
   * Suppression d'un album complet et de ses fichiers
   */
  @UseGuards(JwtAuthGuard)
  @Delete('album/:id')
  async deleteAlbum(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return await this.filesService.deleteAlbum(userId, id);
  }

  /**
   * Mise à jour des métadonnées d'un album
   */
  @UseGuards(JwtAuthGuard)
  @Patch('album/:id')
  async updateAlbum(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateAlbumDto,
  ) {
    const album = await this.filesService.updateAlbum(userId, id, dto);
    return {
      message: 'Album mis à jour avec succès.',
      album,
    };
  }

  /**
   * Détails d'un fichier et son historique de téléchargements
   */
  @UseGuards(JwtAuthGuard)
  @Get(':id')
  async findOne(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return await this.filesService.findOne(userId, id);
  }

  /**
   * Mise à jour des paramètres d'un fichier (titre, mot de passe, expiration, limite)
   */
  @UseGuards(JwtAuthGuard)
  @Patch(':id')
  async update(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateFileDto,
  ) {
    const file = await this.filesService.update(userId, id, dto);
    return {
      message: 'Fichier mis à jour avec succès.',
      file,
    };
  }

  /**
   * Suppression d'un fichier
   */
  @UseGuards(JwtAuthGuard)
  @Delete(':id')
  async delete(@CurrentUser('id') userId: string, @Param('id') id: string) {
    return await this.filesService.delete(userId, id);
  }

  // ==========================================
  // ENDPOINTS PUBLICS (TÉLÉCHARGEMENT & PRÉVISUALISATION)
  // ==========================================

  /**
   * Informations publiques d'un fichier (pour affichage de la page de téléchargement)
   */
  @Public()
  @Get('public/:slug')
  async getPublicInfo(@Param('slug') slug: string) {
    return await this.filesService.getPublicInfo(slug);
  }

  /**
   * Vérification du mot de passe pour un fichier protégé
   */
  @Public()
  @Post('public/:slug/verify-password')
  @HttpCode(HttpStatus.OK)
  async verifyPassword(
    @Param('slug') slug: string,
    @Body() dto: VerifyFilePasswordDto,
  ) {
    return await this.filesService.verifyPassword(slug, dto.password);
  }

  /**
   * Téléchargement sécurisé du fichier
   * Supporte la redirection Cloudflare R2 ou le streaming direct local
   */
  @Public()
  @Get('public/:slug/download')
  async download(
    @Param('slug') slug: string,
    @Query('password') password: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const reqInfo = {
      ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress,
      userAgent: req.headers['user-agent'],
    };

    const downloadResult = await this.filesService.prepareDownload(slug, password, reqInfo);

    if (downloadResult.type === 'redirect') {
      return res.redirect(downloadResult.url);
    }

    // Stream fallback
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(downloadResult.file.originalName)}"`,
    );
    res.setHeader('Content-Type', downloadResult.contentType || downloadResult.file.mimeType);
    if (downloadResult.contentLength) {
      res.setHeader('Content-Length', downloadResult.contentLength);
    }

    return downloadResult.stream.pipe(res);
  }

  /**
   * Prévisualisation en ligne du fichier (PDF, image, audio)
   */
  @Public()
  @Get('public/:slug/preview')
  async preview(
    @Param('slug') slug: string,
    @Query('password') password: string | undefined,
    @Res() res: Response,
  ) {
    const previewResult = await this.filesService.preparePreview(slug, password);

    if (previewResult.type === 'redirect') {
      return res.redirect(previewResult.url);
    }

    res.setHeader(
      'Content-Disposition',
      `inline; filename="${encodeURIComponent(previewResult.file.originalName)}"`,
    );
    res.setHeader('Content-Type', previewResult.contentType || previewResult.file.mimeType);
    if (previewResult.contentLength) {
      res.setHeader('Content-Length', previewResult.contentLength);
    }

    return previewResult.stream.pipe(res);
  }

  /**
   * Téléchargement de l'album en archive ZIP (complet ou sélection d'IDs)
   */
  @Public()
  @Get('public/album/:slug/download-zip')
  async downloadAlbumZip(
    @Param('slug') slug: string,
    @Query('password') password: string | undefined,
    @Query('fileIds') fileIds: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const reqInfo = {
      ip: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress,
      userAgent: req.headers['user-agent'],
    };

    const idsArray = fileIds ? fileIds.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    await this.filesService.streamAlbumZip(slug, password, idsArray, reqInfo, res);
  }

  /**
   * Vérification du mot de passe pour un album
   */
  @Public()
  @Post('public/album/:slug/verify-password')
  @HttpCode(HttpStatus.OK)
  async verifyAlbumPassword(
    @Param('slug') slug: string,
    @Body() dto: VerifyFilePasswordDto,
  ) {
    return await this.filesService.verifyAlbumPassword(slug, dto.password);
  }
}
