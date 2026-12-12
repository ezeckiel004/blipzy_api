import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service.js';
import { R2StorageService } from '../files/storage/r2-storage.service.js';
import { MailService } from '../../common/mail/mail.service.js';
import {
  CreateFormDto,
  FormFieldDefinition,
  SubmitFormDto,
  UpdateFormDto,
} from './dto/form.dto.js';
import { resolveEffectivePlan } from '../../common/utils/workspace-plan.helper.js';

export interface PlanFormLimits {
  maxForms: number;
}

const PLAN_FORM_LIMITS: Record<string, PlanFormLimits> = {
  FREE: { maxForms: 1 },
  STARTER: { maxForms: 5 },
  PRO: { maxForms: 99999 },
  BUSINESS: { maxForms: 99999 },
};

@Injectable()
export class FormsService {
  private readonly logger = new Logger(FormsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly r2Storage: R2StorageService,
    private readonly mailService: MailService,
  ) {}

  /**
   * Quotas formulaires de l'utilisateur ou de l'espace de travail
   */
  async getUserQuotas(userId: string, workspaceId?: string) {
    const ctx = await resolveEffectivePlan(this.prisma, userId, workspaceId);

    const usedForms = ctx.workspaceId
      ? await this.prisma.form.count({
          where: {
            OR: [
              { workspaceId: ctx.workspaceId },
              ...(ctx.isOwner ? [{ userId }] : []),
            ],
          },
        })
      : await this.prisma.form.count({ where: { userId } });

    const limits = ctx.role === 'ADMIN'
      ? { maxForms: 99999 }
      : (PLAN_FORM_LIMITS[ctx.plan] || PLAN_FORM_LIMITS.FREE);

    return {
      plan: ctx.plan,
      role: ctx.role,
      workspaceId: ctx.workspaceId,
      usedForms,
      maxForms: limits.maxForms,
    };
  }

  /**
   * Créer un formulaire
   */
  async create(userId: string, dto: CreateFormDto, workspaceId?: string) {
    const ctx = await resolveEffectivePlan(this.prisma, userId, workspaceId);

    const limits = ctx.role === 'ADMIN'
      ? { maxForms: 99999 }
      : (PLAN_FORM_LIMITS[ctx.plan] || PLAN_FORM_LIMITS.FREE);

    const usedForms = ctx.workspaceId
      ? await this.prisma.form.count({
          where: {
            OR: [
              { workspaceId: ctx.workspaceId },
              ...(ctx.isOwner ? [{ userId }] : []),
            ],
          },
        })
      : await this.prisma.form.count({ where: { userId } });

    if (usedForms >= limits.maxForms) {
      throw new ForbiddenException(
        `Vous avez atteint la limite de ${limits.maxForms} formulaire(s) actif(s) pour le forfait ${ctx.plan}. Passez à Starter ou Pro pour en créer davantage.`,
      );
    }

    if (Boolean(dto.isExamMode) && ctx.role !== 'ADMIN' && ctx.plan !== 'PRO' && ctx.plan !== 'BUSINESS') {
      throw new ForbiddenException(
        'Le Mode Examen anti-triche est réservé aux forfaits Pro et Business. Passez au plan Pro pour l\'activer.',
      );
    }

    // Slug unique
    let slug = dto.slug?.trim();
    if (slug) {
      const existing = await this.prisma.form.findUnique({ where: { slug } });
      if (existing) {
        throw new ConflictException(`Le lien personnalisé « ${slug} » est déjà utilisé.`);
      }
    } else {
      slug = await this.generateUniqueSlug();
    }

    const targetWorkspaceId = ctx.workspaceId;

    const rawFields = Array.isArray(dto.fieldsConfig) ? dto.fieldsConfig : [];
    const sanitizedFields = rawFields.map((f: any, idx: number) => ({
      id: f?.id || `field-${idx + 1}-${Date.now()}`,
      label: (f?.label || f?.title || f?.name || f?.question || `Question ${idx + 1}`).trim(),
      type: f?.type || 'text',
      required: Boolean(f?.required),
      placeholder: f?.placeholder ? String(f.placeholder).trim() : '',
      options: Array.isArray(f?.options) ? f.options.map(String) : undefined,
      helpText: f?.helpText ? String(f.helpText).trim() : undefined,
      min: f?.min !== undefined ? Number(f.min) : undefined,
      max: f?.max !== undefined ? Number(f.max) : undefined,
      accept: f?.accept ? String(f.accept).trim() : undefined,
    }));

    const form = await this.prisma.form.create({
      data: {
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        slug,
        fieldsConfig: sanitizedFields as any,
        submitButtonText: dto.submitButtonText?.trim() || 'Envoyer',
        successMessage: dto.successMessage?.trim() || 'Merci pour votre réponse !',
        redirectUrl: dto.redirectUrl?.trim() || null,
        isPublished: dto.isPublished !== undefined ? dto.isPublished : true,
        isExamMode: dto.isExamMode !== undefined ? Boolean(dto.isExamMode) : false,
        timeLimitMinutes: dto.timeLimitMinutes !== undefined ? (dto.timeLimitMinutes ? Number(dto.timeLimitMinutes) : null) : null,
        maxViolations: dto.maxViolations !== undefined ? Number(dto.maxViolations) : 3,
        blockCopyPaste: dto.blockCopyPaste !== undefined ? Boolean(dto.blockCopyPaste) : false,
        userId,
        workspaceId: targetWorkspaceId,
      },
    });

    return form;
  }

  /**
   * Lister tous les formulaires de l'utilisateur ou de l'espace de travail
   */
  async findAll(userId: string, workspaceId?: string) {
    let targetWsId = workspaceId;
    if (!targetWsId) {
      const member = await this.prisma.workspaceMember.findFirst({
        where: { userId },
        orderBy: { createdAt: 'asc' },
      });
      targetWsId = member?.workspaceId;
    }

    const whereClause = targetWsId
      ? {
          OR: [
            { workspaceId: targetWsId },
            { userId, workspaceId: null },
          ],
        }
      : { userId };

    return await this.prisma.form.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { submissions: true },
        },
      },
    });
  }

  /**
   * Détails d'un formulaire et ses réponses avec statistiques
   */
  async findOne(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        submissions: {
          orderBy: { createdAt: 'desc' },
          take: 500,
        },
      },
    });

    if (!form) {
      throw new NotFoundException('Formulaire introuvable.');
    }

    const isDirectOwner = form.userId === userId;
    const isMember = form.workspace?.members.some((m) => m.userId === userId);

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas accès à ce formulaire.");
    }

    // Statistiques par jour sur les 7 derniers jours
    const now = new Date();
    const submissionsByDate: Record<string, number> = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
      const dateKey = d.toISOString().split('T')[0];
      submissionsByDate[dateKey] = 0;
    }

    form.submissions.forEach((sub) => {
      const dateKey = sub.createdAt.toISOString().split('T')[0];
      if (submissionsByDate[dateKey] !== undefined) {
        submissionsByDate[dateKey]++;
      }
    });

    const completionRate = form.viewsCount > 0
      ? Math.round((form.submissionsCount / form.viewsCount) * 100)
      : 0;

    return {
      form,
      stats: {
        totalViews: form.viewsCount,
        totalSubmissions: form.submissionsCount,
        completionRate,
        submissionsOverTime: Object.entries(submissionsByDate).map(([date, count]) => ({
          date,
          count,
        })),
        recentSubmissions: form.submissions.slice(0, 100),
      },
    };
  }

  /**
   * Mettre à jour un formulaire
   */
  async update(userId: string, id: string, dto: UpdateFormDto) {
    const trimmedId = (id || '').trim();
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!form) {
      throw new NotFoundException('Formulaire introuvable.');
    }

    const isDirectOwner = form.userId === userId;
    const isMember = form.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN' || m.role === 'EDITOR'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour modifier ce formulaire.");
    }

    if (dto.isExamMode === true && !form.isExamMode) {
      const ctx = await resolveEffectivePlan(this.prisma, userId, form.workspaceId || undefined);
      if (ctx.role !== 'ADMIN' && ctx.plan !== 'PRO' && ctx.plan !== 'BUSINESS') {
        throw new ForbiddenException(
          'Le Mode Examen anti-triche est réservé aux forfaits Pro et Business. Passez au plan Pro pour l\'activer.',
        );
      }
    }

    let sanitizedFields = form.fieldsConfig;
    if (dto.fieldsConfig !== undefined) {
      const rawFields = Array.isArray(dto.fieldsConfig) ? dto.fieldsConfig : [];
      sanitizedFields = rawFields.map((f: any, idx: number) => ({
        id: f?.id || `field-${idx + 1}-${Date.now()}`,
        label: (f?.label || f?.title || f?.name || f?.question || `Question ${idx + 1}`).trim(),
        type: f?.type || 'text',
        required: Boolean(f?.required),
        placeholder: f?.placeholder ? String(f.placeholder).trim() : '',
        options: Array.isArray(f?.options) ? f.options.map(String) : undefined,
        helpText: f?.helpText ? String(f.helpText).trim() : undefined,
        min: f?.min !== undefined ? Number(f.min) : undefined,
        max: f?.max !== undefined ? Number(f.max) : undefined,
        accept: f?.accept ? String(f.accept).trim() : undefined,
      })) as any;
    }

    return await this.prisma.form.update({
      where: { id: form.id },
      data: {
        title: dto.title !== undefined ? dto.title.trim() : form.title,
        description: dto.description !== undefined ? dto.description?.trim() || null : form.description,
        fieldsConfig: sanitizedFields as any,
        submitButtonText: dto.submitButtonText !== undefined ? dto.submitButtonText.trim() : form.submitButtonText,
        successMessage: dto.successMessage !== undefined ? dto.successMessage.trim() : form.successMessage,
        redirectUrl: dto.redirectUrl !== undefined ? dto.redirectUrl?.trim() || null : form.redirectUrl,
        isPublished: dto.isPublished !== undefined ? dto.isPublished : form.isPublished,
        isExamMode: dto.isExamMode !== undefined ? Boolean(dto.isExamMode) : form.isExamMode,
        timeLimitMinutes: dto.timeLimitMinutes !== undefined ? (dto.timeLimitMinutes ? Number(dto.timeLimitMinutes) : null) : form.timeLimitMinutes,
        maxViolations: dto.maxViolations !== undefined ? Number(dto.maxViolations) : form.maxViolations,
        blockCopyPaste: dto.blockCopyPaste !== undefined ? Boolean(dto.blockCopyPaste) : form.blockCopyPaste,
      },
    });
  }

  /**
   * Supprimer un formulaire
   */
  async delete(userId: string, id: string) {
    const trimmedId = (id || '').trim();
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
      },
    });

    if (!form) {
      throw new NotFoundException('Formulaire introuvable.');
    }

    const isDirectOwner = form.userId === userId;
    const isMember = form.workspace?.members.some(
      (m) => m.userId === userId && (m.role === 'OWNER' || m.role === 'ADMIN'),
    );

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas les droits pour supprimer ce formulaire.");
    }

    await this.prisma.form.delete({ where: { id: form.id } });
    return { message: 'Formulaire supprimé avec succès.' };
  }

  /**
   * Informations publiques d'un formulaire pour les répondants
   */
  async getPublicForm(slug: string) {
    const decodedSlug = decodeURIComponent(slug);
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [
          { slug },
          { slug: decodedSlug },
          { id: slug },
          { id: decodedSlug },
        ],
      },
      include: {
        user: {
          select: {
            name: true,
          },
        },
        workspace: {
          select: {
            id: true,
            name: true,
            slug: true,
            logoUrl: true,
            brandColor: true,
            hideBranding: true,
            footerText: true,
          },
        },
      },
    });

    if (!form) {
      throw new NotFoundException('Ce formulaire n’existe pas ou a été supprimé.');
    }

    if (!form.isPublished) {
      throw new ForbiddenException('Ce formulaire est actuellement fermé et n’accepte plus de réponses.');
    }

    // Incrémenter les vues
    await this.prisma.form.update({
      where: { id: form.id },
      data: { viewsCount: { increment: 1 } },
    });

    let workspace: any = form.workspace;
    if (!workspace && form.userId) {
      const member = await this.prisma.workspaceMember.findFirst({
        where: { userId: form.userId, role: 'OWNER' },
        include: {
          workspace: {
            select: {
              id: true,
              name: true,
              slug: true,
              logoUrl: true,
              brandColor: true,
              hideBranding: true,
              footerText: true,
            },
          },
        },
      });
      if (member?.workspace) {
        workspace = member.workspace;
      }
    }

    let fieldsConfig = form.fieldsConfig;
    if (typeof fieldsConfig === 'string') {
      try {
        fieldsConfig = JSON.parse(fieldsConfig);
      } catch {
        fieldsConfig = [];
      }
    }
    if (!Array.isArray(fieldsConfig)) {
      fieldsConfig = [];
    }

    return {
      id: form.id,
      title: form.title,
      description: form.description,
      slug: form.slug,
      fieldsConfig,
      submitButtonText: form.submitButtonText,
      isPublished: form.isPublished,
      isExamMode: form.isExamMode,
      timeLimitMinutes: form.timeLimitMinutes,
      maxViolations: form.maxViolations,
      blockCopyPaste: form.blockCopyPaste,
      creatorName: form.user?.name || 'Blipzy',
      workspace: workspace
        ? {
            id: workspace.id,
            name: workspace.name,
            slug: workspace.slug,
            logoUrl: workspace.logoUrl || null,
            brandColor: workspace.brandColor || null,
            hideBranding: workspace.hideBranding ?? false,
            footerText: workspace.footerText || null,
          }
        : null,
    };
  }

  /**
   * Soumettre des réponses à un formulaire public
   */
  async submit(slug: string, dto: SubmitFormDto, reqInfo?: { ip?: string; userAgent?: string }) {
    const decodedSlug = decodeURIComponent(slug);
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [
          { slug },
          { slug: decodedSlug },
          { id: slug },
          { id: decodedSlug },
        ],
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            name: true,
          },
        },
      },
    });

    if (!form) {
      throw new NotFoundException('Formulaire introuvable.');
    }

    if (!form.isPublished) {
      throw new ForbiddenException('Ce formulaire est fermé et n’accepte plus de réponses.');
    }

    // Validation des champs obligatoires (sauf si disqualifié d'office)
    const isAutoSubmitted = dto.examMetrics?.isDisqualified || false;
    let fields = form.fieldsConfig as unknown as FormFieldDefinition[];
    if (typeof fields === 'string') {
      try {
        fields = JSON.parse(fields);
      } catch {
        fields = [];
      }
    }
    if (!Array.isArray(fields)) {
      fields = [];
    }

    if (!isAutoSubmitted) {
      for (const field of fields) {
        if (field.required && field.type !== 'section') {
          const val = dto.data ? dto.data[field.id] : undefined;
          if (val === undefined || val === null || (typeof val === 'string' && val.trim() === '')) {
            throw new BadRequestException(`Le champ « ${field.label} » est obligatoire.`);
          }
        }
      }
    }

    const tabSwitchCount =
      dto.examMetrics?.tabSwitchCount !== undefined
        ? Number(dto.examMetrics.tabSwitchCount) || 0
        : 0;
    const isDisqualified = Boolean(dto.examMetrics?.isDisqualified);
    const durationSeconds =
      dto.examMetrics?.durationSeconds !== undefined
        ? Number(dto.examMetrics.durationSeconds) || 0
        : 0;

    const submissionData = { ...(dto.data || {}) };
    if (dto.examMetrics) {
      submissionData._examMetrics = {
        ...dto.examMetrics,
        tabSwitchCount,
        isDisqualified,
        durationSeconds,
      };
    }

    // Enregistrement de la soumission
    await Promise.all([
      this.prisma.formSubmission.create({
        data: {
          formId: form.id,
          data: submissionData as any,
          ipAddress: reqInfo?.ip || null,
          userAgent: reqInfo?.userAgent || null,
          tabSwitchCount,
          isDisqualified,
          durationSeconds,
        },
      }),
      this.prisma.form.update({
        where: { id: form.id },
        data: { submissionsCount: { increment: 1 } },
      }),
    ]);

    // Préparation des données pour l'email de notification au propriétaire
    const submittedFields: Array<{ label: string; value: any; type?: string }> = [];
    const knownFieldIds = new Set<string>();

    for (const field of fields) {
      if (field.type === 'section') continue;
      knownFieldIds.add(field.id);
      const val = dto.data ? dto.data[field.id] : undefined;
      submittedFields.push({
        label: field.label || field.id,
        value: val,
        type: field.type,
      });
    }

    // Capture des champs additionnels éventuels (hors métriques internes)
    if (dto.data) {
      for (const [key, val] of Object.entries(dto.data)) {
        if (key === '_examMetrics' || knownFieldIds.has(key)) continue;
        submittedFields.push({
          label: key,
          value: val,
        });
      }
    }

    // Envoi de la notification par email au propriétaire du formulaire (non-bloquant)
    if (form.user?.email) {
      this.mailService
        .sendFormSubmissionEmail({
          ownerEmail: form.user.email,
          ownerName: form.user.name,
          formTitle: form.title,
          formId: form.id,
          formSlug: form.slug,
          submissionDate: new Date(),
          fields: submittedFields,
          examMetrics: dto.examMetrics || null,
          ipAddress: reqInfo?.ip || null,
        })
        .then((sent) => {
          if (sent) {
            this.logger.log(`📧 Notification de soumission envoyée à ${form.user?.email} pour « ${form.title} »`);
          }
        })
        .catch((err) => {
          this.logger.error(
            `Erreur lors de l'envoi de l'email au propriétaire (${form.user?.email}):`,
            err?.message || err,
          );
        });
    }

    return {
      success: true,
      message: form.successMessage || 'Merci pour votre réponse !',
      redirectUrl: form.redirectUrl || null,
    };
  }

  /**
   * Exporter toutes les réponses d'un formulaire au format CSV
   */
  async exportCsv(userId: string, id: string): Promise<{ filename: string; csv: string }> {
    const trimmedId = (id || '').trim();
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [
          { id: trimmedId },
          { slug: trimmedId },
        ],
      },
      include: {
        workspace: {
          include: {
            members: true,
          },
        },
        submissions: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!form) {
      throw new NotFoundException('Formulaire introuvable.');
    }

    const isDirectOwner = form.userId === userId;
    const isMember = form.workspace?.members.some((m) => m.userId === userId);

    if (!isDirectOwner && !isMember) {
      throw new ForbiddenException("Vous n'avez pas accès à ce formulaire.");
    }

    const fields = (form.fieldsConfig as unknown as FormFieldDefinition[]) || [];
    
    // Entête du CSV
    const examHeaders = form.isExamMode
      ? ['Mode Examen', 'Durée (sec)', 'Sorties d\'onglets', 'Disqualifié']
      : [];
    const headers = [
      'Date de soumission',
      'Adresse IP',
      ...examHeaders,
      ...fields.map((f) => f.label.replace(/"/g, '""')),
    ];
    const csvRows: string[] = [headers.map((h) => `"${h}"`).join(',')];

    // Lignes de données
    for (const sub of form.submissions) {
      const data = (sub.data as Record<string, any>) || {};
      const dateStr = sub.createdAt.toISOString();
      const ipStr = sub.ipAddress || '';

      const examValues = form.isExamMode
        ? [
            '"Oui"',
            `"${sub.durationSeconds || 0}"`,
            `"${sub.tabSwitchCount || 0}"`,
            `"${sub.isDisqualified ? 'Oui' : 'Non'}"`,
          ]
        : [];

      const values = [
        `"${dateStr}"`,
        `"${ipStr}"`,
        ...examValues,
        ...fields.map((f) => {
          const val = data[f.id];
          if (val === undefined || val === null) return '""';
          if (Array.isArray(val)) {
            return `"${val.join('; ').replace(/"/g, '""')}"`;
          }
          return `"${String(val).replace(/"/g, '""')}"`;
        }),
      ];

      csvRows.push(values.join(','));
    }

    return {
      filename: `reponses-${form.slug}-${Date.now()}.csv`,
      csv: csvRows.join('\r\n'),
    };
  }

  /**
   * Upload d'un média (audio ou pièce jointe) sur Cloudflare R2 pour un formulaire public
   */
  async uploadFormMedia(slug: string, file: any) {
    if (!file) {
      throw new BadRequestException('Aucun fichier audio ou média n’a été fourni.');
    }

    const decodedSlug = decodeURIComponent(slug);
    const form = await this.prisma.form.findFirst({
      where: {
        OR: [{ slug }, { slug: decodedSlug }, { id: slug }, { id: decodedSlug }],
      },
    });

    if (!form) {
      throw new NotFoundException('Formulaire introuvable.');
    }

    if (!form.isPublished) {
      throw new ForbiddenException('Ce formulaire est actuellement fermé.');
    }

    // Limite de taille pour un fichier média de formulaire (50 Mo max)
    const MAX_MEDIA_SIZE = 50 * 1024 * 1024;
    if (file.size > MAX_MEDIA_SIZE) {
      throw new BadRequestException('Le fichier audio/média dépasse la taille maximale autorisée (50 Mo).');
    }

    const originalName = file.originalname || `recording-${Date.now()}.webm`;
    const ext = path.extname(originalName).replace('.', '').toLowerCase() || 'webm';
    const storageKey = `forms/audio/${form.id}/${Date.now()}-${Math.random().toString(36).substring(2, 8)}.${ext}`;

    const uploadResult = await this.r2Storage.uploadFile(
      storageKey,
      file.buffer,
      file.mimetype || 'audio/webm',
    );

    let fileUrl = uploadResult.publicUrl;
    if (!fileUrl) {
      const apiBaseUrl =
        process.env.API_BASE_URL ||
        process.env.NEXT_PUBLIC_API_URL ||
        'https://blipzy-api.onrender.com/api/v1';
      fileUrl = `${apiBaseUrl.replace(/\/$/, '')}/forms/public/uploads/stream?key=${encodeURIComponent(storageKey)}&name=${encodeURIComponent(originalName)}`;
    }

    return {
      url: fileUrl,
      key: storageKey,
      name: originalName,
      size: file.size,
      mimeType: file.mimetype || 'audio/webm',
      type: 'audio',
    };
  }

  /**
   * Obtenir le stream d'un fichier uploadé dans un formulaire
   */
  async getFormMediaStream(key: string) {
    return await this.r2Storage.getFileStream(key);
  }

  private async generateUniqueSlug(): Promise<string> {
    const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let slug = '';
    let isUnique = false;

    while (!isUnique) {
      slug = '';
      for (let i = 0; i < 6; i++) {
        slug += chars.charAt(Math.floor(Math.random() * chars.length));
      }
      const existing = await this.prisma.form.findUnique({ where: { slug } });
      if (!existing) {
        isUnique = true;
      }
    }

    return slug;
  }
}
