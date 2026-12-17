/** Rectangle en pixels CSS, relatif au viewport de la page. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ElementRole =
  | 'button'
  | 'link'
  | 'checkbox'
  | 'radio'
  | 'textbox'
  | 'select'
  | 'tab'
  | 'menuitem'
  | 'option'
  | 'image'
  | 'generic';

/** Description de l'élément ciblé par une action, calculée par le content script. */
export interface TargetInfo {
  role: ElementRole;
  label: string;
  tag: string;
  rect: Rect;
  /** Pour une case à cocher : son état après le clic. */
  checked?: boolean;
}

export type ActionKind = 'navigate' | 'click' | 'type' | 'select' | 'key' | 'switch-tab' | 'manual';

/** Message envoyé par le content script au service worker pour chaque action. */
export interface RecordedAction {
  kind: ActionKind;
  url: string;
  pageTitle: string;
  viewport: { w: number; h: number; dpr: number };
  target?: TargetInfo;
  /** Point de clic en pixels CSS. */
  point?: { x: number; y: number };
  /** Valeur saisie ou option choisie ; déjà masquée si sensible. */
  value?: string;
  valueMasked?: boolean;
  /** Touche pressée (pour kind = key) ou « Enter » après une saisie. */
  key?: string;
  /** Zones à flouter (champs sensibles visibles). */
  maskRects: Rect[];
  /** Vrai si l'action complète le clic précédent sur le même champ (clic puis saisie). */
  mergeWithPrevious?: boolean;
}

export type AnnotationKind = 'arrow' | 'rect' | 'text' | 'blur';

/** Annotation dessinée sur une capture. Coordonnées en pixels de l'image brute. */
export interface Annotation {
  id: string;
  kind: AnnotationKind;
  /** Pour arrow : point de départ ; pour rect / blur / text : coin haut-gauche. */
  x: number;
  y: number;
  /** Pour arrow : point d'arrivée (pointe) ; pour rect / blur : coin opposé. */
  x2: number;
  y2: number;
  color: string;
  text?: string;
}

export interface Guide {
  id: string;
  title: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  stepCount: number;
}

export interface Step {
  id: string;
  guideId: string;
  order: number;
  kind: ActionKind;
  text: string;
  url: string;
  /** Adresse affichée dans le guide : absente = url d'origine, chaîne vide = adresse masquée. */
  displayUrl?: string;
  pageTitle: string;
  target?: TargetInfo;
  point?: { x: number; y: number };
  viewport: { w: number; h: number; dpr: number };
  /** Capture finale (annotée, recadrée), utilisée par l'éditeur et les exports. */
  image?: Blob;
  /** Capture sans annotation mais déjà floutée : base de l'éditeur de captures. */
  rawImage?: Blob;
  /** Onglet où l'action a eu lieu (usage interne pendant l'enregistrement). */
  tabId?: number;
  /** Cercle automatique sur le point cliqué ; vrai par défaut. */
  autoHighlight?: boolean;
  /** Cadre automatique autour de l'élément cliqué ; vrai par défaut. */
  highlightFrame?: boolean;
  /** Annotations ajoutées dans l'éditeur, en pixels de rawImage. */
  annotations?: Annotation[];
  /** Recadrage, en pixels de rawImage. */
  crop?: Rect;
  createdAt: number;
}

export interface RecordingState {
  recording: boolean;
  guideId?: string;
  windowId?: number;
  /** Onglet suivi en mode « un seul onglet ». */
  tabId?: number;
  /** Vrai si l'enregistrement suit tous les onglets. */
  multiTab?: boolean;
  startedAt?: number;
}

export interface Settings {
  /** Masquer toutes les valeurs saisies, pas seulement les champs sensibles. */
  maskAllInputs: boolean;
  /** Couleur de l'annotation. */
  highlightColor: string;
  /** Suivre plusieurs onglets pendant l'enregistrement. */
  multiTab: boolean;
  /** Assistant de rédaction (IA). */
  ai: AiSettings;
}

export type AiProvider = 'none' | 'chrome' | 'ollama' | 'openai';

export interface AiSettings {
  provider: AiProvider;
  ollamaUrl: string;
  ollamaModel: string;
  /** API compatible OpenAI (OpenAI, Mistral, Groq, OpenRouter, LM Studio…). */
  apiUrl: string;
  apiKey: string;
  apiModel: string;
}

export const DEFAULT_SETTINGS: Settings = {
  maskAllInputs: false,
  highlightColor: '#f97316',
  multiTab: false,
  ai: {
    provider: 'none',
    ollamaUrl: 'http://localhost:11434',
    ollamaModel: 'llama3.2',
    apiUrl: 'https://api.openai.com/v1',
    apiKey: '',
    apiModel: 'gpt-4o-mini',
  },
};

/** Messages entre les différentes parties de l'extension. */
export type Message =
  | { type: 'action'; action: RecordedAction }
  | { type: 'get-state' }
  | { type: 'start-recording'; multiTab?: boolean }
  | { type: 'stop-recording' }
  | { type: 'state-changed'; state: RecordingState }
  | { type: 'is-top-frame' };

/** Adresse à afficher pour une étape de navigation ('' si masquée ou sans objet). */
export function shownUrl(step: Pick<Step, 'kind' | 'url' | 'displayUrl'>): string {
  if (step.kind !== 'navigate') return '';
  return (step.displayUrl ?? step.url).trim();
}

/** Adresse sans paramètres ni ancre : https://www.site.fr/chemin */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + (u.pathname === '/' ? '' : u.pathname);
  } catch {
    return url.split(/[?#]/)[0];
  }
}
