import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service.js';
import { R2StorageService } from './storage/r2-storage.service.js';
import { UpdateFileDto, UploadedFilePayload, UploadFileDto } from './dto/file.dto.js';

export interface PlanFileLimits {
  maxFiles: number;
  maxFileSize: number; // in bytes
  maxRetentionDays: number;
}

const PLAN_LIMITS: Record<string, PlanFileLimits> = {
  FREE: {
    maxFiles: 5,
    maxFileSize: 25 * 1024 * 1024, // 25 MB
    maxRetentionDays: 7,
  },
  STARTER: {
    maxFiles: 50,
    maxFileSize: 100 * 1024 * 1024, // 100 MB
    maxRetentionDays: 30,
  },
  PRO: {
    maxFiles: 200,
    maxFileSize: 500 * 1024 * 1024, // 500 MB
    maxRetentionDays: 90,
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
   * Récupérer les quotas et stats de fichiers pour l'utilisateur
   */
  async getUserQuotas(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        _count: {
          select: { sharedFiles: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const limits = user.role === 'ADMIN'
      ? { maxFiles: 99999, maxFileSize: 1024 * 1024 * 1024, maxRetentionDays: 365 }
      : (PLAN_LIMITS[user.plan] || PLAN_LIMITS.FREE);

    return {
      plan: user.plan,
      role: user.role,
      usedFiles: user._count.sharedFiles,
      maxFiles: limits.maxFiles,
      maxFileSizeMb: Math.round(limits.maxFileSize / (1024 * 1024)),
      maxRetentionDays: limits.maxRetentionDays,
    };
  }

  /**
   * Upload et création d'un fichier partagé
   */
  async upload(userId: string, file: UploadedFilePayload, dto: UploadFileDto) {
    if (!file) {
      throw new BadRequestException('Aucun fichier fourni pour l’upload.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        _count: {
          select: { sharedFiles: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const limits = user.role === 'ADMIN'
      ? { maxFiles: 99999, maxFileSize: 1024 * 1024 * 1024, maxRetentionDays: 365 }
      : (PLAN_LIMITS[user.plan] || PLAN_LIMITS.FREE);

    // 1. Vérification du nombre total de fichiers
    if (user._count.sharedFiles >= limits.maxFiles) {
      throw new ForbiddenException(
        `Vous avez atteint la limite de ${limits.maxFiles} fichiers pour le plan ${user.plan}. Passez à un forfait supérieur pour en partager davantage.`,
      );
    }

    // 2. Vérification de la taille du fichier
    if (file.size > limits.maxFileSize) {
      const maxMb = Math.round(limits.maxFileSize / (1024 * 1024));
      const actualMb = (file.size / (1024 * 1024)).toFixed(1);
      throw new BadRequestException(
        `La taille de ce fichier (${actualMb} Mo) dépasse la limite autorisée (${maxMb} Mo) pour votre plan ${user.plan}.`,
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

    // 5. Mot de passe
    let passwordHash: string | null = null;
    if (dto.password && dto.password.trim().length > 0) {
      passwordHash = await bcrypt.hash(dto.password.trim(), 10);
    }

    // 6. Extraction de l'extension et clé R2
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8'); // Handle UTF-8 file names
    const ext = path.extname(originalName).replace('.', '').toLowerCase() || 'bin';
    const storageKey = `files/${userId}/${slug}-${Date.now()}.${ext}`;

    // 7. Envoi vers Cloudflare R2 (avec fallback local)
    const uploadResult = await this.r2Storage.uploadFile(storageKey, file.buffer, file.mimetype);

    // 8. Récupération du workspace
    const workspaceMember = await this.prisma.workspaceMember.findFirst({
      where: { userId },
    });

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
        workspaceId: workspaceMember?.workspaceId || null,
      },
    });

    return this.formatFile(sharedFile);
  }

  /**
   * Lister tous les fichiers partagés de l'utilisateur
   */
  async findAll(userId: string) {
    const files = await this.prisma.sharedFile.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { downloads: true },
        },
      },
    });

    return files.map((f) => ({
      ...this.formatFile(f),
      hasPassword: !!f.passwordHash,
      isExpired: f.expiresAt ? new Date(f.expiresAt) < new Date() : false,
      isLimitReached: f.maxDownloads ? f.downloadsCount >= f.maxDownloads : false,
    }));
  }

  /**
   * Détail d'un fichier pour le propriétaire avec historique et agrégation de statistiques
   */
  async findOne(userId: string, id: string) {
    const file = await this.prisma.sharedFile.findFirst({
      where: { id, userId },
      include: {
        downloads: {
          orderBy: { createdAt: 'desc' },
          take: 500,
        },
      },
    });

    if (!file) {
      throw new NotFoundException('Fichier introuvable.');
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
    const file = await this.prisma.sharedFile.findFirst({
      where: { id, userId },
    });

    if (!file) {
      throw new NotFoundException('Fichier introuvable.');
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
      where: { id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : file.title,
        passwordHash,
        expiresAt: dto.expiresAt !== undefined ? (dto.expiresAt ? new Date(dto.expiresAt) : null) : file.expiresAt,
        maxDownloads: dto.maxDownloads !== undefined ? dto.maxDownloads : file.maxDownloads,
        isActive: dto.isActive !== undefined ? dto.isActive : file.isActive,
      },
    });

    return this.formatFile(updated);
  }

  /**
   * Suppression d'un fichier et de son stockage R2
   */
  async delete(userId: string, id: string) {
    const file = await this.prisma.sharedFile.findFirst({
      where: { id, userId },
    });

    if (!file) {
      throw new NotFoundException('Fichier introuvable.');
    }

    // Supprimer physiquement de Cloudflare R2 ou disque
    await this.r2Storage.deleteFile(file.fileKey);

    // Supprimer de la base
    await this.prisma.sharedFile.delete({
      where: { id },
    });

    return { message: 'Fichier supprimé avec succès.' };
  }

  /**
   * Informations publiques du fichier (pour la landing page de téléchargement)
   */
  async getPublicInfo(slug: string) {
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
      include: {
        user: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!file || !file.isActive) {
      throw new NotFoundException('Ce fichier est introuvable ou a été désactivé par son propriétaire.');
    }

    const isExpired = file.expiresAt ? new Date(file.expiresAt) < new Date() : false;
    const isLimitReached = file.maxDownloads ? file.downloadsCount >= file.maxDownloads : false;

    // Incrémenter les vues
    await this.prisma.sharedFile.update({
      where: { id: file.id },
      data: { viewsCount: { increment: 1 } },
    });

    return {
      title: file.title,
      originalName: file.originalName,
      slug: file.slug,
      fileSize: Number(file.fileSize),
      mimeType: file.mimeType,
      extension: file.extension,
      hasPassword: !!file.passwordHash,
      expiresAt: file.expiresAt,
      maxDownloads: file.maxDownloads,
      downloadsCount: file.downloadsCount,
      viewsCount: file.viewsCount + 1,
      isExpired,
      isLimitReached,
      ownerName: file.user?.name || 'Utilisateur Blipzy',
      createdAt: file.createdAt,
    };
  }

  /**
   * Vérifier le mot de passe d'un fichier
   */
  async verifyPassword(slug: string, password: string): Promise<{ valid: boolean; message?: string }> {
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
    });

    if (!file || !file.isActive) {
      throw new NotFoundException('Fichier introuvable.');
    }

    if (!file.passwordHash) {
      return { valid: true };
    }

    const isMatch = await bcrypt.compare(password, file.passwordHash);
    if (!isMatch) {
      return { valid: false, message: 'Mot de passe incorrect.' };
    }

    return { valid: true };
  }

  /**
   * Procéder au téléchargement d'un fichier :
   * Valide les contraintes, incrémente les compteurs et enregistre l'analytique.
   */
  async prepareDownload(slug: string, password?: string, reqInfo?: { ip?: string; userAgent?: string }) {
    const file = await this.prisma.sharedFile.findUnique({
      where: { slug },
    });

    if (!file || !file.isActive) {
      throw new NotFoundException('Fichier introuvable ou inactif.');
    }

    if (file.expiresAt && new Date(file.expiresAt) < new Date()) {
      throw new ForbiddenException('Le lien de partage pour ce fichier a expiré.');
    }

    if (file.maxDownloads && file.downloadsCount >= file.maxDownloads) {
      throw new ForbiddenException('La limite maximale de téléchargements pour ce fichier a été atteinte.');
    }

    if (file.passwordHash) {
      if (!password) {
        throw new ForbiddenException('Ce fichier est protégé par un mot de passe.');
      }
      const isMatch = await bcrypt.compare(password, file.passwordHash);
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
    });

    if (!file || !file.isActive) {
      throw new NotFoundException('Fichier introuvable ou inactif.');
    }

    if (file.expiresAt && new Date(file.expiresAt) < new Date()) {
      throw new ForbiddenException('Le lien de partage pour ce fichier a expiré.');
    }

    if (file.passwordHash) {
      if (!password) {
        throw new ForbiddenException('Ce fichier est protégé par un mot de passe.');
      }
      const isMatch = await bcrypt.compare(password, file.passwordHash);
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
