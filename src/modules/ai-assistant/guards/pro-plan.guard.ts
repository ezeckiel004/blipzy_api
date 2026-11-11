import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { resolveEffectivePlan } from '../../../common/utils/workspace-plan.helper.js';

@Injectable()
export class ProPlanGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;
    if (!user || !user.id) {
      throw new ForbiddenException('Authentification requise.');
    }

    const workspaceId = request.headers['x-workspace-id'] || request.query?.workspaceId;
    const ctx = await resolveEffectivePlan(this.prisma, user.id, workspaceId);

    // Vérification directe sur l'utilisateur en base de données
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, plan: true, role: true },
    });
    const directPlan = (dbUser?.plan || user.plan || '').toUpperCase();
    const directRole = (dbUser?.role || user.role || '').toUpperCase();
    const isDirectPro = directRole === 'ADMIN' || directPlan === 'PRO' || directPlan === 'BUSINESS';

    // Les administrateurs et les utilisateurs abonnés Pro ou Business ont accès
    if (isDirectPro || ctx.role === 'ADMIN' || ctx.plan === 'PRO' || ctx.plan === 'BUSINESS') {
      request.workspaceContext = ctx;
      return true;
    }

    throw new ForbiddenException({
      statusCode: 403,
      error: 'FEATURE_RESERVED_FOR_PRO',
      message: "L'Assistant IA Blipzy est exclusivement réservé aux forfaits Pro et Business. Passez au plan Pro pour débloquer la création automatisée par IA.",
      currentPlan: ctx.plan,
    });
  }
}
