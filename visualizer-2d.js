/**
 * High-DPI 2D Relief Heatmap, Groove Microscope, Oscilloscope,
 * Live FFT Spectrum Analyzer, and Stereo VU / Phase Correlation Visualizers.
 */

export class Visualizer2D {
  constructor({ discCanvas, scopeCanvas, spectrumCanvas, vuLeftFill, vuRightFill, phaseValEl }) {
    this.discCanvas = discCanvas;
    this.scopeCanvas = scopeCanvas;
    this.spectrumCanvas = spectrumCanvas;
    this.vuLeftFill = vuLeftFill;
    this.vuRightFill = vuRightFill;
    this.phaseValEl = phaseValEl;

    this.discCtx = discCanvas.getContext("2d");
    this.scopeCtx = scopeCanvas.getContext("2d");
    this.specCtx = spectrumCanvas.getContext("2d");

    this.heatCanvas = document.createElement("canvas");
    this.heatCtx = this.heatCanvas.getContext("2d");
    this.freqBins = null;
    this.peakHold = null;
  }

  buildHeatmap(activeAudio) {
    const { heatGrid, side } = activeAudio;
    const n = heatGrid.size;
    this.heatCanvas.width = n;
    this.heatCanvas.height = n;
    const img = this.heatCtx.createImageData(n, n);
    const maxR = Math.max(1e-9, heatGrid.maxRelief);

    for (let i = 0; i < heatGrid.heat.length; i++) {
      const cnt = heatGrid.heatCnt[i];
      const avg = cnt > 0 ? heatGrid.heat[i] / cnt : 0;
      const v = Math.max(-1, Math.min(1, avg / maxR));
      const p = i * 4;
      if (side === "A") {
        img.data[p] = v > 0 ? Math.round(32 + v * 70) : Math.round(18 - v * 28);
        img.data[p + 1] = Math.round(42 + Math.abs(v) * 185);
        img.data[p + 2] = v < 0 ? Math.round(95 - v * 150) : Math.round(68 + v * 95);
      } else {
        img.data[p] = v < 0 ? Math.round(125 - v * 125) : Math.round(40 + v * 90);
        img.data[p + 1] = Math.round(52 + Math.abs(v) * 140);
        img.data[p + 2] = v > 0 ? Math.round(115 + v * 120) : Math.round(32);
      }
      img.data[p + 3] = cnt > 0 ? 225 : 0;
    }
    this.heatCtx.putImageData(img, 0, 0);
  }

  sizeCanvas(canvas) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(2, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(2, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return { w, h, dpr };
  }

  drawDisc2D(stl, activeAudio, angleRad, progressRatio) {
    const { w, h, dpr } = this.sizeCanvas(this.discCanvas);
    const ctx = this.discCtx;
    ctx.fillStyle = "#080b10";
    ctx.fillRect(0, 0, w, h);

    if (!stl || !activeAudio) {
      ctx.fillStyle = "#64748b";
      ctx.font = `${14 * dpr}px ui-sans-serif, system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText("Drop an .stl file or load songs.stl to inspect groove geometry", w * 0.5, h * 0.5);
      return;
    }

    const b = stl.bounds;
    const pad = 28 * dpr;
    const scale = Math.min((w - pad * 2) / b.spanX, (h - pad * 2) / b.spanY);
    const drawW = b.spanX * scale;
    const drawH = b.spanY * scale;
    const ox = (w - drawW) * 0.5;
    const oy = (h - drawH) * 0.5;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.heatCanvas, ox, oy, drawW, drawH);

    // Subtle groove point cloud overlay
    const pts = activeAudio.points;
    ctx.fillStyle = "rgba(226, 232, 240, 0.18)";
    const ptSize = Math.max(1, 1.15 * dpr);
    for (let i = 0; i < pts.length; i += 3) {
      const px = ox + (pts[i] * 0.5 + 0.5) * drawW;
      const py = oy + (pts[i + 1] * 0.5 + 0.5) * drawH;
      ctx.fillRect(px, py, ptSize, ptSize);
    }

    const { info, useDual, side } = activeAudio;
    const rOuter = info.rMaxDisc * scale;
    const rMaxG = Math.min(rOuter, info.rMaxGroove * scale);
    const rMinG = Math.max(4 * dpr, info.rMinGroove * scale);
    const rCur = rMaxG - Math.max(0, Math.min(1, progressRatio)) * Math.max(1, rMaxG - rMinG);

    const drawPlatterRing = (cxModel, cyModel, color) => {
      const cx = ox + (cxModel - b.minX) * scale;
      const cy = oy + (b.maxY - cyModel) * scale;

      // Outer disc boundary
      ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      ctx.stroke();

      // Active groove tracking ring
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 * dpr;
      ctx.setLineDash([4 * dpr, 4 * dpr]);
      ctx.beginPath();
      ctx.arc(cx, cy, rCur, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Rotating radial scanline & stylus dot
      const sx = cx + Math.cos(angleRad) * rCur;
      const sy = cy + Math.sin(angleRad) * rCur;
      ctx.strokeStyle = "rgba(245, 158, 11, 0.85)";
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(angleRad) * rOuter, cy + Math.sin(angleRad) * rOuter);
      ctx.stroke();

      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(sx, sy, 4.5 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#080b10";
      ctx.lineWidth = 1.2 * dpr;
      ctx.stroke();
    };

    if (useDual) {
      drawPlatterRing(info.cxL, info.cyL, "#34d399");
      drawPlatterRing(info.cxR, info.cyR, "#38bdf8");
    } else {
      drawPlatterRing(info.cxSingle, info.cySingle, side === "A" ? "#34d399" : "#f59e0b");
    }
    ctx.restore();
  }

  drawScope(activeAudio, progressRatio, audioEngine) {
    const { w, h, dpr } = this.sizeCanvas(this.scopeCanvas);
    const ctx = this.scopeCtx;
    ctx.fillStyle = "#080b10";
    ctx.fillRect(0, 0, w, h);

    // Grid lines
    ctx.strokeStyle = "rgba(148, 163, 184, 0.10)";
    ctx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      ctx.beginPath();
      ctx.moveTo(0, h * frac);
      ctx.lineTo(w, h * frac);
      ctx.stroke();
    }

    if (!activeAudio) return;

    // Draw full-track overview + live zoomed window around playhead
    const { left, right } = activeAudio;
    const n = left.length;
    const plotOverview = (arr, col, yMid, amp) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.25 * dpr;
      ctx.beginPath();
      const step = Math.max(1, Math.floor(n / w));
      for (let x = 0; x < w; x++) {
        const idx = Math.min(n - 1, Math.floor((x / w) * n));
        // Peak envelope in window for crisp overview
        let minV = arr[idx], maxV = arr[idx];
        const end = Math.min(n, idx + step);
        for (let j = idx; j < end; j += Math.max(1, Math.floor(step / 4))) {
          if (arr[j] < minV) minV = arr[j];
          if (arr[j] > maxV) maxV = arr[j];
        }
        const v = Math.abs(maxV) > Math.abs(minV) ? maxV : minV;
        const y = yMid - v * amp;
        x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    plotOverview(left, "#34d399", h * 0.28, h * 0.22);
    plotOverview(right, "#38bdf8", h * 0.73, h * 0.22);

    // Playhead cursor
    const px = Math.max(0, Math.min(w - 1, progressRatio * w));
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();

    // Update VU meters & phase correlation from live time-domain samples around playhead
    let peakL = 0, peakR = 0, dot = 0, normL = 0, normR = 0;
    const live = audioEngine.getLiveTimeDomain();
    if (live) {
      for (let i = 0; i < live.length; i++) {
        const s = live[i];
        peakL = Math.max(peakL, Math.abs(s));
      }
    }
    const center = Math.floor(Math.max(0, Math.min(n - 1, progressRatio * n)));
    const win = Math.min(1024, n);
    const start = Math.max(0, Math.min(n - win, center - (win >> 1)));
    for (let i = start; i < start + win; i++) {
      const l = left[i], r = right[i];
      if (Math.abs(l) > peakL) peakL = Math.abs(l);
      if (Math.abs(r) > peakR) peakR = Math.abs(r);
      dot += l * r;
      normL += l * l;
      normR += r * r;
    }

    const gain = audioEngine.gain;
    const vuL = Math.min(100, peakL * gain * 100);
    const vuR = Math.min(100, peakR * gain * 100);
    if (this.vuLeftFill) this.vuLeftFill.style.width = `${vuL.toFixed(1)}%`;
    if (this.vuRightFill) this.vuRightFill.style.width = `${vuR.toFixed(1)}%`;

    if (this.phaseValEl) {
      const denom = Math.sqrt(normL * normR);
      const corr = denom > 1e-9 ? dot / denom : 1;
      this.phaseValEl.textContent = `${corr >= 0 ? "+" : ""}${corr.toFixed(2)}`;
    }
  }

  drawSpectrum(audioEngine, isPlaying) {
    const { w, h, dpr } = this.sizeCanvas(this.spectrumCanvas);
    const ctx = this.specCtx;
    ctx.fillStyle = "#080b10";
    ctx.fillRect(0, 0, w, h);

    // Subtle grid
    ctx.strokeStyle = "rgba(148, 163, 184, 0.09)";
    ctx.lineWidth = 1;
    for (const f of [0.25, 0.5, 0.75]) {
      ctx.beginPath(); ctx.moveTo(0, h * f); ctx.lineTo(w, h * f); ctx.stroke();
    }

    const data = isPlaying ? audioEngine.getFrequencyData() : null;
    if (!data || !isPlaying) {
      ctx.fillStyle = "rgba(148, 163, 184, 0.45)";
      ctx.font = `${11 * dpr}px ui-monospace, SFMono-Regular, monospace`;
      ctx.textAlign = "center";
      ctx.fillText("LIVE FFT SPECTRUM (PRESS PLAY)", w * 0.5, h * 0.54);
      return;
    }

    if (!this.peakHold || this.peakHold.length !== data.length) {
      this.peakHold = new Float32Array(data.length);
    }

    const bars = 72;
    const barW = w / bars;
    const minIdx = 1;
    const maxIdx = Math.min(data.length - 1, Math.floor(data.length * 0.85));

    for (let b = 0; b < bars; b++) {
      // Logarithmic bin mapping across 20 Hz - 18 kHz
      const t0 = Math.pow(maxIdx / minIdx, b / bars) * minIdx;
      const t1 = Math.pow(maxIdx / minIdx, (b + 1) / bars) * minIdx;
      const i0 = Math.floor(t0);
      const i1 = Math.max(i0 + 1, Math.floor(t1));

      let sum = 0;
      for (let k = i0; k < i1 && k < data.length; k++) sum += data[k];
      const val = (sum / Math.max(1, i1 - i0)) / 255;

      this.peakHold[b] = Math.max(val, this.peakHold[b] * 0.965);
      const bh = val * (h - 10 * dpr);
      const x = b * barW;

      const grad = ctx.createLinearGradient(0, h, 0, h - bh);
      grad.addColorStop(0, "#10b981");
      grad.addColorStop(0.6, "#38bdf8");
      grad.addColorStop(1, "#fbbf24");
      ctx.fillStyle = grad;
      ctx.fillRect(x + 1, h - bh, Math.max(1.5, barW - 2), bh);

      // Peak hold cap
      const ph = this.peakHold[b] * (h - 10 * dpr);
      ctx.fillStyle = "rgba(251, 191, 36, 0.85)";
      ctx.fillRect(x + 1, h - ph - 2 * dpr, Math.max(1.5, barW - 2), 1.8 * dpr);
    }
  }
}
