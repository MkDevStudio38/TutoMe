import type { Annotation, Rect } from './types';

// Dessin des captures : floutage, mise en évidence automatique, annotations et recadrage.
// Fonctionne avec OffscreenCanvas (service worker) comme avec un <canvas> (éditeur).

import { IS_DESKTOP } from './platform';

// WebKit (app de bureau sous macOS et Linux) ne sait pas produire de WebP : JPEG à la place.
export const IMAGE_TYPE = IS_DESKTOP ? 'image/jpeg' : 'image/webp';
const IMAGE_QUALITY = 0.9;

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;

export interface SceneOptions {
  /** Facteur entre pixels CSS de la page et pixels de la capture. */
  scale: number;
  point?: { x: number; y: number };
  targetRect?: Rect;
  /** Cercle sur le point cliqué. */
  autoHighlight: boolean;
  /** Cadre autour de l'élément cliqué ; vrai si absent. */
  highlightFrame?: boolean;
  color: string;
  annotations: Annotation[];
}

export async function dataUrlToBitmap(dataUrl: string): Promise<ImageBitmap> {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

/** Floute (pixelise) les zones sensibles relevées par le content script (pixels CSS). */
export function maskedCanvas(bitmap: ImageBitmap, maskRects: Rect[], scale: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  for (const r of maskRects) pixelate(ctx, canvas, scaleRect(r, scale, 4));
  return canvas;
}

/** Épaisseur de trait adaptée à la taille de l'image. */
export function strokeWidth(imageWidth: number): number {
  return Math.max(3, Math.round(imageWidth / 320));
}

export function fontSize(imageWidth: number): number {
  return Math.max(16, Math.round(imageWidth / 55));
}

/** Dessine la scène complète (sans recadrage) sur ctx, de la taille de source. */
export function drawScene(ctx: Ctx2D, source: CanvasImageSource & { width: number; height: number }, opts: SceneOptions) {
  const { width: w, height: h } = source;
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(source, 0, 0);

  // 1. Zones floutées à la main (avant le reste, pour ne pas flouter les annotations).
  for (const a of opts.annotations) {
    if (a.kind === 'blur') pixelate(ctx, ctx.canvas as AnyCanvas, normRect(a));
  }

  // 2. Mise en évidence automatique de l'élément cliqué.
  drawHighlight(ctx, w, h, opts);

  // 3. Annotations.
  const lw = strokeWidth(w);
  for (const a of opts.annotations) {
    if (a.kind === 'rect') {
      const r = normRect(a);
      ctx.save();
      ctx.strokeStyle = a.color;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, lw * 2);
      ctx.stroke();
      ctx.restore();
    } else if (a.kind === 'arrow') {
      drawArrow(ctx, a, lw);
    } else if (a.kind === 'text') {
      drawText(ctx, a, w);
    }
  }
}

function drawHighlight(ctx: Ctx2D, w: number, h: number, opts: SceneOptions) {
  const s = opts.scale;
  const target = opts.targetRect;
  if (opts.highlightFrame !== false && target && target.w > 0 && target.h > 0) {
    const r = scaleRect(target, s, 6);
    // On évite d'encadrer les très grands blocs (conteneurs, page entière).
    if (r.w * r.h < w * h * 0.35) {
      ctx.save();
      ctx.strokeStyle = opts.color;
      ctx.lineWidth = Math.max(2, 3 * s);
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 6 * s);
      ctx.stroke();
      ctx.restore();
    }
  }
  if (opts.autoHighlight && opts.point) {
    ctx.save();
    ctx.fillStyle = hexToRgba(opts.color, 0.25);
    ctx.strokeStyle = opts.color;
    ctx.lineWidth = Math.max(2, 3 * s);
    ctx.beginPath();
    ctx.arc(opts.point.x * s, opts.point.y * s, 22 * s, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

function drawArrow(ctx: Ctx2D, a: Annotation, lw: number) {
  const angle = Math.atan2(a.y2 - a.y, a.x2 - a.x);
  const head = lw * 5;
  ctx.save();
  ctx.strokeStyle = a.color;
  ctx.fillStyle = a.color;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(a.x2 - Math.cos(angle) * head * 0.8, a.y2 - Math.sin(angle) * head * 0.8);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(a.x2, a.y2);
  ctx.lineTo(a.x2 - head * Math.cos(angle - Math.PI / 7), a.y2 - head * Math.sin(angle - Math.PI / 7));
  ctx.lineTo(a.x2 - head * Math.cos(angle + Math.PI / 7), a.y2 - head * Math.sin(angle + Math.PI / 7));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Boîte d'un texte (pour le dessin et la sélection). */
export function textBox(ctx: Ctx2D, a: Annotation, imageWidth: number): Rect {
  const size = fontSize(imageWidth);
  ctx.save();
  ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const width = ctx.measureText(a.text || ' ').width;
  ctx.restore();
  const pad = size * 0.45;
  return { x: a.x, y: a.y, w: width + pad * 2, h: size * 1.5 };
}

function drawText(ctx: Ctx2D, a: Annotation, imageWidth: number) {
  if (!a.text) return;
  const size = fontSize(imageWidth);
  const box = textBox(ctx, a, imageWidth);
  ctx.save();
  ctx.fillStyle = a.color;
  ctx.beginPath();
  ctx.roundRect(box.x, box.y, box.w, box.h, size * 0.3);
  ctx.fill();
  ctx.fillStyle = readableOn(a.color);
  ctx.font = `600 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillText(a.text, box.x + size * 0.45, box.y + box.h / 2);
  ctx.restore();
}

/** Rend l'image finale d'une étape : scène complète puis recadrage. */
export async function renderStepImage(source: ImageBitmap, opts: SceneOptions, crop?: Rect): Promise<Blob> {
  const scene = new OffscreenCanvas(source.width, source.height);
  drawScene(scene.getContext('2d')!, source, opts);
  if (!crop || crop.w < 4 || crop.h < 4) return scene.convertToBlob({ type: IMAGE_TYPE, quality: IMAGE_QUALITY });
  const c = clampRect(crop, source.width, source.height);
  const out = new OffscreenCanvas(Math.round(c.w), Math.round(c.h));
  out.getContext('2d')!.drawImage(scene, c.x, c.y, c.w, c.h, 0, 0, out.width, out.height);
  return out.convertToBlob({ type: IMAGE_TYPE, quality: IMAGE_QUALITY });
}

export function canvasToBlob(canvas: OffscreenCanvas): Promise<Blob> {
  return canvas.convertToBlob({ type: IMAGE_TYPE, quality: IMAGE_QUALITY });
}

// ---------- Outils ----------

export function normRect(a: { x: number; y: number; x2: number; y2: number }): Rect {
  return { x: Math.min(a.x, a.x2), y: Math.min(a.y, a.y2), w: Math.abs(a.x2 - a.x), h: Math.abs(a.y2 - a.y) };
}

export function clampRect(r: Rect, w: number, h: number): Rect {
  const x = Math.max(0, Math.min(r.x, w));
  const y = Math.max(0, Math.min(r.y, h));
  return { x, y, w: Math.max(1, Math.min(r.w, w - x)), h: Math.max(1, Math.min(r.h, h - y)) };
}

function scaleRect(r: Rect, s: number, pad: number): Rect {
  return { x: (r.x - pad) * s, y: (r.y - pad) * s, w: (r.w + pad * 2) * s, h: (r.h + pad * 2) * s };
}

function pixelate(ctx: Ctx2D, canvas: AnyCanvas, r: Rect) {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const w = Math.min(canvas.width - x, Math.ceil(r.w));
  const h = Math.min(canvas.height - y, Math.ceil(r.h));
  if (w <= 0 || h <= 0) return;
  const block = Math.max(8, Math.round(Math.min(w, h) / 3));
  const small = new OffscreenCanvas(Math.max(1, Math.ceil(w / block)), Math.max(1, Math.ceil(h / block)));
  const sctx = small.getContext('2d')!;
  sctx.drawImage(canvas, x, y, w, h, 0, 0, small.width, small.height);
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, small.width, small.height, x, y, w, h);
  ctx.restore();
}

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function hexToRgba(hex: string, alpha: number): string {
  const rgb = hexToRgb(hex) ?? [249, 115, 22];
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

/** Noir ou blanc selon la luminance du fond. */
function readableOn(hex: string): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return '#fff';
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return lum > 0.6 ? '#111827' : '#fff';
}
