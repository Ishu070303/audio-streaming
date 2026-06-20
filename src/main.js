const AUDIO_FILE = 'assets/heartbeat.wav';
const JITTER_CONFIG = { min: 20, max: 120 }; // ms
const PREBUFFER_COUNT = 3;
const MAX_LOG_ENTRIES = 80;

let audioCtx = null;
let source = null;
let player = null;
let running = false;
let currentVolume = 1;

const stats = {
  chunksReceived: 0,
  bufferLevel: 0,
  underruns: 0,
  status: 'IDLE',
};

// DOM refs
const startStopBtn = document.getElementById('startStopBtn');
const volumeSlider = document.getElementById('volumeSlider');
const jitterCheckbox = document.getElementById('jitterEnabled');
const streamStatusEl = document.getElementById('streamStatus');
const chunksReceivedEl = document.getElementById('chunksReceived');
const bufferLevelEl = document.getElementById('bufferLevel');
const bufferFillEl = document.getElementById('bufferFill');
const underrunCountEl = document.getElementById('underrunCount');
const eventLogEl = document.getElementById('eventLog');

startStopBtn.addEventListener('click', async () => {
  if (running) {
    await stopStream();
  } else {
    await startStream();
  }
});

async function startStream() {
  // AudioContext MUST be created inside the click handler (autoplay policy)
  audioCtx = new AudioContext();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  // Reset stats
  stats.chunksReceived = 0;
  stats.bufferLevel = 0;
  stats.underruns = 0;
  stats.status = 'BUFFERING';

  player = new StreamingPlayer(audioCtx, { prebufferCount: PREBUFFER_COUNT });

  player.onBufferLevelChange((level, buffering) => {
    stats.bufferLevel = level;
    if (!buffering && stats.status === 'BUFFERING') {
      stats.status = 'STREAMING';
      logEvent('Playback started — jitter buffer filled');
    }
    updateUI();
  });

  player.onUnderrun(() => {
    stats.underruns++;
    stats.status = 'UNDERRUN';
    logEvent(`UNDERRUN #${stats.underruns} — silence inserted`);
    updateUI();
    // Recover status after a short delay so it doesn't stay on UNDERRUN permanently
    setTimeout(() => {
      if (running && stats.status === 'UNDERRUN') {
        stats.status = 'STREAMING';
        updateUI();
      }
    }, 800);
  });

  player.start();
  player.setVolume(currentVolume);

  const useJitter = jitterCheckbox.checked;
  source = new AudioSource(audioCtx, {
    chunkDurationMs: 100,
    jitter: useJitter ? JITTER_CONFIG : null,
  });

  source.onChunk((chunk) => {
    stats.chunksReceived++;
    player.enqueueChunk(chunk);
    updateUI();
  });

  source.onEnd(() => {
    logEvent('Source stream ended');
    stats.status = 'ENDED';
    updateUI();
  });

  running = true;
  startStopBtn.textContent = 'STOP';
  jitterCheckbox.disabled = true;
  logEvent(`Stream started — jitter ${useJitter ? 'ON (' + JITTER_CONFIG.min + '-' + JITTER_CONFIG.max + 'ms)' : 'OFF'}`);
  updateUI();

  try {
    await source.start(AUDIO_FILE);
  } catch (err) {
    logEvent('ERROR: ' + err.message);
    stats.status = 'ERROR';
    updateUI();
  }
}

async function stopStream() {
  source?.stop();
  player?.stop();
  await audioCtx?.close();
  audioCtx = null;
  source = null;
  player = null;
  running = false;

  stats.status = 'IDLE';
  stats.bufferLevel = 0;
  startStopBtn.textContent = 'START';
  jitterCheckbox.disabled = false;
  logEvent('Stream stopped');
  updateUI();
}

function updateUI() {
  // Status badge
  streamStatusEl.textContent = stats.status;
  streamStatusEl.className = 'stat-value status-' + stats.status.toLowerCase();

  chunksReceivedEl.textContent = stats.chunksReceived;

  bufferLevelEl.textContent = stats.bufferLevel + ' chunks';
  const maxBar = Math.max(PREBUFFER_COUNT * 4, 1);
  const pct = Math.min((stats.bufferLevel / maxBar) * 100, 100);
  bufferFillEl.style.width = pct + '%';
  // Color the bar based on level
  if (stats.bufferLevel === 0) {
    bufferFillEl.style.background = 'var(--danger)';
  } else if (stats.bufferLevel < PREBUFFER_COUNT) {
    bufferFillEl.style.background = 'var(--warning)';
  } else {
    bufferFillEl.style.background = 'var(--accent2)';
  }

  underrunCountEl.textContent = stats.underruns;
  if (stats.underruns > 0) {
    underrunCountEl.classList.add('has-underruns');
  } else {
    underrunCountEl.classList.remove('has-underruns');
  }
}

function logEvent(msg) {
  const now = new Date();
  const ts = now.toTimeString().slice(0, 8) + '.' + String(now.getMilliseconds()).padStart(3, '0');

  const entry = document.createElement('div');
  entry.className = 'log-entry';

  const tsSpan = document.createElement('span');
  tsSpan.className = 'log-ts';
  tsSpan.textContent = ts;

  const msgSpan = document.createElement('span');
  msgSpan.className = 'log-msg';
  if (msg.includes('UNDERRUN') || msg.includes('ERROR')) {
    msgSpan.classList.add('log-warn');
  } else if (msg.includes('started') || msg.includes('Playback')) {
    msgSpan.classList.add('log-ok');
  }
  msgSpan.textContent = msg;

  entry.appendChild(tsSpan);
  entry.appendChild(msgSpan);
  eventLogEl.prepend(entry);

  // Trim old entries
  while (eventLogEl.children.length > MAX_LOG_ENTRIES) {
    eventLogEl.removeChild(eventLogEl.lastChild);
  }
}

volumeSlider.addEventListener('input', () => {
    currentVolume = parseFloat(volumeSlider.value);
    if (player) player.setVolume(currentVolume);
});

// Initial render
updateUI();
