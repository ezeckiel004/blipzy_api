import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service.js';
import { PrismaService } from './prisma/prisma.service.js';
import { Public } from './common/decorators/auth.decorator.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  @Public()
  @Get('health')
  async getHealth() {
    const now = new Date();

    // Révocation / coupure automatique en arrière-plan des essais et abonnements dépassés (30 jours)
    let expiredCount = 0;
    try {
      const res = await this.prisma.user.updateMany({
        where: {
          OR: [
            {
              planStatus: 'TRIAL',
              trialEndsAt: { lt: now },
            },
            {
              planStatus: 'ACTIVE',
              subscriptionEndsAt: { lt: now },
            },
          ],
        },
        data: {
          plan: 'FREE',
          planStatus: 'EXPIRED',
        },
      });
      expiredCount = res.count;
    } catch (err: any) {
      console.error('[HealthCheck] Erreur expiration auto:', err?.message || err);
    }

    return {
      status: 'ok',
      service: 'blipzy-api',
      expiredAccountsProcessed: expiredCount,
      uptime: process.uptime(),
      timestamp: now.toISOString(),
    };
  }
}
