import { getGuide, getSteps } from '../lib/db';
import { buildGuideDocument } from '../lib/exportHtml';

// Page d'impression : affiche le guide avec la mise en page d'export, puis ouvre la boîte
// d'impression du navigateur (choisir « Enregistrer au format PDF »).

async function main() {
  const id = location.hash.slice(1);
  const guide = await getGuide(id);
  if (!guide) {
    document.body.textContent = 'Guide introuvable.';
    return;
  }
  const doc = await buildGuideDocument(guide, await getSteps(id));
  document.title = doc.title;
  const style = document.createElement('style');
  style.textContent = doc.css;
  document.head.append(style);
  document.getElementById('app')!.innerHTML = doc.body;
  await Promise.all(
    Array.from(document.images).map((img) => (img.complete ? Promise.resolve() : img.decode().catch(() => {}))),
  );
  window.print();
}

main();
