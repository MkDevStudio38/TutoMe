import { useEffect, useState } from 'preact/hooks';
import { checkAi, isChromeAiSupported, type AiCheck } from '../lib/ai';
import { IS_DESKTOP } from '../lib/platform';
import { loadSettings, saveSettings } from '../lib/settings';
import type { AiProvider, AiSettings, Settings } from '../lib/types';

const PROVIDERS: { id: AiProvider; label: string; help: string }[] = [
  { id: 'none', label: 'Aucun', help: 'Les étapes sont rédigées par des modèles de phrases, sans IA.' },
  {
    id: 'chrome',
    label: 'Gemini Nano (intégré à Chrome)',
    help: "Gratuit et local. Chrome télécharge le modèle une fois (environ 2 Go). Il faut Chrome 138 ou plus récent, 22 Go libres et 16 Go de mémoire ou une carte graphique de plus de 4 Go.",
  },
  {
    id: 'ollama',
    label: 'Ollama (sur cet ordinateur)',
    help: 'Gratuit et local. Installez Ollama (ollama.com), puis un modèle, par exemple « ollama pull llama3.2 » ou « ollama pull mistral ».',
  },
  {
    id: 'openai',
    label: 'Service en ligne (API compatible OpenAI)',
    help: "Avec votre propre clé : OpenAI, Mistral, Groq, OpenRouter… Le texte des étapes (pas les captures) est envoyé à ce service. La clé reste sur cet ordinateur.",
  },
];

export function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [check, setCheck] = useState<AiCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  useEffect(() => {
    document.title = 'TutoMe · Réglages';
    loadSettings().then(setSettings);
  }, []);

  if (!settings) return <main class="page" />;

  const providers = PROVIDERS.filter((p) => p.id !== 'chrome' || isChromeAiSupported() || settings.ai.provider === 'chrome');

  const update = async (patch: Partial<Settings>) => setSettings(await saveSettings(patch));
  const updateAi = async (patch: Partial<AiSettings>) => {
    setCheck(null);
    await update({ ai: { ...settings.ai, ...patch } });
  };

  const test = async () => {
    setChecking(true);
    setCheck(null);
    setProgress(null);
    setCheck(await checkAi(settings.ai, (r) => setProgress(r)));
    setProgress(null);
    setChecking(false);
  };

  const ai = settings.ai;
  return (
    <main class="page settings">
      <h1>Réglages</h1>

      <section class="panel">
        <h2>Assistant de rédaction (IA)</h2>
        <p class="muted">
          L'assistant reformule les étapes et propose un titre et une description, depuis l'éditeur d'un guide. Seul le
          texte des étapes lui est transmis, jamais les captures.
        </p>
        <fieldset class="choices">
          <legend class="sr-only">Moteur d'IA</legend>
          {providers.map((p) => (
            <label key={p.id} class={`choice${ai.provider === p.id ? ' selected' : ''}`}>
              <input type="radio" name="provider" checked={ai.provider === p.id} onChange={() => updateAi({ provider: p.id })} />
              <span>
                <strong>{p.label}</strong>
                <br />
                <span class="muted small">{p.help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {!isChromeAiSupported() && !IS_DESKTOP && (
          <p class="muted small">Gemini Nano n'est pas proposé par ce navigateur (Edge et Opera ne l'ont pas encore).</p>
        )}

        {ai.provider === 'ollama' && (
          <div class="fields">
            <Field label="Adresse d'Ollama" value={ai.ollamaUrl} onChange={(v) => updateAi({ ollamaUrl: v })} />
            <Field label="Modèle" value={ai.ollamaModel} hint="Nom affiché par « ollama list », par exemple llama3.2 ou mistral." onChange={(v) => updateAi({ ollamaModel: v })} />
            {!IS_DESKTOP && (
              <p class="muted small">
                TutoMe retire lui-même l'en-tête qui fait refuser les extensions par Ollama. Si vous voyez quand même une erreur 403,
                définissez la variable d'environnement <code>OLLAMA_ORIGINS=chrome-extension://*</code> puis relancez Ollama.
              </p>
            )}
          </div>
        )}

        {ai.provider === 'openai' && (
          <div class="fields">
            <Field label="Adresse de l'API" value={ai.apiUrl} hint="OpenAI : https://api.openai.com/v1 · Mistral : https://api.mistral.ai/v1 · Groq : https://api.groq.com/openai/v1" onChange={(v) => updateAi({ apiUrl: v })} />
            <Field label="Clé API" value={ai.apiKey} secret onChange={(v) => updateAi({ apiKey: v })} />
            <Field label="Modèle" value={ai.apiModel} hint="Par exemple gpt-4o-mini, mistral-small-latest, llama-3.1-8b-instant." onChange={(v) => updateAi({ apiModel: v })} />
          </div>
        )}

        {ai.provider !== 'none' && (
          <div class="test-row">
            <button class="btn" onClick={test} disabled={checking}>
              {checking ? 'Test en cours…' : 'Tester la connexion'}
            </button>
            {progress !== null && <span class="muted small">Téléchargement du modèle : {Math.round(progress * 100)} %</span>}
            {check && (
              <span class={`check-result ${check.ok ? 'ok' : 'ko'}`} role="status">
                {check.message}
              </span>
            )}
          </div>
        )}
      </section>

      <section class="panel">
        <h2>Captures</h2>
        <label class="field">
          <span>Couleur de la mise en évidence automatique</span>
          <input type="color" value={settings.highlightColor} onInput={(e) => update({ highlightColor: e.currentTarget.value })} />
        </label>
        {!IS_DESKTOP && (
          <label class="check">
            <input type="checkbox" checked={settings.maskAllInputs} onChange={(e) => update({ maskAllInputs: e.currentTarget.checked })} />
            <span>Masquer toutes les valeurs saisies (pas seulement mots de passe, e-mails et cartes)</span>
          </label>
        )}
      </section>
    </main>
  );
}

function Field({ label, value, hint, secret, onChange }: { label: string; value: string; hint?: string; secret?: boolean; onChange: (v: string) => void }) {
  const [shown, setShown] = useState(false);
  return (
    <label class="field">
      <span>{label}</span>
      <span class="field-input">
        {secret && !shown ? (
          <input type="password" value={value} autoComplete="off" onChange={(e) => onChange(e.currentTarget.value)} />
        ) : (
          <input type="text" value={value} autoComplete="off" spellcheck={false} onChange={(e) => onChange(e.currentTarget.value)} />
        )}
        {secret && (
          <button
            type="button"
            class="btn btn-icon"
            title={shown ? 'Masquer la clé' : 'Afficher la clé'}
            aria-label={shown ? 'Masquer la clé' : 'Afficher la clé'}
            aria-pressed={shown}
            onClick={(e) => {
              e.preventDefault();
              setShown(!shown);
            }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              {shown ? (
                <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 3.9M6.1 6.1A17 17 0 0 0 2 12s4 7 10 7a9.8 9.8 0 0 0 4.1-.9" />
              ) : (
                <>
                  <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
                  <circle cx="12" cy="12" r="3" />
                </>
              )}
            </svg>
          </button>
        )}
      </span>
      {hint && <span class="muted small">{hint}</span>}
    </label>
  );
}
