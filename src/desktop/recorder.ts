import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { renderStepImage } from '../lib/annotate';
import { getSteps, putGuide, putStep, touchGuide } from '../lib/db';
import { newId } from '../lib/id';
import { loadSettings } from '../lib/settings';
import type { Step } from '../lib/types';

// Enregistrement côté interface : reçoit les clics et saisies capturés par Rust et crée les étapes.

interface ClickPayload {
  image: string;
  width: number;
  height: number;
  scale: number;
  x: number;
  y: number;
  title: string;
  app: string;
  at: number;
}

interface TypedPayload {
  enter: boolean;
  title: string;
  app: string;
  at: number;
}

const GUIDE_KEY = 'tutome:recordingGuide';
let queue: Promise<unknown> = Promise.resolve();
const enqueue = (task: () => Promise<unknown>) => (queue = queue.then(task, task).catch((e) => console.warn('[TutoMe]', e)));

type Listener = (recording: boolean) => void;
const listeners = new Set<Listener>();
export function onRecordingChange(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let onError: (msg: string) => void = (msg) => alertFallback(msg);
export function setErrorHandler(fn: (msg: string) => void) {
  onError = fn;
}
function alertFallback(msg: string) {
  console.warn('[TutoMe]', msg);
}

function shorten(s: string, max = 60): string {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Nom lisible de la fenêtre : titre, sinon nom de l'application. */
function windowName(title: string, app: string): string {
  const t = shorten(title);
  const a = shorten(app.replace(/\.(exe|app)$/i, ''), 40);
  if (t && a && !t.toLowerCase().includes(a.toLowerCase())) return `« ${t} » (${a})`;
  if (t) return `« ${t} »`;
  if (a) return `« ${a} »`;
  return '';
}

export async function startRecording(): Promise<void> {
  const now = Date.now();
  const id = newId();
  const date = new Date().toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  await putGuide({ id, title: `Guide du ${date}`, description: '', createdAt: now, updatedAt: now, stepCount: 0 });
  localStorage.setItem(GUIDE_KEY, id);
  try {
    await invoke('start_recording');
  } catch (err) {
    localStorage.removeItem(GUIDE_KEY);
    onError(String(err));
  }
}

export async function stopRecording(): Promise<void> {
  await invoke('stop_recording');
}

async function base64ToBitmap(b64: string): Promise<{ blob: Blob; bitmap: ImageBitmap }> {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'image/jpeg' });
  return { blob, bitmap: await createImageBitmap(blob) };
}

async function handleClick(p: ClickPayload) {
  const guideId = localStorage.getItem(GUIDE_KEY);
  if (!guideId) return;
  const settings = await loadSettings();
  const steps = await getSteps(guideId);
  const last = steps[steps.length - 1];
  const scale = p.scale > 0 ? p.scale : 1;
  const { blob, bitmap } = await base64ToBitmap(p.image);
  const point = { x: p.x / scale, y: p.y / scale };
  const viewport = { w: p.width / scale, h: p.height / scale, dpr: scale };
  const image = await renderStepImage(bitmap, { scale, point, autoHighlight: true, color: settings.highlightColor, annotations: [] });
  bitmap.close();
  const where = windowName(p.title, p.app);
  const step: Step = {
    id: newId(),
    guideId,
    order: (last?.order ?? 0) + 1,
    kind: 'click',
    text: where ? `Cliquez ici dans ${where}.` : 'Cliquez ici.',
    url: '',
    pageTitle: p.title,
    point,
    viewport,
    rawImage: blob,
    image,
    autoHighlight: true,
    createdAt: p.at || Date.now(),
  };
  await putStep(step);
  await touchGuide(guideId);
}

async function handleTyped(p: TypedPayload) {
  const guideId = localStorage.getItem(GUIDE_KEY);
  if (!guideId) return;
  const steps = await getSteps(guideId);
  const last = steps[steps.length - 1];
  const where = windowName(p.title, p.app);
  const suffix = p.enter ? ', puis appuyez sur Entrée.' : '.';
  // Clic dans un champ puis saisie : une seule étape, avec la capture prise avant la saisie
  // (le texte tapé n'apparaît donc pas sur l'image).
  if (last && last.kind === 'click' && (p.at || Date.now()) - last.createdAt < 120_000) {
    const lastWhere = windowName(last.pageTitle, '');
    await putStep({ ...last, kind: 'type', text: `Cliquez ici${lastWhere ? ` dans ${lastWhere}` : ''} et saisissez votre texte${suffix}` });
  } else {
    await putStep({
      id: newId(),
      guideId,
      order: (last?.order ?? 0) + 1,
      kind: 'type',
      text: `Saisissez votre texte${where ? ` dans ${where}` : ''}${suffix}`,
      url: '',
      pageTitle: p.title,
      viewport: { w: 0, h: 0, dpr: 1 },
      createdAt: p.at || Date.now(),
    });
  }
  await touchGuide(guideId);
}

/** Branche les événements Rust. À appeler une fois au démarrage. */
export async function initRecorder() {
  await listen<ClickPayload>('tutome://click', (e) => enqueue(() => handleClick(e.payload)));
  await listen<TypedPayload>('tutome://typed', (e) => enqueue(() => handleTyped(e.payload)));
  await listen<string>('tutome://error', (e) => onError(e.payload));
  await listen<boolean>('tutome://recording', (e) => listeners.forEach((fn) => fn(e.payload)));
  await listen('tutome://start-requested', () => startRecording());
  await listen<string>('tutome://stopped', () =>
    enqueue(async () => {
      const guideId = localStorage.getItem(GUIDE_KEY);
      localStorage.removeItem(GUIDE_KEY);
      if (!guideId) return;
      await touchGuide(guideId);
      location.hash = `#/guide/${guideId}`;
    }),
  );
  const recording = await invoke<boolean>('is_recording');
  listeners.forEach((fn) => fn(recording));
}
