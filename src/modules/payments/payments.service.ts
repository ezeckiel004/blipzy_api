import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Plan, PlanStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ActivateTrialDto, InitiatePaymentDto, SebPayWebhookDto } from './dto/payment.dto.js';

const PLAN_PRICES_XOF: Record<Plan, number> = {
  FREE: 0,
  STARTER: 2500,
  PRO: 7500,
  BUSINESS: 22000,
};

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Active la période d'essai gratuite de 30 jours pour l'utilisateur sur le plan demandé.
   */
  async activateTrial(userId: string, dto: ActivateTrialDto) {
    if (dto.plan === Plan.FREE) {
      throw new BadRequestException("Le plan Gratuit est déjà actif par défaut.");
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    if (user.hasUsedTrial) {
      throw new BadRequestException(
        "Vous avez déjà utilisé votre période d'essai gratuite de 30 jours."
      );
    }

    if (user.planStatus === PlanStatus.ACTIVE && user.subscriptionEndsAt && user.subscriptionEndsAt > new Date()) {
      throw new BadRequestException(
        "Vous possédez déjà un abonnement payant actif. Vous ne pouvez pas activer une période d'essai."
      );
    }

    const trialEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: {
        plan: dto.plan,
        planStatus: PlanStatus.TRIAL,
        trialEndsAt,
        hasUsedTrial: true,
      },
    });

    return {
      success: true,
      message: `Votre période d'essai gratuit de 30 jours pour le plan ${dto.plan} a été activée avec succès !`,
      user: {
        plan: updatedUser.plan,
        planStatus: updatedUser.planStatus,
        trialEndsAt: updatedUser.trialEndsAt,
        hasUsedTrial: updatedUser.hasUsedTrial,
      },
    };
  }

  /**
   * Rétrograde le compte utilisateur vers le forfait Gratuit en 1 clic.
   */
  async downgradeToFree(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const updatedUser = await this.prisma.user.update({
      where: { id: userId },
      data: {
        plan: Plan.FREE,
        planStatus: PlanStatus.FREE,
        trialEndsAt: null,
        subscriptionEndsAt: null,
      },
    });

    return {
      success: true,
      message: 'Votre compte a été rétrogradé vers le forfait Gratuit.',
      user: {
        plan: updatedUser.plan,
        planStatus: updatedUser.planStatus,
      },
    };
  }

  /**
   * Initie un paiement SebPay pour un abonnement
   */
  async initiatePayment(userId: string, dto: InitiatePaymentDto) {
    if (dto.plan === Plan.FREE) {
      throw new BadRequestException("Le plan Gratuit ne nécessite aucun paiement.");
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundException('Utilisateur introuvable.');
    }

    const amount = PLAN_PRICES_XOF[dto.plan];
    if (!amount) {
      throw new BadRequestException('Plan de souscription invalide.');
    }

    const cleanPhone = dto.phone.replace(/[^0-9]/g, '');
    const externalReference = `BLIPZY-${Date.now()}-${Math.floor(Math.random() * 10000)}`;

    // Créer la transaction locale en PENDING
    const transaction = await this.prisma.paymentTransaction.create({
      data: {
        userId,
        externalReference,
        amount,
        currency: 'XOF',
        operator: dto.operator.toLowerCase(),
        country: dto.country.toUpperCase(),
        phone: cleanPhone,
        plan: dto.plan,
        status: 'PENDING',
      },
    });

    // SebPay configuration
    const sebpayApiUrl =
      this.configService.get<string>('SEBPAY_API_URL') ||
      'https://newapi.sebpay.bj/api/v1';
    const publicKey =
      this.configService.get<string>('SEBPAY_PUBLIC_KEY') || 'pk_live_default_blipzy';
    const secretKey =
      this.configService.get<string>('SEBPAY_SECRET_KEY') || 'sk_live_default_blipzy';
    const backendUrl =
      this.configService.get<string>('BACKEND_URL') ||
      'https://blipzy-api.onrender.com';

    const callbackUrl = `${backendUrl}/api/v1/payments/webhook/sebpay`;

    try {
      this.logger.log(`Initiating SebPay collection for user ${userId}, amount ${amount} XOF...`);

      const res = await fetch(`${sebpayApiUrl}/collections`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Public-Key': publicKey,
          'X-Secret-Key': secretKey,
        },
        body: JSON.stringify({
          amount,
          currency: 'XOF',
          phone: cleanPhone,
          operator: dto.operator.toLowerCase(),
          country: dto.country.toUpperCase(),
          external_reference: externalReference,
          callback_url: callbackUrl,
        }),
      });

      const data = await res.json();
      this.logger.log(`SebPay API response: ${JSON.stringify(data)}`);

      if (!res.ok) {
        await this.prisma.paymentTransaction.update({
          where: { id: transaction.id },
          data: {
            status: 'FAILED',
            rawResponse: data,
          },
        });
        const errDetail = data?.message || (data?.errors ? JSON.stringify(data.errors) : 'Échec de la souscription SebPay.');
        throw new BadRequestException(errDetail);
      }

      // Update transaction with SebPay response
      const updatedTx = await this.prisma.paymentTransaction.update({
        where: { id: transaction.id },
        data: {
          transactionId: data.transaction_id || data.id,
          status: (data.status || 'PENDING').toUpperCase(),
          rawResponse: data,
        },
      });

      // Si SebPay approuve immédiatement (par ex. environnement test)
      if (data.status === 'approved' || data.status === 'APPROVED') {
        await this.activateUserPlan(userId, dto.plan);
      }

      return {
        success: true,
        message:
          data.message ||
          'Demande de paiement envoyée. Veuillez valider la transaction sur votre téléphone mobile.',
        externalReference: updatedTx.externalReference,
        transactionId: updatedTx.transactionId,
        providerLink: data.provider_link || null,
        status: updatedTx.status,
      };
    } catch (err: any) {
      this.logger.error(`Error calling SebPay API: ${err.message}`, err.stack);
      if (err instanceof BadRequestException) {
        throw err;
      }
      throw new BadRequestException(
        err.message || 'Impossible d’effectuer la connexion à la passerelle de paiement SebPay.'
      );
    }
  }

  /**
   * Traitement du webhook envoyé par SebPay en arrière-plan
   */
  async handleSebPayWebhook(payload: SebPayWebhookDto, signature?: string) {
    this.logger.log(`Received SebPay Webhook: ${JSON.stringify(payload)}`);

    const ref = payload.external_reference;
    const txId = payload.transaction_id;

    if (!ref && !txId) {
      return { status: 'ignored', message: 'No reference provided' };
    }

    const transaction = await this.prisma.paymentTransaction.findFirst({
      where: {
        OR: [
          ref ? { externalReference: ref } : undefined,
          txId ? { transactionId: txId } : undefined,
        ].filter(Boolean) as any,
      },
    });

    if (!transaction) {
      this.logger.warn(`Transaction not found for webhook: ${ref || txId}`);
      return { status: 'not_found' };
    }

    const rawStatus = (payload.status || '').toLowerCase();
    let newStatus = 'PENDING';

    if (rawStatus === 'approved' || rawStatus === 'success' || rawStatus === 'completed') {
      newStatus = 'APPROVED';
    } else if (rawStatus === 'rejected' || rawStatus === 'failed' || rawStatus === 'cancelled') {
      newStatus = 'REJECTED';
    }

    await this.prisma.paymentTransaction.update({
      where: { id: transaction.id },
      data: {
        status: newStatus,
        transactionId: txId || transaction.transactionId,
        rawResponse: payload as any,
      },
    });

    if (newStatus === 'APPROVED') {
      await this.activateUserPlan(transaction.userId, transaction.plan);
      this.logger.log(
        `User ${transaction.userId} plan updated to ${transaction.plan} via SebPay Webhook.`
      );
    }

    return { status: 'success', paymentStatus: newStatus };
  }

  /**
   * Vérifier l'état d'un paiement avec interrogation directe de SebPay si PENDING
   */
  async checkPaymentStatus(userId: string, externalReference: string) {
    const transaction = await this.prisma.paymentTransaction.findUnique({
      where: { externalReference },
    });

    if (!transaction || transaction.userId !== userId) {
      throw new NotFoundException('Transaction non trouvée.');
    }

    if (transaction.status === 'PENDING') {
      await this.verifyTransactionWithSebPay(transaction);
    }

    const updatedTx = await this.prisma.paymentTransaction.findUnique({
      where: { externalReference },
    });

    return {
      status: updatedTx?.status || transaction.status,
      plan: transaction.plan,
      amount: transaction.amount,
      currency: transaction.currency,
      externalReference: transaction.externalReference,
      createdAt: transaction.createdAt,
    };
  }

  /**
   * Synchroniser la dernière transaction de l'utilisateur avec SebPay
   */
  async syncLatestPayment(userId: string) {
    const latestTx = await this.prisma.paymentTransaction.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });

    if (!latestTx) {
      throw new NotFoundException('Aucune transaction de paiement trouvée.');
    }

    if (latestTx.status === 'PENDING') {
      await this.verifyTransactionWithSebPay(latestTx);
    }

    const refreshedTx = await this.prisma.paymentTransaction.findUnique({
      where: { id: latestTx.id },
    });

    const updatedUser = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    return {
      success: true,
      transactionStatus: refreshedTx?.status,
      plan: updatedUser?.plan,
      planStatus: updatedUser?.planStatus,
      message: refreshedTx?.status === 'APPROVED'
        ? 'Paiement validé avec succès ! Votre abonnement est maintenant actif.'
        : `Statut de la transaction : ${refreshedTx?.status}`,
    };
  }

  /**
   * Helper pour interroger l'API SebPay et synchroniser le statut
   */
  private async verifyTransactionWithSebPay(transaction: any) {
    try {
      const sebpayApiUrl =
        this.configService.get<string>('SEBPAY_API_URL') ||
        'https://newapi.sebpay.bj/api/v1';
      const publicKey =
        this.configService.get<string>('SEBPAY_PUBLIC_KEY') || 'pk_live_default_blipzy';
      const secretKey =
        this.configService.get<string>('SEBPAY_SECRET_KEY') || 'sk_live_default_blipzy';

      const lookupId = transaction.transactionId || transaction.externalReference;
      this.logger.log(`Querying SebPay API for transaction ${lookupId}...`);

      const res = await fetch(`${sebpayApiUrl}/collections/${lookupId}`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Public-Key': publicKey,
          'X-Secret-Key': secretKey,
        },
      });

      if (res.ok) {
        const data = await res.json();
        this.logger.log(`SebPay status lookup response: ${JSON.stringify(data)}`);

        const rawStatus = (data.status || data.transaction?.status || data.data?.status || '').toLowerCase();

        if (rawStatus === 'approved' || rawStatus === 'success' || rawStatus === 'completed') {
          await this.prisma.paymentTransaction.update({
            where: { id: transaction.id },
            data: { status: 'APPROVED', rawResponse: data },
          });
          await this.activateUserPlan(transaction.userId, transaction.plan);
          this.logger.log(`Transaction ${transaction.id} approved via active lookup.`);
        } else if (rawStatus === 'rejected' || rawStatus === 'failed' || rawStatus === 'cancelled') {
          await this.prisma.paymentTransaction.update({
            where: { id: transaction.id },
            data: { status: 'REJECTED', rawResponse: data },
          });
        }
      }
    } catch (err: any) {
      this.logger.error(`Failed active lookup with SebPay: ${err?.message}`);
    }
  }

  /**
   * Helper pour activer le plan après paiement validé (30 jours de souscription)
   */
  private async activateUserPlan(userId: string, plan: Plan) {
    const existingUser = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true, planStatus: true, subscriptionEndsAt: true },
    });

    const now = new Date();
    let subscriptionEndsAt: Date;

    // Si l'utilisateur renouvelle son abonnement actif sur le même plan, on prolonge de 30 jours à partir de l'échéance actuelle
    if (
      existingUser?.plan === plan &&
      existingUser?.planStatus === PlanStatus.ACTIVE &&
      existingUser?.subscriptionEndsAt &&
      existingUser.subscriptionEndsAt > now
    ) {
      subscriptionEndsAt = new Date(existingUser.subscriptionEndsAt.getTime() + 30 * 24 * 60 * 60 * 1000);
    } else {
      subscriptionEndsAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        plan,
        planStatus: PlanStatus.ACTIVE,
        subscriptionEndsAt,
      },
    });
  }

  /**
   * Helper pour obtenir l'adresse IP publique de sortie de Render
   */
  async getOutboundIp() {
    try {
      const res = await fetch('https://api.ipify.org?format=json');
      const data = await res.json();
      return { outboundIp: data.ip, cidr: `${data.ip}/32`, message: "Adresse IP sortante du serveur Render" };
    } catch {
      return { outboundIp: 'Inconnue', cidr: '0.0.0.0/0' };
    }
  }
}
