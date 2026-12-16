import { httpFetch, IS_DESKTOP } from './platform';
import type { AiSettings, Guide, Step } from './types';

// Assistant de rédaction : reformule les étapes et propose titre et description.
// Trois moteurs gratuits ou au choix de l'utilisateur :
//  - Gemini Nano intégré à Chrome (Prompt API), local et gratuit ;
//  - Ollama sur l'ordinateur, local et gratuit ;
//  - une API compatible OpenAI avec la clé de l'utilisateur (le texte des étapes est alors envoyé à ce service).
// Seul le texte est envoyé, jamais les captures ; les valeurs masquées ne sont jamais enregistrées.

const SYSTEM_PROMPT = `Tu rédiges des guides pas à pas en français pour des utilisateurs non techniques.
Règles :
- Une phrase courte par étape, à l'impératif, en vouvoyant (« Cliquez sur… », « Saisissez… »).
- Garde les libellés de l'interface entre guillemets français « ».
- N'invente aucune information absente des étapes fournies.
- Ne mentionne jamais de mot de passe, d'adresse e-mail ou d'autre donnée personnelle.
- Réponds uniquement en JSON, sans texte autour.`;

export interface GuideSuggestion {
  title: string;
  description: string;
  steps: string[];
}

interface LanguageModelSession {
  prompt(input: string, options?: { responseConstraint?: object; signal?: AbortSignal }): Promise<string>;
  destroy(): void;
}

interface LanguageModelStatic {
  availability(options?: object): Promise<'unavailable' | 'downloadable' | 'downloading' | 'available'>;
  create(options?: object): Promise<LanguageModelSession>;
}

const LANGUAGE_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['fr'] }],
  expectedOutputs: [{ type: 'text', languages: ['fr'] }],
};

function chromeModel(): LanguageModelStatic | undefined {
  return (globalThis as { LanguageModel?: LanguageModelStatic }).LanguageModel;
}

export function isChromeAiSupported(): boolean {
  return !IS_DESKTOP && !!chromeModel();
}

export interface AiCheck {
  ok: boolean;
  message: string;
}

/** Vérifie que le moteur choisi répond. Peut lancer le téléchargement de Gemini Nano. */
export async function checkAi(ai: AiSettings, onProgress?: (ratio: number) => void): Promise<AiCheck> {
  try {
    switch (ai.provider) {
      case 'none':
        return { ok: false, message: 'Aucun assistant choisi.' };
      case 'chrome': {
        const lm = chromeModel();
        if (!lm) return { ok: false, message: "Ce navigateur ne propose pas Gemini Nano (Chrome 138 ou plus récent requis, pas Edge ni Opera pour l'instant)." };
        const status = await lm.availability(LANGUAGE_OPTIONS);
        if (status === 'unavailable') {
          return { ok: false, message: 'Gemini Nano n’est pas disponible sur cet ordinateur (il faut 22 Go libres, 16 Go de mémoire ou une carte graphique de plus de 4 Go).' };
        }
        const session = await lm.create({ ...LANGUAGE_OPTIONS, monitor: monitor(onProgress) });
        session.destroy();
        return { ok: true, message: 'Gemini Nano est prêt. Tout reste sur cet ordinateur.' };
      }
      case 'ollama': {
        const res = await httpFetch(`${trimSlash(ai.ollamaUrl)}/api/tags`, { method: 'GET' });
        if (!res.ok) return { ok: false, message: `Ollama a répondu avec l'erreur ${res.status}.` };
        const data = (await res.json()) as { models?: { name: string }[] };
        const names = (data.models ?? []).map((m) => m.name);
        const found = names.some((n) => n === ai.ollamaModel || n.split(':')[0] === ai.ollamaModel);
        if (!found) {
          return {
            ok: false,
            message: names.length
              ? `Ollama fonctionne, mais le modèle « ${ai.ollamaModel} » n'est pas installé. Modèles présents : ${names.join(', ')}.`
              : `Ollama fonctionne, mais aucun modèle n'est installé. Lancez « ollama pull ${ai.ollamaModel} ».`,
          };
        }
        return { ok: true, message: `Ollama est prêt avec « ${ai.ollamaModel} ». Tout reste sur cet ordinateur.` };
      }
      case 'openai': {
        if (!ai.apiKey.trim()) return { ok: false, message: 'Saisissez votre clé API.' };
        const text = await callOpenAi(ai, 'Réponds {"ok": true}', false);
        return text ? { ok: true, message: 'Le service répond.' } : { ok: false, message: 'Réponse vide du service.' };
      }
    }
  } catch (err) {
    return { ok: false, message: explainError(ai, err) };
  }
}

/** Reformule une étape. */
export async function rewriteStep(ai: AiSettings, guide: Guide, step: Step, index: number): Promise<string> {
  const input = `Guide : « ${guide.title} ».
Étape ${index + 1} à reformuler : ${JSON.stringify(stepContext(step))}
Réponds avec {"text": "la nouvelle phrase"}.`;
  const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] };
  const out = parseJson<{ text?: string }>(await ask(ai, input, schema));
  const text = out?.text?.trim();
  if (!text) throw new Error('Réponse inattendue de l’assistant.');
  return text;
}

/** Propose un titre, une description et une reformulation de toutes les étapes. */
export async function improveGuide(ai: AiSettings, guide: Guide, steps: Step[]): Promise<GuideSuggestion> {
  const input = `Voici un guide enregistré automatiquement.
Titre actuel : « ${guide.title} »
Description actuelle : « ${guide.description} »
Étapes (${steps.length}) : ${JSON.stringify(steps.map(stepContext))}

Propose :
- "title" : un titre court qui dit ce que le guide permet de faire (« Comment… » ou un verbe à l'infinitif) ;
- "description" : une ou deux phrases sur le but du guide ;
- "steps" : exactement ${steps.length} phrases, une par étape, dans le même ordre. Une étape vide doit rester une chaîne vide.`;
  const schema = {
    type: 'object',
    properties: {
      title: { type: 'string' },
      description: { type: 'string' },
      steps: { type: 'array', items: { type: 'string' }, minItems: steps.length, maxItems: steps.length },
    },
    required: ['title', 'description', 'steps'],
  };
  const out = parseJson<Partial<GuideSuggestion>>(await ask(ai, input, schema));
  if (!out || !Array.isArray(out.steps) || out.steps.length !== steps.length) {
    throw new Error("L'assistant n'a pas renvoyé le bon nombre d'étapes. Réessayez, ou utilisez un modèle plus grand.");
  }
  return {
    title: (out.title ?? guide.title).trim() || guide.title,
    description: (out.description ?? '').trim(),
    steps: out.steps.map((s, i) => (typeof s === 'string' && s.trim() ? s.trim() : steps[i].text)),
  };
}

// ---------- Moteurs ----------

function stepContext(step: Step) {
  let host = '';
  try {
    host = step.url ? new URL(step.url).hostname : '';
  } catch {
    host = '';
  }
  return {
    action: step.kind,
    texte: step.text,
    element: step.target?.label || undefined,
    page: step.pageTitle || undefined,
    site: host || undefined,
  };
}

async function ask(ai: AiSettings, input: string, schema: object): Promise<string> {
  switch (ai.provider) {
    case 'chrome': {
      const lm = chromeModel();
      if (!lm) throw new Error('Gemini Nano indisponible dans ce navigateur.');
      const session = await lm.create({ ...LANGUAGE_OPTIONS, initialPrompts: [{ role: 'system', content: SYSTEM_PROMPT }] });
      try {
        return await session.prompt(input, { responseConstraint: schema });
      } finally {
        session.destroy();
      }
    }
    case 'ollama': {
      const res = await httpFetch(`${trimSlash(ai.ollamaUrl)}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: ai.ollamaModel,
          stream: false,
          format: schema,
          options: { temperature: 0.3 },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: input },
          ],
        }),
      });
      if (!res.ok) throw new HttpError(res.status, await res.text().catch(() => ''));
      const data = (await res.json()) as { message?: { content?: string } };
      return data.message?.content ?? '';
    }
    case 'openai':
      return callOpenAi(ai, input, true);
    default:
      throw new Error('Choisissez un assistant dans les réglages.');
  }
}

async function callOpenAi(ai: AiSettings, input: string, json: boolean): Promise<string> {
  const res = await httpFetch(`${trimSlash(ai.apiUrl)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ai.apiKey.trim()}` },
    body: JSON.stringify({
      model: ai.apiModel,
      temperature: 0.3,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: input },
      ],
    }),
  });
  if (!res.ok) throw new HttpError(res.status, await res.text().catch(() => ''));
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? '';
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}`);
  }
}

function explainError(ai: AiSettings, err: unknown): string {
  if (err instanceof HttpError) {
    if (err.status === 401 || err.status === 403) {
      return ai.provider === 'ollama'
        ? 'Ollama refuse la connexion (403). Voir la note « Ollama » dans les réglages.'
        : 'Clé API refusée (erreur ' + err.status + ').';
    }
    if (err.status === 404) return 'Adresse ou modèle introuvable (erreur 404). Vérifiez l’adresse et le nom du modèle.';
    if (err.status === 429) return 'Trop de requêtes ou quota dépassé (erreur 429).';
    return `Le service a répondu avec l'erreur ${err.status}.`;
  }
  if (err instanceof TypeError && ai.provider === 'ollama') {
    return `Impossible de joindre Ollama à ${ai.ollamaUrl}. Vérifiez qu'il est lancé.`;
  }
  return err instanceof Error ? err.message : String(err);
}

export function aiErrorMessage(ai: AiSettings, err: unknown): string {
  return explainError(ai, err);
}

function monitor(onProgress?: (ratio: number) => void) {
  return (m: EventTarget) => {
    m.addEventListener('downloadprogress', (e) => onProgress?.((e as ProgressEvent & { loaded: number }).loaded));
  };
}

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/** Lit du JSON, même entouré de texte ou de balises ```json. */
function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T;
  } catch {
    const m = /\{[\s\S]*\}/.exec(text);
    if (!m) return undefined;
    try {
      return JSON.parse(m[0]) as T;
    } catch {
      return undefined;
    }
  }
}
