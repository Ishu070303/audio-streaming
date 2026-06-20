class StreamingPlayer {
  constructor(audioContext, config = {}) {
    this.audioContext = audioContext;
    this._ctx = audioContext;
    this._prebufferCount = config.prebufferCount ?? 3;
    this._queue = [];
    this._buffering = true;
    this._running = false;
    this._nextStartTime = 0;
    this._schedulerTimer = null;
    this._underrunActive = false;
    this._numChannels = 1;
    this._onBufferLevelChangeCb = null;
    this._onUnderrunCb = null;
    this.gainNode = this.audioContext.createGain();
    this.gainNode.connect(this.audioContext.destination);
    this.gainNode.gain.value = 1;
  }

  onBufferLevelChange(callback) {
    this._onBufferLevelChangeCb = callback;
  }

  onUnderrun(callback) {
    this._onUnderrunCb = callback;
  }

  start() {
    this._running = true;
    this._buffering = true;
    this._queue = [];
    this._nextStartTime = 0;
    this._underrunActive = false;
    this._notifyBufferLevel();
  }

  stop() {
    this._running = false;
    this._buffering = true;
    this._queue = [];
    this._underrunActive = false;
    if (this._schedulerTimer !== null) {
      clearTimeout(this._schedulerTimer);
      this._schedulerTimer = null;
    }
    this._notifyBufferLevel();
  }

  enqueueChunk(chunk) {
    if (!this._running) return;

    this._numChannels = chunk.numberOfChannels;
    this._queue.push(chunk);
    this._notifyBufferLevel();

    if (this._buffering && this._queue.length >= this._prebufferCount) {
      this._buffering = false;
      // Small startup latency so the first scheduled chunk doesn't arrive in the past
      this._nextStartTime = this._ctx.currentTime + 0.08;
      this._runScheduler();
    }
  }

  setVolume(value){
    this.gainNode.gain.value = value
  }

  _runScheduler() {
    if (!this._running || this._buffering) return;

    // Schedule chunks up to 300 ms ahead using sample-accurate AudioContext time
    const lookahead = 0.3;

    while (this._nextStartTime < this._ctx.currentTime + lookahead) {
      if (this._queue.length === 0) {
        // Buffer underrun: fill with silence and fire callback once per stall
        if (!this._underrunActive) {
          this._underrunActive = true;
          if (this._onUnderrunCb) this._onUnderrunCb();
        }

        const silenceDuration = 0.1; // 100 ms
        const frameCount = Math.ceil(this._ctx.sampleRate * silenceDuration);
        const silence = this._ctx.createBuffer(
          this._numChannels,
          frameCount,
          this._ctx.sampleRate
        );
        const src = this._ctx.createBufferSource();
        src.buffer = silence;
        src.connect(this.gainNode);
        src.start(this._nextStartTime);
        this._nextStartTime += silenceDuration;
        break; // One silence chunk per scheduler tick to avoid over-filling
      }

      // Real chunk available — clear underrun state and schedule it
      this._underrunActive = false;
      const chunk = this._queue.shift();
      const src = this._ctx.createBufferSource();
      src.buffer = chunk;
      src.connect(this.gainNode);
      src.start(this._nextStartTime);
      this._nextStartTime += chunk.duration;
      this._notifyBufferLevel();
    }

    this._schedulerTimer = setTimeout(() => this._runScheduler(), 50);
  }

  get isBuffering() {
    return this._buffering;
  }

  _notifyBufferLevel() {
    if (this._onBufferLevelChangeCb) {
      this._onBufferLevelChangeCb(this._queue.length, this._buffering);
    }
  }
}
