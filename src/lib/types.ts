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

export type ActionKind = 'navigate' | 'click' | 'type' | 'select' | 'key';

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
  /** Capture annotée (cercle + cadre, zones sensibles floutées). */
  image?: Blob;
  /** Capture sans annotation mais déjà floutée, gardée pour une future ré-annotation. */
  rawImage?: Blob;
  createdAt: number;
}

export interface RecordingState {
  recording: boolean;
  guideId?: string;
  windowId?: number;
  startedAt?: number;
}

export interface Settings {
  /** Masquer toutes les valeurs saisies, pas seulement les champs sensibles. */
  maskAllInputs: boolean;
  /** Couleur de l'annotation. */
  highlightColor: string;
}

export const DEFAULT_SETTINGS: Settings = {
  maskAllInputs: false,
  highlightColor: '#f97316',
};

/** Messages entre les différentes parties de l'extension. */
export type Message =
  | { type: 'action'; action: RecordedAction }
  | { type: 'get-state' }
  | { type: 'start-recording' }
  | { type: 'stop-recording' }
  | { type: 'state-changed'; state: RecordingState };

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
