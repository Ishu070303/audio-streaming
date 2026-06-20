# Med-Stream · Physiological Audio Pipeline Simulator

A vanilla-JS, zero-dependency web app that simulates the real-time audio pipeline of a medical device (e.g. a digital stethoscope). Open `index.html` in any modern browser — no build step, no server required.

---

## How to run

**Option 1 — just open the file (simplest)**

```
double-click index.html
```

Works in Firefox. Chrome and Safari block `fetch()` on `file://` URLs by default (CORS restriction), so the audio file won't load.

**Option 2 — local HTTP server (recommended for Chrome/Safari)**

Any static file server works. Pick whichever you have:

```bash
# Python 3 (built into macOS / most Linux)
python3 -m http.server 8080

# Node.js (npx, no install needed)
npx serve .

# Node.js http-server
npx http-server -p 8080
```

Then open `http://localhost:8080` in your browser.

**Using the app**

1. Toggle **Network Jitter** on or off before starting (locked during playback).
2. Adjust the **Volume** slider as needed.
3. Click **START** — the status moves from `BUFFERING` (filling the 3-chunk jitter buffer) to `STREAMING` once playback begins.
4. Watch the **Jitter Buffer** bar and **Event Log** in real time. With jitter on, occasional `UNDERRUN` events will appear as chunks arrive too late.
5. Click **STOP** to tear down the stream and reset.

**Browser support**

| Browser | Works via `file://` | Works via `localhost` |
|---|---|---|
| Firefox | Yes | Yes |
| Chrome | No (fetch blocked) | Yes |
| Safari | No (fetch blocked) | Yes |
| Edge | No (fetch blocked) | Yes |

---

## Architecture

```
┌──────────────────────────────┐        onChunk(chunk)        ┌──────────────────────────────┐
│         AudioSource          │ ────────────────────────────▶ │       StreamingPlayer        │
│       src/audioSource.js     │                               │     src/streamingSource.js   │
│                              │                               │                              │
│  fetch → decodeAudioData     │                               │  jitter buffer (queue)       │
│  slice into 100 ms chunks    │                               │  AudioBufferSourceNode       │
│  setTimeout × chunk count    │                               │  sample-accurate scheduling  │
└──────────────────────────────┘                               └──────────────┬───────────────┘
                                                                              │
                                                                              ▼
                                                               AudioContext.destination (speakers)
```

The entire communication surface between the two classes is **one callback**: `onChunk(chunk: AudioBuffer) => void`. That is intentional and load-bearing — see the next section.

---

## Why the source and player are decoupled

The two classes live in separate files and have no `import`, no shared state, and no direct method calls between them. `AudioSource` never touches the player; `StreamingPlayer` never touches the source.

The contract is:

- **AudioSource** calls a registered callback with an `AudioBuffer` each time a chunk is ready.
- **StreamingPlayer** exposes `enqueueChunk(chunk)` and treats every `AudioBuffer` it receives identically, regardless of origin.

This mirrors how a real medical-device pipeline works. The audio player should not care whether PCM frames arrive from a local file, a Bluetooth serial port, or a cloud relay — it only cares that frames arrive at a roughly constant rate and that each frame is a valid `AudioBuffer`.

### What swapping in a real WebSocket source requires

Exactly this:

```js
// Replace AudioSource with a WebSocket source
const ws = new WebSocket('wss://device.hospital.local/stream');
ws.binaryType = 'arraybuffer';

ws.onmessage = async (event) => {
  const raw = event.data;                              // PCM bytes from the device
  const audioBuffer = await decodeFrameToAudioBuffer(raw, audioCtx);
  player.enqueueChunk(audioBuffer);                   // same call, zero changes to StreamingPlayer
};
```

`StreamingPlayer` receives zero changes. `AudioSource` is simply swapped out. The decoupling means the player is already production-ready for a real network source today.

---

## Buffering strategy

### The jitter buffer

Before any audio is scheduled for playback, `StreamingPlayer` accumulates **3 chunks** (300 ms of audio) in an in-memory queue. This is the *jitter buffer* — a technique borrowed from VoIP and streaming media stacks.

**Why 3 chunks (300 ms)?**

The default jitter configuration adds between 20 ms and 120 ms of extra delay to each chunk. In the worst case, five consecutive chunks each arrive 120 ms late, temporarily stalling the queue. A 300 ms prefill gives the player ~3 chunk-widths of slack before it would ever stall during normal jitter — which is the entire design goal of the buffer.

The tradeoff is startup latency: the user hears nothing for the first ~300 ms after clicking Start. For a device that streams continuously this is invisible; for a device with push-to-listen semantics (like a stethoscope) you'd tune this down to 1–2 chunks and accept more underruns.

### The look-ahead scheduler

Once playback begins, a lightweight 50 ms timer runs the scheduler loop. Each tick it asks:

> "Is `nextStartTime` more than 300 ms in the future? If not, schedule another chunk."

This decouples the scheduler's *polling rate* (50 ms) from the *audio clock*. Chunks are always handed to the Web Audio API with a future `audioContext.currentTime + offset` timestamp, so the audio hardware plays them back with sample-accurate gapless continuity even if JavaScript's main thread is briefly busy.

**Why sample-accurate scheduling instead of `setTimeout`?**

`setTimeout` and `Date.now()` operate on the JavaScript event loop, which has millisecond-scale jitter and can be delayed by GC, layout, or other tasks. The Web Audio API's internal clock (`AudioContext.currentTime`) runs on a dedicated audio thread at the hardware sample rate. Scheduling with `source.start(nextStartTime)` instructs that thread directly — the browser guarantees gap-free playback to within a single sample (~22 µs at 44100 Hz).

---

## Browser autoplay policy

Modern browsers (Chrome, Safari, Firefox) suspend any `AudioContext` that was created without a user gesture. If you call `new AudioContext()` on page load, it starts in the `"suspended"` state and produces no sound — silently.

This app handles it by creating the `AudioContext` *inside* the click handler:

```js
startStopBtn.addEventListener('click', async () => {
  audioCtx = new AudioContext();          // created inside the gesture
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();             // explicit resume as a belt-and-suspenders
  }
  // ...
});
```

Creating the context inside a user gesture satisfies the autoplay policy in all browsers. The explicit `resume()` is a belt-and-suspenders guard for edge cases (e.g. some Safari versions that require it regardless).

The old context is also fully closed (`audioCtx.close()`) on Stop, which releases the audio thread and any hardware lock, so the same user can start a new session without the browser complaining about multiple active contexts.

---

## Jitter simulation and absorption

### Simulation (AudioSource)

Each chunk is emitted on a `setTimeout` whose delay is:

```
delay = chunkDurationMs + random(jitter.min, jitter.max)
```

With the default config (`{min: 20, max: 120}`) this adds between 20 and 120 ms of random extra delay before each chunk is delivered to the player. This models a real network where packets are subject to variable queuing delay (router congestion, wireless retransmit, OS socket buffering).

The jitter is applied *per chunk*, independently. This means back-to-back chunks can arrive with very different delays, producing the bursty delivery pattern that stresses real streaming pipelines.

### Absorption (StreamingPlayer)

The player absorbs jitter at two levels:

1. **Pre-roll buffer** — the 3-chunk jitter buffer described above. As long as chunks arrive within a 300 ms window of their expected time, the buffer never drains and playback is seamless.

2. **Look-ahead scheduling** — because chunks are scheduled 300 ms ahead of `currentTime`, a chunk that arrives 250 ms late still makes it into the schedule before its slot is due to play.

### Underrun handling

If the queue drains despite both defences (e.g. jitter was set very high, or the stream has genuinely ended):

1. The scheduler detects `queue.length === 0` while `nextStartTime` needs advancing.
2. It inserts a **100 ms silent `AudioBuffer`** at `nextStartTime` so the audio clock keeps moving — this prevents the timeline from desynchronising on recovery.
3. It fires `onUnderrun()` once per stall (edge-triggered, not level-triggered — a 500 ms dry spell fires the callback exactly once).
4. When chunks resume, the scheduler clears the underrun state and resumes normal scheduling without a skip or pop, because `nextStartTime` was kept consistent throughout.

The user sees the underrun count increment and a red event-log entry; the audio degrades gracefully to silence rather than glitching, crashing, or repeating the last frame.

---

## Tradeoffs

| Decision | Chosen approach | Alternative / cost |
|---|---|---|
| Chunk size | 100 ms | Smaller (e.g. 20 ms) reduces latency but creates more scheduler overhead and more underrun risk on slow machines. Larger (e.g. 500 ms) is more resilient but adds noticeable latency. |
| Prebuffer depth | 3 chunks (300 ms) | Tunable. Lower = faster start + more underruns under jitter. Higher = smoother but more startup delay. |
| Silence on underrun | 100 ms silent buffer | Could instead replay the last chunk (bad for medical audio — never repeat a heartbeat sample), or pause entirely (audio clock desync on recovery). Silence is always safe. |
| Scheduler interval | 50 ms | A shorter interval (10 ms) would schedule more eagerly but burns more CPU. A longer interval (200 ms) risks the lookahead window closing before a chunk is scheduled. 50 ms is the de-facto Web Audio scheduling convention. |
| Lookahead window | 300 ms | Must be larger than the scheduler interval + worst-case jitter to guarantee a chunk is always scheduled before its play time. 300 ms covers the 120 ms max jitter with comfortable margin. |
| AudioContext lifetime | Created on Start, closed on Stop | Keeping a single long-lived suspended context is an alternative; chosen approach avoids suspended-context edge cases and is simpler to reason about. |
| Underrun report granularity | Once per stall | Could report per-silence-chunk (noisy) or never (invisible). Once-per-stall matches the user mental model: each reported underrun is a distinct audio gap. |

---

## File structure

```
audio-streaming/
├── index.html              # UI shell, loads scripts in dependency order
├── style.css               # Dark-mode dashboard, monospace stats
├── assets/
│   └── heartbeat.wav       # Synthesized 70 BPM heartbeat, 10 s, 44100 Hz mono 16-bit PCM
└── src/
    ├── audioSource.js      # AudioSource — simulates the device/network layer
    ├── streamingSource.js  # StreamingPlayer — audio scheduler, knows nothing about the source
    └── main.js             # UI wiring, stat updates, event log
```
