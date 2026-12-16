// SpeakingOS desktop frontend (Tauri global API, no bundler).
// Recording itself happens in Rust (cpal + VAD); this side sends intents
// and renders states the backend emits:
//   recording:state {recording, startedBy}
//   recording:level {dbfs, peakDbfs, speechDetected, elapsedMs}
//   flow:status     {kind: uploading|transcribing|transcript|assessing|done|no-speech|error, ...}
//   hotkey:mode     {mode: hook|none}
if (!window.__TAURI__) {
  document.getElementById('status').textContent =
    'Tauri API unavailable — this page must run inside the SpeakingOS desktop app.';
  throw new Error('window.__TAURI__ is undefined');
}
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;

const $ = (id) => document.getElementById(id);
const recordButton = $('record-button');
const levelFill = $('level-fill');
const statusEl = $('status');
const questionEl = $('question');
const resultEl = $('result');
const resultLabel = $('result-label');
const resultText = $('result-text');
const feedbackEl = $('feedback');
const bandScoreEl = $('band-score');
const scoreListEl = $('score-list');
const band7El = $('band7');

let recording = false;

function setStatus(text) {
  statusEl.textContent = text;
}

function showFlowStatus(status) {
  switch (status.kind) {
    case 'uploading':
      setStatus('Uploading your answer…');
      return;
    case 'transcribing':
      setStatus('Transcribing your answer…');
      return;
    case 'transcript':
      resultEl.hidden = false;
      feedbackEl.hidden = true;
      resultLabel.textContent = 'Transcript (confirm it in the web app to assess)';
      resultText.textContent = status.text;
      setStatus('Transcript ready.');
      return;
    case 'assessing':
      setStatus('Assessing your answer…');
      return;
    case 'done':
      resultEl.hidden = false;
      feedbackEl.hidden = false;
      resultLabel.textContent = 'Transcript';
      resultText.textContent = status.transcript;
      bandScoreEl.textContent = Number(status.feedback.bandScore).toFixed(1);
      scoreListEl.replaceChildren(
        ...[
          ['Grammar', status.feedback.grammarScore],
          ['Vocabulary', status.feedback.vocabularyScore],
          ['Fluency', status.feedback.fluencyScore],
          ['Coherence', status.feedback.coherenceScore],
          ['Naturalness', status.feedback.naturalnessScore],
        ].map(([label, score]) => {
          const li = document.createElement('li');
          li.textContent = label + ': ' + Number(score).toFixed(1);
          return li;
        }),
      );
      band7El.textContent = status.feedback.band7Version;
      setStatus('Assessment complete.');
      return;
    case 'no-speech':
    case 'error':
      setStatus(status.message);
      return;
    default:
      return;
  }
}

function onRecordingState(payload) {
  recording = Boolean(payload.recording);
  recordButton.textContent = recording ? 'Finish recording' : 'Start recording';
  recordButton.classList.toggle('is-recording', recording);
  if (recording) {
    setStatus(
      payload.startedBy === 'hotkey'
        ? 'Recording… release Ctrl+Space to submit.'
        : 'Recording… finish when you have answered.',
    );
  } else {
    levelFill.style.width = '0%';
  }
}

function onLevel(payload) {
  if (!recording) return;
  const pct = Math.max(0, Math.min(100, ((Number(payload.dbfs) + 55) / 45) * 100));
  levelFill.style.width = pct + '%';
  if (!payload.speechDetected && Number(payload.elapsedMs) >= 3000) {
    setStatus('No speech detected yet — check your microphone and speak up.');
  }
}

recordButton.addEventListener('click', async () => {
  try {
    if (recording) {
      await invoke('stop_recording');
    } else {
      await invoke('start_recording', { startedBy: 'manual' });
    }
  } catch (error) {
    setStatus(String(error));
  }
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && recording) {
    invoke('cancel_recording').catch(() => undefined);
  }
});

async function loadToday() {
  try {
    const today = await invoke('get_today');
    questionEl.textContent = today.content;
  } catch {
    questionEl.textContent = 'API unreachable — check Settings (the API must be running).';
  }
}

async function initSettingsForm() {
  const apiInput = $('setting-api-base');
  const questionInput = $('setting-question-id');
  const tokenInput = $('setting-access-token');
  const autoAssessInput = $('setting-auto-assess');
  const settingsStatus = $('setting-status');

  const current = await invoke('get_settings');
  apiInput.value = current.apiBaseUrl;
  questionInput.value = current.questionId;
  tokenInput.value = current.accessToken ?? '';
  autoAssessInput.checked = current.autoAssess;

  $('setting-save').addEventListener('click', async () => {
    try {
      const saved = await invoke('set_settings', {
        settings: {
          apiBaseUrl: apiInput.value,
          questionId: questionInput.value,
          accessToken: tokenInput.value.trim(),
          autoAssess: autoAssessInput.checked,
        },
      });
      apiInput.value = saved.apiBaseUrl;
      settingsStatus.textContent = 'Saved.';
      await loadToday();
    } catch (error) {
      settingsStatus.textContent = String(error);
    }
  });
}

(async () => {
  await listen('flow:status', (event) => showFlowStatus(event.payload));
  await listen('recording:state', (event) => onRecordingState(event.payload));
  await listen('recording:level', (event) => onLevel(event.payload));
  await listen('hotkey:mode', (event) => {
    if (event.payload.mode === 'none') {
      $('hotkey-hint').textContent = 'Push-to-talk hook unavailable — use the record button below.';
    }
  });
  await initSettingsForm();
  await loadToday();
})();
