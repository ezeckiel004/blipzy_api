import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from './prisma/prisma.module.js';
import { MailModule } from './common/mail/mail.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { LinksModule } from './modules/links/links.module.js';
import { QrCodesModule } from './modules/qr-codes/qr-codes.module.js';
import { FilesModule } from './modules/files/files.module.js';
import { FormsModule } from './modules/forms/forms.module.js';
import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { WorkspacesModule } from './modules/workspaces/workspaces.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { SearchModule } from './modules/search/search.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { AiAssistantModule } from './modules/ai-assistant/ai-assistant.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '.env.local'],
    }),
    PrismaModule,
    MailModule,
    AuthModule,
    LinksModule,
    QrCodesModule,
    FilesModule,
    FormsModule,
    AnalyticsModule,
    WorkspacesModule,
    AdminModule,
    SearchModule,
    PaymentsModule,
    AiAssistantModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
