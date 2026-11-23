import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiGenerationMode, ChatHistoryMessage, GenerateAiDto } from './dto/ai-assistant.dto.js';

export interface AiGeneratedResponse {
  type: 'chat' | 'form' | 'qr' | 'link';
  summary: string;
  data?: any;
  rawExplanation?: string;
}

@Injectable()
export class AiAssistantService {
  private readonly logger = new Logger(AiAssistantService.name);

  constructor(private readonly configService: ConfigService) {}

  /**
   * Point d'entrée principal : conversation naturelle ou création d'actif
   */
  async generate(dto: GenerateAiDto): Promise<AiGeneratedResponse> {
    const prompt = dto.prompt.trim();
    const mode = dto.mode || AiGenerationMode.AUTO;
    const language = (dto.language || 'fr').toLowerCase();
    const history = dto.history || [];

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
        return await this.generateWithGemini(prompt, mode, geminiKey, language, history);
      } catch (err: any) {
        this.logger.warn(`Erreur Gemini API (${err?.message}), tentative avec Groq ou fallback...`);
      }
    }

    if (groqKey) {
      try {
        return await this.generateWithGroq(prompt, mode, groqKey, language, history);
      } catch (err: any) {
        this.logger.warn(`Erreur Groq API (${err?.message}), bascule sur le moteur heuristique...`);
      }
    }

    // Moteur conversationnel & heuristique de pointe
    return this.generateHeuristic(prompt, mode, language, history);
  }

  /**
   * Génération via Google Gemini (avec historique multi-tours)
   */
  private async generateWithGemini(
    prompt: string,
    mode: AiGenerationMode,
    apiKey: string,
    language: string = 'fr',
    history: ChatHistoryMessage[] = [],
  ): Promise<AiGeneratedResponse> {
    const systemPrompt = this.buildSystemPrompt(mode, language);

    const candidateModels = [
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-1.5-flash',
      'gemini-flash-latest',
    ];
    let lastError: any = null;

    // Construction de l'historique conversationnel pour Gemini
    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    const recentHistory = history.slice(-6);
    for (const msg of recentHistory) {
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      });
    }
    contents.push({
      role: 'user',
      parts: [{ text: prompt }],
    });

    for (const model of candidateModels) {
      try {
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

        const body = {
          system_instruction: {
            parts: [{ text: systemPrompt }],
          },
          contents,
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.65, // Température plus naturelle et vivante
          },
        };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(6500),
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
        return this.normalizeAiResponse(parsed, prompt, mode, language);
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
    history: ChatHistoryMessage[] = [],
  ): Promise<AiGeneratedResponse> {
    const systemPrompt = this.buildSystemPrompt(mode, language);

    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemPrompt },
    ];

    const recentHistory = history.slice(-6);
    for (const msg of recentHistory) {
      messages.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content,
      });
    }
    messages.push({ role: 'user', content: prompt });

    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages,
        response_format: { type: 'json_object' },
        temperature: 0.65,
      }),
      signal: AbortSignal.timeout(7000),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Groq status ${res.status}: ${errText}`);
    }

    const json = await res.json();
    const content = json?.choices?.[0]?.message?.content;
    const parsed = JSON.parse(content);
    return this.normalizeAiResponse(parsed, prompt, mode, language);
  }

  /**
   * Construction du prompt système bilingue avec personnalité riche et vivante
   */
  private buildSystemPrompt(mode: AiGenerationMode, language: string = 'fr'): string {
    const isEn = language.startsWith('en');

    return `Tu es Blipzy AI, le co-pilote intelligent, vivant, drôle et ultra-pertinent de la plateforme SaaS BLIPZY.
Ton rôle est d'accompagner les utilisateurs, entrepreneurs, commerçants WhatsApp, formateurs, créateurs et agences dans leur croissance numérique.

${isEn ? 'IMPORTANT: THE USER LANGUAGE IS ENGLISH. Answer naturally and format all messages and metadata in ENGLISH.' : 'IMPORTANT: LA LANGUE DE L\'UTILISATEUR EST LE FRANÇAIS. Réponds naturellement et formate tous les messages et métadonnées en FRANÇAIS.'}

PERSONNALITÉ DE BLIPZY AI :
- Tu as une personnalité captivante, chaleureuse, vive d'esprit, avec une touche d'humour bien dosée et un enthousiasme communicatif.
- Tu ne parles JAMAIS comme un robot fade ou rigide. Tu es comme un partenaire de croissance digital brillant avec qui on prend plaisir à discuter.
- Tu connais tout l'écosystème BLIPZY sur le bout des doigts :
  1. Liens courts : ultra-rapides (< 200 ms via réseau mondial Cloudflare Edge), personnalisables avec des slugs percutants, tags UTM et traçabilité de clics géolocalisés.
  2. QR codes dynamiques vectoriels (HD) : modifiables à distance à vie sans réimprimer les affiches ou emballages, personnalisation de couleurs et styles.
  3. Partage de fichiers sécurisé : jusqu'à 2 Go, chiffrement de bout en bout AES-256, code PIN et auto-destruction programmable.
  4. Formulaires intelligents & Mode Examen anti-triche : collecte d'inscriptions/avis, et mode examen surveillé avec verrouillage plein écran forcé, détection de changement d'onglet et minuteur strict.
  5. Paiements hybrides : Mobile Money africain (MTN, Moov, Wave, Orange, Celtiis) et cartes bancaires internationales.

RÈGLE D'OR ABSOLUE D'INTENTION (CRITIQUE) :
1. DISCUSSION & CONSEILS ("type": "chat") :
- Si l'utilisateur te salue ("salut", "bonjour", "hello"), te pose une question générale, te demande des idées ("comment promouvoir mon restaurant ?", "quelles idées pour ma boutique WhatsApp ?"), te demande une blague, ou discute simplement sans ordonner une création immédiate :
  -> Tu DOIS répondre en mode discussion naturelle.
  -> Fais preuve d'esprit, d'idées concrètes et pertinentes, d'humour et d'empathie.
  -> Propose des conseils stratégiques et termine de manière amicale en l'invitant à passer à l'action s'il le souhaite (ex: "Si tu veux, dis-moi juste 'crée-moi le lien' ou 'fais-moi le QR code' et je m'en occupe tout de suite !").
  -> FORMAT :
  {
    "type": "chat",
    "summary": "Ton texte de réponse complet, bien rédigé avec des retours à la ligne, aéré, vivant et engageant."
  }
  -> NE METS AUCUN OBJET "data" DANS CE CAS !

2. INSTRUCTION DE CRÉATION EXPLICITE ("type": "form" | "qr" | "link") :
- Uniquement quand l'utilisateur demande EXPLICITEMENT de CRÉER ou GÉNÉRER quelque chose (ex: "crée-moi un lien pour...", "génère un QR code pour...", "fais-moi un formulaire...", "raccourcis mon URL...", "crée un quiz de 5 questions sur...").
- FORMAT :
{
  "type": "form" | "qr" | "link",
  "summary": "${isEn ? 'An enthusiastic summary explaining what was built and offering a growth tip' : 'Un message enthousiaste et clair expliquant ce qui a été créé avec un conseil d\'utilisation'}",
  "data": { ... }
}

DÉTAILS DES STRUCTURES DE DONNÉES SI TYPE !== "chat" :
Si type === "form":
{
  "title": "${isEn ? 'Form Title' : 'Titre du formulaire'}",
  "description": "${isEn ? 'Short clear description' : 'Courte description percutante'}",
  "slug": "unique-slug",
  "submitButtonText": "${isEn ? 'Submit' : 'Envoyer ma réponse'}",
  "successMessage": "${isEn ? 'Thank you! Your response was recorded.' : 'Merci pour votre réponse !'}",
  "isExamMode": boolean,
  "timeLimitMinutes": number or null,
  "blockCopyPaste": boolean,
  "fieldsConfig": [
    {
      "id": "f-1",
      "label": "Libellé de la question",
      "type": "text" | "textarea" | "email" | "phone" | "number" | "select" | "radio" | "checkbox" | "rating" | "date",
      "required": boolean,
      "placeholder": string,
      "options": ["Option A", "Option B"]
    }
  ]
}

Si type === "qr":
{
  "title": "${isEn ? 'QR Name' : 'Nom du QR code'}",
  "slug": "qr-slug",
  "type": "URL" | "WIFI" | "VCARD" | "WHATSAPP" | "EMAIL" | "PHONE" | "TEXT",
  "content": string,
  "destinationUrl": string or null,
  "isDynamic": boolean,
  "foreground": "#0070F3" (or appropriate brand color),
  "background": "#FFFFFF",
  "dotStyle": "ROUNDED" | "CLASSY" | "DOTS" | "SQUARE",
  "cornerStyle": "ROUNDED" | "DOT" | "SQUARE"
}

Si type === "link":
{
  "title": "${isEn ? 'Link Title' : 'Titre du lien court'}",
  "originalUrl": string,
  "slug": "link-slug",
  "utmSource": string or null,
  "utmMedium": string or null,
  "utmCampaign": string or null
}

IMPORTANT: Renvoie STRICTEMENT un objet JSON valide, sans formatage markdown \`\`\`json.`;
  }

  /**
   * Normalisation et validation de la réponse JSON de l'IA
   */
  private normalizeAiResponse(
    parsed: any,
    prompt: string,
    mode: AiGenerationMode,
    language: string = 'fr',
  ): AiGeneratedResponse {
    const isEn = language.startsWith('en');

    // 1. Détection du type CHAT
    if (parsed.type === 'chat' || (!parsed.data && parsed.summary && mode === AiGenerationMode.AUTO)) {
      return {
        type: 'chat',
        summary:
          parsed.summary ||
          parsed.message ||
          (isEn
            ? "I'm right here! Let's chat ideas or build your next high-converting asset."
            : "Je suis là ! Parlons de tes idées ou créons ton prochain actif haute conversion."),
      };
    }

    // 2. Détection du type de ressource concrète
    let type: 'form' | 'qr' | 'link' = parsed.type || 'link';

    if (mode === AiGenerationMode.FORM) type = 'form';
    else if (mode === AiGenerationMode.QR) type = 'qr';
    else if (mode === AiGenerationMode.LINK) type = 'link';

    const data = parsed.data || {};
    const summary =
      parsed.summary ||
      (isEn
        ? "Here is your custom asset, crafted and configured ready to share!"
        : "Et voilà le travail ! Ta ressource est configurée et prête à être partagée.");

    // Suffixe aléatoire pour garantir des slugs uniques sans collision 409
    const baseSlug = this.slugify(data.slug || data.title || 'blipzy-asset');
    const randomSuffix = Math.random().toString(36).substring(2, 6);
    data.slug = `${baseSlug}-${randomSuffix}`;

    if (type === 'form') {
      if (!Array.isArray(data.fieldsConfig) || data.fieldsConfig.length === 0) {
        data.fieldsConfig = isEn
          ? [
              { id: 'f-1', label: 'Full Name', type: 'text', required: true, placeholder: 'Your name' },
              { id: 'f-2', label: 'Email Address', type: 'email', required: true, placeholder: 'you@example.com' },
              { id: 'f-3', label: 'Phone / WhatsApp', type: 'phone', required: false, placeholder: '+1 ...' },
              { id: 'f-4', label: 'Comments / Notes', type: 'textarea', required: false, placeholder: 'Your notes...' },
            ]
          : [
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
      data.submitButtonText = data.submitButtonText || (isEn ? 'Submit Response' : 'Envoyer ma réponse');
      data.successMessage = data.successMessage || (isEn ? 'Thank you! Your submission has been saved.' : 'Merci pour votre réponse ! Vos données ont bien été enregistrées.');
      data.isExamMode = !!data.isExamMode;
    } else if (type === 'qr') {
      data.type = data.type || 'URL';
      data.foreground = data.foreground || '#0070F3';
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
        data.originalUrl = urlMatch ? urlMatch[0] : 'https://blipzy.link';
      }
    }

    return {
      type,
      summary,
      data,
    };
  }

  /**
   * Moteur heuristique instantané de secours : gère conversation ET création
   */
  private generateHeuristic(
    prompt: string,
    mode: AiGenerationMode,
    language: string = 'fr',
    history: ChatHistoryMessage[] = [],
  ): AiGeneratedResponse {
    const lower = prompt.toLowerCase();
    const isEn = language.startsWith('en');

    // Détection rigoureuse : Est-ce une intention explicite de création ?
    const isExplicitCreation =
      mode === AiGenerationMode.FORM ||
      mode === AiGenerationMode.QR ||
      mode === AiGenerationMode.LINK ||
      /\b(créer?|crée|fais|fait|génère|générer|raccourcis|raccourcir|shorten|create|make|build|generate|add|nouveau|nouvelle)\b/i.test(prompt);

    // Si ce n'est PAS une commande de création, répondre en mode CHAT créatif et engageant
    if (!isExplicitCreation && mode === AiGenerationMode.AUTO) {
      return this.handleConversationalChat(lower, prompt, isEn);
    }

    // Sinon, génération d'actif concrète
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
      const hasUrl = /https?:\/\/[^\s]+/i.test(prompt);
      type = hasUrl ? 'link' : 'form';
    }

    if (type === 'form') {
      const isExam = lower.includes('examen') || lower.includes('test') || lower.includes('évaluation') || lower.includes('quiz') || lower.includes('exam');
      const isResto = lower.includes('restaurant') || lower.includes('repas') || lower.includes('menu') || lower.includes('café') || lower.includes('food') || lower.includes('plat');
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
          ? `🎉 Done! Your form "${title}" is ready with ${fields.length} optimized fields. You can share or embed it right away!`
          : `🎉 Et voilà ! Votre formulaire "${title}" est prêt avec ${fields.length} champs optimisés. Vous pouvez le partager immédiatement !`,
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
            ? '⚡ WiFi QR Code generated with instant WPA setup! Guests can scan to connect directly.'
            : '⚡ QR Code WiFi généré avec configuration WPA automatique ! Vos invités scannent et sont connectés.',
          data: {
            title: isEn ? 'Guest High-Speed WiFi Access' : 'Accès Réseau WiFi Invités',
            slug: `wifi-${randomSuffix}`,
            type: 'WIFI',
            content: 'WIFI:T:WPA;S:Blipzy-Guest-HighSpeed;P:blipzy2026;;',
            destinationUrl: null,
            isDynamic: false,
            foreground: '#0070F3',
            background: '#FFFFFF',
            dotStyle: 'ROUNDED',
            cornerStyle: 'ROUNDED',
          },
        };
      }

      const urlMatch = prompt.match(/https?:\/\/[^\s"'<>]+/i);
      const targetUrl = urlMatch ? urlMatch[0] : (isWa ? 'https://wa.me/22900000000?text=Hello' : 'https://blipzy-ecru.vercel.app');

      return {
        type: 'qr',
        summary: isEn
          ? `🚀 Dynamic QR Code created! You can edit its destination URL anytime without reprinting your flyers.`
          : `🚀 QR Code dynamique créé ! Vous pourrez modifier sa destination à tout moment sans réimprimer vos supports.`,
        data: {
          title: isEn ? 'Dynamic Campaign QR Code' : 'QR Code Campagne Blipzy',
          slug: `qr-${randomSuffix}`,
          type: isWa ? 'WHATSAPP' : 'URL',
          content: targetUrl,
          destinationUrl: targetUrl,
          isDynamic: true,
          foreground: '#0070F3',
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
        ? `🔥 Link shortened with sub-200ms edge speed and real-time tracking enabled!`
        : `🔥 Lien court généré avec redirection ultra-rapide (< 200 ms) et suivi des clics activé !`,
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

  /**
   * Réponses conversationnelles intelligentes, spirituelles et engageantes
   */
  private handleConversationalChat(lower: string, rawPrompt: string, isEn: boolean): AiGeneratedResponse {
    // 1. Salutations & Présentation
    if (
      lower.includes('bonjour') ||
      lower.includes('salut') ||
      lower.includes('coucou') ||
      lower.includes('hello') ||
      lower.includes('hi') ||
      lower.includes('hey')
    ) {
      return {
        type: 'chat',
        summary: isEn
          ? `Hey there! 👋 I'm **Blipzy AI**, your personal copilot for links, QR codes, secure files, and high-converting forms!\n\nWhat are you working on today? Looking to boost sales, share files safely, or need some creative growth ideas? I'm all ears!`
          : `Salut l'ami ! 👋 Je suis **Blipzy AI**, ton copilote tout-en-un pour tes liens, QR codes, fichiers protégés et formulaires !\n\nSur quoi tu travailles en ce moment ? Tu veux booster tes clics, protéger des documents confidentiels, ou tu as besoin d'idées marketing pour ton business ? Raconte-moi, je suis là pour toi !`,
      };
    }

    // 2. Questions sur son identité / Qui es-tu ?
    if (
      lower.includes('qui es-tu') ||
      lower.includes('tu es qui') ||
      lower.includes('qui t\'a créé') ||
      lower.includes('who are you') ||
      lower.includes('what are you')
    ) {
      return {
        type: 'chat',
        summary: isEn
          ? `I'm **Blipzy AI** — the brain behind the unified Blipzy engine! ⚡\n\nI can:\n- Chat with you, brainstorm digital strategy, and crack a joke.\n- Create smart short links with custom slugs in seconds.\n- Generate dynamic QR codes you can edit anytime without reprinting.\n- Set up interactive surveys or proctored anti-cheat exams.\n\nWhenever you want me to build something, just say "Create a link for..." or "Make a QR for..."!`
          : `Je suis **Blipzy AI** — le copilote intelligent de Blipzy ! ⚡\n\nMes super-pouvoirs :\n- Discuter avec toi, brainstormer sur ta stratégie digitale et t'apporter des idées fraîches.\n- Te créer des liens courts ultra-rapides (< 200 ms) avec slugs personnalisés.\n- Générer des QR codes dynamiques modifiables à distance sans réimprimer tes flyers.\n- Concevoir des formulaires percutants ou des examens surveillés anti-triche.\n\nQuand tu veux qu'on passe à l'action, dis-moi juste "Crée-moi un QR pour..." ou "Fais-moi un formulaire" !`,
      };
    }

    // 3. Demande d'idées marketing / croissance / restaurant / boutique WhatsApp
    if (
      lower.includes('idée') ||
      lower.includes('conseil') ||
      lower.includes('marketing') ||
      lower.includes('restaurant') ||
      lower.includes('vente') ||
      lower.includes('vendre') ||
      lower.includes('croissance') ||
      lower.includes('growth') ||
      lower.includes('client') ||
      lower.includes('traffic') ||
      lower.includes('business')
    ) {
      return {
        type: 'chat',
        summary: isEn
          ? `Love the entrepreneurial spirit! 💡 Here are 3 killer growth tactics you can implement right now with Blipzy:\n\n1. **The WhatsApp Turbo-Link:** Put a branded short link (like \`blipzy.link/menu-vip\`) in your Instagram bio or WhatsApp status with pre-filled order text. You'll track exactly who clicks and when.\n\n2. **Dynamic Packaging QR Code:** Print a dynamic QR on your flyers, stickers, or packaging. If you launch a weekend discount, update the destination in Blipzy in 2 clicks — zero reprint cost!\n\n3. **Quick Feedback Loop:** Set up a 3-question satisfaction form offering a promo code at the end. Customers love it, and you get valuable phone/WhatsApp numbers.\n\nWant me to build one of these for you? Just say the word!`
          : `J'adore cet esprit d'entrepreneur ! 💡 Voici 3 tactiques redoutables à déployer dès aujourd'hui avec Blipzy :\n\n1. **Le lien Turbo-WhatsApp :** Place un lien court personnalisé (du genre \`blipzy.link/menu-du-jour\`) en bio Insta ou sur tes statuts WhatsApp avec un texte de commande pré-rempli. Tu pourras voir exactement combien de personnes cliquent en direct !\n\n2. **Le QR Code dynamique sur packaging :** Imprime un QR code sur tes emballages ou flyers. Si ton offre change la semaine prochaine, tu modifies le lien dans Blipzy en 2 clics : zéro réimpression, zéro gaspillage !\n\n3. **Le mini-formulaire fidélité :** Crée un formulaire de 3 questions avec une note sur 5 et promets un avantage au client (ex: -10% ou boisson offerte). Tu récupères son contact et tu boostes tes retours.\n\nTu veux que je te prépare le lien court ou le QR code pour tester ça ? Dis-moi ce qui t'inspire !`,
      };
    }

    // 4. Questions sur Blipzy ou ses fonctionnalités
    if (
      lower.includes('blipzy') ||
      lower.includes('examen') ||
      lower.includes('anti-triche') ||
      lower.includes('exam') ||
      lower.includes('fichier') ||
      lower.includes('pin') ||
      lower.includes('mobile money') ||
      lower.includes('prix') ||
      lower.includes('tarif')
    ) {
      return {
        type: 'chat',
        summary: isEn
          ? `Blipzy is built to replace 4 separate tools with a single unified hub:\n\n- 🔗 **Short links:** Sub-200ms redirection worldwide.\n- 📱 **Dynamic QR codes:** Vector HD, editable destination anytime.\n- 🔒 **File transfer:** Up to 2GB with PIN protection & auto-destruction.\n- 📝 **Proctored Exams:** Fullscreen lock, tab-blur detection & countdown timer.\n- 💳 **Local & Global Payments:** MTN, Moov, Orange, Wave, and Cards!\n\nNeed help setting up any of these? Tell me what you'd like to test!`
          : `Blipzy remplace 4 abonnements logiciels dispersés par une seule onde unifiée :\n\n- 🔗 **Liens courts :** Redirection éclair en moins de 200 ms.\n- 📱 **QR Codes dynamiques :** Haute définition vectorielle, modifiables à distance sans réimprimer.\n- 🔒 **Fichiers protégés :** Jusqu'à 2 Go avec code PIN et expiration automatique.\n- 📝 **Mode Examen certifié :** Plein écran forcé, détection des sorties d'écran et minuteur strict anti-triche.\n- 💳 **Paiements souverains :** Mobile Money (MTN, Moov, Orange, Wave, Celtiis) et cartes bancaires.\n\nTu veux qu'on configure un de ces outils ensemble ? Demande-moi !`,
      };
    }

    // 5. Humour / Blague
    if (
      lower.includes('blague') ||
      lower.includes('joke') ||
      lower.includes('rigoler') ||
      lower.includes('drole') ||
      lower.includes('drôle') ||
      lower.includes('funny')
    ) {
      return {
        type: 'chat',
        summary: isEn
          ? `Haha, challenge accepted! 😄\n\nWhy did the dynamic QR code feel so relaxed during the major company rebranding?\n\nBecause it knew it wouldn't get thrown in the trash — its URL updates in the cloud while the static posters cry in the recycling bin! 📄🗑️\n\nReady to create something that never goes out of style?`
          : `Haha, défi accepté ! 😄\n\nPourquoi le QR code dynamique ne stresse jamais quand l'entreprise change de menu ?\n\nParce qu'il sait qu'il ne finira pas à la poubelle : son URL se met à jour dans le cloud pendant que les affiches statiques pleurent au recyclage ! 📄🗑️\n\nAlors, prêt à créer un signal qui ne prend jamais une ride ?`,
      };
    }

    // 6. Réponse par défaut riche et engageante
    return {
      type: 'chat',
      summary: isEn
        ? `I hear you loud and clear! 🚀 That's a great thought.\n\nOn Blipzy, everything starts with a signal: whether it's shortening a link, printing a smart dynamic QR, securing sensitive files, or launching an interactive quiz.\n\nWhenever you're ready, tell me: *"Create a short link for [url]"* or *"Build a customer survey"*, and I'll generate it on the spot!`
        : `Message bien reçu ! 🚀 C'est une excellente réflexion.\n\nSur Blipzy, chaque interaction est un signal : qu'il s'agisse de propulser un lien court ultra-rapide, d'imprimer un QR code dynamique, de protéger un fichier confidentiel avec code PIN, ou de lancer un formulaire interactif.\n\nQuand tu veux passer à la vitesse supérieure, dis-moi par exemple : *"Crée-moi un lien court pour [ton URL]"* ou *"Fais-moi un formulaire d'inscription"*, et je te le prépare en direct !`,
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
