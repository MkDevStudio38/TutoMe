import { canvasToBlob, dataUrlToBitmap, maskedCanvas, renderAnnotated } from './lib/annotate';
import { getSteps, putGuide, putStep, touchGuide } from './lib/db';
import { newId } from './lib/id';
import { describeAction } from './lib/stepText';
import { DEFAULT_SETTINGS, type Message, type RecordedAction, type RecordingState, type Settings, type Step } from './lib/types';

// Service worker : pilote l'enregistrement, prend les captures d'écran, les annote et les stocke.

const STATE_KEY = 'recordingState';
/** Chrome limite captureVisibleTab à 2 appels par seconde. */
const MIN_CAPTURE_INTERVAL_MS = 550;
/** Délai pendant lequel un chargement de page est considéré comme la suite d'un clic. */
const CLICK_NAVIGATION_WINDOW_MS = 10_000;
/** Délai maximal pour fusionner un clic dans un champ et la saisie qui suit. */
const MERGE_WINDOW_MS = 120_000;

let lastCaptureAt = 0;
/** Dernière action reçue (en mémoire), pour écarter sans capture un chargement de page dû à un clic. */
let lastReceived: { kind: string; at: number; url: string } | null = null;
/** File des captures, séparée du traitement pour que chaque capture parte au plus tôt. */
let captureQueue: Promise<unknown> = Promise.resolve();
/** Au-delà de ce délai, la page a pu bouger : on ne pixelise plus les zones relevées au moment de l'action
 *  (les champs sensibles restent floutés directement dans la page par le content script). */
const MASK_RECT_MAX_DELAY_MS = 250;

interface Shot {
  dataUrl?: string;
  delay: number;
}

function captureSoon(windowId: number): Promise<Shot> {
  const receivedAt = Date.now();
  const run = captureQueue.then(async (): Promise<Shot> => {
    const wait = lastCaptureAt + MIN_CAPTURE_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCaptureAt = Date.now();
    const delay = Date.now() - receivedAt;
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      return { dataUrl, delay };
    } catch (err) {
      console.warn('[Scribe libre] capture impossible', err);
      return { delay };
    }
  });
  captureQueue = run.catch(() => {});
  return run;
}
/** File d'attente : les actions sont traitées une par une, dans l'ordre. */
let queue: Promise<unknown> = Promise.resolve();

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch((err) => console.warn('[Scribe libre]', err));
  return run;
}

// ---------- État ----------

async function getState(): Promise<RecordingState> {
  const { [STATE_KEY]: state } = await chrome.storage.session.get(STATE_KEY);
  return (state as RecordingState | undefined) ?? { recording: false };
}

async function setState(state: RecordingState) {
  await chrome.storage.session.set({ [STATE_KEY]: state });
  await updateBadge(state);
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.id === undefined) continue;
    chrome.tabs.sendMessage(tab.id, { type: 'state-changed', state } satisfies Message).catch(() => {});
  }
  chrome.runtime.sendMessage({ type: 'state-changed', state } satisfies Message).catch(() => {});
}

async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings as Partial<Settings> | undefined) };
}

async function updateBadge(state: RecordingState) {
  await chrome.action.setBadgeText({ text: state.recording ? 'REC' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  await chrome.action.setTitle({ title: state.recording ? 'Scribe libre : enregistrement en cours' : 'Scribe libre' });
}

// ---------- Démarrage / arrêt ----------

function frenchDate(d = new Date()): string {
  return d.toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
}

function isCapturable(url?: string): boolean {
  return !!url && /^(https?|file):/.test(url);
}

async function startRecording(): Promise<RecordingState> {
  const current = await getState();
  if (current.recording) return current;

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const now = Date.now();
  const guideId = newId();
  await putGuide({
    id: guideId,
    title: tab?.title ? `Guide : ${tab.title}` : `Guide du ${frenchDate()}`,
    description: '',
    createdAt: now,
    updatedAt: now,
    stepCount: 0,
  });
  const state: RecordingState = { recording: true, guideId, windowId: tab?.windowId, startedAt: now };
  await setState(state);

  // Première étape : la page de départ.
  if (tab && isCapturable(tab.url)) {
    const action: RecordedAction = {
      kind: 'navigate',
      url: tab.url!,
      pageTitle: tab.title ?? '',
      viewport: { w: tab.width ?? 0, h: tab.height ?? 0, dpr: 1 },
      maskRects: [],
    };
    const shot = captureSoon(tab.windowId);
    enqueue(() => recordAction(state, action, shot));
  }
  return state;
}

async function stopRecording(): Promise<RecordingState> {
  const current = await getState();
  if (!current.recording) return current;
  await setState({ recording: false });
  // On attend la fin des captures en cours avant d'ouvrir l'éditeur.
  await enqueue(async () => {});
  if (current.guideId) {
    await touchGuide(current.guideId);
    await chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html#/guide/${current.guideId}`) });
  }
  return { recording: false };
}

// ---------- Capture ----------

async function recordAction(state: RecordingState, action: RecordedAction, shotPromise: Promise<Shot>) {
  if (!state.guideId) return;
  const guideId = state.guideId;
  const settings = await getSettings();
  const steps = await getSteps(guideId);
  const last = steps[steps.length - 1];

  if (action.kind === 'navigate' && last) {
    // Un chargement de page juste après un clic est la conséquence de ce clic : pas de nouvelle étape.
    const sameUrl = last.url === action.url;
    const followsClick = last.kind === 'click' && Date.now() - last.createdAt < CLICK_NAVIGATION_WINDOW_MS;
    const recent = Date.now() - last.createdAt < CLICK_NAVIGATION_WINDOW_MS;
    // Après une saisie validée par Entrée, ou une redirection juste après un chargement, idem.
    const followsKey = recent && (last.kind === 'type' || last.kind === 'key');
    const followsRedirect = last.kind === 'navigate' && Date.now() - last.createdAt < 3_000;
    const followsKeyOrRedirect = followsKey || followsRedirect;
    if (sameUrl || followsClick || followsKeyOrRedirect) return;
  }

  const shot = await shotPromise;
  if (!shot.dataUrl) return;
  const bitmap = await dataUrlToBitmap(shot.dataUrl);
  const scale = action.viewport.w > 0 ? bitmap.width / action.viewport.w : action.viewport.dpr || 1;
  const maskRects = shot.delay <= MASK_RECT_MAX_DELAY_MS ? action.maskRects : [];
  const base = maskedCanvas(bitmap, maskRects, scale);
  bitmap.close();

  const merge =
    action.mergeWithPrevious &&
    last &&
    last.kind === 'click' &&
    last.url === action.url &&
    Date.now() - last.createdAt < MERGE_WINDOW_MS;

  const point = merge ? last.point : action.point;
  const image = await renderAnnotated(base, {
    scale,
    point,
    targetRect: action.target?.rect,
    maskRects,
    color: settings.highlightColor,
  });
  const rawImage = await canvasToBlob(base);

  const step: Step = merge
    ? { ...last, kind: action.kind, text: describeAction(action), target: action.target ?? last.target, image, rawImage }
    : {
        id: newId(),
        guideId,
        order: (last?.order ?? 0) + 1,
        kind: action.kind,
        text: describeAction(action),
        url: action.url,
        pageTitle: action.pageTitle,
        target: action.target,
        point: action.point,
        viewport: action.viewport,
        image,
        rawImage,
        createdAt: Date.now(),
      };
  await putStep(step);
  await touchGuide(guideId);
}

function isConsequenceOf(prev: { kind: string; at: number; url: string }, url: string): boolean {
  const age = Date.now() - prev.at;
  if (prev.url === url) return true;
  if (prev.kind === 'navigate') return age < 3_000;
  return age < CLICK_NAVIGATION_WINDOW_MS && prev.kind !== 'select';
}

// ---------- Messages ----------

chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse) => {
  switch (msg.type) {
    case 'get-state':
      getState().then(sendResponse);
      return true;
    case 'start-recording':
      startRecording().then(sendResponse);
      return true;
    case 'stop-recording':
      stopRecording().then(sendResponse);
      return true;
    case 'action': {
      const tab = sender.tab;
      if (!tab || !tab.active || tab.windowId === undefined) return false;
      const windowId = tab.windowId;
      getState().then((state) => {
        if (!state.recording) return;
        const action = msg.action;
        const prev = lastReceived;
        lastReceived = { kind: action.kind, at: Date.now(), url: action.url };
        if (action.kind === 'navigate' && prev && isConsequenceOf(prev, action.url)) return;
        const shot = captureSoon(windowId);
        enqueue(() => recordAction(state, action, shot));
      });
      return false;
    }
    default:
      return false;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-recording') return;
  const state = await getState();
  if (state.recording) await stopRecording();
  else await startRecording();
});

chrome.runtime.onStartup.addListener(async () => updateBadge(await getState()));
chrome.runtime.onInstalled.addListener(async () => updateBadge(await getState()));
