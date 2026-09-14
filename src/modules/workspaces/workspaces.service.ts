import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MailService } from '../../common/mail/mail.service.js';
import { InviteMemberDto, UpdateMemberRoleDto, UpdateWorkspaceDto } from './dto/workspace.dto.js';

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
  ) {}

  /**
   * Récupère les données publiques d'un espace de travail via son slug
   */
  async getPublicWorkspaceBySlug(slug: string) {
    const workspace = await this.prisma.workspace.findUnique({
      where: { slug },
      include: {
        links: {
          where: { isActive: true },
          take: 6,
          orderBy: { createdAt: 'desc' },
          select: { id: true, title: true, slug: true, clicks: true, createdAt: true },
        },
        forms: {
          where: { isPublished: true },
          take: 4,
          orderBy: { createdAt: 'desc' },
          select: { id: true, title: true, slug: true, submissionsCount: true },
        },
        sharedFiles: {
          where: { isActive: true },
          take: 4,
          orderBy: { createdAt: 'desc' },
          select: { id: true, title: true, slug: true, fileSize: true, downloadsCount: true },
        },
      },
    });

    if (!workspace) {
      throw new NotFoundException(`Espace de travail "${slug}" introuvable.`);
    }

    return {
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        createdAt: workspace.createdAt,
      },
      links: workspace.links,
      forms: workspace.forms,
      files: workspace.sharedFiles.map((f) => ({
        ...f,
        fileSize: Number(f.fileSize),
      })),
    };
  }

  /**
   * Récupère l'espace de travail actif de l'utilisateur connecté avec quotas et membres
   */
  async getCurrentWorkspace(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    // Trouver le premier workspace dont l'utilisateur est membre
    let membership = await this.prisma.workspaceMember.findFirst({
      where: { userId },
      include: {
        workspace: {
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    email: true,
                    name: true,
                    avatarUrl: true,
                    role: true,
                    plan: true,
                    createdAt: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    // Si aucun workspace n'existe pour cet utilisateur, on en crée un automatiquement
    if (!membership || !membership.workspace) {
      const workspaceSlug = `${(user.name || 'mon-espace')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '-')}-${Math.random().toString(36).substring(2, 6)}`;

      const workspace = await this.prisma.workspace.create({
        data: {
          name: user.name ? `Espace ${user.name}` : 'Espace Principal',
          slug: workspaceSlug,
        },
      });

      membership = await this.prisma.workspaceMember.create({
        data: {
          userId: user.id,
          workspaceId: workspace.id,
          role: 'OWNER',
        },
        include: {
          workspace: {
            include: {
              members: {
                include: {
                  user: {
                    select: {
                      id: true,
                      email: true,
                      name: true,
                      avatarUrl: true,
                      role: true,
                      plan: true,
                      createdAt: true,
                    },
                  },
                },
              },
            },
          },
        },
      });
    }

    const workspace = membership.workspace;

    // Calcul des quotas d'équipe selon le plan de l'utilisateur connecté
    const plan = (user.plan || 'FREE').toUpperCase();
    let maxSeats = 1;
    let allowTeamManagement = false;
    let allowCustomDomain = false;
    let allowCustomBranding = false;

    if (plan === 'FREE') {
      maxSeats = 1;
      allowTeamManagement = false;
      allowCustomDomain = false;
      allowCustomBranding = false;
    } else if (plan === 'STARTER') {
      maxSeats = 1;
      allowTeamManagement = false;
      allowCustomDomain = false;
      allowCustomBranding = true;
    } else if (plan === 'PRO') {
      maxSeats = 2; // Propriétaire + 1 collaborateur
      allowTeamManagement = true;
      allowCustomDomain = false;
      allowCustomBranding = true;
    } else if (plan === 'BUSINESS') {
      maxSeats = 3; // 3 sièges inclus
      allowTeamManagement = true;
      allowCustomDomain = true;
      allowCustomBranding = true;
    }

    // Récupérer le nombre de ressources associées
    const [linksCount, qrCount, filesCount, formsCount] = await Promise.all([
      this.prisma.link.count({ where: { userId } }),
      this.prisma.qrCode.count({ where: { userId } }),
      this.prisma.sharedFile.count({ where: { userId } }),
      this.prisma.form.count({ where: { userId } }),
    ]);

    // Formater la liste des membres
    const formattedMembers = workspace.members.map((m: any) => ({
      id: m.id,
      userId: m.user.id,
      name: m.user.name || m.user.email.split('@')[0],
      email: m.user.email,
      role: m.role,
      status: 'active',
      avatar: (m.user.name?.[0] || m.user.email[0]).toUpperCase(),
      joinedAt: m.createdAt,
      isCurrentUser: m.userId === userId,
      isOwner: m.role === 'OWNER',
    }));

    return {
      workspace: {
        id: workspace.id,
        name: workspace.name,
        slug: workspace.slug,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt,
      },
      plan,
      currentUserRole: membership.role,
      features: {
        maxSeats,
        usedSeats: formattedMembers.length,
        allowTeamManagement,
        allowCustomDomain,
        allowCustomBranding,
      },
      stats: {
        linksCount,
        qrCount,
        filesCount,
        formsCount,
      },
      members: formattedMembers,
    };
  }

  /**
   * Mise à jour des informations de l'espace de travail
   */
  async updateCurrentWorkspace(userId: string, dto: UpdateWorkspaceDto) {
    const membership = await this.prisma.workspaceMember.findFirst({
      where: { userId },
      include: { workspace: true, user: true },
    });

    if (!membership) {
      throw new NotFoundException('Espace de travail introuvable.');
    }

    if (membership.role !== 'OWNER' && membership.role !== 'ADMIN') {
      throw new ForbiddenException(
        "Vous n'avez pas les droits nécessaires pour modifier les paramètres de cet espace.",
      );
    }

    const plan = (membership.user.plan || 'FREE').toUpperCase();

    // Vérification de la restriction du nom de domaine personnalisé (Réservé au plan BUSINESS)
    if (dto.customDomain && plan !== 'BUSINESS') {
      throw new ForbiddenException(
        'Le nom de domaine personnalisé est réservé exclusivement aux abonnés du forfait Business.',
      );
    }

    // Vérification de l'unicité du slug si modifié
    if (dto.slug && dto.slug !== membership.workspace.slug) {
      const existingSlug = await this.prisma.workspace.findUnique({
        where: { slug: dto.slug },
      });
      if (existingSlug && existingSlug.id !== membership.workspaceId) {
        throw new ConflictException("Cet identifiant d'espace est déjà utilisé.");
      }
    }

    const updatedWorkspace = await this.prisma.workspace.update({
      where: { id: membership.workspaceId },
      data: {
        name: dto.name || membership.workspace.name,
        slug: dto.slug || membership.workspace.slug,
      },
    });

    return {
      message: "Paramètres de l'espace de travail mis à jour avec succès.",
      workspace: updatedWorkspace,
    };
  }

  /**
   * Inviter un collaborateur dans l'espace de travail
   */
  async inviteMember(userId: string, dto: InviteMemberDto) {
    const currentUser = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!currentUser) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const membership = await this.prisma.workspaceMember.findFirst({
      where: { userId },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!membership) {
      throw new NotFoundException('Espace de travail introuvable.');
    }

    if (membership.role !== 'OWNER' && membership.role !== 'ADMIN') {
      throw new ForbiddenException(
        "Vous n'avez pas les permissions requises pour inviter des membres.",
      );
    }

    const plan = (currentUser.plan || 'FREE').toUpperCase();

    // RÈGLE MÉTIER BLIPZY : Selon le plan de la personne connectée
    if (plan === 'FREE' || plan === 'STARTER') {
      throw new ForbiddenException(
        "La gestion d'équipe et l'invitation de collaborateurs sont disponibles à partir du forfait Pro (2 membres) et Business (3+ membres). Veuillez mettre à niveau votre forfait.",
      );
    }

    const currentMembersCount = membership.workspace.members.length;

    if (plan === 'PRO' && currentMembersCount >= 2) {
      throw new ForbiddenException(
        'La limite de 2 sièges d’équipe pour le forfait Pro est atteinte. Passez au forfait Business pour inviter jusqu’à 3 collaborateurs ou plus.',
      );
    }

    const targetEmail = dto.email.toLowerCase().trim();

    // Vérifier si l'utilisateur à inviter a déjà un compte avec mot de passe
    const existingUser = await this.prisma.user.findUnique({
      where: { email: targetEmail },
    });
    const hasPassword = Boolean(existingUser && existingUser.passwordHash);

    let invitedUser = existingUser;

    if (!invitedUser) {
      // Création d'un profil utilisateur invité
      invitedUser = await this.prisma.user.create({
        data: {
          email: targetEmail,
          name: dto.name || targetEmail.split('@')[0],
          isEmailVerified: true,
        },
      });
    }

    // Vérifier si déjà membre de cet espace
    const existingMembership = await this.prisma.workspaceMember.findUnique({
      where: {
        userId_workspaceId: {
          userId: invitedUser.id,
          workspaceId: membership.workspaceId,
        },
      },
    });

    if (existingMembership) {
      throw new ConflictException('Cet utilisateur est déjà membre de cet espace de travail.');
    }

    // Ajouter le membre
    const newMember = await this.prisma.workspaceMember.create({
      data: {
        userId: invitedUser.id,
        workspaceId: membership.workspaceId,
        role: dto.role,
      },
      include: {
        user: true,
      },
    });

    // Envoi de l'email d'invitation avec URL adaptée (register si pas de mot de passe, login si compte existant)
    this.sendInvitationEmail(
      targetEmail,
      currentUser.name || currentUser.email,
      membership.workspace.name,
      dto.role,
      hasPassword,
    ).catch(() => {});

    return {
      message: `Invitation envoyée avec succès à ${targetEmail}.`,
      member: {
        id: newMember.id,
        userId: invitedUser.id,
        name: invitedUser.name || targetEmail.split('@')[0],
        email: targetEmail,
        role: newMember.role,
        status: 'active',
        avatar: (invitedUser.name?.[0] || targetEmail[0]).toUpperCase(),
        joinedAt: newMember.createdAt,
        isCurrentUser: false,
        isOwner: false,
      },
    };
  }

  /**
   * Retirer un membre de l'espace de travail
   */
  async removeMember(userId: string, memberId: string) {
    const callerMembership = await this.prisma.workspaceMember.findFirst({
      where: { userId },
    });

    if (!callerMembership || (callerMembership.role !== 'OWNER' && callerMembership.role !== 'ADMIN')) {
      throw new ForbiddenException("Vous n'avez pas l'autorisation de retirer un membre.");
    }

    const targetMembership = await this.prisma.workspaceMember.findUnique({
      where: { id: memberId },
    });

    if (!targetMembership) {
      throw new NotFoundException('Membre introuvable.');
    }

    if (targetMembership.role === 'OWNER') {
      throw new BadRequestException("Impossible de retirer le propriétaire principal de l'espace.");
    }

    await this.prisma.workspaceMember.delete({
      where: { id: memberId },
    });

    return {
      message: "Le collaborateur a été retiré de l'espace de travail.",
    };
  }

  /**
   * Modifier le rôle d'un membre
   */
  async updateMemberRole(userId: string, memberId: string, dto: UpdateMemberRoleDto) {
    const callerMembership = await this.prisma.workspaceMember.findFirst({
      where: { userId },
    });

    if (!callerMembership || callerMembership.role !== 'OWNER') {
      throw new ForbiddenException('Seul le propriétaire peut modifier les rôles des membres.');
    }

    const targetMembership = await this.prisma.workspaceMember.findUnique({
      where: { id: memberId },
    });

    if (!targetMembership) {
      throw new NotFoundException('Membre introuvable.');
    }

    if (targetMembership.role === 'OWNER') {
      throw new BadRequestException('Le rôle du propriétaire ne peut pas être modifié.');
    }

    const updated = await this.prisma.workspaceMember.update({
      where: { id: memberId },
      data: { role: dto.role },
      include: { user: true },
    });

    return {
      message: 'Rôle du collaborateur mis à jour.',
      member: updated,
    };
  }

  private async sendInvitationEmail(
    to: string,
    inviterName: string,
    workspaceName: string,
    role: string,
    hasPassword = false,
  ) {
    const appUrl = process.env.FRONTEND_URL || 'https://blipzy-ecru.vercel.app';
    const destinationUrl = hasPassword
      ? `${appUrl}/login?email=${encodeURIComponent(to)}`
      : `${appUrl}/register?email=${encodeURIComponent(to)}&invited=true&workspace=${encodeURIComponent(workspaceName)}`;

    const ctaText = hasPassword
      ? "Se connecter et rejoindre l'espace →"
      : "Définir mon mot de passe et rejoindre →";

    const instructions = hasPassword
      ? "Connectez-vous avec vos identifiants existants pour accéder directement au tableau de bord de cet espace."
      : "Comme vous n'avez pas encore de compte, définissez simplement votre mot de passe pour activer votre accès collaborateur en quelques secondes.";

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #080B12; color: #F5F7FA; padding: 40px 20px;">
        <div style="max-width: 540px; margin: 0 auto; background-color: #0D1320; border: 1px solid #263247; border-radius: 20px; padding: 32px;">
          <h1 style="color: #2F6FFF; font-size: 22px; margin: 0 0 16px 0; font-weight: 800;">BLIPZY</h1>
          <h2 style="color: #F5F7FA; font-size: 18px; margin: 0 0 12px 0;">Invitation à collaborer 🤝</h2>
          <p style="color: #94A3B8; font-size: 14px; line-height: 1.6;">
            <strong>${inviterName}</strong> vous a invité à rejoindre l'espace de travail <strong>${workspaceName}</strong> sur Blipzy en tant que <strong>${role}</strong>.
          </p>
          <p style="color: #64748B; font-size: 13px; line-height: 1.5; margin: 12px 0 20px 0;">
            ${instructions}
          </p>
          <div style="margin: 28px 0; text-align: center;">
            <a href="${destinationUrl}" style="background-color: #2F6FFF; color: #FFFFFF; text-decoration: none; padding: 13px 30px; border-radius: 9999px; font-weight: 700; font-size: 14px; display: inline-block;">
              ${ctaText}
            </a>
          </div>
          <hr style="border: none; border-top: 1px solid #1B2535; margin: 24px 0;" />
          <p style="color: #64748B; font-size: 12px; margin: 0;">
            Blipzy • One link. More possibilities.
          </p>
        </div>
      </div>
    `;

    await this.mailService.sendMail({
      to,
      subject: `Invitation à rejoindre ${workspaceName} sur Blipzy ⚡`,
      html,
      text: `${inviterName} vous a invité à rejoindre l'espace de travail ${workspaceName} sur Blipzy en tant que ${role}.\n${instructions}\nLien : ${destinationUrl}`,
    });
  }
}
