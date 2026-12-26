/**
 * Precision Web Audio Engine for STL Record Playback.
 * Supports 15 orders of magnitude speed control (1e-6x to 1e9x),
 * linear-interpolated phase-accumulator playback, subsonic rumble filtering,
 * live FFT analyser, stereo routing, and 16/24-bit Stereo WAV export.
 */

export function routeStereo(rawL, rawR, { swapLR = false, invertR = false, monitorMode = "stereo" } = {}) {
  const L = swapLR ? rawR : rawL;
  const R = swapLR ? rawL : rawR;
  const n = Math.min(L.length, R.length);
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  const rSign = invertR ? -1 : 1;

  for (let i = 0; i < n; i++) {
    const l = L[i];
    const r = R[i] * rSign;
    if (monitorMode === "left") {
      outL[i] = l;
      outR[i] = 0;
    } else if (monitorMode === "right") {
      outL[i] = 0;
      outR[i] = r;
    } else if (monitorMode === "midside") {
      outL[i] = (l + r) * 0.5;
      outR[i] = (l - r) * 0.5;
    } else {
      outL[i] = l;
      outR[i] = r;
    }
  }
  return { left: outL, right: outR };
}

export class AudioEngine {
  constructor(onEnded) {
    this.onEnded = onEnded;
    this.ctx = null;
    this.sourceNode = null;
    this.procNode = null;
    this.hpfNode = null;
    this.gainNode = null;
    this.analyser = null;

    this.browserRateMin = 1e-6;
    this.browserRateMax = 1024;

    this.isPlaying = false;
    this.loop = true;
    this.reverse = false;
    this.multiplier = 1;
    this.gain = 0.85;
    this.hpfHz = 0; // 0 = off

    this.activeAudio = null;
    this.accumSamplePos = 0;
    this.playStartCtxTime = 0;
    this.playStartSamplePos = 0;
    this.lastFrameTime = performance.now();

    this._freqBuf = null;
    this._timeBuf = null;
  }

  getSignedRate() {
    return this.multiplier * (this.reverse ? -1 : 1);
  }

  usesNativeBufferNode() {
    return this.multiplier > 0 && this.multiplier >= this.browserRateMin && this.multiplier <= this.browserRateMax;
  }

  ensureContext(sampleRate) {
    if (!this.ctx || this.ctx.sampleRate !== sampleRate) {
      if (this.ctx) {
        try { this.ctx.close(); } catch {}
      }
      this.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate });
      try {
        const probe = this.ctx.createBufferSource();
        if (Number.isFinite(probe.playbackRate.minValue) && probe.playbackRate.minValue > 0) {
          this.browserRateMin = probe.playbackRate.minValue;
        }
        if (Number.isFinite(probe.playbackRate.maxValue) && probe.playbackRate.maxValue > this.browserRateMin) {
          this.browserRateMax = probe.playbackRate.maxValue;
        }
      } catch {}

      this.hpfNode = this.ctx.createBiquadFilter();
      this.hpfNode.type = "highpass";
      this.hpfNode.frequency.value = Math.max(1, this.hpfHz);

      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.gain;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.78;

      this.hpfNode.connect(this.gainNode);
      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this._freqBuf = new Uint8Array(this.analyser.frequencyBinCount);
      this._timeBuf = new Float32Array(this.analyser.fftSize);
    }

    if (this.ctx.state === "suspended") this.ctx.resume();
    this.updateFilter();
    this.gainNode.gain.value = this.gain;
  }

  updateFilter() {
    if (!this.hpfNode || !this.ctx) return;
    if (this.hpfHz > 0) {
      this.hpfNode.type = "highpass";
      this.hpfNode.frequency.setValueAtTime(this.hpfHz, this.ctx.currentTime);
    } else {
      // Bypass cleanly by setting shelf/lowpass or ultra-low cutoff
      this.hpfNode.type = "highpass";
      this.hpfNode.frequency.setValueAtTime(0.01, this.ctx.currentTime);
    }
  }

  setGain(v) {
    this.gain = v;
    if (this.gainNode) this.gainNode.gain.value = v;
  }

  setHpf(hz) {
    this.hpfHz = hz;
    this.updateFilter();
  }

  setActiveAudio(audioObj) {
    this.activeAudio = audioObj;
  }

  teardownNodes() {
    if (this.sourceNode) {
      this.sourceNode.onended = null;
      try { this.sourceNode.stop(); } catch {}
      try { this.sourceNode.disconnect(); } catch {}
      this.sourceNode = null;
    }
    if (this.procNode) {
      this.procNode.onaudioprocess = null;
      try { this.procNode.disconnect(); } catch {}
      this.procNode = null;
    }
  }

  syncSamplePosition() {
    if (!this.activeAudio) return 0;
    const n = this.activeAudio.left.length;
    if (this.isPlaying && this.usesNativeBufferNode() && this.ctx) {
      const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
      this.accumSamplePos = this.playStartSamplePos + elapsed * this.activeAudio.sampleRate * this.getSignedRate();
    } else if (this.isPlaying) {
      const now = performance.now();
      const dt = (now - this.lastFrameTime) / 1000;
      this.lastFrameTime = now;
      if (!this.procNode) {
        this.accumSamplePos += dt * this.activeAudio.sampleRate * this.getSignedRate();
      }
    }
    return ((this.accumSamplePos % n) + n) % n;
  }

  getProgressRatio() {
    if (!this.activeAudio) return 0;
    const n = this.activeAudio.left.length;
    const pos = this.syncSamplePosition();
    return n > 0 ? pos / n : 0;
  }

  getCurrentSeconds() {
    if (!this.activeAudio) return 0;
    const pos = this.syncSamplePosition();
    return pos / this.activeAudio.sampleRate;
  }

  getDurationSeconds() {
    if (!this.activeAudio) return 0;
    return this.activeAudio.left.length / this.activeAudio.sampleRate;
  }

  start() {
    if (!this.activeAudio) return;
    this.syncSamplePosition();
    this.teardownNodes();

    const { left, right, sampleRate } = this.activeAudio;
    const n = left.length;
    this.ensureContext(sampleRate);

    this.accumSamplePos = ((this.accumSamplePos % n) + n) % n;

    if (this.usesNativeBufferNode()) {
      const buf = this.ctx.createBuffer(2, n, sampleRate);
      if (this.reverse) {
        const rL = new Float32Array(n);
        const rR = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          rL[i] = left[n - 1 - i];
          rR[i] = right[n - 1 - i];
        }
        buf.copyToChannel(rL, 0);
        buf.copyToChannel(rR, 1);
      } else {
        buf.copyToChannel(left, 0);
        buf.copyToChannel(right, 1);
      }

      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.loop = this.loop;
      src.playbackRate.value = this.multiplier;
      src.connect(this.hpfNode);

      const offsetSamples = this.reverse ? (n - 1 - this.accumSamplePos) : this.accumSamplePos;
      const offsetSec = Math.max(0, Math.min((n - 1) / sampleRate, offsetSamples / sampleRate));
      src.start(0, offsetSec);

      src.onended = () => {
        if (this.sourceNode === src && !this.loop && this.isPlaying) {
          this.stop();
          if (this.onEnded) this.onEnded();
        }
      };

      this.sourceNode = src;
      this.playStartCtxTime = this.ctx.currentTime;
      this.playStartSamplePos = this.accumSamplePos;
    } else {
      const proc = this.ctx.createScriptProcessor(2048, 0, 2);
      proc.onaudioprocess = (e) => {
        const outL = e.outputBuffer.getChannelData(0);
        const outR = e.outputBuffer.getChannelData(1);
        const step = this.getSignedRate();
        for (let i = 0; i < outL.length; i++) {
          if (!this.loop && (this.accumSamplePos < 0 || this.accumSamplePos >= n)) {
            outL[i] = 0;
            outR[i] = 0;
            continue;
          }
          const wrapped = ((this.accumSamplePos % n) + n) % n;
          const i0 = Math.floor(wrapped);
          const i1 = (i0 + 1) % n;
          const f = wrapped - i0;
          outL[i] = left[i0] * (1 - f) + left[i1] * f;
          outR[i] = right[i0] * (1 - f) + right[i1] * f;
          this.accumSamplePos += step;
        }
      };
      proc.connect(this.hpfNode);
      this.procNode = proc;
    }

    this.isPlaying = true;
    this.lastFrameTime = performance.now();
  }

  pause() {
    if (!this.isPlaying) return;
    this.syncSamplePosition();
    this.teardownNodes();
    this.isPlaying = false;
  }

  stop() {
    this.teardownNodes();
    this.isPlaying = false;
    this.accumSamplePos = 0;
    this.playStartSamplePos = 0;
  }

  seekNormalized(ratio) {
    if (!this.activeAudio) return;
    const clamped = Math.max(0, Math.min(0.9999, ratio));
    this.accumSamplePos = clamped * this.activeAudio.left.length;
    this.playStartSamplePos = this.accumSamplePos;
    if (this.isPlaying) this.start();
  }

  getFrequencyData() {
    if (!this.analyser || !this._freqBuf) return null;
    this.analyser.getByteFrequencyData(this._freqBuf);
    return this._freqBuf;
  }

  getLiveTimeDomain() {
    if (!this.analyser || !this._timeBuf || !this.isPlaying) return null;
    this.analyser.getFloatTimeDomainData(this._timeBuf);
    return this._timeBuf;
  }

  exportWav(fileName, bitDepth = 16) {
    if (!this.activeAudio) return null;
    const { left, right, sampleRate, side } = this.activeAudio;
    const rate = Math.max(1e-6, this.multiplier);
    const maxExportSeconds = 180;
    const outLen = Math.min(sampleRate * maxExportSeconds, Math.max(1, Math.round(left.length / rate)));
    const bytesPerSample = bitDepth === 24 ? 3 : 2;
    const blockAlign = bytesPerSample * 2;
    const dataBytes = outLen * blockAlign;

    const ab = new ArrayBuffer(44 + dataBytes);
    const v = new DataView(ab);
    const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };

    writeStr(0, "RIFF");
    v.setUint32(4, 36 + dataBytes, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * blockAlign, true);
    v.setUint16(32, blockAlign, true);
    v.setUint16(34, bitDepth, true);
    writeStr(36, "data");
    v.setUint32(40, dataBytes, true);

    let off = 44;
    const n = left.length;
    for (let i = 0; i < outLen; i++) {
      const rawPos = this.reverse ? (n - 1 - ((i * rate) % n)) : ((i * rate) % n);
      const i0 = Math.floor(rawPos) % n;
      const i1 = (i0 + 1) % n;
      const f = rawPos - Math.floor(rawPos);
      const l = Math.max(-1, Math.min(1, left[i0] * (1 - f) + left[i1] * f));
      const r = Math.max(-1, Math.min(1, right[i0] * (1 - f) + right[i1] * f));

      if (bitDepth === 24) {
        const li = Math.round(l * 0x7fffff);
        const ri = Math.round(r * 0x7fffff);
        v.setUint8(off, li & 0xff); v.setUint8(off + 1, (li >> 8) & 0xff); v.setUint8(off + 2, (li >> 16) & 0xff);
        v.setUint8(off + 3, ri & 0xff); v.setUint8(off + 4, (ri >> 8) & 0xff); v.setUint8(off + 5, (ri >> 16) & 0xff);
      } else {
        v.setInt16(off, Math.round(l * 0x7fff), true);
        v.setInt16(off + 2, Math.round(r * 0x7fff), true);
      }
      off += blockAlign;
    }

    const blob = new Blob([ab], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileName || "stl-record"}_side${side}_${rate}x_${bitDepth}bit.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { outLen, sampleRate, bitDepth };
  }
}
