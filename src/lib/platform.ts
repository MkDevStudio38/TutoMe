// Couche d'abstraction entre l'extension (API chrome.*) et l'application de bureau (Tauri).
// __DESKTOP__ est remplacé à la compilation : le code inutile est retiré de chaque version.

declare const __DESKTOP__: boolean;
export const IS_DESKTOP: boolean = typeof __DESKTOP__ !== 'undefined' && __DESKTOP__;

export async function storageGet<T>(key: string): Promise<T | undefined> {
  if (IS_DESKTOP) {
    const raw = localStorage.getItem(`tutome:${key}`);
    return raw ? (JSON.parse(raw) as T) : undefined;
  }
  const result = await chrome.storage.local.get(key);
  return result[key] as T | undefined;
}

export async function storageSet(key: string, value: unknown): Promise<void> {
  if (IS_DESKTOP) {
    localStorage.setItem(`tutome:${key}`, JSON.stringify(value));
    return;
  }
  await chrome.storage.local.set({ [key]: value });
}

/** Requête HTTP vers un service d'IA. Dans l'app de bureau, elle passe par Rust (pas de CORS). */
export async function httpFetch(url: string, init: RequestInit): Promise<Response> {
  if (IS_DESKTOP) {
    const { fetch: tauriFetch } = await import('@tauri-apps/plugin-http');
    return tauriFetch(url, init);
  }
  await allowLocalOllama(url);
  return fetch(url, init);
}

/**
 * Ollama refuse par défaut les requêtes venant d'une extension (en-tête Origin).
 * Pour l'adresse configurée, on retire cet en-tête, uniquement pour les requêtes de TutoMe.
 */
async function allowLocalOllama(url: string) {
  let host: string;
  try {
    const u = new URL(url);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return;
    host = u.host;
  } catch {
    return;
  }
  if (!chrome.declarativeNetRequest) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [
      {
        id: 1,
        priority: 1,
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
          requestHeaders: [{ header: 'origin', operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE }],
        },
        condition: {
          urlFilter: `|http://${host}/`,
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: [chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST],
        },
      },
    ],
  });
}

/** Enregistre un fichier texte (export HTML, Markdown…). */
export async function saveTextFile(filename: string, content: string, mime: string): Promise<boolean> {
  if (IS_DESKTOP) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const { writeTextFile } = await import('@tauri-apps/plugin-fs');
    const ext = filename.split('.').pop() ?? 'html';
    const path = await save({ defaultPath: filename, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] });
    if (!path) return false;
    await writeTextFile(path, content);
    return true;
  }
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}

/** Ouvre l'impression (PDF) d'un guide dont le HTML complet est fourni. */
export function printHtml(html: string, guideId: string) {
  if (!IS_DESKTOP) {
    window.open(chrome.runtime.getURL(`print.html#${guideId}`), '_blank');
    return;
  }
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(html);
  doc.close();
  frame.onload = () => {
    frame.contentWindow?.focus();
    frame.contentWindow?.print();
    setTimeout(() => frame.remove(), 60_000);
  };
}

export function appVersion(): string {
  if (IS_DESKTOP) return (import.meta.env.VITE_APP_VERSION as string | undefined) ?? '';
  return chrome.runtime.getManifest().version;
}
