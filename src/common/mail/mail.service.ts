import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly configService: ConfigService) {
    this.initTransporter();
  }

  private initTransporter() {
    const host = this.configService.get<string>('SMTP_HOST');
    const port = Number(this.configService.get<number>('SMTP_PORT')) || 587;
    const user = this.configService.get<string>('SMTP_USER');
    const pass = this.configService.get<string>('SMTP_PASS');
    const secure = this.configService.get<string>('SMTP_SECURE') === 'true' || port === 465;

    if (!host || !user || !pass) {
      this.logger.warn(
        '⚠️ Configuration SMTP incomplète dans .env (SMTP_HOST, SMTP_USER, SMTP_PASS manquants). Les emails seront simulés dans la console.',
      );
      return;
    }

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: {
        user,
        pass,
      },
    });

    this.logger.log(`📧 Client SMTP initialisé sur ${host}:${port} (${user})`);
  }

  async sendMail(options: SendMailOptions): Promise<boolean> {
    const fromName = this.configService.get<string>('SMTP_FROM_NAME') || 'Blipzy';
    const fromEmail =
      this.configService.get<string>('SMTP_FROM_EMAIL') ||
      this.configService.get<string>('SMTP_USER') ||
      'noreply@blipzy.com';

    const from = `"${fromName}" <${fromEmail}>`;

    if (!this.transporter) {
      this.logger.log(
        `[SIMULATION EMAIL] À : ${options.to} | Sujet : ${options.subject}\nContenu : ${options.text || options.html.replace(/<[^>]*>?/gm, '')}`,
      );
      return true;
    }

    try {
      await this.transporter.sendMail({
        from,
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
      });

      this.logger.log(`✅ Email envoyé avec succès à ${options.to}`);
      return true;
    } catch (error) {
      this.logger.error(`❌ Erreur lors de l'envoi de l'email à ${options.to}:`, error);
      return false;
    }
  }

  /**
   * Template d'email de bienvenue Blipzy
   */
  async sendWelcomeEmail(to: string, name?: string) {
    const displayName = name || 'là';
    const appUrl = this.configService.get<string>('FRONTEND_URL') || 'https://blipzy.vercel.app';

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #080B12; color: #F5F7FA; padding: 40px 20px;">
        <div style="max-width: 560px; margin: 0 auto; background-color: #0D1320; border: 1px solid #263247; border-radius: 16px; padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5);">
          <div style="margin-bottom: 24px; text-align: center;">
            <h1 style="color: #2F6FFF; font-size: 28px; margin: 0; font-weight: 800; letter-spacing: -0.5px;">BLIPZY</h1>
            <p style="color: #94A3B8; font-size: 13px; margin: 4px 0 0 0;">One link. More possibilities.</p>
          </div>
          <h2 style="color: #F5F7FA; font-size: 20px; font-weight: 700; margin-top: 0;">Bienvenue sur Blipzy, ${displayName} ! ⚡</h2>
          <p style="color: #94A3B8; font-size: 15px; line-height: 1.6;">
            Votre compte est prêt. Vous pouvez dès maintenant créer des liens courts sécurisés, générer des QR codes dynamiques personnalisés et partager des formulaires ou des fichiers.
          </p>
          <div style="text-align: center; margin: 32px 0;">
            <a href="${appUrl}/app/dashboard" style="background-color: #2F6FFF; color: #FFFFFF; text-decoration: none; padding: 12px 28px; border-radius: 9999px; font-weight: 600; font-size: 14px; display: inline-block;">
              Accéder au Dashboard →
            </a>
          </div>
          <hr style="border: none; border-top: 1px solid #1B2535; margin: 24px 0;" />
          <p style="color: #64748B; font-size: 12px; text-align: center; margin: 0;">
            Blipzy • SaaS de partage et de collecte haute performance.
          </p>
        </div>
      </div>
    `;

    return this.sendMail({
      to,
      subject: 'Bienvenue sur Blipzy ⚡',
      html,
      text: `Bienvenue sur Blipzy, ${displayName} ! Accédez à votre compte sur : ${appUrl}/app/dashboard`,
    });
  }
}
