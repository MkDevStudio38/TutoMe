import { canvasToBlob, dataUrlToBitmap, maskedCanvas, renderStepImage } from './lib/annotate';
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
interface Received {
  kind: string;
  at: number;
  url: string;
  tabId: number;
}
let lastReceived: Received | null = null;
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
      console.warn('[TutoMe] capture impossible', err);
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
  queue = run.catch((err) => console.warn('[TutoMe]', err));
  return run;
}

// ---------- État ----------

/** Copie en mémoire de l'état, pour lancer la capture sans attendre le stockage. */
let cachedState: RecordingState | null = null;

async function getState(): Promise<RecordingState> {
  if (cachedState) return cachedState;
  const { [STATE_KEY]: state } = await chrome.storage.session.get(STATE_KEY);
  cachedState = (state as RecordingState | undefined) ?? { recording: false };
  return cachedState;
}

async function setState(state: RecordingState) {
  cachedState = state;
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
  await chrome.action.setTitle({ title: state.recording ? 'TutoMe : enregistrement en cours' : 'TutoMe' });
}

// ---------- Démarrage / arrêt ----------

function frenchDate(d = new Date()): string {
  return d.toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
}

function isCapturable(url?: string): boolean {
  return !!url && /^(https?|file):/.test(url);
}

async function startRecording(multiTab?: boolean): Promise<RecordingState> {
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
  const follow = multiTab ?? (await getSettings()).multiTab;
  const state: RecordingState = { recording: true, guideId, windowId: tab?.windowId, tabId: tab?.id, multiTab: follow, startedAt: now };
  lastReceived = null;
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
    lastReceived = { kind: 'navigate', at: Date.now(), url: tab.url!, tabId: tab.id ?? -1 };
    enqueue(() => recordAction(state, action, shot, tab.id ?? -1));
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

async function recordAction(state: RecordingState, action: RecordedAction, shotPromise: Promise<Shot>, tabId: number) {
  if (!state.guideId) return;
  const guideId = state.guideId;
  const settings = await getSettings();
  const steps = await getSteps(guideId);
  const last = steps[steps.length - 1];

  const sameTab = !last || last.tabId === undefined || last.tabId === tabId;
  if (action.kind === 'navigate' && last && sameTab) {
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
  const merge =
    action.mergeWithPrevious &&
    last &&
    last.kind === 'click' &&
    sameTab &&
    last.url === action.url &&
    Date.now() - last.createdAt < MERGE_WINDOW_MS;
  const point = merge ? last.point : action.point;

  let image: Blob | undefined;
  let rawImage: Blob | undefined;
  let scale = 1;
  if (shot.dataUrl) {
    const bitmap = await dataUrlToBitmap(shot.dataUrl);
    scale = action.viewport.w > 0 ? bitmap.width / action.viewport.w : action.viewport.dpr || 1;
    const maskRects = shot.delay <= MASK_RECT_MAX_DELAY_MS ? action.maskRects : [];
    const base = maskedCanvas(bitmap, maskRects, scale);
    bitmap.close();
    rawImage = await canvasToBlob(base);
    const rawBitmap = await createImageBitmap(rawImage);
    image = await renderStepImage(rawBitmap, {
      scale,
      point,
      targetRect: action.target?.rect,
      autoHighlight: true,
      color: settings.highlightColor,
      annotations: [],
    });
    rawBitmap.close();
  } else if (action.kind === 'navigate' || action.kind === 'switch-tab') {
    return;
  }
  // Sans capture (par exemple un lien qui ouvre un nouvel onglet avant la capture), l'étape
  // est gardée avec son texte : une capture pourra être ajoutée dans l'éditeur.

  const step: Step = merge
    ? {
        ...last,
        kind: action.kind,
        text: describeAction(action),
        target: action.target ?? last.target,
        image: image ?? last.image,
        rawImage: rawImage ?? last.rawImage,
      }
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
        tabId,
        createdAt: Date.now(),
      };
  await putStep(step);
  await touchGuide(guideId);
}

function isConsequenceOf(prev: Received, url: string, tabId: number): boolean {
  const age = Date.now() - prev.at;
  // Dans un autre onglet (mode plusieurs onglets), un chargement de page est une nouvelle étape.
  if (prev.tabId !== tabId) return false;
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
      startRecording(msg.multiTab).then(sendResponse);
      return true;
    case 'stop-recording':
      stopRecording().then(sendResponse);
      return true;
    case 'action': {
      const tab = sender.tab;
      if (!tab || tab.id === undefined || !tab.active || tab.windowId === undefined) return false;
      const windowId = tab.windowId;
      const tabId = tab.id;
      const handle = (state: RecordingState) => {
        if (!state.recording) return;
        // Mode « un seul onglet » : on ignore les autres onglets.
        if (!state.multiTab && state.tabId !== undefined && tabId !== state.tabId) return;
        const action = msg.action;
        // Un changement de page n'a de sens que pour la page principale, pas pour une iframe.
        if (action.kind === 'navigate' && sender.frameId) return;
        const prev = lastReceived;
        lastReceived = { kind: action.kind, at: Date.now(), url: action.url, tabId };
        if (action.kind === 'navigate' && prev && isConsequenceOf(prev, action.url, tabId)) return;
        const shot = captureSoon(windowId);
        enqueue(() => recordAction(state, action, shot, tabId));
      };
      if (cachedState) handle(cachedState);
      else getState().then(handle);
      return false;
    }
    default:
      return false;
  }
});

// Mode « plusieurs onglets » : passer à un autre onglet déjà chargé devient une étape.
chrome.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
  const state = await getState();
  if (!state.recording || !state.multiTab) return;
  // Laisse au navigateur le temps d'afficher l'onglet avant la capture.
  await new Promise((r) => setTimeout(r, 300));
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || !tab.active || tab.status !== 'complete' || !isCapturable(tab.url)) return;
  const prev = lastReceived;
  if (prev && prev.tabId === tabId) return;
  lastReceived = { kind: 'switch-tab', at: Date.now(), url: tab.url!, tabId };
  const action: RecordedAction = {
    kind: 'switch-tab',
    url: tab.url!,
    pageTitle: tab.title ?? '',
    viewport: { w: tab.width ?? 0, h: tab.height ?? 0, dpr: 1 },
    maskRects: [],
  };
  const shot = captureSoon(windowId);
  enqueue(() => recordAction(state, action, shot, tabId));
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-recording') return;
  const state = await getState();
  if (state.recording) await stopRecording();
  else await startRecording();
});

chrome.runtime.onStartup.addListener(async () => updateBadge(await getState()));
chrome.runtime.onInstalled.addListener(async () => updateBadge(await getState()));
