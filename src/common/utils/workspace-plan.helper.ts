import { PrismaService } from '../../prisma/prisma.service.js';

export interface EffectiveWorkspaceContext {
  plan: 'FREE' | 'STARTER' | 'PRO' | 'BUSINESS';
  role: string;
  workspaceId: string | null;
  workspaceName?: string;
  isOwner: boolean;
}

/**
 * Résout le plan effectif et le contexte d'espace de travail d'un utilisateur.
 * Si l'utilisateur opère au sein d'un espace d'équipe (PRO ou BUSINESS),
 * les quotas et fonctionnalités appliqués sont ceux du PROPRIÉTAIRE de l'espace.
 */
export async function resolveEffectivePlan(
  prisma: PrismaService,
  userId: string,
  targetWorkspaceId?: string,
): Promise<EffectiveWorkspaceContext> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, plan: true, role: true, name: true },
  });

  if (!user) {
    return {
      plan: 'FREE',
      role: 'USER',
      workspaceId: null,
      isOwner: false,
    };
  }

  // Les administrateurs globaux bénéficient de tous les quotas illimités
  if (user.role === 'ADMIN') {
    return {
      plan: 'PRO',
      role: 'ADMIN',
      workspaceId: targetWorkspaceId || null,
      isOwner: true,
    };
  }

  let membership: any = null;

  // 1. Si un workspaceId spécifique est fourni (via header x-workspace-id ou paramètre)
  if (targetWorkspaceId) {
    membership = await prisma.workspaceMember.findUnique({
      where: {
        userId_workspaceId: {
          userId,
          workspaceId: targetWorkspaceId,
        },
      },
      include: {
        workspace: {
          include: {
            members: {
              include: {
                user: {
                  select: { id: true, plan: true, role: true },
                },
              },
            },
          },
        },
      },
    });
  }

  // 2. Si non trouvé ou non spécifié, prendre le premier espace de travail
  if (!membership) {
    membership = await prisma.workspaceMember.findFirst({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      include: {
        workspace: {
          include: {
            members: {
              include: {
                user: {
                  select: { id: true, plan: true, role: true },
                },
              },
            },
          },
        },
      },
    });
  }

  // 3. Résolution du plan effectif porté par le propriétaire de l'espace
  if (membership && membership.workspace) {
    const ownerMember = membership.workspace.members.find((m: any) => m.role === 'OWNER');
    const effectivePlan = (ownerMember?.user?.plan || user.plan || 'FREE').toUpperCase() as
      | 'FREE'
      | 'STARTER'
      | 'PRO'
      | 'BUSINESS';

    return {
      plan: effectivePlan,
      role: membership.role,
      workspaceId: membership.workspace.id,
      workspaceName: membership.workspace.name,
      isOwner: membership.role === 'OWNER',
    };
  }

  return {
    plan: (user.plan || 'FREE').toUpperCase() as any,
    role: user.role,
    workspaceId: null,
    isOwner: true,
  };
}
