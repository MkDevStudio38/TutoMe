import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { getGuide, listGuides } from '../lib/db';
import { loadSettings, saveSettings } from '../lib/settings';
import type { Guide, Message, RecordingState, Settings } from '../lib/types';
import '../styles.css';

const editorUrl = (hash = '') => chrome.runtime.getURL(`editor.html${hash}`);

function openTab(url: string) {
  chrome.tabs.create({ url });
  window.close();
}

function Popup() {
  const [state, setState] = useState<RecordingState | null>(null);
  const [stepCount, setStepCount] = useState(0);
  const [recent, setRecent] = useState<Guide[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tabUrl, setTabUrl] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    chrome.runtime.sendMessage({ type: 'get-state' } satisfies Message).then(setState);
    listGuides().then((g) => setRecent(g.slice(0, 4)));
    loadSettings().then(setSettings);
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => setTabUrl(tab?.url));
  }, []);

  // Nombre d'étapes en direct pendant l'enregistrement.
  useEffect(() => {
    if (!state?.recording || !state.guideId) return;
    const id = state.guideId;
    const tick = () => getGuide(id).then((g) => setStepCount(g?.stepCount ?? 0));
    tick();
    const timer = setInterval(tick, 800);
    return () => clearInterval(timer);
  }, [state?.recording, state?.guideId]);

  if (!state || !settings) return <div class="popup" />;

  const capturable = !!tabUrl && /^(https?|file):/.test(tabUrl);

  const start = async () => {
    setBusy(true);
    const next = await chrome.runtime.sendMessage({ type: 'start-recording', multiTab: settings.multiTab } satisfies Message);
    setState(next);
    setBusy(false);
    window.close();
  };

  const stop = async () => {
    setBusy(true);
    await chrome.runtime.sendMessage({ type: 'stop-recording' } satisfies Message);
    window.close();
  };

  return (
    <div class="popup">
      <header class="popup-header">
        <img src="icons/icon48.png" alt="" />
        <h1>TutoMe</h1>
      </header>

      {state.recording ? (
        <>
          <div class="rec-status" role="status">
            <span class="rec-dot" />
            Enregistrement en cours · {stepCount} étape{stepCount > 1 ? 's' : ''}
          </div>
          <p class="muted small" style={{ margin: 0 }}>
            {state.multiTab ? 'Tous les onglets sont suivis.' : "Seul l'onglet de départ est suivi."}
          </p>
          <button class="btn btn-danger btn-block" onClick={stop} disabled={busy}>
            Arrêter et ouvrir le guide
          </button>
          <p class="muted small" style={{ margin: 0 }}>
            Effectuez votre tâche normalement : chaque clic et chaque saisie devient une étape.
          </p>
        </>
      ) : (
        <>
          {!capturable && (
            <p class="notice" style={{ margin: 0 }}>
              Cette page ne peut pas être enregistrée (pages internes du navigateur et boutiques d'extensions). Ouvrez un
              site web pour commencer.
            </p>
          )}
          <label class="check">
            <input
              type="checkbox"
              checked={settings.multiTab}
              onChange={async (e) => setSettings(await saveSettings({ multiTab: e.currentTarget.checked }))}
            />
            <span>
              Suivre plusieurs onglets
              <br />
              <span class="muted small">Les actions dans les autres onglets et les changements d'onglet deviennent des étapes.</span>
            </span>
          </label>
          <button class="btn btn-primary btn-block" onClick={start} disabled={busy}>
            Démarrer l'enregistrement
          </button>
          <p class="muted small" style={{ margin: 0 }}>
            Raccourci : <kbd>Alt</kbd> + <kbd>Maj</kbd> + <kbd>S</kbd>. Rien ne quitte votre ordinateur.
          </p>
        </>
      )}

      <label class="check">
        <input
          type="checkbox"
          checked={settings.maskAllInputs}
          onChange={async (e) => setSettings(await saveSettings({ maskAllInputs: e.currentTarget.checked }))}
        />
        <span>
          Masquer toutes les valeurs saisies
          <br />
          <span class="muted small">Mots de passe, e-mails et cartes bancaires sont toujours masqués.</span>
        </span>
      </label>

      {recent.length > 0 && (
        <div>
          <p class="section-title">Guides récents</p>
          <ul class="recent">
            {recent.map((g) => (
              <li key={g.id}>
                <a
                  href={editorUrl(`#/guide/${g.id}`)}
                  onClick={(e) => {
                    e.preventDefault();
                    openTab(editorUrl(`#/guide/${g.id}`));
                  }}
                >
                  <span class="title">{g.title}</span>
                  <span class="muted small">{g.stepCount}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      <footer class="popup-footer">
        <button class="link" onClick={() => openTab(editorUrl())}>
          Tous mes guides
        </button>
        <span class="muted small">v{chrome.runtime.getManifest().version}</span>
      </footer>
    </div>
  );
}

render(<Popup />, document.getElementById('app')!);
