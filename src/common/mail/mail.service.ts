import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import * as dns from 'node:dns';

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
      connectionTimeout: 10000,
      greetingTimeout: 5000,
      socketTimeout: 15000,
      // Force la résolution DNS en IPv4 pour empêcher l'erreur ENETUNREACH de Render
      lookup: (hostname: string, _options: any, callback: any) => {
        dns.lookup(hostname, { family: 4 }, callback);
      },
    } as any);

    this.logger.log(`📧 Client SMTP initialisé sur ${host}:${port} (${user}) [SSL/TLS: ${secure}, IPv4: true]`);
  }

  async sendMail(options: SendMailOptions): Promise<boolean> {
    const fromName = this.configService.get<string>('SMTP_FROM_NAME') || 'Blipzy';
    const fromEmail =
      this.configService.get<string>('SMTP_FROM_EMAIL') ||
      this.configService.get<string>('SMTP_USER') ||
      'noreply@blipzy.com';

    // 1. Si une clé API Brevo (BREVO_API_KEY) est configurée, on utilise l'API HTTP (port 443, jamais bloqué par Render)
    const brevoApiKey = this.configService.get<string>('BREVO_API_KEY');
    if (brevoApiKey) {
      return await this.sendViaBrevoApi(brevoApiKey, fromName, fromEmail, options);
    }

    // 2. Sinon, envoi via le transporter SMTP Nodemailer
    if (!this.transporter) {
      this.logger.log(
        `[SIMULATION EMAIL] À : ${options.to} | Sujet : ${options.subject}\nContenu : ${options.text || options.html.replace(/<[^>]*>?/gm, '')}`,
      );
      return true;
    }

    const from = `"${fromName}" <${fromEmail}>`;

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
   * Envoi ultra-rapide via l'API HTTP REST de Brevo (Port HTTPS 443 - 100% fiable sur Render)
   */
  private async sendViaBrevoApi(
    apiKey: string,
    fromName: string,
    fromEmail: string,
    options: SendMailOptions,
  ): Promise<boolean> {
    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'accept': 'application/json',
          'api-key': apiKey.trim(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          sender: {
            name: fromName,
            email: fromEmail,
          },
          to: [
            {
              email: options.to,
            },
          ],
          subject: options.subject,
          htmlContent: options.html,
          ...(options.text && { textContent: options.text }),
        }),
      });

      if (!response.ok) {
        const errorData = await response.text();
        this.logger.error(`❌ Erreur API Brevo (${response.status}): ${errorData}`);
        return false;
      }

      this.logger.log(`✅ [BREVO API] Email envoyé avec succès à ${options.to} via HTTPS`);
      return true;
    } catch (error: any) {
      this.logger.error(`❌ Exception lors de l'appel à l'API Brevo:`, error?.message || error);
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

  /**
   * Template d'email de validation avec code à 6 chiffres
   */
  async sendVerificationCodeEmail(to: string, code: string, name?: string) {
    const displayName = name || 'là';

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #080B12; color: #F5F7FA; padding: 40px 20px;">
        <div style="max-width: 540px; margin: 0 auto; background-color: #0D1320; border: 1px solid #263247; border-radius: 20px; padding: 36px; box-shadow: 0 16px 40px rgba(0,0,0,0.6);">
          <div style="margin-bottom: 28px; text-align: center;">
            <div style="display: inline-block; background-color: #151C2B; padding: 8px 16px; border-radius: 9999px; border: 1px solid #263247; margin-bottom: 12px;">
              <span style="color: #2F6FFF; font-weight: 800; font-size: 16px; letter-spacing: 1.5px;">BLIPZY</span>
            </div>
            <p style="color: #94A3B8; font-size: 13px; margin: 0;">Vérification de sécurité requise</p>
          </div>

          <h2 style="color: #F5F7FA; font-size: 22px; font-weight: 700; margin: 0 0 12px 0; text-align: center;">
            Validez votre adresse email 🔐
          </h2>
          <p style="color: #94A3B8; font-size: 14px; line-height: 1.6; text-align: center; margin: 0 0 24px 0;">
            Bonjour ${displayName}, pour finaliser la création de votre compte et accéder à votre dashboard, veuillez saisir le code de vérification suivant :
          </p>

          <!-- Bloc du code à 6 chiffres -->
          <div style="background-color: #111827; border: 2px dashed #2F6FFF; border-radius: 14px; padding: 18px 24px; text-align: center; margin: 24px 0;">
            <span style="font-family: monospace, 'Courier New', Courier; font-size: 36px; font-weight: 800; letter-spacing: 10px; color: #2F6FFF; display: inline-block; padding-left: 10px;">
              ${code}
            </span>
            <p style="color: #64748B; font-size: 11px; margin: 8px 0 0 0; text-transform: uppercase; letter-spacing: 1px;">
              Valable pendant 15 minutes
            </p>
          </div>

          <p style="color: #64748B; font-size: 13px; line-height: 1.5; text-align: center; margin: 20px 0 0 0;">
            Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet email en toute sécurité.
          </p>

          <hr style="border: none; border-top: 1px solid #1B2535; margin: 28px 0;" />
          <p style="color: #64748B; font-size: 11px; text-align: center; margin: 0;">
            Blipzy • One link. More possibilities.
          </p>
        </div>
      </div>
    `;

    // Toujours afficher le code dans les logs serveur (Render Logs) pour ne jamais bloquer l'administrateur/développeur
    this.logger.log(`🔑 [CODE VÉRIFICATION] Email: ${to} | Code: ${code} (Valide 15 min)`);

    return this.sendMail({
      to,
      subject: `${code} est votre code de confirmation Blipzy ⚡`,
      html,
      text: `Votre code de validation Blipzy est : ${code}. Il expire dans 15 minutes.`,
    });
  }

  /**
   * Notification à l'admin pour changement de plan / abonnement
   */
  async sendPlanChangeRequestEmail(
    adminEmail: string,
    user: { id: string; name?: string | null; email: string; currentPlan: string },
    requestedPlan: string,
    note?: string,
    paymentMethod?: string,
    whatsappNumber?: string,
  ) {
    const userName = user.name || 'Utilisateur Blipzy';
    const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo' });

    const adminHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #080B12; color: #F5F7FA; padding: 40px 20px;">
        <div style="max-width: 580px; margin: 0 auto; background-color: #0D1320; border: 1px solid #263247; border-radius: 20px; padding: 32px; box-shadow: 0 10px 40px rgba(0,0,0,0.6);">
          <div style="border-bottom: 1px solid #1B2535; padding-bottom: 20px; margin-bottom: 24px; display: flex; align-items: center; justify-content: space-between;">
            <h1 style="color: #2F6FFF; font-size: 22px; margin: 0; font-weight: 800;">BLIPZY BILLING</h1>
            <span style="background-color: #111827; border: 1px solid #263247; color: #38BDF8; font-size: 11px; padding: 4px 10px; rounded: 8px;">Nouvelle demande de plan</span>
          </div>

          <h2 style="font-size: 18px; color: #F5F7FA; margin: 0 0 16px 0;">
            Demande de passage au plan <span style="color: #2F6FFF; font-weight: 800;">${requestedPlan.toUpperCase()}</span> ⚡
          </h2>

          <p style="color: #94A3B8; font-size: 14px; line-height: 1.5; margin-bottom: 24px;">
            Un utilisateur souhaite mettre à niveau son compte. Voici les détails pour lui activer son abonnement :
          </p>

          <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 24px; background-color: #111827; border-radius: 12px; overflow: hidden;">
            <tbody>
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600; width: 140px;">Nom complet :</td>
                <td style="padding: 12px 16px; color: #F5F7FA; font-weight: 700;">${userName}</td>
              </tr>
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Email :</td>
                <td style="padding: 12px 16px; color: #38BDF8;"><a href="mailto:${user.email}" style="color: #38BDF8; text-decoration: none;">${user.email}</a></td>
              </tr>
              ${whatsappNumber ? `
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Numéro WhatsApp :</td>
                <td style="padding: 12px 16px; color: #22C55E; font-weight: 700;">
                  <a href="https://wa.me/${whatsappNumber.replace(/[^0-9]/g, '')}" style="color: #22C55E; text-decoration: underline;" target="_blank">
                    ${whatsappNumber} 💬 (Contacter sur WhatsApp)
                  </a>
                </td>
              </tr>` : ''}
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Plan actuel :</td>
                <td style="padding: 12px 16px; color: #94A3B8;">${user.currentPlan}</td>
              </tr>
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Plan demandé :</td>
                <td style="padding: 12px 16px; color: #2F6FFF; font-weight: 800;">${requestedPlan.toUpperCase()}</td>
              </tr>
              ${paymentMethod ? `
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Paiement :</td>
                <td style="padding: 12px 16px; color: #F5F7FA;">${paymentMethod}</td>
              </tr>` : ''}
              ${note ? `
              <tr style="border-bottom: 1px solid #1B2535;">
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Note client :</td>
                <td style="padding: 12px 16px; color: #F5F7FA;">${note}</td>
              </tr>` : ''}
              <tr>
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Date :</td>
                <td style="padding: 12px 16px; color: #94A3B8;">${dateStr}</td>
              </tr>
            </tbody>
          </table>
                <td style="padding: 12px 16px; color: #64748B; font-weight: 600;">Date :</td>
                <td style="padding: 12px 16px; color: #94A3B8;">${dateStr}</td>
              </tr>
            </tbody>
          </table>

          <div style="background-color: #151C2B; border: 1px solid #263247; border-radius: 12px; padding: 16px; margin-bottom: 24px;">
            <p style="color: #94A3B8; font-size: 12px; margin: 0; line-height: 1.6;">
              <strong>Action administrateur requise :</strong> Vous pouvez mettre à jour le plan de l'utilisateur dans Supabase (table <code>users</code>, colonne <code>plan</code> = <code>${requestedPlan.toUpperCase()}</code>) après réception du paiement.
            </p>
          </div>

          <p style="color: #64748B; font-size: 11px; text-align: center; margin: 0;">
            Notification automatique générée par Blipzy API.
          </p>
        </div>
      </div>
    `;

    // Envoi de l'email à l'admin
    await this.sendMail({
      to: adminEmail,
      subject: `🔔 [Blipzy] Demande de plan ${requestedPlan.toUpperCase()} — ${userName} (${user.email})`,
      html: adminHtml,
      text: `Nouvelle demande de plan ${requestedPlan} par ${userName} (${user.email}).`,
    });

    // Confirmation au client
    const clientHtml = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #080B12; color: #F5F7FA; padding: 40px 20px;">
        <div style="max-width: 540px; margin: 0 auto; background-color: #0D1320; border: 1px solid #263247; border-radius: 20px; padding: 32px;">
          <h1 style="color: #2F6FFF; font-size: 22px; margin: 0 0 16px 0; font-weight: 800;">BLIPZY</h1>
          <h2 style="color: #F5F7FA; font-size: 18px; margin: 0 0 12px 0;">Demande reçue avec succès ! 🚀</h2>
          <p style="color: #94A3B8; font-size: 14px; line-height: 1.6;">
            Bonjour ${userName}, nous avons bien reçu votre demande de passage au forfait <strong>${requestedPlan.toUpperCase()}</strong>.
          </p>
          <p style="color: #94A3B8; font-size: 14px; line-height: 1.6;">
            Notre équipe vous contactera très rapidement pour finaliser l'activation de vos fonctionnalités.
          </p>
          <hr style="border: none; border-top: 1px solid #1B2535; margin: 24px 0;" />
          <p style="color: #64748B; font-size: 12px; margin: 0;">
            L'équipe Blipzy • One link. More possibilities.
          </p>
        </div>
      </div>
    `;

    this.sendMail({
      to: user.email,
      subject: `Demande de forfait ${requestedPlan.toUpperCase()} bien reçue ⚡`,
      html: clientHtml,
      text: `Bonjour ${userName}, votre demande de passage au plan ${requestedPlan} a bien été reçue.`,
    }).catch(() => {});

    return true;
  }

  /**
   * Notification à l'admin pour message du Centre d'Aide / Support
   */
  async sendSupportMessageEmail(
    adminEmail: string,
    user: { id: string; name?: string | null; email: string },
    subject: string,
    message: string,
    category?: string,
  ) {
    const userName = user.name || 'Utilisateur';
    const dateStr = new Date().toLocaleString('fr-FR', { timeZone: 'Africa/Porto-Novo' });

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background-color: #080B12; color: #F5F7FA; padding: 40px 20px;">
        <div style="max-width: 580px; margin: 0 auto; background-color: #0D1320; border: 1px solid #263247; border-radius: 20px; padding: 32px;">
          <div style="border-bottom: 1px solid #1B2535; padding-bottom: 16px; margin-bottom: 20px;">
            <h1 style="color: #2F6FFF; font-size: 20px; margin: 0; font-weight: 800;">BLIPZY SUPPORT</h1>
            <p style="color: #94A3B8; font-size: 12px; margin: 4px 0 0 0;">Nouveau ticket d'assistance client</p>
          </div>

          <h2 style="font-size: 16px; color: #F5F7FA; margin: 0 0 12px 0;">
            Objet : <span style="color: #38BDF8;">${subject}</span>
          </h2>

          <p style="color: #64748B; font-size: 12px; margin-bottom: 16px;">
            De : <strong>${userName}</strong> (<a href="mailto:${user.email}" style="color: #38BDF8;">${user.email}</a>) ${category ? `• Catégorie : <em>${category}</em>` : ''} • Date : ${dateStr}
          </p>

          <div style="background-color: #111827; border: 1px solid #263247; border-radius: 12px; padding: 20px; color: #F5F7FA; font-size: 14px; line-height: 1.6; white-space: pre-wrap; margin-bottom: 24px;">
            ${message}
          </div>

          <a href="mailto:${user.email}?subject=Re: ${encodeURIComponent(subject)}" style="display: inline-block; background-color: #2F6FFF; color: #FFFFFF; text-decoration: none; padding: 10px 20px; border-radius: 10px; font-weight: 600; font-size: 13px;">
            Répondre directement par email →
          </a>
        </div>
      </div>
    `;

    return await this.sendMail({
      to: adminEmail,
      subject: `💬 [Blipzy Support] ${userName} : ${subject}`,
      html,
      text: `Message de support de ${userName} (${user.email}) : ${subject}\n\n${message}`,
    });
  }
}

