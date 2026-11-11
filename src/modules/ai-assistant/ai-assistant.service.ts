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
    const language = (dto.language || 'fr').toLowerCase();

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
        return await this.generateWithGemini(prompt, mode, geminiKey, language);
      } catch (err: any) {
        this.logger.warn(`Erreur Gemini API (${err?.message}), bascule sur Groq ou fallback...`);
      }
    }

    if (groqKey) {
      try {
        return await this.generateWithGroq(prompt, mode, groqKey, language);
      } catch (err: any) {
        this.logger.warn(`Erreur Groq API (${err?.message}), bascule sur le moteur heuristique...`);
      }
    }

    // Moteur heuristique / Fallback intelligent (permet au système de fonctionner immédiatement)
    return this.generateHeuristic(prompt, mode, language);
  }

  /**
   * Génération via Google Gemini (avec bascule rapide et timeout strict)
   */
  private async generateWithGemini(
    prompt: string,
    mode: AiGenerationMode,
    apiKey: string,
    language: string = 'fr',
  ): Promise<AiGeneratedResponse> {
    const systemPrompt = this.buildSystemPrompt(mode, language);

    // Modèles prioritaires compatibles (testés avec succès sur votre clé)
    const candidateModels = [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-flash-latest',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
    ];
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

        // Timeout de 5 secondes par tentative
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(5000),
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
    language: string = 'fr',
  ): Promise<AiGeneratedResponse> {
    const systemPrompt = this.buildSystemPrompt(mode, language);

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
      signal: AbortSignal.timeout(6000),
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
   * Construction du prompt système bilingue (Français & Anglais)
   */
  private buildSystemPrompt(mode: AiGenerationMode, language: string = 'fr'): string {
    const isEn = language.startsWith('en');
    const langInstructions = isEn
      ? `USER LANGUAGE IS ENGLISH. All generated titles, descriptions, question labels, choice options, placeholders, submitButtonText, and summary MUST be in ENGLISH.`
      : `LA LANGUE DE L'UTILISATEUR EST LE FRANÇAIS. Tous les titres, descriptions, libellés de questions, options de choix, placeholders, submitButtonText et summary DOIVENT être en FRANÇAIS.`;

    return `You are the expert AI Assistant of BLIPZY, the unified SaaS platform for Short Links, Dynamic QR Codes, and Forms.

${langInstructions}

CORE RULES:
1. DETECT THE USER INTENT CAREFULLY:
- If user wants a short link, URL shortener, link redirect, tracking link -> "type": "link".
- If user wants a QR code, WiFi QR, vCard, WhatsApp QR, scan code -> "type": "qr".
- If user wants a form, questionnaire, survey, feedback form, exam, quiz, registration form -> "type": "form".
- If mode is specified as "${mode}" and is not "auto", force "type" to "${mode}".

2. ACCURATE ENTITY EXTRACTION (NO GENERIC MOCK DATA):
- If the user provides a URL (e.g. https://wa.me/..., https://myportfolio.com), USE IT EXACTLY as "originalUrl" for link or "content" for QR.
- If the user specifies fields/questions (e.g. "ask for email and favorite dish"), include EXACTLY those in "fieldsConfig".
- Customize everything to the exact subject requested by the user.

JSON RESPONSE FORMAT:
Respond with a strict raw JSON object without markdown fences:
{
  "type": "form" | "qr" | "link",
  "summary": "${isEn ? 'A one-sentence summary in English explaining what was created' : 'Un résumé d\'une phrase en français expliquant ce qui a été créé'}",
  "data": { ... }
}

If type === "form":
{
  "title": "${isEn ? 'Title in English' : 'Titre en français'}",
  "description": "${isEn ? 'Description in English' : 'Description en français'}",
  "slug": "url-slug",
  "submitButtonText": "${isEn ? 'Submit' : 'Envoyer'}",
  "successMessage": "${isEn ? 'Thank you! Your response has been recorded.' : 'Merci pour votre réponse !'}",
  "isExamMode": boolean (true if exam, test or quiz mentioned),
  "timeLimitMinutes": number or null,
  "blockCopyPaste": boolean,
  "fieldsConfig": [
    {
      "id": "f-1",
      "label": "${isEn ? 'Question label in English' : 'Libellé de la question en français'}",
      "type": "text" | "textarea" | "email" | "phone" | "number" | "select" | "radio" | "checkbox" | "rating" | "date",
      "required": boolean,
      "placeholder": string,
      "options": ["Option 1", "Option 2"] (for select, radio, checkbox)
    }
  ]
}

If type === "qr":
{
  "title": "${isEn ? 'QR Code Name in English' : 'Nom du QR code en français'}",
  "slug": "qr-slug",
  "type": "URL" | "WIFI" | "VCARD" | "WHATSAPP" | "EMAIL" | "PHONE" | "TEXT",
  "content": string,
  "destinationUrl": string or null,
  "isDynamic": boolean,
  "foreground": "#071426" (or brand color),
  "background": "#FFFFFF",
  "dotStyle": "ROUNDED" | "CLASSY" | "DOTS" | "SQUARE",
  "cornerStyle": "ROUNDED" | "DOT" | "SQUARE"
}

If type === "link":
{
  "title": "${isEn ? 'Link Title in English' : 'Titre du lien en français'}",
  "originalUrl": string,
  "slug": "link-slug",
  "utmSource": string or null,
  "utmMedium": string or null,
  "utmCampaign": string or null
}`;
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
   * Moteur heuristique instantané de secours (Bilingue FR/EN & dynamique)
   */
  private generateHeuristic(prompt: string, mode: AiGenerationMode, language: string = 'fr'): AiGeneratedResponse {
    const lower = prompt.toLowerCase();
    const isEn = language.startsWith('en') || /\b(create|make|build|generate|shorten|short|survey|exam|quiz)\b/i.test(prompt);

    // Détection rigoureuse du type
    let type: 'form' | 'qr' | 'link' = 'form';
    if (mode === AiGenerationMode.QR || lower.includes('qr') || lower.includes('wifi') || lower.includes('vcard') || lower.includes('flashcode')) {
      type = 'qr';
    } else if (
      mode === AiGenerationMode.LINK ||
      lower.includes('lien') ||
      lower.includes('link') ||
      lower.includes('url') ||
      lower.includes('short') ||
      lower.includes('raccourci') ||
      lower.includes('utm')
    ) {
      type = 'link';
    } else if (
      mode === AiGenerationMode.FORM ||
      lower.includes('form') ||
      lower.includes('sondage') ||
      lower.includes('survey') ||
      lower.includes('quiz') ||
      lower.includes('examen') ||
      lower.includes('test') ||
      lower.includes('questionnaire')
    ) {
      type = 'form';
    } else {
      // Si une URL est présente mais aucun mot-clé de formulaire, orienter vers un lien
      const hasUrl = /https?:\/\/[^\s]+/i.test(prompt);
      type = hasUrl ? 'link' : 'form';
    }

    if (type === 'form') {
      const isExam = lower.includes('examen') || lower.includes('test') || lower.includes('évaluation') || lower.includes('quiz') || lower.includes('exam');
      const isResto = lower.includes('restaurant') || lower.includes('repas') || lower.includes('menu') || lower.includes('café') || lower.includes('food');
      const isEvent = lower.includes('event') || lower.includes('tournoi') || lower.includes('inscription') || lower.includes('conférence') || lower.includes('webinar') || lower.includes('workshop');

      let title = isEn ? 'Smart Blipzy Form' : 'Formulaire Intelligent Blipzy';
      let slug = 'custom-form';
      let fields: any[] = [];

      if (isExam) {
        title = isEn ? 'Knowledge Evaluation & Quiz' : 'Évaluation & Test de Connaissances';
        slug = 'quiz-evaluation';
        fields = isEn
          ? [
              { id: 'f-1', label: 'Candidate Full Name', type: 'text', required: true, placeholder: 'e.g. Sarah Johnson' },
              { id: 'f-2', label: 'Student / Candidate ID', type: 'text', required: true, placeholder: 'e.g. STU-2026-88' },
              { id: 'f-3', label: 'Question 1: Explain the primary challenge', type: 'textarea', required: true, placeholder: 'Develop your answer...' },
              { id: 'f-4', label: 'Question 2: Select the correct methodology', type: 'radio', required: true, options: ['Direct Method (Recommended)', 'Iterative Method', 'Hybrid Approach'] },
              { id: 'f-5', label: 'Confidence self-assessment', type: 'rating', required: false },
            ]
          : [
              { id: 'f-1', label: 'Nom & Prénom du candidat', type: 'text', required: true, placeholder: 'ex: Sarah Johnson' },
              { id: 'f-2', label: 'Numéro d\'immatriculation / Étudiant', type: 'text', required: true, placeholder: 'ex: ETU-2026-88' },
              { id: 'f-3', label: 'Question 1 : Décrivez les enjeux principaux', type: 'textarea', required: true, placeholder: 'Développez votre argumentation...' },
              { id: 'f-4', label: 'Question 2 : Choisissez la bonne méthode', type: 'radio', required: true, options: ['Méthode Directe (Recommandée)', 'Méthode Itérative', 'Méthode Hybride'] },
              { id: 'f-5', label: 'Auto-évaluation de confiance', type: 'rating', required: false },
            ];
      } else if (isResto) {
        title = isEn ? 'Customer Satisfaction & Food Feedback' : 'Enquête de Satisfaction & Avis Client';
        slug = 'customer-feedback';
        fields = isEn
          ? [
              { id: 'f-1', label: 'Your Name (optional)', type: 'text', required: false, placeholder: 'e.g. Alex' },
              { id: 'f-2', label: 'Overall Experience Rating', type: 'rating', required: true },
              { id: 'f-3', label: 'Service & Hospitality Quality', type: 'radio', required: true, options: ['Excellent', 'Very Good', 'Average', 'Needs Improvement'] },
              { id: 'f-4', label: 'What dish did you enjoy most?', type: 'text', required: false, placeholder: 'e.g. Chef Special' },
              { id: 'f-5', label: 'Phone or WhatsApp for special offers', type: 'phone', required: false, placeholder: '+1 ...' },
            ]
          : [
              { id: 'f-1', label: 'Votre nom (optionnel)', type: 'text', required: false, placeholder: 'ex: Marc' },
              { id: 'f-2', label: 'Note globale de votre repas', type: 'rating', required: true },
              { id: 'f-3', label: 'Qualité du service & accueil', type: 'radio', required: true, options: ['Excellent', 'Très bien', 'Moyen', 'À améliorer'] },
              { id: 'f-4', label: 'Quel plat avez-vous le plus apprécié ?', type: 'text', required: false, placeholder: 'ex: Poulet braisé spécial' },
              { id: 'f-5', label: 'Votre numéro WhatsApp pour recevoir nos offres', type: 'phone', required: false, placeholder: '+229 ...' },
            ];
      } else {
        title = isEvent
          ? (isEn ? 'Event Registration Form' : 'Formulaire d\'Inscription Événement')
          : (isEn ? 'Contact & Inquiry Form' : 'Formulaire de Contact & Réservation');
        slug = isEvent ? 'event-registration' : 'contact-pro';
        fields = isEn
          ? [
              { id: 'f-1', label: 'Full Name', type: 'text', required: true, placeholder: 'e.g. John Doe' },
              { id: 'f-2', label: 'Business Email', type: 'email', required: true, placeholder: 'john@example.com' },
              { id: 'f-3', label: 'Phone / WhatsApp Number', type: 'phone', required: true, placeholder: '+1 555 0192' },
              { id: 'f-4', label: 'Participation Tier', type: 'select', required: true, options: ['Standard Pass', 'VIP Access', 'Delegation'] },
              { id: 'f-5', label: 'Special notes or inquiries', type: 'textarea', required: false, placeholder: 'Additional details...' },
            ]
          : [
              { id: 'f-1', label: 'Nom complet', type: 'text', required: true, placeholder: 'ex: Alex Koffi' },
              { id: 'f-2', label: 'Adresse email professionnelle', type: 'email', required: true, placeholder: 'alex@example.com' },
              { id: 'f-3', label: 'Numéro WhatsApp', type: 'phone', required: true, placeholder: '+229 01 02 03 04' },
              { id: 'f-4', label: 'Option de participation', type: 'select', required: true, options: ['Pass Standard', 'Pass VIP', 'Délégation'] },
              { id: 'f-5', label: 'Remarques ou besoins particuliers', type: 'textarea', required: false, placeholder: 'Détails supplémentaires...' },
            ];
      }

      const randomSuffix = Math.random().toString(36).substring(2, 6);
      return {
        type: 'form',
        summary: isEn
          ? `Custom form "${title}" configured with ${fields.length} optimized fields.`
          : `Formulaire "${title}" avec ${fields.length} champs et validation optimisée.`,
        data: {
          title,
          description: isEn
            ? `Complete this form in 1 minute. Responses are stored directly in your Blipzy dashboard.`
            : `Remplissez ce formulaire en 1 minute. Réponses enregistrées directement dans Blipzy.`,
          slug: `${slug}-${randomSuffix}`,
          submitButtonText: isExam
            ? (isEn ? 'Submit Quiz Answers' : 'Valider et soumettre l\'examen')
            : (isEn ? 'Submit Response' : 'Envoyer ma réponse'),
          successMessage: isEn
            ? 'Your response was successfully recorded! Thank you.'
            : 'Votre soumission a été enregistrée avec succès ! Merci de votre confiance.',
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
      const randomSuffix = Math.random().toString(36).substring(2, 6);

      if (isWifi) {
        return {
          type: 'qr',
          summary: isEn
            ? 'High-speed Guest WiFi QR Code ready for instant scanning.'
            : 'QR Code WiFi généré avec configuration WPA automatique.',
          data: {
            title: isEn ? 'Guest High-Speed WiFi Access' : 'Accès Réseau WiFi Invités',
            slug: `wifi-${randomSuffix}`,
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

      // Extraction de l'URL cible si fournie dans le prompt
      const urlMatch = prompt.match(/https?:\/\/[^\s"'<>]+/i);
      const targetUrl = urlMatch ? urlMatch[0] : (isWa ? 'https://wa.me/22900000000?text=Hello' : 'https://blipzy-ecru.vercel.app');

      return {
        type: 'qr',
        summary: isEn
          ? 'Dynamic QR Code configured with high-resolution vector output.'
          : 'QR Code Dynamique prêt pour impression haute résolution.',
        data: {
          title: isEn ? 'Dynamic Campaign QR Code' : 'QR Code Campagne Blipzy',
          slug: `qr-${randomSuffix}`,
          type: isWa ? 'WHATSAPP' : 'URL',
          content: targetUrl,
          destinationUrl: targetUrl,
          isDynamic: true,
          foreground: '#2563EB',
          background: '#FFFFFF',
          dotStyle: 'CLASSY',
          cornerStyle: 'ROUNDED',
        },
      };
    }

    // Lien court
    const urlMatch = prompt.match(/https?:\/\/[^\s"'<>]+/i);
    const targetUrl = urlMatch ? urlMatch[0] : 'https://blipzy-ecru.vercel.app';
    const randomSuffix = Math.random().toString(36).substring(2, 6);

    // Extraction d'un titre représentatif
    let linkTitle = isEn ? 'Shortened Campaign Link' : 'Lien Court Optimisé';
    if (urlMatch) {
      try {
        const parsedUrl = new URL(urlMatch[0]);
        linkTitle = isEn ? `Link to ${parsedUrl.hostname}` : `Lien vers ${parsedUrl.hostname}`;
      } catch (_) {}
    }

    return {
      type: 'link',
      summary: isEn
        ? `Optimized short link generated with analytics and UTM parameters.`
        : `Lien court optimisé avec balises UTM pour le tracking.`,
      data: {
        title: linkTitle,
        originalUrl: targetUrl,
        slug: `link-${randomSuffix}`,
        utmSource: lower.includes('facebook') ? 'facebook' : lower.includes('whatsapp') ? 'whatsapp' : lower.includes('twitter') || lower.includes('x') ? 'x' : 'social',
        utmMedium: 'cpc',
        utmCampaign: 'growth_2026',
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
