import { Module } from '@nestjs/common';
import { WorkspacesController } from './workspaces.controller.js';
import { WorkspacesService } from './workspaces.service.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { MailModule } from '../../common/mail/mail.module.js';

@Module({
  imports: [PrismaModule, MailModule],
  controllers: [WorkspacesController],
  providers: [WorkspacesService],
  exports: [WorkspacesService],
})
export class WorkspacesModule {}
