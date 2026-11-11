import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
  Headers,
  Query,
} from '@nestjs/common';
import { AiAssistantService } from './ai-assistant.service.js';
import { GenerateAiDto } from './dto/ai-assistant.dto.js';
import { CurrentUser } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { ProPlanGuard } from './guards/pro-plan.guard.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { resolveEffectivePlan } from '../../common/utils/workspace-plan.helper.js';

@Controller('ai-assistant')
export class AiAssistantController {
  constructor(
    private readonly aiService: AiAssistantService,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Vérifie le statut d'éligibilité de l'utilisateur à l'IA Studio
   */
  @UseGuards(JwtAuthGuard)
  @Get('status')
  async getStatus(
    @CurrentUser('id') userId: string,
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    const dbUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, plan: true, role: true },
    });

    const ctx = await resolveEffectivePlan(this.prisma, userId, queryWsId || headerWsId);

    const userPlan = (dbUser?.plan || '').toUpperCase();
    const userRole = (dbUser?.role || '').toUpperCase();
    const isDirectPro = userRole === 'ADMIN' || userPlan === 'PRO' || userPlan === 'BUSINESS';

    const hasProAccess = isDirectPro || ctx.role === 'ADMIN' || ctx.plan === 'PRO' || ctx.plan === 'BUSINESS';
    const effectivePlan = isDirectPro ? (userPlan === 'BUSINESS' ? 'BUSINESS' : 'PRO') : ctx.plan;

    return {
      hasProAccess,
      plan: effectivePlan,
      role: isDirectPro && userRole === 'ADMIN' ? 'ADMIN' : ctx.role,
      message: hasProAccess
        ? 'Assistant IA actif pour votre compte Pro.'
        : 'Fonctionnalité réservée aux membres Pro et Business.',
    };
  }

  /**
   * Génération de Lien, QR Code ou Formulaire via l'IA (Réservé Pro/Business/Admin)
   */
  @UseGuards(JwtAuthGuard, ProPlanGuard)
  @Post('generate')
  @HttpCode(HttpStatus.OK)
  async generate(@Body() dto: GenerateAiDto) {
    const result = await this.aiService.generate(dto);
    return {
      success: true,
      result,
    };
  }
}
