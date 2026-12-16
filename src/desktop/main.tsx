import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import '../styles.css';
import { App } from '../editor/App';
import { initRecorder, onRecordingChange, setErrorHandler, startRecording, stopRecording } from './recorder';

function RecorderControls() {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    setErrorHandler(setError);
    return onRecordingChange(setRecording);
  }, []);
  return (
    <>
      {error && (
        <span class="desktop-error" role="alert">
          {error}{' '}
          <button class="link small" onClick={() => setError('')}>
            Fermer
          </button>
        </span>
      )}
      {recording ? (
        <button class="btn btn-danger" onClick={() => stopRecording()}>
          Arrêter l'enregistrement
        </button>
      ) : (
        <button
          class="btn btn-primary"
          title="Ctrl + Alt + S (Cmd + Option + S sur Mac)"
          onClick={() => {
            setError('');
            startRecording();
          }}
        >
          Démarrer l'enregistrement
        </button>
      )}
    </>
  );
}

initRecorder();
render(<App toolbar={<RecorderControls />} />, document.getElementById('app')!);
