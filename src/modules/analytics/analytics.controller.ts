import { Controller, Get, Query, Headers, UseGuards } from '@nestjs/common';
import { AnalyticsService } from './analytics.service.js';
import { CurrentUser } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('analytics')
@UseGuards(JwtAuthGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('overview')
  async getOverview(
    @CurrentUser('id') userId: string,
    @Query('period') period?: 'today' | '7d' | '30d' | '90d' | 'all',
    @Query('workspaceId') queryWsId?: string,
    @Headers('x-workspace-id') headerWsId?: string,
  ) {
    return await this.analyticsService.getOverview(
      userId,
      period || '7d',
      queryWsId || headerWsId,
    );
  }
}
