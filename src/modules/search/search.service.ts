import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface SearchResultItem {
  id: string;
  type: 'link' | 'qr' | 'file' | 'album' | 'form';
  title: string;
  subtitle?: string;
  slug: string;
  url: string;
  badge?: string;
  createdAt: Date;
}

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(userId: string, query: string) {
    const q = query.trim();
    if (!q || q.length === 0) {
      return {
        links: [],
        qrCodes: [],
        files: [],
        albums: [],
        forms: [],
        total: 0,
      };
    }

    const [links, qrCodes, files, albums, forms] = await Promise.all([
      // Liens courts
      this.prisma.link.findMany({
        where: {
          userId,
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q, mode: 'insensitive' } },
            { originalUrl: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: 6,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          title: true,
          slug: true,
          originalUrl: true,
          clicks: true,
          createdAt: true,
        },
      }),

      // QR Codes
      this.prisma.qrCode.findMany({
        where: {
          userId,
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q, mode: 'insensitive' } },
            { destinationUrl: { contains: q, mode: 'insensitive' } },
            { content: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: 6,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          title: true,
          slug: true,
          type: true,
          scanCount: true,
          createdAt: true,
        },
      }),

      // Fichiers
      this.prisma.sharedFile.findMany({
        where: {
          userId,
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { originalName: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: 6,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          title: true,
          originalName: true,
          slug: true,
          fileSize: true,
          extension: true,
          createdAt: true,
        },
      }),

      // Albums
      this.prisma.sharedAlbum.findMany({
        where: {
          userId,
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: 6,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          title: true,
          slug: true,
          createdAt: true,
          _count: {
            select: { files: true },
          },
        },
      }),

      // Formulaires
      this.prisma.form.findMany({
        where: {
          userId,
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
            { slug: { contains: q, mode: 'insensitive' } },
          ],
        },
        take: 6,
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          title: true,
          slug: true,
          submissionsCount: true,
          createdAt: true,
        },
      }),
    ]);

    const formattedLinks = links.map((l) => ({
      id: l.id,
      type: 'link' as const,
      title: l.title || l.slug,
      subtitle: l.originalUrl,
      slug: l.slug,
      url: `/app/links/${l.id}`,
      badge: `${l.clicks} clics`,
      createdAt: l.createdAt,
    }));

    const formattedQrCodes = qrCodes.map((q) => ({
      id: q.id,
      type: 'qr' as const,
      title: q.title || `QR ${q.type}`,
      subtitle: `/qr/${q.slug}`,
      slug: q.slug,
      url: `/app/qr-codes/${q.id}`,
      badge: `${q.scanCount} scans`,
      qrType: q.type,
      createdAt: q.createdAt,
    }));

    const formattedFiles = files.map((f) => ({
      id: f.id,
      type: 'file' as const,
      title: f.title || f.originalName,
      subtitle: f.originalName,
      slug: f.slug,
      url: `/app/files/${f.id}`,
      fileSize: Number(f.fileSize || 0),
      extension: f.extension,
      badge: f.extension ? f.extension.toUpperCase() : 'FILE',
      createdAt: f.createdAt,
    }));

    const formattedAlbums = albums.map((a) => ({
      id: a.id,
      type: 'album' as const,
      title: a.title,
      subtitle: `${a._count.files} fichier(s)`,
      slug: a.slug,
      url: `/app/files`,
      badge: 'Album',
      createdAt: a.createdAt,
    }));

    const formattedForms = forms.map((f) => ({
      id: f.id,
      type: 'form' as const,
      title: f.title,
      subtitle: `/forms/${f.slug}`,
      slug: f.slug,
      url: `/app/forms/${f.id}/edit`,
      badge: `${f.submissionsCount} réponses`,
      createdAt: f.createdAt,
    }));

    const total =
      formattedLinks.length +
      formattedQrCodes.length +
      formattedFiles.length +
      formattedAlbums.length +
      formattedForms.length;

    return {
      links: formattedLinks,
      qrCodes: formattedQrCodes,
      files: formattedFiles,
      albums: formattedAlbums,
      forms: formattedForms,
      total,
    };
  }
}
