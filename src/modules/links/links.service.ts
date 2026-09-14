import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CreateLinkDto, UpdateLinkDto } from './dto/link.dto.js';

@Injectable()
export class LinksService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Création d'un lien rapide avec respect des quotas par plan
   */
  async create(userId: string, dto: CreateLinkDto, workspaceId?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        _count: {
          select: { links: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    // Respect des quotas Business Model : Free = 10 liens max, Starter = 100 liens, Pro = Illimité
    if (user.plan === 'FREE' && user._count.links >= 10) {
      throw new ForbiddenException(
        'Vous avez atteint la limite de 10 liens pour le plan Gratuit. Passez à Starter ou Pro pour en créer davantage.',
      );
    }

    if (user.plan === 'STARTER' && user._count.links >= 100) {
      throw new ForbiddenException(
        'Vous avez atteint la limite de 100 liens du plan Starter. Passez à Pro pour des liens illimités.',
      );
    }

    // Génération ou vérification du slug
    let slug = dto.slug?.trim();
    if (slug) {
      const existing = await this.prisma.link.findUnique({ where: { slug } });
      if (existing) {
        throw new ConflictException(`Le lien court « ${slug} » est déjà utilisé.`);
      }
    } else {
      slug = await this.generateUniqueSlug();
    }

    let passwordHash: string | null = null;
    if (dto.password) {
      passwordHash = await bcrypt.hash(dto.password, 10);
    }

    // Récupérer le workspace cible ou le premier de l'utilisateur
    let targetWorkspaceId: string | null = null;
    if (workspaceId) {
      const membership = await this.prisma.workspaceMember.findUnique({
        where: { userId_workspaceId: { userId, workspaceId } },
      });
      if (membership) {
        targetWorkspaceId = membership.workspaceId;
      }
    }

    if (!targetWorkspaceId) {
      const defaultMembership = await this.prisma.workspaceMember.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
      });
      targetWorkspaceId = defaultMembership?.workspaceId || null;
    }

    const link = await this.prisma.link.create({
      data: {
        title: dto.title?.trim() || this.extractDomain(dto.originalUrl),
        originalUrl: dto.originalUrl.trim(),
        slug,
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        maxClicks: dto.maxClicks || null,
        passwordHash,
        utmSource: dto.utmSource || null,
        utmMedium: dto.utmMedium || null,
        utmCampaign: dto.utmCampaign || null,
        userId,
        workspaceId: targetWorkspaceId,
      },
    });

    return link;
  }

  /**
   * Lister tous les liens de l'utilisateur ou de l'espace de travail actif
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

    const whereClause = targetWsId
      ? {
          OR: [
            { workspaceId: targetWsId },
            { userId, workspaceId: null },
          ],
        }
      : { userId };

    const links = await this.prisma.link.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { analytics: true },
        },
      },
    });

    return links.map((link) => {
      const { passwordHash, ...rest } = link;
      return {
        ...rest,
        hasPassword: Boolean(passwordHash),
      };
    });
  }

  /**
   * Obtenir les détails et statistiques complètes d'un lien
   */
  async findOneWithAnalytics(userId: string, linkId: string) {
    const link = await this.prisma.link.findUnique({
      where: { id: linkId },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        analytics: {
          orderBy: { createdAt: 'desc' },
          take: 500,
        },
      },
    });

    if (!link) {
      throw new NotFoundException('Lien introuvable.');
    }

    const isDirectOwner = link.userId === userId;
    const isMember = link.workspace?.members.some((m) => m.userId === userId);

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas accès à ce lien.");
    }

    // Agrégation statistique complète
    const totalClicks = link.clicks;
    const now = new Date();
    const last7Days = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    // Clics par jour (7 derniers jours)
    const clicksByDate: Record<string, number> = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const dateKey = d.toISOString().split('T')[0];
      clicksByDate[dateKey] = 0;
    }

    const referrersCount: Record<string, number> = {};
    const devicesCount: Record<string, number> = {};
    const browsersCount: Record<string, number> = {};
    const countriesCount: Record<string, number> = {};

    link.analytics.forEach((click) => {
      // Par date
      const dateKey = click.createdAt.toISOString().split('T')[0];
      if (clicksByDate[dateKey] !== undefined) {
        clicksByDate[dateKey]++;
      }

      // Par referrer (ex: WhatsApp, Twitter, Direct)
      const ref = click.referrer || 'Direct / Aucun';
      referrersCount[ref] = (referrersCount[ref] || 0) + 1;

      // Par appareil
      const dev = click.device || 'Mobile';
      devicesCount[dev] = (devicesCount[dev] || 0) + 1;

      // Par navigateur
      const brw = click.browser || 'Autre';
      browsersCount[brw] = (browsersCount[brw] || 0) + 1;

      // Par pays
      const ctry = click.country || 'Inconnu';
      countriesCount[ctry] = (countriesCount[ctry] || 0) + 1;
    });

    const formatRanked = (record: Record<string, number>) =>
      Object.entries(record)
        .map(([name, count]) => ({
          name,
          count,
          percentage: totalClicks > 0 ? Math.round((count / totalClicks) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count);

    return {
      link: {
        id: link.id,
        title: link.title,
        originalUrl: link.originalUrl,
        slug: link.slug,
        shortUrl: `${process.env.FRONTEND_URL || 'https://blipzy-ecru.vercel.app'}/r/${link.slug}`,
        clicks: link.clicks,
        isActive: link.isActive,
        expiresAt: link.expiresAt,
        maxClicks: link.maxClicks,
        hasPassword: Boolean(link.passwordHash),
        createdAt: link.createdAt,
        updatedAt: link.updatedAt,
      },
      stats: {
        totalClicks,
        clicksOverTime: Object.entries(clicksByDate).map(([date, count]) => ({
          date,
          clicks: count,
        })),
        topReferrers: formatRanked(referrersCount),
        devices: formatRanked(devicesCount),
        browsers: formatRanked(browsersCount),
        countries: formatRanked(countriesCount),
        recentActivity: link.analytics.slice(0, 15),
      },
    };
  }

  /**
   * Modifier un lien
   */
  async update(userId: string, linkId: string, dto: UpdateLinkDto) {
    const link = await this.prisma.link.findUnique({
      where: { id: linkId },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!link) {
      throw new NotFoundException('Lien introuvable.');
    }

    const isDirectOwner = link.userId === userId;
    const isMember = link.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN' || m.role === 'EDITOR'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour modifier ce lien.");
    }

    // Si le slug est modifié, vérifier qu'il est unique
    if (dto.slug && dto.slug !== link.slug) {
      const existing = await this.prisma.link.findUnique({
        where: { slug: dto.slug },
      });
      if (existing) {
        throw new ConflictException('Ce slug personnalisé est déjà utilisé.');
      }
    }

    let passwordHashUpdate: string | null | undefined = undefined;
    if (dto.password !== undefined) {
      if (dto.password && dto.password.trim().length > 0) {
        passwordHashUpdate = await bcrypt.hash(dto.password.trim(), 10);
      } else {
        passwordHashUpdate = null;
      }
    }

    const updated = await this.prisma.link.update({
      where: { id: linkId },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.originalUrl !== undefined && { originalUrl: dto.originalUrl }),
        ...(dto.slug !== undefined && { slug: dto.slug }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        ...(dto.expiresAt !== undefined && {
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
        }),
        ...(dto.maxClicks !== undefined && { maxClicks: dto.maxClicks }),
        ...(passwordHashUpdate !== undefined && { passwordHash: passwordHashUpdate }),
      },
    });

    const { passwordHash, ...safeUpdated } = updated;
    return {
      ...safeUpdated,
      hasPassword: Boolean(passwordHash),
    };
  }

  /**
   * Supprimer un lien
   */
  async delete(userId: string, linkId: string) {
    const link = await this.prisma.link.findUnique({
      where: { id: linkId },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!link) {
      throw new NotFoundException('Lien introuvable.');
    }

    const isDirectOwner = link.userId === userId;
    const isMember = link.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour supprimer ce lien.");
    }

    await this.prisma.link.delete({
      where: { id: linkId },
    });

    return { message: 'Lien supprimé avec succès.' };
  }

  /**
   * Enregistrement rapide d'un clic pour la redirection < 200ms
   */
  async recordClick(slug: string, reqInfo: {
    ip?: string;
    userAgent?: string;
    referrer?: string;
  }) {
    const link = await this.prisma.link.findUnique({
      where: { slug },
    });

    if (!link || !link.isActive) {
      return null;
    }

    // Vérification expiration
    if (link.expiresAt && new Date() > link.expiresAt) {
      return null;
    }

    // Vérification max clicks
    if (link.maxClicks && link.clicks >= link.maxClicks) {
      return null;
    }

    // Parse minimal User-Agent
    const parsed = this.parseUserAgent(reqInfo.userAgent);

    // Incrément atomique et enregistrement analytics asynchrone
    await this.prisma.$transaction([
      this.prisma.link.update({
        where: { id: link.id },
        data: { clicks: { increment: 1 } },
      }),
      this.prisma.linkClick.create({
        data: {
          linkId: link.id,
          ipAddress: reqInfo.ip || null,
          userAgent: reqInfo.userAgent || null,
          referrer: this.cleanReferrer(reqInfo.referrer),
          browser: parsed.browser,
          os: parsed.os,
          device: parsed.device,
          country: 'Bénin', // Détection locale MVP
        },
      }),
    ]);

    return link.originalUrl;
  }

  private async generateUniqueSlug(): Promise<string> {
    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let slug = '';
    let isUnique = false;

    while (!isUnique) {
      slug = '';
      for (let i = 0; i < 6; i++) {
        slug += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      const existing = await this.prisma.link.findUnique({ where: { slug } });
      if (!existing) {
        isUnique = true;
      }
    }

    return slug;
  }

  private extractDomain(url: string): string {
    try {
      const parsed = new URL(url);
      return parsed.hostname.replace('www.', '');
    } catch {
      return 'Lien sans titre';
    }
  }

  private cleanReferrer(ref?: string): string {
    if (!ref) return 'Direct / Aucun';
    if (ref.includes('whatsapp')) return 'WhatsApp';
    if (ref.includes('instagram')) return 'Instagram';
    if (ref.includes('twitter') || ref.includes('t.co') || ref.includes('x.com')) return 'X (Twitter)';
    if (ref.includes('facebook') || ref.includes('fb.com')) return 'Facebook';
    if (ref.includes('linkedin')) return 'LinkedIn';
    if (ref.includes('google')) return 'Google';
    try {
      return new URL(ref).hostname;
    } catch {
      return ref;
    }
  }

  private parseUserAgent(ua?: string): { browser: string; os: string; device: string } {
    if (!ua) return { browser: 'Autre', os: 'Autre', device: 'Mobile' };
    const lower = ua.toLowerCase();

    // Device
    let device = 'Desktop';
    if (/mobile|android|iphone|ipad|phone/i.test(lower)) {
      device = /ipad|tablet/i.test(lower) ? 'Tablet' : 'Mobile';
    }

    // OS
    let os = 'Autre';
    if (/windows/i.test(lower)) os = 'Windows';
    else if (/android/i.test(lower)) os = 'Android';
    else if (/iphone|ipad|ios/i.test(lower)) os = 'iOS';
    else if (/macintosh|mac os x/i.test(lower)) os = 'macOS';
    else if (/linux/i.test(lower)) os = 'Linux';

    // Browser
    let browser = 'Autre';
    if (/chrome/i.test(lower) && !/edg/i.test(lower)) browser = 'Chrome';
    else if (/safari/i.test(lower) && !/chrome/i.test(lower)) browser = 'Safari';
    else if (/firefox/i.test(lower)) browser = 'Firefox';
    else if (/edg/i.test(lower)) browser = 'Edge';

    return { browser, os, device };
  }
}
