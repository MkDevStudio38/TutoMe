import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { deleteGuide, deleteStep, getGuide, getSteps, listGuides, putGuide, putSteps, touchGuide } from '../lib/db';
import { buildGuideHtml, downloadText, slugify } from '../lib/exportHtml';
import { IMAGE_TYPE } from '../lib/annotate';
import { IS_DESKTOP, printHtml } from '../lib/platform';
import { newId } from '../lib/id';
import { aiErrorMessage, improveGuide, rewriteStep } from '../lib/ai';
import { loadSettings } from '../lib/settings';
import { DEFAULT_SETTINGS, shortUrl, shownUrl, type Guide, type Settings, type Step } from '../lib/types';
import { ImageEditor, type ImageEditResult } from './ImageEditor';
import { SettingsPage } from './Settings';

// ---------- Routage par ancre : #/ (bibliothèque) et #/guide/<id> (éditeur) ----------

function useRoute(): string {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const onChange = () => setHash(location.hash || '#/');
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return hash;
}

export function App({ toolbar }: { toolbar?: preact.ComponentChildren } = {}) {
  const route = useRoute();
  const match = /^#\/guide\/([\w-]+)/.exec(route);
  return (
    <>
      <header class="topbar">
        <div class="topbar-inner">
          <a class="brand" href="#/">
            <img src="icons/icon48.png" alt="" />
            TutoMe
          </a>
          <span class="spacer" />
          {toolbar}
          <a class={`btn${route.startsWith('#/reglages') ? ' btn-primary' : ''}`} href="#/reglages">
            Réglages
          </a>
        </div>
      </header>
      {match ? <GuideEditor key={match[1]} guideId={match[1]} /> : route.startsWith('#/reglages') ? <SettingsPage /> : <Library />}
    </>
  );
}

// ---------- Bibliothèque ----------

function Library() {
  const [guides, setGuides] = useState<Guide[] | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});

  const load = async () => {
    const list = await listGuides();
    setGuides(list);
    const next: Record<string, string> = {};
    for (const g of list) {
      const steps = await getSteps(g.id);
      const first = steps.find((s) => s.image);
      if (first?.image) next[g.id] = URL.createObjectURL(first.image);
    }
    setThumbs((old) => {
      Object.values(old).forEach(URL.revokeObjectURL);
      return next;
    });
  };

  useEffect(() => {
    document.title = 'TutoMe · Mes guides';
    load();
  }, []);

  const remove = async (g: Guide) => {
    if (!confirm(`Supprimer le guide « ${g.title} » et ses ${g.stepCount} étapes ? Cette action est définitive.`)) return;
    await deleteGuide(g.id);
    load();
  };

  if (!guides) return <main class="page" />;

  return (
    <main class="page">
      <h1>Mes guides</h1>
      {guides.length === 0 ? (
        <div class="empty">
          <h2>Aucun guide pour l'instant</h2>
          <p class="muted">
            {IS_DESKTOP
              ? "Cliquez sur « Démarrer l'enregistrement » en haut à droite. La fenêtre se réduit : effectuez votre tâche dans n'importe quelle application, puis arrêtez l'enregistrement (Ctrl + Alt + S ou icône TutoMe près de l'horloge). Votre guide apparaîtra ici."
              : "Cliquez sur l'icône TutoMe dans la barre d'outils, puis sur « Démarrer l'enregistrement ». Effectuez votre tâche, arrêtez l'enregistrement : votre guide apparaîtra ici."}
          </p>
        </div>
      ) : (
        <div class="guide-grid">
          {guides.map((g) => (
            <article class="guide-card" key={g.id}>
              <a
                class="thumb"
                href={`#/guide/${g.id}`}
                style={thumbs[g.id] ? { backgroundImage: `url(${thumbs[g.id]})` } : undefined}
                aria-label={`Ouvrir ${g.title}`}
              />
              <div class="body">
                <a href={`#/guide/${g.id}`}>
                  <h2>{g.title}</h2>
                  <span class="muted small">
                    {g.stepCount} étape{g.stepCount > 1 ? 's' : ''} ·{' '}
                    {new Date(g.updatedAt).toLocaleDateString('fr-FR', { dateStyle: 'medium' })}
                  </span>
                </a>
                <button class="btn-icon btn danger" title="Supprimer le guide" aria-label="Supprimer le guide" onClick={() => remove(g)}>
                  <TrashIcon />
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}

// ---------- Éditeur d'un guide ----------

function GuideEditor({ guideId }: { guideId: string }) {
  const [guide, setGuide] = useState<Guide | null | undefined>(undefined);
  const [steps, setSteps] = useState<Step[]>([]);
  const [saved, setSaved] = useState(true);
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [aiBusy, setAiBusy] = useState<string | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [editingId, setEditingId] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      setGuide((await getGuide(guideId)) ?? null);
      setSteps(await getSteps(guideId));
      setSettings(await loadSettings());
    })();
  }, [guideId]);

  useEffect(() => {
    if (guide) document.title = `${guide.title} · TutoMe`;
  }, [guide?.title]);

  // Une URL par image (clé : le Blob lui-même), libérée quand l'image n'est plus utilisée.
  const urlCache = useRef(new Map<Blob, string>());
  const imageUrls = useMemo(() => {
    const map = new Map<string, string>();
    const used = new Set<Blob>();
    for (const s of steps) {
      if (!s.image) continue;
      let url = urlCache.current.get(s.image);
      if (!url) {
        url = URL.createObjectURL(s.image);
        urlCache.current.set(s.image, url);
      }
      used.add(s.image);
      map.set(s.id, url);
    }
    for (const [blob, url] of urlCache.current) {
      if (!used.has(blob)) {
        URL.revokeObjectURL(url);
        urlCache.current.delete(blob);
      }
    }
    return map;
  }, [steps]);

  const flash = (msg: string, undo?: () => void) => {
    setToast({ msg, undo });
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), undo ? 8000 : 2500);
  };

  /** Enregistre avec un léger délai pour ne pas écrire à chaque frappe. */
  const scheduleSave = (nextGuide: Guide, nextSteps: Step[]) => {
    setSaved(false);
    clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      await putGuide({ ...nextGuide, stepCount: nextSteps.length, updatedAt: Date.now() });
      await putSteps(nextSteps);
      setSaved(true);
    }, 400);
  };

  if (guide === undefined) return <main class="page" />;
  if (guide === null) {
    return (
      <main class="page">
        <div class="empty">
          <h2>Guide introuvable</h2>
          <p class="muted">
            Il a peut-être été supprimé. <a href="#/">Revenir à mes guides</a>
          </p>
        </div>
      </main>
    );
  }

  const updateGuide = (patch: Partial<Guide>) => {
    const next = { ...guide, ...patch };
    setGuide(next);
    scheduleSave(next, steps);
  };

  const updateSteps = (next: Step[]) => {
    const renumbered = next.map((s, i) => ({ ...s, order: i + 1 }));
    setSteps(renumbered);
    scheduleSave(guide, renumbered);
  };

  const move = (from: number, to: number) => {
    if (to < 0 || to >= steps.length || from === to) return;
    const next = [...steps];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    updateSteps(next);
  };

  const removeStep = async (index: number) => {
    const step = steps[index];
    await deleteStep(step.id);
    updateSteps(steps.filter((_, i) => i !== index));
    flash(`Étape ${index + 1} supprimée`);
  };

  const insertStep = (at: number) => {
    const prev = steps[at - 1] ?? steps[at];
    const step: Step = {
      id: newId(),
      guideId: guide.id,
      order: at + 1,
      kind: 'manual',
      text: '',
      url: prev?.url ?? '',
      pageTitle: prev?.pageTitle ?? '',
      viewport: { w: 0, h: 0, dpr: 1 },
      createdAt: Date.now(),
    };
    const next = [...steps];
    next.splice(at, 0, step);
    updateSteps(next);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`[data-step-text="${step.id}"]`)?.focus());
  };

  const duplicateStep = (index: number) => {
    const copy: Step = { ...steps[index], id: newId(), createdAt: Date.now() };
    const next = [...steps];
    next.splice(index + 1, 0, copy);
    updateSteps(next);
    flash(`Étape ${index + 1} dupliquée`);
  };

  const patchStep = (id: string, patch: Partial<Step>) => updateSteps(steps.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const addImage = async (id: string, file: Blob) => {
    if (!file.type.startsWith('image/')) {
      flash("Ce fichier n'est pas une image.");
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
      const blob = await canvas.convertToBlob({ type: IMAGE_TYPE, quality: 0.9 });
      patchStep(id, {
        rawImage: blob,
        image: blob,
        annotations: [],
        crop: undefined,
        point: undefined,
        target: undefined,
        autoHighlight: false,
        viewport: { w: bitmap.width, h: bitmap.height, dpr: 1 },
      });
      bitmap.close();
    } catch {
      flash("Impossible de lire cette image. Essayez un fichier PNG ou JPEG.");
    }
  };

  const removeImage = (id: string) => {
    patchStep(id, { image: undefined, rawImage: undefined, annotations: [], crop: undefined });
    flash('Capture retirée');
  };

  const saveImageEdit = (id: string, result: ImageEditResult) => {
    patchStep(id, result);
    setEditingId(null);
    flash('Capture enregistrée');
  };

  const aiReady = settings.ai.provider !== 'none';

  const improveAll = async () => {
    if (!aiReady) {
      location.hash = '#/reglages';
      return;
    }
    setAiBusy('guide');
    const before = { guide, steps };
    try {
      const s = await improveGuide(settings.ai, guide, steps);
      const nextGuide = { ...guide, title: s.title, description: s.description };
      const nextSteps = steps.map((st, i) => ({ ...st, text: s.steps[i] }));
      setGuide(nextGuide);
      setSteps(nextSteps);
      scheduleSave(nextGuide, nextSteps);
      flash('Guide réécrit par l’assistant.', () => {
        setGuide(before.guide);
        setSteps(before.steps);
        scheduleSave(before.guide, before.steps);
        setToast(null);
      });
    } catch (err) {
      flash(aiErrorMessage(settings.ai, err));
    } finally {
      setAiBusy(null);
    }
  };

  const rewriteOne = async (index: number) => {
    const step = steps[index];
    setAiBusy(step.id);
    try {
      const text = await rewriteStep(settings.ai, guide, step, index);
      const previous = step.text;
      patchStep(step.id, { text });
      flash(`Étape ${index + 1} reformulée.`, () => {
        setSteps((list) => {
          const next = list.map((s) => (s.id === step.id ? { ...s, text: previous } : s));
          scheduleSave(guide, next);
          return next;
        });
        setToast(null);
      });
    } catch (err) {
      flash(aiErrorMessage(settings.ai, err));
    } finally {
      setAiBusy(null);
    }
  };

  const editingIndex = steps.findIndex((s) => s.id === editingId);

  const exportHtml = async () => {
    const html = await buildGuideHtml(guide, steps);
    downloadText(`${slugify(guide.title)}.html`, html, 'text/html');
    flash('Page HTML téléchargée');
  };

  const exportPdf = async () => {
    await touchGuide(guide.id, { title: guide.title, description: guide.description });
    await putSteps(steps);
    printHtml(await buildGuideHtml(guide, steps), guide.id);
  };

  return (
    <main class="page">
      <div class="meta-line">
        <a class="link" href="#/">
          ← Mes guides
        </a>
        <span class="spacer" />
        <span class="save-state" aria-live="polite">
          {saved ? 'Enregistré' : 'Enregistrement…'}
        </span>
        <button
          class="btn btn-ai"
          onClick={improveAll}
          disabled={aiBusy !== null || steps.length === 0}
          title={aiReady ? "Reformuler toutes les étapes et proposer un titre et une description" : "Choisir un assistant d'IA dans les réglages"}
        >
          <SparkleIcon /> {aiBusy === 'guide' ? 'Rédaction…' : "Améliorer avec l'IA"}
        </button>
        <button class="btn" onClick={exportPdf} title="Ouvre la fenêtre d'impression : choisissez « Enregistrer au format PDF »">
          Exporter en PDF
        </button>
        <button class="btn btn-primary" onClick={exportHtml}>
          Exporter en HTML
        </button>
      </div>

      <label class="sr-only" for="guide-title" style={{ position: 'absolute', left: '-9999px' }}>
        Titre du guide
      </label>
      <input
        id="guide-title"
        class="title-input"
        value={guide.title}
        onInput={(e) => updateGuide({ title: e.currentTarget.value })}
        style={{ marginTop: '20px' }}
      />
      <textarea
        class="desc-input"
        placeholder="Description (facultative) : à quoi sert ce guide, pour qui…"
        aria-label="Description du guide"
        value={guide.description}
        onInput={(e) => updateGuide({ description: e.currentTarget.value })}
      />

      {steps.length === 0 ? (
        <div class="empty">
          <h2>Ce guide n'a aucune étape</h2>
          <p class="muted">L'enregistrement n'a capté aucune action. Les pages internes du navigateur ne peuvent pas être enregistrées.</p>
          <button class="btn btn-primary" style={{ marginTop: '16px' }} onClick={() => insertStep(0)}>
            Ajouter une étape
          </button>
        </div>
      ) : (
        <StepList
          steps={steps}
          imageUrls={imageUrls}
          onChange={updateSteps}
          onMove={move}
          onRemove={removeStep}
          onInsert={insertStep}
          onDuplicate={duplicateStep}
          onEditImage={setEditingId}
          onAddImage={addImage}
          onRemoveImage={removeImage}
          onRewrite={aiReady ? rewriteOne : undefined}
          aiBusy={aiBusy}
        />
      )}

      {editingIndex >= 0 && (
        <ImageEditor
          key={editingId}
          step={steps[editingIndex]}
          stepNumber={editingIndex + 1}
          defaultColor="#dc2626"
          highlightColor={settings.highlightColor}
          onSave={(r) => saveImageEdit(steps[editingIndex].id, r)}
          onClose={() => setEditingId(null)}
        />
      )}

      {toast && (
        <div class="toast" role="status">
          <span>{toast.msg}</span>
          {toast.undo && <button onClick={toast.undo}>Annuler</button>}
        </div>
      )}
    </main>
  );
}

interface StepListProps {
  steps: Step[];
  imageUrls: Map<string, string>;
  onChange: (steps: Step[]) => void;
  onMove: (from: number, to: number) => void;
  onRemove: (index: number) => void;
  onInsert: (at: number) => void;
  onDuplicate: (index: number) => void;
  onEditImage: (id: string) => void;
  onAddImage: (id: string, file: Blob) => void;
  onRemoveImage: (id: string) => void;
  onRewrite?: (index: number) => void;
  aiBusy: string | null;
}

function StepList({ steps, imageUrls, onChange, onMove, onRemove, onInsert, onDuplicate, onEditImage, onAddImage, onRemoveImage, onRewrite, aiBusy }: StepListProps) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ index: number; after: boolean } | null>(null);

  const onDrop = () => {
    if (dragIndex === null || !drop) return;
    let to = drop.index + (drop.after ? 1 : 0);
    if (dragIndex < to) to -= 1;
    onMove(dragIndex, to);
    setDragIndex(null);
    setDrop(null);
  };

  return (
    <ol class="steps">
      {steps.map((step, i) => {
        const imageUrl = imageUrls.get(step.id);
        const cls = [
          'step-card',
          dragIndex === i ? 'dragging' : '',
          drop?.index === i && dragIndex !== i ? (drop.after ? 'drop-after' : 'drop-before') : '',
        ].join(' ');
        return (
          <li
            key={step.id}
            class={cls}
            onDragOver={(e) => {
              if (dragIndex === null) return;
              e.preventDefault();
              const box = e.currentTarget.getBoundingClientRect();
              setDrop({ index: i, after: e.clientY > box.top + box.height / 2 });
            }}
            onDrop={(e) => {
              e.preventDefault();
              onDrop();
            }}
          >
            <div class="step-row">
              <span
                class="drag-handle"
                draggable
                title="Glisser pour déplacer l'étape"
                aria-hidden="true"
                onDragStart={(e) => {
                  setDragIndex(i);
                  e.dataTransfer?.setData('text/plain', String(i));
                  const card = (e.currentTarget as HTMLElement).closest('li');
                  if (card && e.dataTransfer) e.dataTransfer.setDragImage(card, 20, 20);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDrop(null);
                }}
              >
                ⋮⋮
              </span>
              <span class="step-number">{i + 1}</span>
              <textarea
                class="step-text-input"
                rows={1}
                data-step-text={step.id}
                placeholder="Décrivez cette étape…"
                aria-label={`Texte de l'étape ${i + 1}`}
                value={step.text}
                onInput={(e) => {
                  const text = e.currentTarget.value;
                  onChange(steps.map((s, j) => (j === i ? { ...s, text } : s)));
                }}
              />
              <div class="step-actions">
                <button class="btn btn-icon" title="Monter" aria-label={`Monter l'étape ${i + 1}`} disabled={i === 0} onClick={() => onMove(i, i - 1)}>
                  ↑
                </button>
                <button
                  class="btn btn-icon"
                  title="Descendre"
                  aria-label={`Descendre l'étape ${i + 1}`}
                  disabled={i === steps.length - 1}
                  onClick={() => onMove(i, i + 1)}
                >
                  ↓
                </button>
                {onRewrite && (
                  <button
                    class={`btn btn-icon${aiBusy === step.id ? ' busy' : ''}`}
                    title="Reformuler avec l'IA"
                    aria-label={`Reformuler l'étape ${i + 1} avec l'IA`}
                    disabled={aiBusy !== null}
                    onClick={() => onRewrite(i)}
                  >
                    <SparkleIcon />
                  </button>
                )}
                <button class="btn btn-icon" title="Dupliquer l'étape" aria-label={`Dupliquer l'étape ${i + 1}`} onClick={() => onDuplicate(i)}>
                  <CopyIcon />
                </button>
                <button class="btn btn-icon danger" title="Supprimer l'étape" aria-label={`Supprimer l'étape ${i + 1}`} onClick={() => onRemove(i)}>
                  <TrashIcon />
                </button>
              </div>
            </div>
            {step.kind === 'navigate' && (
              <UrlEditor
                step={step}
                index={i}
                onChange={(displayUrl) => onChange(steps.map((s, j) => (j === i ? { ...s, displayUrl } : s)))}
              />
            )}
            {imageUrl ? (
              <div class="step-figure">
                <button class="step-image-button" title="Modifier la capture" onClick={() => onEditImage(step.id)}>
                  <img class="step-image" src={imageUrl} alt={`Capture de l'étape ${i + 1}`} loading="lazy" />
                </button>
                <div class="step-image-actions">
                  <button class="btn" onClick={() => onEditImage(step.id)}>
                    <PencilIcon /> Modifier la capture
                  </button>
                  <button class="btn btn-icon danger" title="Retirer la capture" aria-label={`Retirer la capture de l'étape ${i + 1}`} onClick={() => onRemoveImage(step.id)}>
                    <TrashIcon />
                  </button>
                </div>
              </div>
            ) : (
              <ImageDrop stepId={step.id} index={i} onFile={onAddImage} />
            )}
            <button class="insert-step" onClick={() => onInsert(i + 1)} aria-label={`Ajouter une étape après l'étape ${i + 1}`}>
              <span>+ Ajouter une étape</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Zone pour ajouter une capture à une étape : choisir un fichier ou coller une image. */
function ImageDrop({ stepId, index, onFile }: { stepId: string; index: number; onFile: (id: string, file: Blob) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      class={`image-drop${over ? ' over' : ''}`}
      tabIndex={0}
      aria-label={`Ajouter une capture à l'étape ${index + 1} : collez une image ou déposez un fichier`}
      onPaste={(e) => {
        const item = Array.from(e.clipboardData?.items ?? []).find((it) => it.type.startsWith('image/'));
        const file = item?.getAsFile();
        if (file) {
          e.preventDefault();
          onFile(stepId, file);
        }
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        const file = e.dataTransfer?.files[0];
        if (!file) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        onFile(stepId, file);
      }}
    >
      <button class="btn" onClick={() => inputRef.current?.click()}>
        Ajouter une capture
      </button>
      <span class="muted small">ou cliquez ici puis collez une image (Ctrl+V), ou déposez un fichier</span>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) onFile(stepId, file);
          e.currentTarget.value = '';
        }}
      />
    </div>
  );
}

function SparkleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}

function PencilIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

/** Adresse d'une étape de navigation : modifiable, raccourcissable, supprimable, restaurable. */
function UrlEditor({ step, index, onChange }: { step: Step; index: number; onChange: (displayUrl: string | undefined) => void }) {
  const url = shownUrl(step);
  if (!url) {
    return (
      <div class="step-url-row">
        <button class="link small" onClick={() => onChange(undefined)}>
          Afficher l'adresse de la page
        </button>
      </div>
    );
  }
  const short = shortUrl(url);
  return (
    <div class="step-url-row">
      <textarea
        class="step-url-input"
        rows={1}
        aria-label={`Adresse de la page, étape ${index + 1}`}
        value={step.displayUrl ?? step.url}
        onInput={(e) => onChange(e.currentTarget.value)}
      />
      {short !== url && (
        <button class="btn btn-icon" title="Raccourcir (retirer les paramètres)" aria-label={`Raccourcir l'adresse de l'étape ${index + 1}`} onClick={() => onChange(short)}>
          <ScissorsIcon />
        </button>
      )}
      <button class="btn btn-icon danger" title="Supprimer l'adresse" aria-label={`Supprimer l'adresse de l'étape ${index + 1}`} onClick={() => onChange('')}>
        <TrashIcon />
      </button>
    </div>
  );
}

function ScissorsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
    </svg>
  );
}

