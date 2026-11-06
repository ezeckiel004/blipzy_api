import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { JwtPayload } from '../interfaces/auth.interface.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(),
        (request: any) => {
          return request?.cookies?.access_token || null;
        },
      ]),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_ACCESS_SECRET') || 'blipzy-super-secret-access-key-production',
    });
  }

  async validate(payload: JwtPayload) {
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        plan: true,
        planStatus: true,
        trialEndsAt: true,
        subscriptionEndsAt: true,
        isEmailVerified: true,
        avatarUrl: true,
        createdAt: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('Session invalide ou utilisateur introuvable');
    }

    // Vérification en temps réel de l'expiration de la période d'essai ou de l'abonnement
    const now = new Date();
    if (
      (user.planStatus === 'TRIAL' && user.trialEndsAt && now > user.trialEndsAt) ||
      (user.planStatus === 'ACTIVE' && user.subscriptionEndsAt && now > user.subscriptionEndsAt)
    ) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          plan: 'FREE',
          planStatus: 'EXPIRED',
        },
      });
      user.plan = 'FREE' as any;
      user.planStatus = 'EXPIRED' as any;
    }

    return user;
  }
}
