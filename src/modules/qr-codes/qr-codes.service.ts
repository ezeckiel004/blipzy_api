import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as QRCode from 'qrcode';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CreateQrCodeDto, UpdateQrCodeDto } from './dto/qr-code.dto.js';
import { QrCodeType } from '@prisma/client';
import { resolveEffectivePlan } from '../../common/utils/workspace-plan.helper.js';

@Injectable()
export class QrCodesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(userId: string, dto: CreateQrCodeDto, workspaceId?: string) {
    const ctx = await resolveEffectivePlan(this.prisma, userId, workspaceId);

    const count = ctx.workspaceId
      ? await this.prisma.qrCode.count({
          where: {
            OR: [
              { workspaceId: ctx.workspaceId },
              ...(ctx.isOwner ? [{ userId }] : []),
            ],
          },
        })
      : await this.prisma.qrCode.count({ where: { userId } });

    if (ctx.plan === 'FREE' && count >= 10 && ctx.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Vous avez atteint le quota de 10 QR codes du plan Gratuit. Passez à Starter ou Pro pour en créer davantage.',
      );
    }

    if (ctx.plan === 'STARTER' && count >= 100 && ctx.role !== 'ADMIN') {
      throw new ForbiddenException(
        'Vous avez atteint le quota de 100 QR codes du plan Starter. Passez à Pro pour des QR codes illimités.',
      );
    }

    let slug = dto.slug?.trim();
    if (slug) {
      const existing = await this.prisma.qrCode.findUnique({ where: { slug } });
      if (existing) {
        throw new ConflictException(`Le slug « ${slug} » est déjà utilisé.`);
      }
    } else {
      slug = await this.generateUniqueSlug();
    }

    let destinationUrl = dto.destinationUrl?.trim() || null;
    if (dto.type === QrCodeType.URL && !destinationUrl) {
      destinationUrl = dto.content.trim();
    }

    const targetWorkspaceId = ctx.workspaceId;

    let passwordHash: string | null = null;
    if (dto.password?.trim()) {
      passwordHash = await bcrypt.hash(dto.password.trim(), 10);
    }

    return await this.prisma.qrCode.create({
      data: {
        title: dto.title.trim(),
        slug,
        type: dto.type || QrCodeType.URL,
        content: dto.content.trim(),
        destinationUrl,
        isDynamic: dto.isDynamic ?? true,
        passwordHash,
        foreground: dto.foreground || '#080B12',
        background: dto.background || '#FFFFFF',
        dotStyle: dto.dotStyle || 'SQUARE',
        cornerStyle: dto.cornerStyle || 'SQUARE',
        logoUrl: dto.logoUrl || null,
        errorCorrection: dto.errorCorrection || 'M',
        userId,
        workspaceId: targetWorkspaceId,
      },
    });
  }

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

    const qrCodes = await this.prisma.qrCode.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { analytics: true },
        },
      },
    });

    return qrCodes.map((qr) => {
      const { passwordHash, ...rest } = qr;
      return {
        ...rest,
        hasPassword: Boolean(passwordHash),
      };
    });
  }

  async findOneWithAnalytics(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const qr = await this.prisma.qrCode.findFirst({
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
        analytics: {
          orderBy: { createdAt: 'desc' },
          take: 100,
        },
      },
    });

    if (!qr) {
      throw new NotFoundException('QR code introuvable.');
    }

    const isDirectOwner = qr.userId === userId;
    const isMember = qr.workspace?.members.some((m) => m.userId === userId);

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas accès à ce QR code.");
    }

    const { passwordHash, ...qrSafe } = qr;
    const totalScans = qr.scans;
    const scansByDate: Record<string, number> = {};
    const devicesCount: Record<string, number> = {};
    const browsersCount: Record<string, number> = {};
    const countriesCount: Record<string, number> = {};

    qr.analytics.forEach((scan) => {
      const dateKey = scan.createdAt.toISOString().split('T')[0];
      scansByDate[dateKey] = (scansByDate[dateKey] || 0) + 1;

      const dev = scan.device || 'Mobile';
      devicesCount[dev] = (devicesCount[dev] || 0) + 1;

      const brw = scan.browser || 'Autre';
      browsersCount[brw] = (browsersCount[brw] || 0) + 1;

      const ctry = scan.country || 'Inconnu';
      countriesCount[ctry] = (countriesCount[ctry] || 0) + 1;
    });

    const formatRanked = (record: Record<string, number>) =>
      Object.entries(record)
        .map(([name, count]) => ({
          name,
          count,
          percentage: totalScans > 0 ? Math.round((count / totalScans) * 100) : 0,
        }))
        .sort((a, b) => b.count - a.count);

    return {
      qr: {
        ...qrSafe,
        hasPassword: Boolean(passwordHash),
      },
      stats: {
        totalScans,
        scansOverTime: Object.entries(scansByDate).map(([date, count]) => ({
          date,
          scans: count,
        })),
        devices: formatRanked(devicesCount),
        browsers: formatRanked(browsersCount),
        countries: formatRanked(countriesCount),
        recentActivity: qr.analytics.slice(0, 15),
      },
    };
  }

  async update(userId: string, id: string, dto: UpdateQrCodeDto) {
    const trimmedId = (id || '').trim();
    const qr = await this.prisma.qrCode.findFirst({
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

    if (!qr) {
      throw new NotFoundException('QR code introuvable.');
    }

    const isDirectOwner = qr.userId === userId;
    const isMember = qr.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN' || m.role === 'EDITOR'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour modifier ce QR code.");
    }

    // Si le slug est modifié, vérifier qu'il est unique
    if (dto.slug && dto.slug !== qr.slug) {
      const existing = await this.prisma.qrCode.findUnique({
        where: { slug: dto.slug },
      });
      if (existing) {
        throw new ConflictException('Ce slug de QR code est déjà utilisé.');
      }
    }

    let passwordHashUpdate: string | null | undefined = undefined;
    if (dto.password !== undefined) {
      if (dto.password?.trim()) {
        passwordHashUpdate = await bcrypt.hash(dto.password.trim(), 10);
      } else {
        passwordHashUpdate = null;
      }
    }

    const updated = await this.prisma.qrCode.update({
      where: { id: qr.id },
      data: {
        ...(dto.title !== undefined && { title: dto.title.trim() }),
        ...(dto.slug !== undefined && { slug: dto.slug.trim() }),
        ...(dto.content !== undefined && { content: dto.content.trim() }),
        ...(dto.destinationUrl !== undefined && { destinationUrl: dto.destinationUrl.trim() }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        ...(dto.foreground !== undefined && { foreground: dto.foreground }),
        ...(dto.background !== undefined && { background: dto.background }),
        ...(dto.dotStyle !== undefined && { dotStyle: dto.dotStyle }),
        ...(dto.cornerStyle !== undefined && { cornerStyle: dto.cornerStyle }),
        ...(dto.logoUrl !== undefined && { logoUrl: dto.logoUrl }),
        ...(dto.errorCorrection !== undefined && { errorCorrection: dto.errorCorrection }),
        ...(passwordHashUpdate !== undefined && { passwordHash: passwordHashUpdate }),
      },
    });

    const { passwordHash, ...safeUpdated } = updated;
    return {
      ...safeUpdated,
      hasPassword: Boolean(passwordHash),
    };
  }

  async delete(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const qr = await this.prisma.qrCode.findFirst({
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

    if (!qr) {
      throw new NotFoundException('QR code introuvable.');
    }

    const isDirectOwner = qr.userId === userId;
    const isMember = qr.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour supprimer ce QR code.");
    }

    await this.prisma.qrCode.delete({
      where: { id: qr.id },
    });

    return { message: 'QR code supprimé avec succès.' };
  }
  async renderImage(
    id: string,
    format: 'png' | 'svg' = 'png',
    options: { size?: number } = {},
  ): Promise<string | Buffer> {
    const qr = await this.prisma.qrCode.findUnique({
      where: { id },
    });

    if (!qr) {
      throw new NotFoundException('QR code introuvable.');
    }

    const payload = this.formatPayload(qr);
    const size = options.size || 512;
    const ecLevel = (['L', 'M', 'Q', 'H'].includes(qr.errorCorrection)
      ? qr.errorCorrection
      : 'M') as QRCode.QRCodeErrorCorrectionLevel;

    if (format === 'svg') {
      let svg = await QRCode.toString(payload, {
        type: 'svg',
        margin: 2,
        width: size,
        errorCorrectionLevel: ecLevel,
        color: {
          dark: qr.foreground || '#080B12',
          light: qr.background || '#FFFFFF',
        },
      });

      if (qr.logoUrl) {
        const logoSize = Math.round(size * 0.22);
        const center = size / 2;
        const logoX = center - logoSize / 2;
        const logoY = center - logoSize / 2;
        const pad = 4;
        const overlay = `
<g id="blipzy-qr-logo">
  <rect x="${logoX - pad}" y="${logoY - pad}" width="${logoSize + pad * 2}" height="${logoSize + pad * 2}" rx="8" fill="${qr.background || '#FFFFFF'}" />
  <image href="${qr.logoUrl}" x="${logoX}" y="${logoY}" width="${logoSize}" height="${logoSize}" preserveAspectRatio="xMidYMid meet" />
</g>
</svg>`;
        svg = svg.replace('</svg>', overlay);
      }

      return svg;
    }

    return await QRCode.toBuffer(payload, {
      type: 'png',
      margin: 2,
      width: size,
      errorCorrectionLevel: ecLevel,
      color: {
        dark: qr.foreground || '#080B12',
        light: qr.background || '#FFFFFF',
      },
    });
  }

  async getPublicInfo(slug: string) {
    const qr = await this.prisma.qrCode.findUnique({
      where: { slug },
      select: {
        id: true,
        title: true,
        slug: true,
        type: true,
        content: true,
        destinationUrl: true,
        isDynamic: true,
        foreground: true,
        background: true,
        logoUrl: true,
        isActive: true,
        createdAt: true,
        passwordHash: true,
        userId: true,
        workspaceId: true,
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

    if (!qr || !qr.isActive) {
      throw new NotFoundException('QR Code introuvable ou inactif.');
    }

    let workspace: any = qr.workspace;
    if (!workspace && qr.userId) {
      const member = await this.prisma.workspaceMember.findFirst({
        where: { userId: qr.userId, role: 'OWNER' },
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

    const workspaceInfo = workspace
      ? {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          logoUrl: workspace.logoUrl || null,
          brandColor: workspace.brandColor || null,
          hideBranding: workspace.hideBranding ?? false,
          footerText: workspace.footerText || null,
        }
      : null;

    const isProtected = Boolean(qr.passwordHash);

    if (isProtected) {
      return {
        id: qr.id,
        title: qr.title,
        slug: qr.slug,
        type: qr.type,
        isProtected: true,
        hasPassword: true,
        foreground: qr.foreground,
        background: qr.background,
        logoUrl: qr.logoUrl,
        createdAt: qr.createdAt,
        content: '',
        destinationUrl: null,
        workspace: workspaceInfo,
      };
    }

    const { passwordHash, ...qrSafe } = qr;
    return {
      ...qrSafe,
      isProtected: false,
      hasPassword: false,
      workspace: workspaceInfo,
    };
  }

  async verifyPassword(slug: string, password?: string) {
    const qr = await this.prisma.qrCode.findUnique({
      where: { slug },
      select: {
        id: true,
        title: true,
        slug: true,
        type: true,
        content: true,
        destinationUrl: true,
        isDynamic: true,
        foreground: true,
        background: true,
        logoUrl: true,
        isActive: true,
        createdAt: true,
        passwordHash: true,
      },
    });

    if (!qr || !qr.isActive) {
      throw new NotFoundException('QR Code introuvable ou inactif.');
    }

    if (!qr.passwordHash) {
      const { passwordHash, ...qrSafe } = qr;
      return {
        ...qrSafe,
        isProtected: false,
        hasPassword: false,
      };
    }

    if (!password) {
      throw new BadRequestException('Veuillez renseigner le mot de passe.');
    }

    const isMatch = await bcrypt.compare(password, qr.passwordHash);
    if (!isMatch) {
      throw new ForbiddenException('Mot de passe incorrect.');
    }

    const { passwordHash, ...qrSafe } = qr;
    return {
      ...qrSafe,
      isProtected: false,
      hasPassword: true,
    };
  }

  async recordScan(
    slug: string,
    reqInfo: {
      ip?: string;
      userAgent?: string;
      referrer?: string;
    },
  ) {
    const qr = await this.prisma.qrCode.findUnique({
      where: { slug },
    });

    if (!qr || !qr.isActive) {
      return null;
    }

    const parsed = this.parseUserAgent(reqInfo.userAgent);

    await this.prisma.$transaction([
      this.prisma.qrCode.update({
        where: { id: qr.id },
        data: { scans: { increment: 1 } },
      }),
      this.prisma.qrScan.create({
        data: {
          qrCodeId: qr.id,
          ipAddress: reqInfo.ip || null,
          userAgent: reqInfo.userAgent || null,
          browser: parsed.browser,
          os: parsed.os,
          device: parsed.device,
          country: 'Bénin',
        },
      }),
    ]);

    return {
      destinationUrl: qr.destinationUrl,
      type: qr.type,
      content: qr.content,
      hasPassword: Boolean(qr.passwordHash),
    };
  }

  private formatPayload(qr: {
    isDynamic: boolean;
    slug: string;
    type: QrCodeType;
    content: string;
  }): string {
    if (qr.isDynamic) {
      const frontendUrl = process.env.FRONTEND_URL || 'https://blipzy-ecru.vercel.app';
      return `${frontendUrl}/qr/${qr.slug}`;
    }
    return qr.content;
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
      const existing = await this.prisma.qrCode.findUnique({ where: { slug } });
      if (!existing) {
        isUnique = true;
      }
    }

    return slug;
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
