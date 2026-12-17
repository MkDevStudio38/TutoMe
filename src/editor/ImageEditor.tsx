import { useEffect, useRef, useState } from 'preact/hooks';
import { clampRect, drawScene, normRect, renderStepImage, strokeWidth, textBox, type SceneOptions } from '../lib/annotate';
import { newId } from '../lib/id';
import type { Annotation, AnnotationKind, Rect, Step } from '../lib/types';

// Éditeur de capture : flèches, cadres, textes, floutage, recadrage, avec annulation.
// Les annotations restent des données (modifiables plus tard) ; l'image finale est recalculée à l'enregistrement.

type Tool = 'select' | AnnotationKind | 'crop';

interface Snapshot {
  annotations: Annotation[];
  crop?: Rect;
  autoHighlight: boolean;
  highlightFrame: boolean;
}

export interface ImageEditResult {
  annotations: Annotation[];
  crop?: Rect;
  autoHighlight: boolean;
  highlightFrame: boolean;
  image: Blob;
}

interface Props {
  step: Step;
  stepNumber: number;
  defaultColor: string;
  highlightColor: string;
  onSave: (result: ImageEditResult) => void;
  onClose: () => void;
}

const COLORS = [
  { value: '#f97316', name: 'Orange' },
  { value: '#dc2626', name: 'Rouge' },
  { value: '#2563eb', name: 'Bleu' },
  { value: '#16a34a', name: 'Vert' },
  { value: '#facc15', name: 'Jaune' },
  { value: '#111827', name: 'Noir' },
];

const TOOLS: { id: Tool; label: string; key: string; icon: preact.JSX.Element }[] = [
  { id: 'select', label: 'Sélectionner et déplacer', key: 'V', icon: <path d="M5 3l14 8-6 2-2 6z" /> },
  { id: 'arrow', label: 'Flèche', key: 'A', icon: <path d="M5 19L19 5M10 5h9v9" /> },
  { id: 'rect', label: 'Cadre', key: 'R', icon: <rect x="4" y="6" width="16" height="12" rx="2" /> },
  { id: 'text', label: 'Texte', key: 'T', icon: <path d="M5 6V4h14v2M12 4v16M9 20h6" /> },
  {
    id: 'blur',
    label: 'Flouter une zone',
    key: 'F',
    icon: (
      <>
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M4 12h16M12 4v16" />
      </>
    ),
  },
  { id: 'crop', label: 'Recadrer', key: 'C', icon: <path d="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14" /> },
];

export function ImageEditor({ step, stepNumber, defaultColor, highlightColor, onSave, onClose }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [annotations, setAnnotations] = useState<Annotation[]>(step.annotations ?? []);
  const [crop, setCrop] = useState<Rect | undefined>(step.crop);
  const [autoHighlight, setAutoHighlight] = useState(step.autoHighlight ?? true);
  const [highlightFrame, setHighlightFrame] = useState(step.highlightFrame ?? true);
  const [history, setHistory] = useState<Snapshot[]>([]);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState(defaultColor);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const [textInput, setTextInput] = useState<{ x: number; y: number; value: string; editId?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  /** Évite d'enregistrer deux fois un texte (Entrée puis perte du focus). */
  const textDone = useRef(false);
  const drag = useRef<{ startX: number; startY: number; original: Annotation } | null>(null);

  const hasCircle = !!step.point;
  const hasFrame = !!step.target;
  const dirty = history.length > 0;

  useEffect(() => {
    const source = step.rawImage ?? step.image;
    if (source) createImageBitmap(source).then(setBitmap);
    dialogRef.current?.showModal();
  }, []);

  const scene = (): SceneOptions => ({
    scale: bitmap && step.viewport.w > 0 ? bitmap.width / step.viewport.w : 1,
    point: step.point,
    targetRect: step.target?.rect,
    autoHighlight: hasCircle && autoHighlight,
    highlightFrame: hasFrame && highlightFrame,
    color: highlightColor,
    annotations: draft && draft.kind !== ('crop' as AnnotationKind) ? [...annotations, draft] : annotations,
  });

  // ---------- Dessin ----------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !bitmap) return;
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d')!;
    drawScene(ctx, bitmap, scene());
    const lw = strokeWidth(bitmap.width);

    const selected = annotations.find((a) => a.id === selectedId);
    if (selected && tool === 'select') {
      const r = bounds(ctx, selected, bitmap.width);
      ctx.save();
      ctx.setLineDash([lw * 2, lw * 2]);
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = Math.max(2, lw / 2);
      ctx.strokeRect(r.x - lw * 2, r.y - lw * 2, r.w + lw * 4, r.h + lw * 4);
      ctx.restore();
    }

    const cropRect = draft && tool === 'crop' ? normRect(draft) : crop;
    if (cropRect) {
      const c = clampRect(cropRect, bitmap.width, bitmap.height);
      ctx.save();
      ctx.fillStyle = 'rgba(17,24,39,0.55)';
      ctx.beginPath();
      ctx.rect(0, 0, bitmap.width, bitmap.height);
      ctx.rect(c.x, c.y, c.w, c.h);
      ctx.fill('evenodd');
      ctx.setLineDash([lw * 3, lw * 2]);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = Math.max(2, lw / 2);
      ctx.strokeRect(c.x, c.y, c.w, c.h);
      ctx.restore();
    }
  }, [bitmap, annotations, crop, autoHighlight, highlightFrame, draft, selectedId, tool]);

  // ---------- Historique ----------
  const snapshot = (): Snapshot => ({ annotations, crop, autoHighlight, highlightFrame });
  const commit = (next: Partial<Snapshot>) => {
    setHistory((h) => [...h.slice(-49), snapshot()]);
    if (next.annotations) setAnnotations(next.annotations);
    if ('crop' in next) setCrop(next.crop);
    if (next.autoHighlight !== undefined) setAutoHighlight(next.autoHighlight);
    if (next.highlightFrame !== undefined) setHighlightFrame(next.highlightFrame);
  };
  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    setHistory((h) => h.slice(0, -1));
    setAnnotations(prev.annotations);
    setCrop(prev.crop);
    setAutoHighlight(prev.autoHighlight);
    setHighlightFrame(prev.highlightFrame);
    setSelectedId(null);
  };
  const deleteSelected = () => {
    if (!selectedId) return;
    commit({ annotations: annotations.filter((a) => a.id !== selectedId) });
    setSelectedId(null);
  };

  // ---------- Clavier ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (textInput) return;
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if (!typing && (e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        e.preventDefault();
        deleteSelected();
      } else if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const t = TOOLS.find((x) => x.key === e.key.toUpperCase());
        if (t) setTool(t.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // ---------- Souris / tactile ----------
  const toImage = (e: PointerEvent | MouseEvent) => {
    const canvas = canvasRef.current!;
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * canvas.width) / r.width, y: ((e.clientY - r.top) * canvas.height) / r.height };
  };

  const hitTest = (x: number, y: number): Annotation | undefined => {
    const ctx = canvasRef.current!.getContext('2d')!;
    const w = canvasRef.current!.width;
    const tol = strokeWidth(w) * 3;
    for (let i = annotations.length - 1; i >= 0; i--) {
      const a = annotations[i];
      if (a.kind === 'arrow') {
        if (distToSegment(x, y, a) <= tol) return a;
      } else {
        const r = bounds(ctx, a, w);
        if (x >= r.x - tol && x <= r.x + r.w + tol && y >= r.y - tol && y <= r.y + r.h + tol) return a;
      }
    }
    return undefined;
  };

  const openText = (x: number, y: number, edit?: Annotation) => {
    textDone.current = false;
    setTextInput({ x, y, value: edit?.text ?? '', editId: edit?.id });
  };

  const onPointerDown = (e: PointerEvent) => {
    if (!bitmap || e.button !== 0) return;
    const p = toImage(e);
    if (tool === 'select') {
      const hit = hitTest(p.x, p.y);
      setSelectedId(hit?.id ?? null);
      if (hit) {
        drag.current = { startX: p.x, startY: p.y, original: hit };
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
      }
      return;
    }
    if (tool === 'text') {
      openText(p.x, p.y);
      return;
    }
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDraft({ id: newId(), kind: tool === 'crop' ? ('crop' as AnnotationKind) : tool, x: p.x, y: p.y, x2: p.x, y2: p.y, color });
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!bitmap) return;
    const p = toImage(e);
    if (drag.current) {
      const { startX, startY, original } = drag.current;
      const dx = p.x - startX;
      const dy = p.y - startY;
      setAnnotations((list) =>
        list.map((a) => (a.id === original.id ? { ...a, x: original.x + dx, y: original.y + dy, x2: original.x2 + dx, y2: original.y2 + dy } : a)),
      );
      return;
    }
    if (draft) setDraft({ ...draft, x2: p.x, y2: p.y });
  };

  const onPointerUp = () => {
    if (drag.current) {
      const { original } = drag.current;
      drag.current = null;
      const moved = annotations.find((a) => a.id === original.id);
      if (moved && (moved.x !== original.x || moved.y !== original.y)) {
        // Le déplacement est déjà affiché : on l'inscrit dans l'historique avec l'état d'avant.
        setHistory((h) => [...h.slice(-49), { annotations: annotations.map((a) => (a.id === original.id ? original : a)), crop, autoHighlight, highlightFrame }]);
      }
      return;
    }
    if (!draft) return;
    const d = draft;
    setDraft(null);
    const size = Math.hypot(d.x2 - d.x, d.y2 - d.y);
    if (size < 8) return;
    if (tool === 'crop') {
      commit({ crop: normRect(d) });
      return;
    }
    commit({ annotations: [...annotations, d] });
  };

  const onDoubleClick = (e: MouseEvent) => {
    if (!bitmap) return;
    const p = toImage(e);
    const hit = hitTest(p.x, p.y);
    if (hit?.kind === 'text') openText(hit.x, hit.y, hit);
  };

  const commitText = () => {
    if (!textInput || textDone.current) return;
    textDone.current = true;
    const value = textInput.value.trim();
    const { editId, x, y } = textInput;
    setTextInput(null);
    if (editId) {
      commit({
        annotations: value ? annotations.map((a) => (a.id === editId ? { ...a, text: value } : a)) : annotations.filter((a) => a.id !== editId),
      });
    } else if (value) {
      const a: Annotation = { id: newId(), kind: 'text', x, y, x2: x, y2: y, color, text: value };
      commit({ annotations: [...annotations, a] });
      setSelectedId(a.id);
    }
  };

  const changeColor = (c: string) => {
    setColor(c);
    if (selectedId && tool === 'select') commit({ annotations: annotations.map((a) => (a.id === selectedId ? { ...a, color: c } : a)) });
  };

  const save = async () => {
    if (!bitmap) return;
    setSaving(true);
    const image = await renderStepImage(bitmap, { ...scene(), annotations }, crop);
    onSave({ annotations, crop, autoHighlight, highlightFrame, image });
  };

  const close = () => {
    dialogRef.current?.close();
    onClose();
  };

  // Position de la zone de saisie de texte, en pixels écran.
  const textStyle = (() => {
    if (!textInput || !canvasRef.current) return undefined;
    const c = canvasRef.current;
    const r = c.getBoundingClientRect();
    const k = r.width / c.width;
    return { left: `${r.left + textInput.x * k}px`, top: `${r.top + textInput.y * k}px` };
  })();

  return (
    <dialog
      ref={dialogRef}
      class="image-editor"
      aria-label={`Modifier la capture de l'étape ${stepNumber}`}
      onCancel={(e) => {
        e.preventDefault();
        if (textInput) {
          textDone.current = true;
          setTextInput(null);
        }
        else if (!dirty) close();
      }}
    >
      <div class="ie-toolbar" role="toolbar" aria-label="Outils">
        <div class="ie-group">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              class={`btn btn-icon ie-tool${tool === t.id ? ' active' : ''}`}
              title={`${t.label} (${t.key})`}
              aria-label={t.label}
              aria-pressed={tool === t.id}
              onClick={() => {
                setTool(t.id);
                if (t.id !== 'select') setSelectedId(null);
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                {t.icon}
              </svg>
            </button>
          ))}
        </div>
        <div class="ie-group" role="radiogroup" aria-label="Couleur">
          {COLORS.map((c) => (
            <button
              key={c.value}
              class={`ie-swatch${color === c.value ? ' active' : ''}`}
              style={{ background: c.value }}
              title={c.name}
              aria-label={`Couleur ${c.name}`}
              role="radio"
              aria-checked={color === c.value}
              onClick={() => changeColor(c.value)}
            />
          ))}
        </div>
        <div class="ie-group">
          <button class="btn btn-icon" title="Annuler (Ctrl+Z)" aria-label="Annuler la dernière modification" disabled={!dirty} onClick={undo}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" />
            </svg>
          </button>
          <button class="btn btn-icon danger" title="Supprimer l'annotation (Suppr)" aria-label="Supprimer l'annotation sélectionnée" disabled={!selectedId} onClick={deleteSelected}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
            </svg>
          </button>
        </div>
        <div class="ie-group ie-options">
          {hasCircle && (
            <label class="check">
              <input type="checkbox" checked={autoHighlight} onChange={(e) => commit({ autoHighlight: e.currentTarget.checked })} />
              <span>Cercle sur le clic</span>
            </label>
          )}
          {hasFrame && (
            <label class="check">
              <input type="checkbox" checked={highlightFrame} onChange={(e) => commit({ highlightFrame: e.currentTarget.checked })} />
              <span>Cadre autour de l'élément</span>
            </label>
          )}
          {crop && (
            <button class="link small" onClick={() => commit({ crop: undefined })}>
              Retirer le recadrage
            </button>
          )}
        </div>
        <span class="spacer" />
        <div class="ie-group">
          <button class="btn" onClick={close}>
            Annuler
          </button>
          <button class="btn btn-primary" onClick={save} disabled={saving || !bitmap}>
            {saving ? 'Enregistrement…' : 'Enregistrer la capture'}
          </button>
        </div>
      </div>
      <p class="ie-hint muted small">{hint(tool)}</p>
      <div class="ie-stage">
        <canvas
          ref={canvasRef}
          class={`ie-canvas tool-${tool}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDblClick={onDoubleClick}
        />
      </div>
      {textInput && (
        <input
          class="ie-text-input"
          style={textStyle}
          aria-label="Texte de l'annotation"
          placeholder="Votre texte, puis Entrée"
          value={textInput.value}
          ref={(el) => {
            if (el && document.activeElement !== el) requestAnimationFrame(() => el.focus());
          }}
          onInput={(e) => setTextInput({ ...textInput, value: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitText();
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              textDone.current = true;
              setTextInput(null);
            }
          }}
          onBlur={commitText}
        />
      )}
    </dialog>
  );
}

function hint(tool: Tool): string {
  switch (tool) {
    case 'select':
      return 'Cliquez sur une annotation pour la sélectionner, glissez pour la déplacer. Double-cliquez sur un texte pour le modifier.';
    case 'arrow':
      return 'Glissez du départ vers la pointe de la flèche.';
    case 'rect':
      return 'Glissez pour dessiner un cadre.';
    case 'text':
      return "Cliquez à l'endroit du texte, tapez-le puis appuyez sur Entrée.";
    case 'blur':
      return 'Glissez sur la zone à flouter.';
    case 'crop':
      return 'Glissez pour choisir la partie de la capture à garder.';
  }
}

function bounds(ctx: CanvasRenderingContext2D, a: Annotation, imageWidth: number): Rect {
  if (a.kind === 'text') return textBox(ctx, a, imageWidth);
  return normRect(a);
}

function distToSegment(px: number, py: number, a: Annotation): number {
  const dx = a.x2 - a.x;
  const dy = a.y2 - a.y;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len)) : 0;
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}
