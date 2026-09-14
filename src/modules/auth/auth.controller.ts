import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from './auth.service.js';
import {
  LoginDto,
  RefreshTokenDto,
  RegisterDto,
  RequestPlanChangeDto,
  ResendCodeDto,
  SubmitSupportTicketDto,
  VerifyEmailDto,
} from './dto/auth.dto.js';
import { CurrentUser, Public } from '../../common/decorators/auth.decorator.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { JwtPayload } from './interfaces/auth.interface.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() dto: RegisterDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.register(dto);
    if (result.tokens) {
      this.setAuthCookies(res, result.tokens);
    }
    return {
      message: result.message,
      email: result.email,
      requiresVerification: !result.tokens,
      user: result.user,
      accessToken: result.tokens?.accessToken,
      tokens: result.tokens,
    };
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.verifyEmail(dto);
    this.setAuthCookies(res, result.tokens);
    return {
      message: 'Adresse email vérifiée avec succès ! Bienvenue sur Blipzy.',
      user: result.user,
      accessToken: result.tokens.accessToken,
    };
  }

  @Public()
  @Post('resend-code')
  @HttpCode(HttpStatus.OK)
  async resendCode(@Body() dto: ResendCodeDto) {
    return await this.authService.resendVerificationCode(dto.email);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto);
    this.setAuthCookies(res, result.tokens);
    return {
      message: 'Connexion réussie',
      user: result.user,
      accessToken: result.tokens.accessToken,
    };
  }

  @UseGuards(JwtAuthGuard)
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @CurrentUser('id') userId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.logout(userId);
    this.clearAuthCookies(res);
    return { message: 'Déconnexion réussie' };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Req() req: Request,
    @Body() body: RefreshTokenDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const incomingToken = req.cookies?.refresh_token || body?.refreshToken;

    if (!incomingToken) {
      throw new UnauthorizedException('Token de rafraîchissement absent.');
    }

    try {
      const refreshSecret =
        this.configService.get<string>('JWT_REFRESH_SECRET') ||
        'blipzy-super-secret-refresh-key-production';
      const payload = await this.jwtService.verifyAsync<JwtPayload>(incomingToken, {
        secret: refreshSecret,
      });

      const tokens = await this.authService.refreshToken(payload.sub, incomingToken);
      this.setAuthCookies(res, tokens);

      return {
        message: 'Token rafraîchi avec succès',
        accessToken: tokens.accessToken,
      };
    } catch {
      throw new UnauthorizedException('Session expirée ou refresh token invalide.');
    }
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  async getMe(@CurrentUser('id') userId: string) {
    const user = await this.authService.getMe(userId);
    return { user };
  }

  @UseGuards(JwtAuthGuard)
  @Post('request-plan')
  @HttpCode(HttpStatus.OK)
  async requestPlanChange(
    @CurrentUser('id') userId: string,
    @Body() dto: RequestPlanChangeDto,
  ) {
    return await this.authService.requestPlanChange(userId, dto);
  }

  @UseGuards(JwtAuthGuard)
  @Post('support-ticket')
  @HttpCode(HttpStatus.OK)
  async submitSupportTicket(
    @CurrentUser('id') userId: string,
    @Body() dto: SubmitSupportTicketDto,
  ) {
    return await this.authService.submitSupportTicket(userId, dto);
  }

  private setAuthCookies(res: Response, tokens: { accessToken: string; refreshToken: string }) {
    const isProduction = process.env.NODE_ENV === 'production';

    res.cookie('access_token', tokens.accessToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 jours
    });

    res.cookie('refresh_token', tokens.refreshToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/auth/refresh',
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 jours
    });
  }

  private clearAuthCookies(res: Response) {
    res.clearCookie('access_token');
    res.clearCookie('refresh_token', { path: '/auth/refresh' });
  }
}
