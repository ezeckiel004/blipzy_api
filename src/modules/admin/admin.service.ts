import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { UpdateUserPlanDto, UpdateUserRoleDto } from './dto/admin.dto.js';

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Vérifie que l'utilisateur appelant a bien le rôle ADMIN
   */
  async ensureAdmin(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || user.role !== 'ADMIN') {
      throw new ForbiddenException("Accès réservé exclusivement aux administrateurs de Blipzy.");
    }
    return user;
  }

  /**
   * Récupère la liste de tous les utilisateurs inscrits avec leurs métriques
   */
  async getAllUsers(callerId: string) {
    await this.ensureAdmin(callerId);

    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        plan: true,
        isEmailVerified: true,
        avatarUrl: true,
        createdAt: true,
        updatedAt: true,
        _count: {
          select: {
            links: true,
            qrCodes: true,
            sharedFiles: true,
            forms: true,
          },
        },
      },
    });

    return {
      totalUsers: users.length,
      users: users.map((u: any) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        plan: u.plan,
        isEmailVerified: u.isEmailVerified,
        avatarUrl: u.avatarUrl,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        resourcesCount: {
          links: u._count.links,
          qrCodes: u._count.qrCodes,
          files: u._count.sharedFiles,
          forms: u._count.forms,
        },
      })),
    };
  }

  /**
   * Met à jour le plan d'un utilisateur (ex: passage à STARTER ou PRO)
   */
  async updateUserPlan(callerId: string, targetUserId: string, dto: UpdateUserPlanDto) {
    await this.ensureAdmin(callerId);

    const targetUser = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { plan: dto.plan as any },
      select: {
        id: true,
        email: true,
        name: true,
        plan: true,
        role: true,
      },
    });

    return {
      message: `Plan de ${updated.email} mis à jour avec succès vers ${updated.plan}.`,
      user: updated,
    };
  }

  /**
   * Met à jour le rôle d'un utilisateur (USER ou ADMIN)
   */
  async updateUserRole(callerId: string, targetUserId: string, dto: UpdateUserRoleDto) {
    const caller = await this.ensureAdmin(callerId);

    if (caller.id === targetUserId && dto.role !== 'ADMIN') {
      throw new BadRequestException("Vous ne pouvez pas révoquer vos propres privilèges d'administrateur.");
    }

    const targetUser = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { role: dto.role as any },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
      },
    });

    return {
      message: `Rôle de ${updated.email} modifié vers ${updated.role}.`,
      user: updated,
    };
  }

  /**
   * Supprime un utilisateur et ses ressources associées
   */
  async deleteUser(callerId: string, targetUserId: string) {
    const caller = await this.ensureAdmin(callerId);

    if (caller.id === targetUserId) {
      throw new BadRequestException("Vous ne pouvez pas supprimer votre propre compte administrateur.");
    }

    const targetUser = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!targetUser) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    await this.prisma.user.delete({
      where: { id: targetUserId },
    });

    return {
      message: `Utilisateur ${targetUser.email} supprimé avec succès.`,
    };
  }
}
