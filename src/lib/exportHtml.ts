import { shownUrl, type Guide, type Step } from './types';

// Export d'un guide en page HTML autonome : un seul fichier, images intégrées, aucun script.
// La même mise en page sert à l'impression PDF.

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export const GUIDE_CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f6f7f9; color: #1f2937; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.guide { max-width: 860px; margin: 0 auto; padding: 48px 24px 64px; }
.guide-header { margin-bottom: 32px; }
.guide-header h1 { font-size: 30px; line-height: 1.2; margin: 0 0 8px; color: #111827; }
.guide-meta { color: #6b7280; font-size: 14px; margin: 0; }
.guide-desc { margin: 16px 0 0; white-space: pre-wrap; }
.step { background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 20px; margin: 0 0 20px; break-inside: avoid; page-break-inside: avoid; }
.step-head { display: flex; gap: 14px; align-items: flex-start; }
.step-num { flex: none; width: 32px; height: 32px; border-radius: 50%; background: #2563eb; color: #fff; font-weight: 600; display: grid; place-items: center; font-size: 15px; }
.step-text { margin: 4px 0 0; font-size: 17px; white-space: pre-wrap; }
.step-url { margin: 4px 0 0; font-size: 13px; color: #6b7280; word-break: break-all; }
.step-img { display: block; width: 100%; height: auto; margin-top: 16px; border: 1px solid #e5e7eb; border-radius: 8px; }
.guide-footer { margin-top: 40px; color: #9ca3af; font-size: 13px; text-align: center; }
@media print {
  body { background: #fff; }
  .guide { padding: 0; max-width: none; }
  .step { border-color: #d1d5db; }
  .step-img { max-height: 15cm; object-fit: contain; }
  @page { margin: 1.5cm; }
}
`;

export interface GuideDocument {
  title: string;
  css: string;
  body: string;
}

export async function buildGuideDocument(guide: Guide, steps: Step[]): Promise<GuideDocument> {
  const parts: string[] = [];
  const date = new Date(guide.updatedAt).toLocaleDateString('fr-FR', { dateStyle: 'long' });
  parts.push('<main class="guide">');
  parts.push('<header class="guide-header">');
  parts.push(`<h1>${escapeHtml(guide.title)}</h1>`);
  parts.push(`<p class="guide-meta">${steps.length} étape${steps.length > 1 ? 's' : ''} · mis à jour le ${escapeHtml(date)}</p>`);
  if (guide.description.trim()) parts.push(`<p class="guide-desc">${escapeHtml(guide.description)}</p>`);
  parts.push('</header>');

  for (const [i, step] of steps.entries()) {
    parts.push('<section class="step">');
    parts.push('<div class="step-head">');
    parts.push(`<div class="step-num">${i + 1}</div>`);
    parts.push('<div>');
    parts.push(`<p class="step-text">${escapeHtml(step.text)}</p>`);
    const url = shownUrl(step);
    if (url) parts.push(`<p class="step-url">${escapeHtml(url)}</p>`);
    parts.push('</div></div>');
    if (step.image) {
      const src = await blobToDataUrl(step.image);
      parts.push(`<img class="step-img" src="${src}" alt="Capture de l'étape ${i + 1}">`);
    }
    parts.push('</section>');
  }

  parts.push('<footer class="guide-footer">Guide créé avec TutoMe, gratuit et open source.</footer>');
  parts.push('</main>');
  return { title: guide.title, css: GUIDE_CSS, body: parts.join('\n') };
}

export async function buildGuideHtml(guide: Guide, steps: Step[]): Promise<string> {
  const doc = await buildGuideDocument(guide, steps);
  return `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(doc.title)}</title>
<style>${doc.css}</style>
</head>
<body>
${doc.body}
</body>
</html>
`;
}

export function slugify(s: string): string {
  return (
    s
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'guide'
  );
}

export function downloadText(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
