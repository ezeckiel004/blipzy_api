import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as path from 'path';
import type { Response } from 'express';
import { ZipArchive } from 'archiver';
import { PrismaService } from '../../prisma/prisma.service.js';
import { R2StorageService } from './storage/r2-storage.service.js';
import {
  UpdateAlbumDto,
  UpdateFileDto,
  UploadAlbumDto,
  UploadedFilePayload,
  UploadFileDto,
} from './dto/file.dto.js';
import { resolveEffectivePlan } from '../../common/utils/workspace-plan.helper.js';

export interface PlanFileLimits {
  maxFiles: number;
  maxFileSize: number; // in bytes
  maxRetentionDays: number;
  maxAlbumFiles: number;
  maxAlbumTotalSize: number; // in bytes
}

const PLAN_LIMITS: Record<string, PlanFileLimits> = {
  FREE: {
    maxFiles: 10,
    maxFileSize: 25 * 1024 * 1024, // 25 MB
    maxRetentionDays: 7,
    maxAlbumFiles: 15,
    maxAlbumTotalSize: 50 * 1024 * 1024, // 50 MB
  },
  STARTER: {
    maxFiles: 50,
    maxFileSize: 100 * 1024 * 1024, // 100 MB
    maxRetentionDays: 30,
    maxAlbumFiles: 60,
    maxAlbumTotalSize: 250 * 1024 * 1024, // 250 MB
  },
  PRO: {
    maxFiles: 200,
    maxFileSize: 500 * 1024 * 1024, // 500 MB
    maxRetentionDays: 90,
    maxAlbumFiles: 250,
    maxAlbumTotalSize: 1024 * 1024 * 1024, // 1 Go
  },
};

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly r2Storage: R2StorageService,
  ) {}

  /**
   * Helper pour convertir les BigInt en Number pour JSON
   */
  private formatFile<T extends { fileSize?: bigint | number }>(file: T): T & { fileSize: number } {
    return {
      ...file,
      fileSize: Number(file.fileSize || 0),
    };
  }

  /**
   * Récupérer les quotas et stats de fichiers pour l'utilisateur ou l'espace de travail
   */
  async getUserQuotas(userId: string, workspaceId?: string) {
    const ctx = await resolveEffectivePlan(this.prisma, userId, workspaceId);

    const usedFiles = ctx.workspaceId
      ? await this.prisma.sharedFile.count({
          where: {
            OR: [
              { workspaceId: ctx.workspaceId },
              ...(ctx.isOwner ? [{ userId }] : []),
            ],
          },
        })
      : await this.prisma.sharedFile.count({ where: { userId } });

    const usedAlbums = ctx.workspaceId
      ? await this.prisma.sharedAlbum.count({
          where: {
            OR: [
              { workspaceId: ctx.workspaceId },
              ...(ctx.isOwner ? [{ userId }] : []),
            ],
          },
        })
      : await this.prisma.sharedAlbum.count({ where: { userId } });

    const limits = ctx.role === 'ADMIN'
      ? {
          maxFiles: 99999,
          maxFileSize: 1024 * 1024 * 1024,
          maxRetentionDays: 365,
          maxAlbumFiles: 9999,
          maxAlbumTotalSize: 5 * 1024 * 1024 * 1024,
        }
      : (PLAN_LIMITS[ctx.plan] || PLAN_LIMITS.FREE);

    return {
      plan: ctx.plan,
      role: ctx.role,
      workspaceId: ctx.workspaceId,
      usedFiles,
      usedAlbums,
      maxFiles: limits.maxFiles,
      maxFileSizeMb: Math.round(limits.maxFileSize / (1024 * 1024)),
      maxRetentionDays: limits.maxRetentionDays,
      maxAlbumFiles: limits.maxAlbumFiles,
      maxAlbumTotalSizeMb: Math.round(limits.maxAlbumTotalSize / (1024 * 1024)),
    };
  }

  /**
   * Upload et création d'un fichier partagé
   */
  async upload(userId: string, file: UploadedFilePayload, dto: UploadFileDto, workspaceId?: string) {
    if (!file) {
      throw new BadRequestException('Aucun fichier fourni pour l’upload.');
    }

    const ctx = await resolveEffectivePlan(this.prisma, userId, workspaceId);

    const limits = ctx.role === 'ADMIN'
      ? { maxFiles: 99999, maxFileSize: 1024 * 1024 * 1024, maxRetentionDays: 365 }
      : (PLAN_LIMITS[ctx.plan] || PLAN_LIMITS.FREE);

    const usedFiles = ctx.workspaceId
      ? await this.prisma.sharedFile.count({
          where: {
            OR: [
              { workspaceId: ctx.workspaceId },
              ...(ctx.isOwner ? [{ userId }] : []),
            ],
          },
        })
      : await this.prisma.sharedFile.count({ where: { userId } });

    // 1. Vérification du nombre total de fichiers
    if (usedFiles >= limits.maxFiles) {
      throw new ForbiddenException(
        `Vous avez atteint la limite de ${limits.maxFiles} fichiers pour le plan ${ctx.plan}. Passez à un forfait supérieur pour en partager davantage.`,
      );
    }

    // 2. Vérification de la taille du fichier
    if (file.size > limits.maxFileSize) {
      const maxMb = Math.round(limits.maxFileSize / (1024 * 1024));
      const actualMb = (file.size / (1024 * 1024)).toFixed(1);
      throw new BadRequestException(
        `La taille de ce fichier (${actualMb} Mo) dépasse la limite autorisée (${maxMb} Mo) pour votre plan ${ctx.plan}.`,
      );
    }

    // 3. Gestion de l'expiration
    let retentionDays = limits.maxRetentionDays;
    if (dto.expiresInDays && dto.expiresInDays > 0) {
      retentionDays = Math.min(dto.expiresInDays, limits.maxRetentionDays);
    }
    const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

    // 4. Génération / validation du slug unique
    let slug = dto.slug?.trim();
    if (slug) {
      const existing = await this.prisma.sharedFile.findUnique({ where: { slug } });
      if (existing) {
        throw new ConflictException(`Le lien personnalisé « ${slug} » est déjà pris.`);
      }
    } else {
      slug = await this.generateUniqueSlug();
    }

    // 5. Nettoyage du nom de fichier et extraction de l'extension
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ext = path.extname(originalName).replace('.', '').toLowerCase() || 'bin';

    // 6. Hash du mot de passe si activé
    let passwordHash: string | null = null;
    if (dto.password?.trim()) {
      passwordHash = await bcrypt.hash(dto.password.trim(), 10);
    }

    // 7. Construction de la clé de stockage Cloudflare R2
    const storageKey = `files/${userId}/${slug}-${Date.now()}.${ext}`;

    // 7. Envoi vers Cloudflare R2 (avec fallback local)
    const uploadResult = await this.r2Storage.uploadFile(storageKey, file.buffer, file.mimetype);

    // 8. Récupération du workspace
    let targetWorkspaceId: string | null = null;
    if (workspaceId) {
      const membership = await this.prisma.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId, workspaceId } },
      });
      if (membership) targetWorkspaceId = membership.workspaceId;
    }
    if (!targetWorkspaceId) {
      const defaultMembership = await this.prisma.workspaceMember.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
      });
      targetWorkspaceId = defaultMembership?.workspaceId || null;
    }

    // 9. Enregistrement en base
    const sharedFile = await this.prisma.sharedFile.create({
      data: {
        title: dto.title?.trim() || originalName,
        originalName,
        slug,
        fileKey: uploadResult.key,
        fileUrl: uploadResult.publicUrl || null,
        fileSize: BigInt(file.size),
        mimeType: file.mimetype || 'application/octet-stream',
        extension: ext,
        passwordHash,
        expiresAt,
        maxDownloads: dto.maxDownloads || null,
        userId,
        workspaceId: targetWorkspaceId,
      },
    });

    return this.formatFile(sharedFile);
  }

  /**
   * Upload et création d'un album multi-fichiers
   */
  async uploadAlbum(userId: string, files: UploadedFilePayload[], dto: UploadAlbumDto, workspaceId?: string) {
    if (!files || files.length === 0) {
      throw new BadRequestException('Veuillez sélectionner au moins un fichier pour cet album.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        _count: {
          select: { sharedAlbums: true, sharedFiles: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const limits = user.role === 'ADMIN'
      ? {
          maxFiles: 99999,
          maxFileSize: 1024 * 1024 * 1024,
          maxRetentionDays: 365,
          maxAlbumFiles: 9999,
          maxAlbumTotalSize: 5 * 1024 * 1024 * 1024,
        }
      : (PLAN_LIMITS[user.plan] || PLAN_LIMITS.FREE);

    if (files.length > limits.maxAlbumFiles) {
      throw new BadRequestException(
        `Cet album contient ${files.length} fichiers. La limite autorisée pour votre forfait ${user.plan} est de ${limits.maxAlbumFiles} fichiers par album.`,
      );
    }

    const totalSize = files.reduce((acc, f) => acc + (f.size || 0), 0);
    if (totalSize > limits.maxAlbumTotalSize) {
      const maxMb = Math.round(limits.maxAlbumTotalSize / (1024 * 1024));
      const actualMb = (totalSize / (1024 * 1024)).toFixed(1);
      throw new BadRequestException(
        `Le volume total de cet album (${actualMb} Mo) dépasse la limite autorisée (${maxMb} Mo) pour votre plan ${user.plan}.`,
      );
    }

    let retentionDays = limits.maxRetentionDays;
    if (dto.expiresInDays && dto.expiresInDays > 0) {
      retentionDays = Math.min(dto.expiresInDays, limits.maxRetentionDays);
    }
    const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

    let slug = dto.slug?.trim();
    if (slug) {
      const existingFile = await this.prisma.sharedFile.findUnique({ where: { slug } });
      const existingAlbum = await this.prisma.sharedAlbum.findUnique({ where: { slug } });
      if (existingFile || existingAlbum) {
        throw new ConflictException(`Le lien personnalisé « ${slug} » est déjà utilisé.`);
      }
    } else {
      slug = await this.generateUniqueSlug();
    }

    let passwordHash: string | null = null;
    if (dto.password && dto.password.trim().length > 0) {
      passwordHash = await bcrypt.hash(dto.password.trim(), 10);
    }

    let targetWorkspaceId: string | null = null;
    if (workspaceId) {
      const membership = await this.prisma.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId, workspaceId } },
      });
      if (membership) targetWorkspaceId = membership.workspaceId;
    }
    if (!targetWorkspaceId) {
      const defaultMembership = await this.prisma.workspaceMember.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
      });
      targetWorkspaceId = defaultMembership?.workspaceId || null;
    }

    const album = await this.prisma.sharedAlbum.create({
      data: {
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        slug,
        passwordHash,
        expiresAt,
        maxDownloads: dto.maxDownloads || null,
        userId,
        workspaceId: targetWorkspaceId,
      },
    });

    const createdFiles = [];
    for (const file of files) {
      const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const ext = path.extname(originalName).replace('.', '').toLowerCase() || 'bin';
      const fileSlug = await this.generateUniqueSlug();
      const storageKey = `files/${userId}/albums/${album.id}/${fileSlug}-${Date.now()}.${ext}`;

      const uploadResult = await this.r2Storage.uploadFile(storageKey, file.buffer, file.mimetype);

      const sf = await this.prisma.sharedFile.create({
        data: {
          title: originalName.replace(/\.[^/.]+$/, ''),
          originalName,
          slug: fileSlug,
          fileKey: uploadResult.key,
          fileUrl: uploadResult.publicUrl || null,
          fileSize: BigInt(file.size),
          mimeType: file.mimetype || 'application/octet-stream',
          extension: ext,
          passwordHash: null,
          expiresAt,
          maxDownloads: null,
          userId,
          workspaceId: targetWorkspaceId,
          albumId: album.id,
        },
      });

      createdFiles.push(this.formatFile(sf));
    }

    return {
      id: album.id,
      title: album.title,
      description: album.description,
      slug: album.slug,
      hasPassword: !!album.passwordHash,
      expiresAt: album.expiresAt,
      maxDownloads: album.maxDownloads,
      downloadsCount: album.downloadsCount,
      viewsCount: album.viewsCount,
      isActive: album.isActive,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
      filesCount: createdFiles.length,
      totalSize,
      files: createdFiles,
    };
  }

  /**
   * Lister tous les fichiers et albums partagés de l'utilisateur
   */
  async findAll(userId: string, workspaceId?: string) {
    let targetWsId = workspaceId;
    if (!targetWsId) {
      const member = await this.prisma.workspaceMember.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
      });
      targetWsId = member?.workspaceId;
    }

    const fileWhere = targetWsId
      ? {
          OR: [
            { workspaceId: targetWsId, albumId: null },
            { userId, workspaceId: null, albumId: null },
          ],
        }
      : { userId, albumId: null };

    const albumWhere = targetWsId
      ? {
          OR: [
            { workspaceId: targetWsId },
            { userId, workspaceId: null },
          ],
        }
      : { userId };

    const [files, albums] = await Promise.all([
      this.prisma.sharedFile.findMany({
        where: fileWhere,
        orderBy: { createdAt: 'desc' },
        include: {
          _count: {
            select: { downloads: true },
          },
        },
      }),
      this.prisma.sharedAlbum.findMany({
        where: albumWhere,
        orderBy: { createdAt: 'desc' },
        include: {
          files: true,
          _count: {
            select: { downloads: true },
          },
        },
      }),
    ]);

    const formattedFiles = files.map((f) => ({
      ...this.formatFile(f),
      hasPassword: !!f.passwordHash,
      isExpired: f.expiresAt ? new Date(f.expiresAt) < new Date() : false,
      isLimitReached: f.maxDownloads ? f.downloadsCount >= f.maxDownloads : false,
    }));

    const formattedAlbums = albums.map((a) => ({
      id: a.id,
      title: a.title,
      description: a.description,
      slug: a.slug,
      hasPassword: !!a.passwordHash,
      expiresAt: a.expiresAt,
      maxDownloads: a.maxDownloads,
      downloadsCount: a.downloadsCount,
      viewsCount: a.viewsCount,
      isActive: a.isActive,
      isExpired: a.expiresAt ? new Date(a.expiresAt) < new Date() : false,
      isLimitReached: a.maxDownloads ? a.downloadsCount >= a.maxDownloads : false,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      filesCount: a.files.length,
      totalSize: a.files.reduce((acc, f) => acc + Number(f.fileSize), 0),
      files: a.files.map((f) => this.formatFile(f)),
    }));

    return {
      files: formattedFiles,
      albums: formattedAlbums,
    };
  }

  /**
   * Détail d'un fichier pour le propriétaire avec historique et agrégation de statistiques
   */
  async findOne(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const file = await this.prisma.sharedFile.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        downloads: {
          orderBy: { createdAt: 'desc' },
          take: 500,
        },
      },
    });

    if (!file) {
      throw new NotFoundException('Fichier introuvable.');
    }

    const isDirectOwner = file.userId === userId;
    const isMember = file.workspace?.members.some((m) => m.userId === userId);

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas accès à ce fichier.");
    }

    const totalDownloads = file.downloadsCount;
    const now = new Date();

    // Téléchargements par jour (7 derniers jours)
    const downloadsByDate: Record<string, number> = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const dateKey = d.toISOString().split('T')[0];
      downloadsByDate[dateKey] = 0;
    }

    const devicesCount: Record<string, number> = {};
    const browsersCount: Record<string, number> = {};
    const osCount: Record<string, number> = {};
    const countriesCount: Record<string, number> = {};

    file.downloads.forEach((dl) => {
      const dateKey = dl.createdAt.toISOString().split('T')[0];
      if (downloadsByDate[dateKey] !== undefined) {
        downloadsByDate[dateKey]++;
      }

      const dev = dl.device || 'Desktop';
      devicesCount[dev] = (devicesCount[dev] || 0) + 1;

      const brw = dl.browser || 'Autre';
      browsersCount[brw] = (browsersCount[brw] || 0) + 1;

      const ops = dl.os || 'Autre';
      osCount[ops] = (osCount[ops] || 0) + 1;

      const ctry = dl.country || 'Bénin';
      countriesCount[ctry] = (countriesCount[ctry] || 0) + 1;
    });

    const formatRanked = (record: Record<string, number>) =>
      Object.entries(record)
        .map(([name, count]) => ({
          name,
          count,
          percentage: totalDownloads > 0 ? Math.round((count / totalDownloads) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count);

    return {
      file: {
        ...this.formatFile(file),
        hasPassword: !!file.passwordHash,
        isExpired: file.expiresAt ? new Date(file.expiresAt) < new Date() : false,
        isLimitReached: file.maxDownloads ? file.downloadsCount >= file.maxDownloads : false,
      },
      stats: {
        totalDownloads,
        totalViews: file.viewsCount,
        downloadsOverTime: Object.entries(downloadsByDate).map(([date, downloads]) => ({
          date,
          downloads,
        })),
        devices: formatRanked(devicesCount),
        browsers: formatRanked(browsersCount),
        os: formatRanked(osCount),
        countries: formatRanked(countriesCount),
        recentActivity: file.downloads.slice(0, 50).map((dl) => ({
          id: dl.id,
          ipAddress: dl.ipAddress,
          browser: dl.browser,
          os: dl.os,
          device: dl.device,
          country: dl.country,
          createdAt: dl.createdAt,
        })),
      },
    };
  }

  /**
   * Mise à jour d'un fichier
   */
  async update(userId: string, id: string, dto: UpdateFileDto) {
    const trimmedId = (id || '').trim();
    const file = await this.prisma.sharedFile.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!file) {
      throw new NotFoundException('Fichier introuvable.');
    }

    const isDirectOwner = file.userId === userId;
    const isMember = file.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN' || m.role === 'EDITOR'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour modifier ce fichier.");
    }

    let passwordHash = file.passwordHash;
    if (dto.password !== undefined) {
      if (dto.password && dto.password.trim().length > 0) {
        passwordHash = await bcrypt.hash(dto.password.trim(), 10);
      } else {
        passwordHash = null;
      }
    }

    const updated = await this.prisma.sharedFile.update({
      where: { id: file.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : file.title,
        passwordHash,
        expiresAt: dto.expiresAt !== undefined ? (dto.expiresAt ? new Date(dto.expiresAt) : null) : file.expiresAt,
        maxDownloads: dto.maxDownloads !== undefined ? dto.maxDownloads : file.maxDownloads,
        isActive: dto.isActive !== undefined ? dto.isActive : file.isActive,
      },
    });

    return {
      ...this.formatFile(updated),
      hasPassword: !!updated.passwordHash,
    };
  }

  /**
   * Détails d'un album pour le propriétaire avec ses fichiers et statistiques
   */
  async getAlbum(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const album = await this.prisma.sharedAlbum.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        files: {
          orderBy: { createdAt: 'asc' },
        },
        downloads: {
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
    });

    if (!album) {
      throw new NotFoundException('Album introuvable.');
    }

    const isDirectOwner = album.userId === userId;
    const isMember = album.workspace?.members.some((m) => m.userId === userId);

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas accès à cet album.");
    }

    return {
      id: album.id,
      title: album.title,
      description: album.description,
      slug: album.slug,
      hasPassword: !!album.passwordHash,
      expiresAt: album.expiresAt,
      maxDownloads: album.maxDownloads,
      downloadsCount: album.downloadsCount,
      viewsCount: album.viewsCount,
      isActive: album.isActive,
      isExpired: album.expiresAt ? new Date(album.expiresAt) < new Date() : false,
      isLimitReached: album.maxDownloads ? album.downloadsCount >= album.maxDownloads : false,
      createdAt: album.createdAt,
      updatedAt: album.updatedAt,
      totalFiles: album.files.length,
      totalSize: album.files.reduce((acc, f) => acc + Number(f.fileSize), 0),
      files: album.files.map((f) => this.formatFile(f)),
      downloads: album.downloads,
    };
  }

  /**
   * Mise à jour des métadonnées d'un album (titre, description, mot de passe, expiration, limite)
   */
  async updateAlbum(userId: string, id: string, dto: UpdateAlbumDto) {
    const trimmedId = (id || '').trim();
    const album = await this.prisma.sharedAlbum.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        files: true,
      },
    });

    if (!album) {
      throw new NotFoundException('Album introuvable.');
    }

    const isDirectOwner = album.userId === userId;
    const isMember = album.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN' || m.role === 'EDITOR'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour modifier cet album.");
    }

    let passwordHash = album.passwordHash;
    if (dto.password !== undefined) {
      if (dto.password && dto.password.trim().length > 0) {
        passwordHash = await bcrypt.hash(dto.password.trim(), 10);
      } else {
        passwordHash = null;
      }
    }

    const updated = await this.prisma.sharedAlbum.update({
      where: { id: album.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : album.title,
        description: dto.description !== undefined ? (dto.description ? dto.description.trim() : null) : album.description,
        passwordHash,
        expiresAt: dto.expiresAt !== undefined ? (dto.expiresAt ? new Date(dto.expiresAt) : null) : album.expiresAt,
        maxDownloads: dto.maxDownloads !== undefined ? dto.maxDownloads : album.maxDownloads,
        isActive: dto.isActive !== undefined ? dto.isActive : album.isActive,
      },
      include: {
        files: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    return {
      id: updated.id,
      title: updated.title,
      description: updated.description,
      slug: updated.slug,
      hasPassword: !!updated.passwordHash,
      expiresAt: updated.expiresAt,
      maxDownloads: updated.maxDownloads,
      downloadsCount: updated.downloadsCount,
      viewsCount: updated.viewsCount,
      isActive: updated.isActive,
      isExpired: updated.expiresAt ? new Date(updated.expiresAt) < new Date() : false,
      isLimitReached: updated.maxDownloads ? updated.downloadsCount >= updated.maxDownloads : false,
      createdAt: updated.createdAt,
      updatedAt: updated.updatedAt,
      filesCount: updated.files.length,
      totalSize: updated.files.reduce((acc, f) => acc + Number(f.fileSize), 0),
      files: updated.files.map((f) => this.formatFile(f)),
    };
  }

  /**
   * Suppression d'un album et de tous ses fichiers
   */
  async deleteAlbum(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const album = await this.prisma.sharedAlbum.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        files: true,
      },
    });

    if (!album) {
      throw new NotFoundException('Album introuvable.');
    }

    const isDirectOwner = album.userId === userId;
    const isMember = album.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour supprimer cet album.");
    }

    for (const f of album.files) {
      await this.r2Storage.deleteFile(f.fileKey).catch(() => {});
    }

    await this.prisma.sharedAlbum.delete({
      where: { id: album.id },
    });

    return { message: 'Album et ses fichiers supprimés avec succès.' };
  }

  /**
   * Suppression d'un fichier et de son stockage R2
   */
  async delete(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const file = await this.prisma.sharedFile.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!file) {
      throw new NotFoundException('Fichier introuvable.');
    }

    const isDirectOwner = file.userId === userId;
    const isMember = file.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour supprimer ce fichier.");
    }

    // Supprimer physiquement de Cloudflare R2 ou disque
    await this.r2Storage.deleteFile(file.fileKey);

    // Supprimer de la base
    await this.prisma.sharedFile.delete({
      where: { id: file.id },
    });

    return { message: 'Fichier supprimé avec succès.' };
  }

  /**
   * Informations publiques pour la page de partage /f/[slug]
   * Détecte automatiquement s'il s'agit d'un fichier unique ou d'un album multi-fichiers.
   */
  async getPublicInfo(slug: string) {
    // 1. Chercher d'abord si le slug correspond à un fichier unique
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
      include: {
        user: {
          select: {
            name: true,
          },
        },
        workspace: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            brandColor: true,
            hideBranding: true,
            footerText: true,
          },
        },
        album: {
          select: {
            id: true,
            title: true,
            slug: true,
            passwordHash: true,
            expiresAt: true,
          },
        },
      },
    });

    if (file && file.isActive) {
      const effectiveExpiresAt = file.expiresAt || file.album?.expiresAt;
      const isExpired = effectiveExpiresAt ? new Date(effectiveExpiresAt) < new Date() : false;
      const isLimitReached = file.maxDownloads ? file.downloadsCount >= file.maxDownloads : false;

      // Incrémenter les vues
      await this.prisma.sharedFile.update({
        where: { id: file.id },
        data: { viewsCount: { increment: 1 } },
      });

      let workspace: any = file.workspace;
      if (!workspace && file.userId) {
        const member = await this.prisma.workspaceMember.findFirst({
          where: { userId: file.userId, role: 'OWNER' },
          include: {
            workspace: {
              select: {
                id: true,
                name: true,
                slug: true,
                logoUrl: true,
                brandColor: true,
                hideBranding: true,
                footerText: true,
              },
            },
          },
        });
        if (member?.workspace) {
          workspace = member.workspace;
        }
      }

      return {
        type: 'file' as const,
        id: file.id,
        title: file.title,
        originalName: file.originalName,
        slug: file.slug,
        fileSize: Number(file.fileSize),
        mimeType: file.mimeType,
        extension: file.extension,
        hasPassword: !!(file.passwordHash || file.album?.passwordHash),
        expiresAt: effectiveExpiresAt,
        maxDownloads: file.maxDownloads,
        downloadsCount: file.downloadsCount,
        viewsCount: file.viewsCount + 1,
        isExpired,
        isLimitReached,
        ownerName: file.user?.name || 'Utilisateur Blipzy',
        createdAt: file.createdAt,
        album: file.album ? { id: file.album.id, title: file.album.title, slug: file.album.slug } : null,
        workspace: workspace
          ? {
              id: workspace.id,
              name: workspace.name,
              slug: workspace.slug,
              logoUrl: workspace.logoUrl || null,
              brandColor: workspace.brandColor || null,
              hideBranding: workspace.hideBranding ?? false,
              footerText: workspace.footerText || null,
            }
          : null,
      };
    }

    // 2. Chercher si le slug correspond à un album multi-fichiers
    const album = await this.prisma.sharedAlbum.findUnique({
      where: { slug },
      include: {
        user: {
          select: {
            name: true,
          },
        },
        workspace: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            brandColor: true,
            hideBranding: true,
            footerText: true,
          },
        },
        files: {
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (album && album.isActive) {
      const isExpired = album.expiresAt ? new Date(album.expiresAt) < new Date() : false;
      const isLimitReached = album.maxDownloads ? album.downloadsCount >= album.maxDownloads : false;

      // Incrémenter les vues de l'album
      await this.prisma.sharedAlbum.update({
        where: { id: album.id },
        data: { viewsCount: { increment: 1 } },
      });

      let workspace: any = album.workspace;
      if (!workspace && album.userId) {
        const member = await this.prisma.workspaceMember.findFirst({
          where: { userId: album.userId, role: 'OWNER' },
          include: {
            workspace: {
              select: {
                id: true,
                name: true,
                slug: true,
                logoUrl: true,
                brandColor: true,
                hideBranding: true,
                footerText: true,
              },
            },
          },
        });
        if (member?.workspace) {
          workspace = member.workspace;
        }
      }

      const totalSize = album.files.reduce((acc, f) => acc + Number(f.fileSize), 0);

      return {
        type: 'album' as const,
        id: album.id,
        title: album.title,
        description: album.description,
        slug: album.slug,
        hasPassword: !!album.passwordHash,
        expiresAt: album.expiresAt,
        maxDownloads: album.maxDownloads,
        downloadsCount: album.downloadsCount,
        viewsCount: album.viewsCount + 1,
        isExpired,
        isLimitReached,
        ownerName: album.user?.name || 'Utilisateur Blipzy',
        createdAt: album.createdAt,
        totalFiles: album.files.length,
        totalSize,
        workspace: workspace
          ? {
              id: workspace.id,
              name: workspace.name,
              slug: workspace.slug,
              logoUrl: workspace.logoUrl || null,
              brandColor: workspace.brandColor || null,
              hideBranding: workspace.hideBranding ?? false,
              footerText: workspace.footerText || null,
            }
          : null,
        files: album.files.map((f) => ({
          id: f.id,
          title: f.title,
          originalName: f.originalName,
          slug: f.slug,
          fileSize: Number(f.fileSize),
          mimeType: f.mimeType,
          extension: f.extension,
          createdAt: f.createdAt,
        })),
      };
    }

    throw new NotFoundException('Fichier ou album introuvable ou inactif.');
  }

  /**
   * Vérifier le mot de passe d'un fichier ou d'un album
   */
  async verifyPassword(slug: string, password: string): Promise<{ valid: boolean; message?: string }> {
    // Check file
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
      include: { album: true },
    });

    if (file && file.isActive) {
      const effectiveHash = file.passwordHash || file.album?.passwordHash;
      if (!effectiveHash) return { valid: true };
      const isMatch = await bcrypt.compare(password, effectiveHash);
      if (!isMatch) return { valid: false, message: 'Mot de passe incorrect.' };
      return { valid: true };
    }

    // Check album
    const album = await this.prisma.sharedAlbum.findUnique({
      where: { slug },
    });

    if (album && album.isActive) {
      if (!album.passwordHash) return { valid: true };
      const isMatch = await bcrypt.compare(password, album.passwordHash);
      if (!isMatch) return { valid: false, message: 'Mot de passe incorrect.' };
      return { valid: true };
    }

    throw new NotFoundException('Fichier ou album introuvable.');
  }

  /**
   * Vérifier le mot de passe pour un album
   */
  async verifyAlbumPassword(slug: string, password: string): Promise<{ valid: boolean; message?: string }> {
    return await this.verifyPassword(slug, password);
  }

  /**
   * Procéder au téléchargement d'un fichier individuel
   */
  async prepareDownload(slug: string, password?: string, reqInfo?: { ip?: string; userAgent?: string }) {
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
      include: { album: true },
    });

    if (!file || !file.isActive) {
      throw new NotFoundException('Fichier introuvable ou inactif.');
    }

    const effectiveExpiresAt = file.expiresAt || file.album?.expiresAt;
    if (effectiveExpiresAt && new Date(effectiveExpiresAt) < new Date()) {
      throw new ForbiddenException('Le lien de partage pour ce fichier a expiré.');
    }

    if (file.maxDownloads && file.downloadsCount >= file.maxDownloads) {
      throw new ForbiddenException('La limite maximale de téléchargements pour ce fichier a été atteinte.');
    }

    const effectivePasswordHash = file.passwordHash || file.album?.passwordHash;
    if (effectivePasswordHash) {
      if (!password) {
        throw new ForbiddenException('Ce fichier est protégé par un mot de passe.');
      }
      const isMatch = await bcrypt.compare(password, effectivePasswordHash);
      if (!isMatch) {
        throw new ForbiddenException('Mot de passe incorrect.');
      }
    }

    // Incrémentation et analytics
    const { browser, os, device } = this.parseUserAgent(reqInfo?.userAgent);
    await Promise.all([
      this.prisma.sharedFile.update({
        where: { id: file.id },
        data: { downloadsCount: { increment: 1 } },
      }),
      this.prisma.fileDownload.create({
        data: {
          fileId: file.id,
          ipAddress: reqInfo?.ip || null,
          userAgent: reqInfo?.userAgent || null,
          device,
          browser,
          os,
          country: 'Bénin',
        },
      }),
    ]);

    // Vérifier si un lien pré-signé R2 peut être généré
    const presignedUrl = await this.r2Storage.getPresignedDownloadUrl(file.fileKey, file.originalName, 3600);
    if (presignedUrl) {
      return {
        type: 'redirect' as const,
        url: presignedUrl,
        file: this.formatFile(file),
      };
    }

    // Fallback stream local
    const fileStream = await this.r2Storage.getFileStream(file.fileKey);
    return {
      type: 'stream' as const,
      ...fileStream,
      file: this.formatFile(file),
    };
  }

  /**
   * Préparer la prévisualisation inline d'un fichier (PDF, image, audio)
   */
  async preparePreview(slug: string, password?: string) {
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
      include: { album: true },
    });

    if (!file || !file.isActive) {
      throw new NotFoundException('Fichier introuvable ou inactif.');
    }

    const effectiveExpiresAt = file.expiresAt || file.album?.expiresAt;
    if (effectiveExpiresAt && new Date(effectiveExpiresAt) < new Date()) {
      throw new ForbiddenException('Le lien de partage pour ce fichier a expiré.');
    }

    const effectivePasswordHash = file.passwordHash || file.album?.passwordHash;
    if (effectivePasswordHash) {
      if (!password) {
        throw new ForbiddenException('Ce fichier est protégé par un mot de passe.');
      }
      const isMatch = await bcrypt.compare(password, effectivePasswordHash);
      if (!isMatch) {
        throw new ForbiddenException('Mot de passe incorrect.');
      }
    }

    const presignedUrl = await this.r2Storage.getPresignedDownloadUrl(file.fileKey, file.originalName, 3600, 'inline');
    if (presignedUrl) {
      return {
        type: 'redirect' as const,
        url: presignedUrl,
        file: this.formatFile(file),
      };
    }

    const fileStream = await this.r2Storage.getFileStream(file.fileKey);
    return {
      type: 'stream' as const,
      ...fileStream,
      file: this.formatFile(file),
    };
  }

  /**
   * Streaming d'archive ZIP pour un album complet ou une sélection de fichiers
   */
  async streamAlbumZip(
    slug: string,
    password: string | undefined,
    fileIds: string[] | undefined,
    reqInfo: { ip?: string; userAgent?: string },
    res: Response,
  ) {
    const album = await this.prisma.sharedAlbum.findUnique({
      where: { slug },
      include: {
        files: {
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!album || !album.isActive) {
      throw new NotFoundException('Album introuvable ou inactif.');
    }

    if (album.expiresAt && new Date(album.expiresAt) < new Date()) {
      throw new ForbiddenException('Le lien de partage pour cet album a expiré.');
    }

    if (album.maxDownloads && album.downloadsCount >= album.maxDownloads) {
      throw new ForbiddenException('La limite maximale de téléchargements pour cet album a été atteinte.');
    }

    if (album.passwordHash) {
      if (!password) {
        throw new ForbiddenException('Cet album est protégé par un mot de passe.');
      }
      const isMatch = await bcrypt.compare(password, album.passwordHash);
      if (!isMatch) {
        throw new ForbiddenException('Mot de passe incorrect.');
      }
    }

    let filesToZip = album.files;
    if (fileIds && fileIds.length > 0) {
      filesToZip = filesToZip.filter((f) => fileIds.includes(f.id));
    }

    if (filesToZip.length === 0) {
      throw new BadRequestException('Aucun fichier sélectionné pour le téléchargement.');
    }

    // Incrémenter le compteur de téléchargement de l'album et logger les analytics
    const { browser, os, device } = this.parseUserAgent(reqInfo?.userAgent);
    await Promise.all([
      this.prisma.sharedAlbum.update({
        where: { id: album.id },
        data: { downloadsCount: { increment: 1 } },
      }),
      this.prisma.albumDownload.create({
        data: {
          albumId: album.id,
          ipAddress: reqInfo?.ip || null,
          userAgent: reqInfo?.userAgent || null,
          device,
          browser,
          os,
          country: 'Bénin',
        },
      }),
    ]);

    const sanitizedTitle = album.title.replace(/[/\\?%*:|"<>]/g, '-').trim() || 'album';
    const zipFilename = `${sanitizedTitle}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(zipFilename)}"`);

    const archive = new ZipArchive({
      zlib: { level: 6 },
    });

    archive.on('error', (err) => {
      console.error('Erreur compression ZIP album:', err);
      if (!res.headersSent) {
        res.status(500).json({ message: 'Erreur lors de la création de l’archive ZIP.' });
      }
    });

    archive.pipe(res);

    const seenNames = new Set<string>();
    for (const file of filesToZip) {
      let safeName = file.originalName;
      let count = 1;
      const ext = path.extname(safeName);
      const base = path.basename(safeName, ext);
      while (seenNames.has(safeName.toLowerCase())) {
        safeName = `${base} (${count})${ext}`;
        count++;
      }
      seenNames.add(safeName.toLowerCase());

      try {
        const fileStream = await this.r2Storage.getFileStream(file.fileKey);
        archive.append(fileStream.stream, { name: safeName });
      } catch (err) {
        console.error(`Erreur lecture fichier ${file.originalName}:`, err);
      }
    }

    await archive.finalize();
  }

  private async generateUniqueSlug(): Promise<string> {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let slug = '';
    let isUnique = false;

    while (!isUnique) {
      slug = '';
      for (let i = 0; i < 6; i++) {
        slug += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      const existing = await this.prisma.sharedFile.findUnique({ where: { slug } });
      if (!existing) {
        isUnique = true;
      }
    }

    return slug;
  }

  private parseUserAgent(ua?: string): { browser: string; os: string; device: string } {
    if (!ua) return { browser: 'Autre', os: 'Autre', device: 'Desktop' };
    const lower = ua.toLowerCase();

    let device = 'Desktop';
    if (/mobile|android|iphone|ipad|phone/i.test(lower)) {
      device = /ipad|tablet/i.test(lower) ? 'Tablet' : 'Mobile';
    }

    let os = 'Autre';
    if (/windows/i.test(lower)) os = 'Windows';
    else if (/android/i.test(lower)) os = 'Android';
    else if (/iphone|ipad|ios/i.test(lower)) os = 'iOS';
    else if (/macintosh|mac os x/i.test(lower)) os = 'macOS';
    else if (/linux/i.test(lower)) os = 'Linux';

    let browser = 'Autre';
    if (/chrome/i.test(lower) && !/edg/i.test(lower)) browser = 'Chrome';
    else if (/safari/i.test(lower) && !/chrome/i.test(lower)) browser = 'Safari';
    else if (/firefox/i.test(lower)) browser = 'Firefox';
    else if (/edg/i.test(lower)) browser = 'Edge';

    return { browser, os, device };
  }
}
