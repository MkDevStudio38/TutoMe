import type { Rect } from './types';

// Dessin des annotations sur les captures. Utilise OffscreenCanvas : fonctionne dans le
// service worker comme dans les pages de l'extension.

export interface AnnotateOptions {
  /** Facteur entre pixels CSS et pixels de la capture. */
  scale: number;
  point?: { x: number; y: number };
  targetRect?: Rect;
  maskRects: Rect[];
  color: string;
}

export const IMAGE_TYPE = 'image/webp';
const IMAGE_QUALITY = 0.9;

export async function dataUrlToBitmap(dataUrl: string): Promise<ImageBitmap> {
  const blob = await (await fetch(dataUrl)).blob();
  return createImageBitmap(blob);
}

/** Floute (pixelise) les zones sensibles. Renvoie un canvas prêt à être annoté. */
export function maskedCanvas(bitmap: ImageBitmap, maskRects: Rect[], scale: number): OffscreenCanvas {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  for (const r of maskRects) pixelate(ctx, canvas, scaleRect(r, scale, 4));
  return canvas;
}

export async function renderAnnotated(base: OffscreenCanvas, opts: AnnotateOptions): Promise<Blob> {
  const canvas = new OffscreenCanvas(base.width, base.height);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(base, 0, 0);
  const s = opts.scale;

  const target = opts.targetRect;
  const viewportArea = base.width * base.height;
  if (target && target.w > 0 && target.h > 0) {
    const r = scaleRect(target, s, 6);
    // On évite d'encadrer les très grands blocs (conteneurs, page entière) : le cercle suffit.
    if (r.w * r.h < viewportArea * 0.35) {
      ctx.save();
      ctx.strokeStyle = opts.color;
      ctx.lineWidth = Math.max(2, 3 * s);
      roundRect(ctx, r.x, r.y, r.w, r.h, 6 * s);
      ctx.stroke();
      ctx.restore();
    }
  }

  if (opts.point) {
    const x = opts.point.x * s;
    const y = opts.point.y * s;
    const radius = 22 * s;
    ctx.save();
    ctx.fillStyle = hexToRgba(opts.color, 0.25);
    ctx.strokeStyle = opts.color;
    ctx.lineWidth = Math.max(2, 3 * s);
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  return canvas.convertToBlob({ type: IMAGE_TYPE, quality: IMAGE_QUALITY });
}

export function canvasToBlob(canvas: OffscreenCanvas): Promise<Blob> {
  return canvas.convertToBlob({ type: IMAGE_TYPE, quality: IMAGE_QUALITY });
}

function scaleRect(r: Rect, s: number, pad: number): Rect {
  return { x: (r.x - pad) * s, y: (r.y - pad) * s, w: (r.w + pad * 2) * s, h: (r.h + pad * 2) * s };
}

function pixelate(ctx: OffscreenCanvasRenderingContext2D, canvas: OffscreenCanvas, r: Rect) {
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

function roundRect(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return `rgba(249,115,22,${alpha})`;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
}
