import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../../prisma/prisma.service.js';
import { MailService } from '../../common/mail/mail.service.js';
import {
  LoginDto,
  RegisterDto,
  RequestPlanChangeDto,
  SubmitSupportTicketDto,
  VerifyEmailDto,
} from './dto/auth.dto.js';
import { JwtPayload, Tokens, UserResponse } from './interfaces/auth.interface.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
  ) {}

  /**
   * Inscription : Création du compte avec code à 6 chiffres
   * N'émet PAS de token d'accès tant que l'email n'est pas validé.
   */
  async register(dto: RegisterDto): Promise<{ message: string; email: string; user?: UserResponse; tokens?: Tokens }> {
    const email = dto.email.toLowerCase().trim();

    const existing = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existing) {
      // Si l'utilisateur a été pré-créé suite à une invitation d'espace de travail (sans mot de passe)
      if (!existing.passwordHash) {
        const saltRounds = 12;
        const passwordHash = await bcrypt.hash(dto.password, saltRounds);
        const updatedUser = await this.prisma.user.update({
          where: { id: existing.id },
          data: {
            passwordHash,
            name: dto.name || existing.name,
            isEmailVerified: true,
          },
        });

        // S'assurer que l'utilisateur dispose également de son propre espace de travail personnel
        const ownWorkspace = await this.prisma.workspaceMember.findFirst({
          where: { userId: existing.id, role: 'OWNER' },
        });

        if (!ownWorkspace) {
          const workspaceSlug = `${(dto.name || existing.name || 'mon-espace')
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '-')}-${Math.random().toString(36).substring(2, 6)}`;
          const personalWorkspace = await this.prisma.workspace.create({
            data: {
              name: dto.name ? `Espace ${dto.name}` : 'Mon Espace Personnel',
              slug: workspaceSlug,
            },
          });
          await this.prisma.workspaceMember.create({
            data: {
              userId: existing.id,
              workspaceId: personalWorkspace.id,
              role: 'OWNER',
            },
          });
        }

        const tokens = await this.generateTokens({
          sub: updatedUser.id,
          email: updatedUser.email,
          role: updatedUser.role,
          plan: updatedUser.plan,
        });
        await this.updateRefreshToken(updatedUser.id, tokens.refreshToken);

        return {
          message: 'Votre compte a été activé avec succès ! Bienvenue dans votre espace de travail.',
          email,
          user: {
            id: updatedUser.id,
            email: updatedUser.email,
            name: updatedUser.name,
            role: updatedUser.role,
            plan: updatedUser.plan,
            isEmailVerified: updatedUser.isEmailVerified,
            avatarUrl: updatedUser.avatarUrl,
            createdAt: updatedUser.createdAt,
          },
          tokens,
        };
      }

      if (existing.isEmailVerified) {
        throw new ConflictException('Cette adresse email est déjà associée à un compte.');
      }

      // Si le compte existe mais n'a pas été validé, on régénère un nouveau code
      const verificationCode = this.generate6DigitCode();
      const verificationCodeExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

      await this.prisma.user.update({
        where: { id: existing.id },
        data: {
          verificationCode,
          verificationCodeExpires,
          name: dto.name || existing.name,
        },
      });

      this.mailService
        .sendVerificationCodeEmail(email, verificationCode, dto.name || existing.name || undefined)
        .catch(() => {});

      return {
        message: 'Un nouveau code de validation vous a été envoyé par email.',
        email,
      };
    }

    const saltRounds = 12;
    const passwordHash = await bcrypt.hash(dto.password, saltRounds);

    const verificationCode = this.generate6DigitCode();
    const verificationCodeExpires = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

    await this.prisma.$transaction(async (tx: any) => {
      const createdUser = await tx.user.create({
        data: {
          email,
          passwordHash,
          name: dto.name || null,
          isEmailVerified: false,
          verificationCode,
          verificationCodeExpires,
        },
      });

      // Création automatique de l'espace de travail initial de l'utilisateur
      const workspaceSlug = `${(dto.name || 'mon-espace').toLowerCase().replace(/[^a-z0-9]/g, '-')}-${Math.random().toString(36).substring(2, 6)}`;
      const workspace = await tx.workspace.create({
        data: {
          name: dto.name ? `Espace ${dto.name}` : 'Espace Principal',
          slug: workspaceSlug,
        },
      });

      await tx.workspaceMember.create({
        data: {
          userId: createdUser.id,
          workspaceId: workspace.id,
          role: 'OWNER',
        },
      });

      return createdUser;
    });

    // Envoi du code par mail en tâche d'arrière-plan (ne bloque JAMAIS la réponse HTTP)
    this.mailService
      .sendVerificationCodeEmail(email, verificationCode, dto.name || undefined)
      .catch((err) => {
        console.error(`[AuthService] Échec envoi email à ${email}:`, err?.message || err);
      });

    return {
      message: 'Compte créé avec succès. Veuillez entrer le code de confirmation reçu par email.',
      email,
    };
  }

  /**
   * Vérification du code email à 6 chiffres
   */
  async verifyEmail(dto: VerifyEmailDto): Promise<{ user: UserResponse; tokens: Tokens }> {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new BadRequestException('Aucun compte trouvé avec cet email.');
    }

    if (user.isEmailVerified) {
      throw new BadRequestException('Cet email est déjà validé. Vous pouvez vous connecter.');
    }

    if (!user.verificationCode || !user.verificationCodeExpires) {
      throw new BadRequestException('Aucun code de validation en attente. Veuillez en redemander un.');
    }

    if (new Date() > user.verificationCodeExpires) {
      throw new BadRequestException('Ce code a expiré. Veuillez demander un nouveau code.');
    }

    if (user.verificationCode.trim() !== dto.code.trim()) {
      throw new BadRequestException('Code de validation incorrect.');
    }

    // Validation du compte et réinitialisation du code
    const updatedUser = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        isEmailVerified: true,
        verificationCode: null,
        verificationCodeExpires: null,
      },
    });

    // Émission des tokens pour connexion automatique après validation
    const tokens = await this.generateTokens({
      sub: updatedUser.id,
      email: updatedUser.email,
      role: updatedUser.role,
      plan: updatedUser.plan,
    });

    await this.updateRefreshToken(updatedUser.id, tokens.refreshToken);

    // Envoi de l'email de bienvenue final
    this.mailService.sendWelcomeEmail(updatedUser.email, updatedUser.name || undefined).catch(() => {});

    const userResponse: UserResponse = {
      id: updatedUser.id,
      email: updatedUser.email,
      name: updatedUser.name,
      role: updatedUser.role,
      plan: updatedUser.plan,
      planStatus: updatedUser.planStatus,
      trialEndsAt: updatedUser.trialEndsAt,
      subscriptionEndsAt: updatedUser.subscriptionEndsAt,
      hasUsedTrial: updatedUser.hasUsedTrial,
      isEmailVerified: updatedUser.isEmailVerified,
      avatarUrl: updatedUser.avatarUrl,
      createdAt: updatedUser.createdAt,
    };

    return { user: userResponse, tokens };
  }

  /**
   * Renvoyer un code de validation
   */
  async resendVerificationCode(email: string): Promise<{ message: string }> {
    const cleanEmail = email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({
      where: { email: cleanEmail },
    });

    if (!user) {
      throw new BadRequestException('Aucun compte trouvé avec cette adresse email.');
    }

    if (user.isEmailVerified) {
      throw new BadRequestException('Cet email est déjà validé. Vous pouvez vous connecter directement.');
    }

    const verificationCode = this.generate6DigitCode();
    const verificationCodeExpires = new Date(Date.now() + 15 * 60 * 1000);

    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        verificationCode,
        verificationCodeExpires,
      },
    });

    this.mailService
      .sendVerificationCodeEmail(cleanEmail, verificationCode, user.name || undefined)
      .catch(() => {});

    return { message: 'Un nouveau code vous a été envoyé par email.' };
  }

  /**
   * Connexion : Bloque l'accès si l'email n'est pas encore validé
   */
  async login(dto: LoginDto): Promise<{ user: UserResponse; tokens: Tokens }> {
    let user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase().trim() },
    });

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Identifiants de connexion invalides.');
    }

    const isMatch = await bcrypt.compare(dto.password, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedException('Identifiants de connexion invalides.');
    }

    // BLOCAGE DE SÉCURITÉ : Validation de l'email requise
    if (!user.isEmailVerified) {
      // On régénère automatiquement un code pour faciliter la démarche
      const verificationCode = this.generate6DigitCode();
      const verificationCodeExpires = new Date(Date.now() + 15 * 60 * 1000);

      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          verificationCode,
          verificationCodeExpires,
        },
      });

      this.mailService
        .sendVerificationCodeEmail(user.email, verificationCode, user.name || undefined)
        .catch(() => {});

      throw new ForbiddenException({
        message: "Veuillez valider votre adresse email avant d'accéder au dashboard. Un code à 6 chiffres vient de vous être envoyé.",
        requiresVerification: true,
        email: user.email,
      });
    }

    // Vérification de l'échéance de l'essai ou de l'abonnement
    const now = new Date();
    if (
      (user.planStatus === 'TRIAL' && user.trialEndsAt && now > user.trialEndsAt) ||
      (user.planStatus === 'ACTIVE' && user.subscriptionEndsAt && now > user.subscriptionEndsAt)
    ) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          plan: 'FREE',
          planStatus: 'EXPIRED',
        },
      });
    }

    const tokens = await this.generateTokens({
      sub: user.id,
      email: user.email,
      role: user.role,
      plan: user.plan,
    });

    await this.updateRefreshToken(user.id, tokens.refreshToken);

    const userResponse: UserResponse = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      plan: user.plan,
      planStatus: user.planStatus,
      trialEndsAt: user.trialEndsAt,
      subscriptionEndsAt: user.subscriptionEndsAt,
      hasUsedTrial: user.hasUsedTrial,
      isEmailVerified: user.isEmailVerified,
      avatarUrl: user.avatarUrl,
      createdAt: user.createdAt,
    };

    return { user: userResponse, tokens };
  }

  async logout(userId: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshTokenHash: null },
    });
  }

  async refreshToken(userId: string, incomingRefreshToken: string): Promise<Tokens> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user || !user.refreshTokenHash) {
      throw new UnauthorizedException('Accès refusé. Session expirée.');
    }

    const isRefreshTokenValid = await bcrypt.compare(
      incomingRefreshToken,
      user.refreshTokenHash,
    );

    if (!isRefreshTokenValid) {
      throw new UnauthorizedException('Refresh token invalide.');
    }

    // Vérification de l'échéance lors du refresh token
    const now = new Date();
    if (
      (user.planStatus === 'TRIAL' && user.trialEndsAt && now > user.trialEndsAt) ||
      (user.planStatus === 'ACTIVE' && user.subscriptionEndsAt && now > user.subscriptionEndsAt)
    ) {
      const downgraded = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          plan: 'FREE',
          planStatus: 'EXPIRED',
        },
      });
      user.plan = downgraded.plan;
      user.planStatus = downgraded.planStatus;
    }

    const tokens = await this.generateTokens({
      sub: user.id,
      email: user.email,
      role: user.role,
      plan: user.plan,
    });

    await this.updateRefreshToken(user.id, tokens.refreshToken);

    return tokens;
  }

  async getMe(userId: string): Promise<UserResponse> {
    let user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new UnauthorizedException('Utilisateur introuvable.');
    }

    const now = new Date();
    // Auto expire trial or subscription if past end date
    if (
      (user.planStatus === 'TRIAL' && user.trialEndsAt && now > user.trialEndsAt) ||
      (user.planStatus === 'ACTIVE' && user.subscriptionEndsAt && now > user.subscriptionEndsAt)
    ) {
      user = await this.prisma.user.update({
        where: { id: userId },
        data: {
          plan: 'FREE',
          planStatus: 'EXPIRED',
        },
      });
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      plan: user.plan,
      planStatus: user.planStatus,
      trialEndsAt: user.trialEndsAt,
      subscriptionEndsAt: user.subscriptionEndsAt,
      hasUsedTrial: user.hasUsedTrial,
      isEmailVerified: user.isEmailVerified,
      avatarUrl: user.avatarUrl,
      createdAt: user.createdAt,
    };
  }

  private generate6DigitCode(): string {
    return Math.floor(100000 + Math.random() * 900000).toString();
  }

  private async generateTokens(payload: JwtPayload): Promise<Tokens> {
    const accessSecret =
      this.configService.get<string>('JWT_ACCESS_SECRET') ||
      'blipzy-super-secret-access-key-production';
    const refreshSecret =
      this.configService.get<string>('JWT_REFRESH_SECRET') ||
      'blipzy-super-secret-refresh-key-production';

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(payload, {
        secret: accessSecret,
        expiresIn: '7d', // Session valide 7 jours sans déconnexion intempestive
      }),
      this.jwtService.signAsync(payload, {
        secret: refreshSecret,
        expiresIn: '30d', // Refresh token 30 jours
      }),
    ]);

    return { accessToken, refreshToken };
  }

  private async updateRefreshToken(userId: string, refreshToken: string): Promise<void> {
    const saltRounds = 10;
    const hash = await bcrypt.hash(refreshToken, saltRounds);

    await this.prisma.user.update({
      where: { id: userId },
      data: { refreshTokenHash: hash },
    });
  }

  /**
   * Demande de changement de plan / abonnement (Envoyée à l'admin kantchiezeckiel@gmail.com)
   */
  async requestPlanChange(userId: string, dto: RequestPlanChangeDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const adminEmail = 'kantchiezeckiel@gmail.com';
    await this.mailService.sendPlanChangeRequestEmail(
      adminEmail,
      {
        id: user.id,
        name: user.name,
        email: user.email,
        currentPlan: user.plan,
      },
      dto.requestedPlan,
      dto.note,
      dto.paymentMethod,
      dto.whatsappNumber,
    );

    return {
      success: true,
      message: `Votre demande pour le plan ${dto.requestedPlan.toUpperCase()} a bien été transmise à l'administrateur ! Vous serez contacté très rapidement pour la finalisation.`,
    };
  }

  /**
   * Soumission d'un message au Centre d'Aide / Support
   */
  async submitSupportTicket(userId: string, dto: SubmitSupportTicketDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const adminEmail = 'kantchiezeckiel@gmail.com';
    await this.mailService.sendSupportMessageEmail(
      adminEmail,
      {
        id: user.id,
        name: user.name,
        email: user.email,
      },
      dto.subject,
      dto.message,
      dto.category,
    );

    return {
      success: true,
      message: 'Votre message a bien été transmis à l\'administrateur et à notre équipe technique. Nous vous répondrons très rapidement par email.',
    };
  }
}
