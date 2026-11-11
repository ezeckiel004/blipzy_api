import { Module } from '@nestjs/common';
import { AiAssistantController } from './ai-assistant.controller.js';
import { AiAssistantService } from './ai-assistant.service.js';
import { ProPlanGuard } from './guards/pro-plan.guard.js';

@Module({
  controllers: [AiAssistantController],
  providers: [AiAssistantService, ProPlanGuard],
  exports: [AiAssistantService],
})
export class AiAssistantModule {}
