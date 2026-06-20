class AudioSource {
  constructor(audioContext, config = {}) {
    this._ctx = audioContext;
    this._chunkDurationMs = config.chunkDurationMs ?? 100;
    this._jitter = config.jitter ?? null; // { min, max } in ms
    this._onChunkCb = null;
    this._onEndCb = null;
    this._running = false;
    this._pendingTimeouts = [];
  }

  onChunk(callback) {
    this._onChunkCb = callback;
  }

  onEnd(callback) {
    this._onEndCb = callback;
  }

  async start(url) {
    if (this._running) return;
    this._running = true;

    const response = await fetch(url);
    const arrayBuffer = await response.arrayBuffer();
    const audioBuffer = await this._ctx.decodeAudioData(arrayBuffer);

    const sampleRate = audioBuffer.sampleRate;
    const chunkSamples = Math.floor((this._chunkDurationMs / 1000) * sampleRate);
    const totalSamples = audioBuffer.length;
    const numChannels = audioBuffer.numberOfChannels;

    // Pull all channel data upfront (Float32Arrays are views into the AudioBuffer)
    const channels = [];
    for (let c = 0; c < numChannels; c++) {
      channels.push(audioBuffer.getChannelData(c));
    }

    let offset = 0;
    let chunkIndex = 0;

    const emitNext = () => {
      if (!this._running || offset >= totalSamples) {
        if (this._onEndCb) this._onEndCb();
        return;
      }

      // Last chunk may be smaller than chunkSamples
      const samplesThisChunk = Math.min(chunkSamples, totalSamples - offset);
      const chunk = this._ctx.createBuffer(numChannels, samplesThisChunk, sampleRate);

      for (let c = 0; c < numChannels; c++) {
        chunk.copyToChannel(channels[c].subarray(offset, offset + samplesThisChunk), c);
      }

      offset += samplesThisChunk;
      chunkIndex++;

      if (this._onChunkCb) this._onChunkCb(chunk);

      if (offset < totalSamples && this._running) {
        let delay = this._chunkDurationMs;
        if (this._jitter) {
          delay += this._jitter.min + Math.random() * (this._jitter.max - this._jitter.min);
        }
        const id = setTimeout(emitNext, delay);
        this._pendingTimeouts.push(id);
      } else if (offset >= totalSamples) {
        if (this._onEndCb) this._onEndCb();
      }
    };

    emitNext();
  }

  stop() {
    this._running = false;
    this._pendingTimeouts.forEach(id => clearTimeout(id));
    this._pendingTimeouts = [];
  }
}
