import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiGenerationMode, GenerateAiDto } from './dto/ai-assistant.dto.js';

export interface AiGeneratedResponse {
  type: 'form' | 'qr' | 'link';
  summary: string;
  data: any;
  rawExplanation?: string;
}

@Injectable()
export class AiAssistantService {
  private readonly logger = new Logger(AiAssistantService.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * Génère du contenu structuré (Lien, QR Code ou Formulaire) via l'IA
   */
  async generate(dto: GenerateAiDto): Promise<AiGeneratedResponse> {
    const prompt = dto.prompt.trim();
    const mode = dto.mode || AiGenerationMode.AUTO;

    const geminiKey =
      this.configService.get<string>('GEMINI_API_KEY') ||
      this.configService.get<string>('GOOGLE_API_KEY') ||
      this.configService.get<string>('GEMINI_KEY') ||
      this.configService.get<string>('GOOGLE_GEMINI_API_KEY') ||
      process.env.GEMINI_API_KEY ||
      process.env.GOOGLE_API_KEY ||
      process.env.GEMINI_KEY ||
      process.env.GOOGLE_GEMINI_API_KEY;

    const groqKey =
      this.configService.get<string>('GROQ_API_KEY') ||
      process.env.GROQ_API_KEY;

    if (geminiKey) {
      try {
        return await this.generateWithGemini(prompt, mode, geminiKey);
      } catch (err: any) {
        this.logger.warn(`Erreur Gemini API (${err?.message}), bascule sur Groq ou fallback...`);
      }
    }

    if (groqKey) {
      try {
        return await this.generateWithGroq(prompt, mode, groqKey);
      } catch (err: any) {
        this.logger.warn(`Erreur Groq API (${err?.message}), bascule sur le moteur heuristique...`);
      }
    }

    // Moteur heuristique / Fallback intelligent (permet au système de fonctionner immédiatement)
    return this.generateHeuristic(prompt, mode);
  }

  /**
   * Génération via Google Gemini (avec bascule rapide et timeout strict)
   */
  private async generateWithGemini(
    prompt: string,
    mode: AiGenerationMode,
    apiKey: string,
  ): Promise<AiGeneratedResponse> {
    const systemPrompt = this.buildSystemPrompt(mode);

    // Modèles prioritaires rapides
    const candidateModels = ['gemini-1.5-flash', 'gemini-2.0-flash'];
    let lastError: any = null;

    for (const model of candidateModels) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

        const body = {
          system_instruction: {
            parts: [{ text: systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: `Demande de l'utilisateur: "${prompt}"` }],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
          },
        };

        // Timeout strict de 3.5 secondes par tentative pour éviter que l'utilisateur attende indéfiniment
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(3500),
        });

        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Gemini [${model}] status ${res.status}: ${errText}`);
        }

        const json = await res.json();
        const candidateText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!candidateText) {
          throw new Error(`Aucune réponse reçue du modèle ${model}.`);
        }

        // Nettoyage robuste des balises markdown éventuelles (```json ... ```)
        let cleaned = candidateText.trim();
        if (cleaned.startsWith('```json')) {
          cleaned = cleaned.replace(/^```json\s*/i, '').replace(/```\s*$/i, '');
        } else if (cleaned.startsWith('```')) {
          cleaned = cleaned.replace(/^```\s*/i, '').replace(/```\s*$/i, '');
        }
        const firstBrace = cleaned.indexOf('{');
        const lastBrace = cleaned.lastIndexOf('}');
        if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
          cleaned = cleaned.substring(firstBrace, lastBrace + 1);
        }

        const parsed = JSON.parse(cleaned);
        return this.normalizeAiResponse(parsed, prompt, mode);
      } catch (err: any) {
        lastError = err;
        this.logger.warn(`Échec avec le modèle ${model} (${err?.message || err})`);
      }
    }

    throw lastError || new Error('Impossible de générer avec Gemini.');
  }

  /**
   * Génération via Groq (Llama 3.3 70B)
   */
  private async generateWithGroq(
    prompt: string,
    mode: AiGenerationMode,
    apiKey: string,
  ): Promise<AiGeneratedResponse> {
    const systemPrompt = this.buildSystemPrompt(mode);

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.2,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Groq status ${res.status}: ${errText}`);
    }

    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    const parsed = JSON.parse(content);
    return this.normalizeAiResponse(parsed, prompt, mode);
  }

  /**
   * Construction du prompt système
   */
  private buildSystemPrompt(mode: AiGenerationMode): string {
    return `Tu es l'Assistant IA expert de BLIPZY, la plateforme SaaS tout-en-un de création et de partage (Liens courts, QR codes dynamiques et Formulaires intelligents).
Tu dois analyser la demande de l'utilisateur et générer un objet JSON STRICT contenant exactement:
- "type": "form" | "qr" | "link" (Selon ce que l'utilisateur veut créer. Si le mode est imposé à "${mode}", respecte ce type sauf si mode est "auto").
- "summary": un court résumé d'une phrase en français expliquant ce qui a été conçu.
- "data": l'objet configuré selon les spécifications ci-dessous.

SPECIFICATIONS SELON LE TYPE:

1. SI type === "form":
"data" doit contenir:
{
  "title": string (titre accrocheur et professionnel),
  "description": string (courte description invitant à répondre),
  "slug": string (slug URL en minuscules avec tirets, ex: "enquete-satisfaction-resto"),
  "submitButtonText": string (ex: "Envoyer ma réponse", "Confirmer mon inscription"),
  "successMessage": string (ex: "Merci pour votre participation !"),
  "isExamMode": boolean (true si l'utilisateur mentionne un examen, test, évaluation ou contrôle),
  "timeLimitMinutes": number ou null (si examen ou demandé),
  "blockCopyPaste": boolean (true si examen strict),
  "fieldsConfig": [
    {
      "id": "field-1",
      "label": "Nom complet",
      "type": "text" | "textarea" | "email" | "phone" | "number" | "select" | "radio" | "checkbox" | "rating" | "date",
      "required": boolean,
      "placeholder": string,
      "options": ["Option 1", "Option 2"] (uniquement si type select, radio ou checkbox)
    }
  ]
}

2. SI type === "qr":
"data" doit contenir:
{
  "title": string (nom du QR code),
  "slug": string (slug URL court avec tirets),
  "type": "URL" | "WIFI" | "VCARD" | "WHATSAPP" | "EMAIL" | "PHONE" | "TEXT",
  "content": string (Le contenu brut encodé: ex pour WIFI: "WIFI:T:WPA;S:MonSSID;P:MonPass;;", ex pour WhatsApp: "https://wa.me/22900000000?text=Bonjour", ex pour URL: "https://..."),
  "destinationUrl": string ou null (si type URL dynamique),
  "isDynamic": boolean (true par défaut sauf WiFi),
  "foreground": string (couleur hex des modules QR, par défaut "#071426" ou couleur assortie à la marque demandée),
  "background": string (couleur hex de fond, par défaut "#FFFFFF"),
  "dotStyle": "SQUARE" | "ROUNDED" | "DOTS" | "CLASSY" | "EXTRA_ROUNDED",
  "cornerStyle": "SQUARE" | "ROUNDED" | "DOT"
}

3. SI type === "link":
"data" doit contenir:
{
  "title": string (titre mémorable du lien),
  "originalUrl": string (l'URL de destination finale complète),
  "slug": string (un slug court, clair et vendeur sans espaces ni accents),
  "utmSource": string ou null (ex: "facebook", "whatsapp", "newsletter"),
  "utmMedium": string ou null (ex: "cpc", "social", "statut"),
  "utmCampaign": string ou null (ex: "promo_ete_2026")
}

Réponds UNIQUEMENT en JSON pur sans backticks markdown.`;
  }

  /**
   * Normalisation et validation de la réponse JSON de l'IA
   */
  private normalizeAiResponse(parsed: any, prompt: string, mode: AiGenerationMode): AiGeneratedResponse {
    let type: 'form' | 'qr' | 'link' = parsed.type || 'form';

    if (mode === AiGenerationMode.FORM) type = 'form';
    else if (mode === AiGenerationMode.QR) type = 'qr';
    else if (mode === AiGenerationMode.LINK) type = 'link';

    const data = parsed.data || {};
    const summary = parsed.summary || 'Ressource conçue sur mesure par l\'Assistant IA Blipzy.';

    // Normalisation des slugs avec suffixe aléatoire pour garantir l'unicité et éviter les erreurs de conflit 409
    const baseSlug = this.slugify(data.slug || data.title || 'blipzy-ai-asset');
    const randomSuffix = Math.random().toString(36).substring(2, 6);
    data.slug = `${baseSlug}-${randomSuffix}`;

    if (type === 'form') {
      if (!Array.isArray(data.fieldsConfig) || data.fieldsConfig.length === 0) {
        data.fieldsConfig = [
          { id: 'f-1', label: 'Nom complet', type: 'text', required: true, placeholder: 'Votre nom' },
          { id: 'f-2', label: 'Email', type: 'email', required: true, placeholder: 'votre@email.com' },
          { id: 'f-3', label: 'Numéro WhatsApp', type: 'phone', required: false, placeholder: '+229 ...' },
          { id: 'f-4', label: 'Message / Commentaires', type: 'textarea', required: false, placeholder: 'Vos remarques...' },
        ];
      }
      data.fieldsConfig = data.fieldsConfig.map((f: any, idx: number) => ({
        id: f.id || `field-${idx + 1}`,
        label: f.label || `Champ ${idx + 1}`,
        type: f.type || 'text',
        required: !!f.required,
        placeholder: f.placeholder || '',
        options: Array.isArray(f.options) ? f.options : undefined,
      }));
      data.submitButtonText = data.submitButtonText || 'Envoyer ma réponse';
      data.successMessage = data.successMessage || 'Merci pour votre réponse ! Vos données ont bien été enregistrées.';
      data.isExamMode = !!data.isExamMode;
    } else if (type === 'qr') {
      data.type = data.type || 'URL';
      data.foreground = data.foreground || '#071426';
      data.background = data.background || '#FFFFFF';
      data.dotStyle = data.dotStyle || 'ROUNDED';
      data.cornerStyle = data.cornerStyle || 'ROUNDED';
      data.isDynamic = data.isDynamic !== false;
      if (!data.content) {
        data.content = data.destinationUrl || 'https://blipzy.link';
      }
    } else if (type === 'link') {
      if (!data.originalUrl) {
        const urlMatch = prompt.match(/https?:\/\/[^\s]+/i);
        data.originalUrl = urlMatch ? urlMatch[0] : 'https://';
      }
    }

    return {
      type,
      summary,
      data,
    };
  }

  /**
   * Moteur heuristique instantané de secours
   */
  private generateHeuristic(prompt: string, mode: AiGenerationMode): AiGeneratedResponse {
    const lower = prompt.toLowerCase();

    // Détection du mode
    let type: 'form' | 'qr' | 'link' = 'form';
    if (mode === AiGenerationMode.QR || lower.includes('qr') || lower.includes('wifi') || lower.includes('vcard')) {
      type = 'qr';
    } else if (mode === AiGenerationMode.LINK || lower.includes('lien') || lower.includes('url') || lower.includes('raccourci') || lower.includes('utm')) {
      type = 'link';
    } else {
      type = 'form';
    }

    if (type === 'form') {
      const isExam = lower.includes('examen') || lower.includes('test') || lower.includes('évaluation') || lower.includes('quiz');
      const isResto = lower.includes('restaurant') || lower.includes('repas') || lower.includes('menu') || lower.includes('café');
      const isEvent = lower.includes('event') || lower.includes('tournoi') || lower.includes('inscription') || lower.includes('conférence');

      let title = 'Formulaire Intelligent Blipzy';
      let slug = 'formulaire-sur-mesure';
      let fields: any[] = [];

      if (isExam) {
        title = 'Évaluation & Test de Connaissances';
        slug = 'test-evaluation-pro';
        fields = [
          { id: 'f-1', label: 'Nom & Prénom du candidat', type: 'text', required: true, placeholder: 'ex: Sarah Johnson' },
          { id: 'f-2', label: 'Numéro d\'immatriculation / Étudiant', type: 'text', required: true, placeholder: 'ex: ETU-2026-88' },
          { id: 'f-3', label: 'Question 1 : Décrivez les enjeux principaux', type: 'textarea', required: true, placeholder: 'Développez votre argumentation...' },
          { id: 'f-4', label: 'Question 2 : Choisissez la bonne méthode', type: 'radio', required: true, options: ['Méthode Directe (Recommandée)', 'Méthode Itérative', 'Méthode Hybride'] },
          { id: 'f-5', label: 'Auto-évaluation de confiance', type: 'rating', required: false },
        ];
      } else if (isResto) {
        title = 'Enquête de Satisfaction & Avis Client';
        slug = 'avis-clients-saveurs';
        fields = [
          { id: 'f-1', label: 'Votre nom (optionnel)', type: 'text', required: false, placeholder: 'ex: Marc' },
          { id: 'f-2', label: 'Note globale de votre repas', type: 'rating', required: true },
          { id: 'f-3', label: 'Qualité du service & accueil', type: 'radio', required: true, options: ['Excellent', 'Très bien', 'Moyen', 'À améliorer'] },
          { id: 'f-4', label: 'Quel plat avez-vous le plus apprécié ?', type: 'text', required: false, placeholder: 'ex: Poulet braisé spécial' },
          { id: 'f-5', label: 'Votre numéro WhatsApp pour recevoir nos offres', type: 'phone', required: false, placeholder: '+229 ...' },
        ];
      } else {
        title = isEvent ? 'Formulaire d\'Inscription Événement' : 'Formulaire de Contact & Réservation';
        slug = isEvent ? 'inscription-evenement-2026' : 'contact-pro-blipzy';
        fields = [
          { id: 'f-1', label: 'Nom complet', type: 'text', required: true, placeholder: 'ex: Alex Koffi' },
          { id: 'f-2', label: 'Adresse email professionnelle', type: 'email', required: true, placeholder: 'alex@example.com' },
          { id: 'f-3', label: 'Numéro WhatsApp', type: 'phone', required: true, placeholder: '+229 01 02 03 04' },
          { id: 'f-4', label: 'Option de participation', type: 'select', required: true, options: ['Pass Standard', 'Pass VIP', 'Délégation'] },
          { id: 'f-5', label: 'Remarques ou besoins particuliers', type: 'textarea', required: false, placeholder: 'Détails supplémentaires...' },
        ];
      }

      return {
        type: 'form',
        summary: `Formulaire "${title}" avec ${fields.length} champs et validation optimisée.`,
        data: {
          title,
          description: `Remplissez ce formulaire en 1 minute. Réponses enregistrées directement dans Blipzy.`,
          slug: `${slug}-${Math.floor(100 + Math.random() * 900)}`,
          submitButtonText: isExam ? 'Valider et soumettre l\'examen' : 'Envoyer ma réponse',
          successMessage: 'Votre soumission a été enregistrée avec succès ! Merci de votre confiance.',
          isExamMode: isExam,
          timeLimitMinutes: isExam ? 30 : null,
          blockCopyPaste: isExam,
          fieldsConfig: fields,
        },
      };
    }

    if (type === 'qr') {
      const isWifi = lower.includes('wifi') || lower.includes('box');
      const isWa = lower.includes('whatsapp') || lower.includes('wa.me');

      if (isWifi) {
        return {
          type: 'qr',
          summary: 'QR Code WiFi généré avec configuration WPA automatique.',
          data: {
            title: 'Accès Réseau WiFi Invités',
            slug: `wifi-invite-${Math.floor(100 + Math.random() * 900)}`,
            type: 'WIFI',
            content: 'WIFI:T:WPA;S:Blipzy-Guest-HighSpeed;P:blipzy2026;;',
            destinationUrl: null,
            isDynamic: false,
            foreground: '#071426',
            background: '#FFFFFF',
            dotStyle: 'ROUNDED',
            cornerStyle: 'ROUNDED',
          },
        };
      }

      return {
        type: 'qr',
        summary: 'QR Code Dynamique prêt pour impression haute résolution.',
        data: {
          title: 'QR Code Campagne Blipzy',
          slug: `qr-campagne-${Math.floor(100 + Math.random() * 900)}`,
          type: isWa ? 'WHATSAPP' : 'URL',
          content: isWa ? 'https://wa.me/22900000000?text=Bonjour%20Blipzy' : 'https://blipzy-ecru.vercel.app',
          destinationUrl: 'https://blipzy-ecru.vercel.app',
          isDynamic: true,
          foreground: '#2563EB',
          background: '#FFFFFF',
          dotStyle: 'CLASSY',
          cornerStyle: 'ROUNDED',
        },
      };
    }

    // Lien court
    const urlMatch = prompt.match(/https?:\/\/[^\s]+/i);
    const targetUrl = urlMatch ? urlMatch[0] : 'https://blipzy-ecru.vercel.app';
    const slug = `promo-${Math.floor(100 + Math.random() * 900)}`;

    return {
      type: 'link',
      summary: `Lien court optimisé avec balises UTM pour le tracking.`,
      data: {
        title: 'Lien Campagne Accélérée',
        originalUrl: targetUrl,
        slug,
        utmSource: lower.includes('facebook') ? 'facebook' : lower.includes('whatsapp') ? 'whatsapp' : 'social',
        utmMedium: 'cpc',
        utmCampaign: 'croissance_2026',
      },
    };
  }

  private slugify(text: string): string {
    return text
      .toString()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)+/g, '')
      .slice(0, 48);
  }
}
