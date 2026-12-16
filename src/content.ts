import type { ElementRole, Message, RecordedAction, Rect, TargetInfo } from './lib/types';

// Content script : observe les actions de l'utilisateur pendant un enregistrement et les
// transmet au service worker, qui prend les captures d'écran. Ne fait rien hors enregistrement.

let recording = false;
let maskAllInputs = false;

/** Dernier champ cliqué : une saisie qui suit complète cette étape au lieu d'en créer une nouvelle. */
let lastClickedField: Element | null = null;
/** Clic dans un champ, mis en attente : si une saisie suit, seule la saisie devient une étape
 *  (une seule capture au lieu de deux, Chrome limitant les captures à 2 par seconde). */
let pendingFieldClick: { el: Element; target: TargetInfo; point: { x: number; y: number } } | null = null;
/** Dernière valeur envoyée par champ, pour éviter les doublons Entrée / change. */
const sentValues = new WeakMap<Element, string>();

const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'select',
  'textarea',
  'summary',
  'label',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="option"]',
  '[role="switch"]',
  '[role="treeitem"]',
  '[contenteditable="true"]',
  '[onclick]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', '']);

function send(message: Message) {
  try {
    chrome.runtime.sendMessage(message).catch(() => {});
  } catch {
    // Extension rechargée : ce content script est orphelin.
    recording = false;
  }
}

// ---------- Floutage en direct pendant l'enregistrement ----------
// Les captures peuvent être prises un peu après l'action (Chrome limite leur fréquence) : les
// champs sensibles sont donc floutés directement dans la page tant que l'enregistrement dure.

const MASK_ATTR = 'data-scribe-libre-mask';
const STYLE_ID = 'scribe-libre-mask-style';
let maskObserver: MutationObserver | null = null;
let rescanTimer: number | undefined;

function maskCss(): string {
  const all = maskAllInputs ? ', input:not([type]), input[type=text], input[type=search], input[type=url], input[type=number], textarea' : '';
  return `[${MASK_ATTR}], input[type=password], input[type=email], input[type=tel], [data-private], [data-scribe-mask]${all} {
  filter: blur(5px) !important; -webkit-text-security: disc !important; }`;
}

function tagSensitiveFields() {
  document.querySelectorAll('input, textarea').forEach((el) => {
    if (isSensitive(el)) el.setAttribute(MASK_ATTR, '');
  });
}

function applyLiveMask() {
  let style = document.getElementById(STYLE_ID);
  if (!recording) {
    style?.remove();
    maskObserver?.disconnect();
    maskObserver = null;
    document.querySelectorAll(`[${MASK_ATTR}]`).forEach((el) => el.removeAttribute(MASK_ATTR));
    return;
  }
  if (!style) {
    style = document.createElement('style');
    style.id = STYLE_ID;
    (document.head ?? document.documentElement).append(style);
  }
  style.textContent = maskCss();
  tagSensitiveFields();
  if (!maskObserver) {
    maskObserver = new MutationObserver(() => {
      clearTimeout(rescanTimer);
      rescanTimer = window.setTimeout(tagSensitiveFields, 200);
    });
    maskObserver.observe(document.documentElement, { childList: true, subtree: true });
  }
}

function init() {
  chrome.runtime
    .sendMessage({ type: 'get-state' } satisfies Message)
    .then((state) => {
      recording = !!state?.recording;
      applyLiveMask();
      if (recording) emit({ kind: 'navigate' });
    })
    .catch(() => {});

  chrome.storage.local.get('settings').then(({ settings }) => {
    maskAllInputs = !!(settings as { maskAllInputs?: boolean } | undefined)?.maskAllInputs;
    applyLiveMask();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) {
      maskAllInputs = !!(changes.settings.newValue as { maskAllInputs?: boolean } | undefined)?.maskAllInputs;
      applyLiveMask();
    }
  });

  chrome.runtime.onMessage.addListener((msg: Message) => {
    if (msg.type === 'state-changed') {
      recording = msg.state.recording;
      lastClickedField = null;
      applyLiveMask();
    }
  });

  window.addEventListener('pagehide', () => recording && flushPendingClick());
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('change', onChange, true);
  window.addEventListener('keydown', onKeyDown, true);
}

// ---------- Événements ----------

function onPointerDown(e: PointerEvent) {
  if (!recording || !e.isTrusted || e.button !== 0) return;
  const raw = e.target instanceof Element ? e.target : null;
  if (!raw) return;
  const el = resolveTarget(raw);

  // Le champ qui perd le focus n'émettra « change » qu'après ce clic : on envoie sa saisie
  // maintenant pour garder les étapes dans l'ordre.
  const active = document.activeElement;
  if (active && active !== el && isTextField(active)) sendTyping(active as HTMLInputElement | HTMLTextAreaElement);
  flushPendingClick(el);

  const target = describeTarget(el);

  if (target.role === 'textbox' || target.role === 'select') {
    lastClickedField = el;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (!sentValues.has(el)) sentValues.set(el, el.value);
    }
  } else {
    lastClickedField = null;
  }

  // Un clic sur une liste déroulante native n'est pas une étape utile : le choix (change) le sera.
  if (el instanceof HTMLSelectElement) return;

  const point = { x: e.clientX, y: e.clientY };
  if (isTextField(el)) {
    pendingFieldClick = { el, target, point };
    return;
  }
  emit({ kind: 'click', target, point });
}

function onChange(e: Event) {
  if (!recording || !e.isTrusted) return;
  const el = e.target;
  if (el instanceof HTMLSelectElement) {
    const option = el.selectedOptions[0];
    emit({
      kind: 'select',
      target: describeTarget(el),
      value: option ? option.label || option.text : el.value,
      mergeWithPrevious: lastClickedField === el,
    });
    lastClickedField = null;
    return;
  }
  if (isTextField(el)) {
    sendTyping(el as HTMLInputElement | HTMLTextAreaElement);
  }
}

function onKeyDown(e: KeyboardEvent) {
  if (!recording || !e.isTrusted || e.key !== 'Enter' || e.isComposing) return;
  const el = e.target;
  if (el instanceof HTMLInputElement && isTextField(el)) {
    if (!sendTyping(el, 'Enter')) emit({ kind: 'key', key: 'Enter', target: describeTarget(el) });
  }
}

/** Envoie une étape de saisie si la valeur a changé. Renvoie faux si rien n'a été envoyé. */
function sendTyping(el: HTMLInputElement | HTMLTextAreaElement, key?: string): boolean {
  const previous = sentValues.get(el);
  if (previous === el.value) return false;
  sentValues.set(el, el.value);
  const masked = maskAllInputs || isSensitive(el);
  const clicked = pendingFieldClick?.el === el ? pendingFieldClick : null;
  if (clicked) pendingFieldClick = null;
  emit({
    kind: 'type',
    target: describeTarget(el),
    point: clicked?.point,
    value: masked ? '' : el.value,
    valueMasked: masked && el.value.length > 0,
    key,
    mergeWithPrevious: !clicked && lastClickedField === el,
  });
  lastClickedField = null;
  return true;
}

/** Un clic dans un champ sans saisie derrière reste une étape « Cliquez dans le champ ». */
function flushPendingClick(except?: Element) {
  if (!pendingFieldClick || pendingFieldClick.el === except) return;
  const { target, point } = pendingFieldClick;
  pendingFieldClick = null;
  emit({ kind: 'click', target, point });
}

function emit(partial: Omit<RecordedAction, 'url' | 'pageTitle' | 'viewport' | 'maskRects'>) {
  const action: RecordedAction = {
    ...partial,
    url: location.href,
    pageTitle: document.title,
    viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
    maskRects: collectMaskRects(),
  };
  send({ type: 'action', action });
}

// ---------- Description des éléments ----------

function resolveTarget(el: Element): Element {
  const interactive = el.closest(INTERACTIVE_SELECTOR) ?? el;
  // Un <label> désigne son champ : on décrit le champ (case à cocher, bouton radio…).
  if (interactive instanceof HTMLLabelElement && interactive.control) return interactive.control;
  return interactive;
}

function roleOf(el: Element): ElementRole {
  const aria = el.getAttribute('role');
  if (aria) {
    if (aria === 'switch' || aria === 'menuitemcheckbox') return 'checkbox';
    if (aria === 'menuitemradio') return 'radio';
    if (['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'option', 'textbox'].includes(aria)) {
      return aria as ElementRole;
    }
    if (aria === 'combobox' || aria === 'searchbox') return 'textbox';
  }
  if (el instanceof HTMLAnchorElement) return 'link';
  if (el instanceof HTMLButtonElement || el.tagName === 'SUMMARY') return 'button';
  if (el instanceof HTMLSelectElement) return 'select';
  if (el instanceof HTMLTextAreaElement) return 'textbox';
  if (el instanceof HTMLInputElement) {
    const t = el.type;
    if (t === 'checkbox') return 'checkbox';
    if (t === 'radio') return 'radio';
    if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button';
    return 'textbox';
  }
  if (el instanceof HTMLElement && el.isContentEditable) return 'textbox';
  if (el instanceof HTMLImageElement || el instanceof SVGElement) return 'image';
  return 'generic';
}

function describeTarget(el: Element): TargetInfo {
  const r = el.getBoundingClientRect();
  const role = roleOf(el);
  const info: TargetInfo = {
    role,
    label: accessibleName(el, role),
    tag: el.tagName.toLowerCase(),
    rect: { x: r.left, y: r.top, w: r.width, h: r.height },
  };
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    // Au pointerdown, l'état n'a pas encore changé : on décrit l'état qui suivra le clic.
    info.checked = el.type === 'radio' ? true : !el.checked;
  } else if (role === 'checkbox') {
    info.checked = el.getAttribute('aria-checked') !== 'true';
  }
  return info;
}

function clean(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

function accessibleName(el: Element, role: ElementRole): string {
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = clean(
      labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' '),
    );
    if (text) return text;
  }

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const labels = el.labels ? Array.from(el.labels) : [];
    const fromLabel = clean(labels.map((l) => l.textContent).join(' '));
    if (fromLabel) return fromLabel;
    if (el instanceof HTMLInputElement && ['button', 'submit', 'reset'].includes(el.type) && el.value) {
      return clean(el.value);
    }
    if (el instanceof HTMLInputElement && el.type === 'image' && el.alt) return clean(el.alt);
    const placeholder = clean(el.getAttribute('placeholder'));
    if (placeholder) return placeholder;
  }

  if (role !== 'textbox') {
    const text = clean((el as HTMLElement).innerText ?? el.textContent);
    if (text && text.length <= 80) return text;
    if (text) return `${text.slice(0, 77)}…`;
    const img = el.querySelector('img[alt]');
    const alt = clean(img?.getAttribute('alt'));
    if (alt) return alt;
  }

  const title = clean(el.getAttribute('title'));
  if (title) return title;
  if (el instanceof HTMLImageElement && el.alt) return clean(el.alt);
  const name = clean(el.getAttribute('name'));
  if (name && name.length < 40) return name;
  return '';
}

// ---------- Masquage des données sensibles ----------

const SENSITIVE_AUTOCOMPLETE = /(cc-|password|email|tel|one-time-code|bday|street-address|postal-code)/i;
const SENSITIVE_NAME = /(pass|pwd|mdp|secret|token|card|carte|cvc|cvv|cb_|iban|bic|ssn|secu|otp|pin)/i;

function isTextField(el: EventTarget | null): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type);
}

function isSensitive(el: Element): boolean {
  if (el.closest('[data-private], [data-scribe-mask]')) return true;
  if (el instanceof HTMLInputElement) {
    if (['password', 'email', 'tel'].includes(el.type)) return true;
    if (SENSITIVE_AUTOCOMPLETE.test(el.autocomplete)) return true;
    if (SENSITIVE_NAME.test(`${el.name} ${el.id}`)) return true;
  }
  return false;
}

function collectMaskRects(): Rect[] {
  const rects: Rect[] = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const push = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    if (r.bottom < 0 || r.right < 0 || r.top > vh || r.left > vw) return;
    rects.push({ x: r.left, y: r.top, w: r.width, h: r.height });
  };
  document.querySelectorAll('[data-private], [data-scribe-mask]').forEach(push);
  document.querySelectorAll('input, textarea').forEach((el) => {
    if (!isTextField(el)) return;
    const field = el as HTMLInputElement | HTMLTextAreaElement;
    if (!field.value) return;
    if (maskAllInputs || isSensitive(field)) push(field);
  });
  return rects;
}

init();
