import {
  BASE_RPM,
  parseStlBuffer,
  extractSideAudio,
  buildNormalizedWebGLMesh,
  formatDim,
} from "./stl-engine.js";
import { Turntable3D } from "./turntable-3d.js";
import { Visualizer2D } from "./visualizer-2d.js";
import { AudioEngine, routeStereo } from "./audio-engine.js";

const $ = (id) => document.getElementById(id);

const els = {
  loadDemoBtn: $("loadDemoBtn"),
  stlInput: $("stlInput"),
  unitSelect: $("unitSelect"),
  wav16Btn: $("wav16Btn"),
  wav24Btn: $("wav24Btn"),
  dropZone: $("dropZone"),
  fileBadge: $("fileBadge"),

  statDims: $("statDims"),
  statGrooveSpan: $("statGrooveSpan"),
  statModulation: $("statModulation"),
  statTurns: $("statTurns"),
  statTris: $("statTris"),

  sideBadge: $("sideBadge"),
  viewSplitBtn: $("viewSplitBtn"),
  view3dBtn: $("view3dBtn"),
  view2dBtn: $("view2dBtn"),
  stageWrap: $("stageWrap"),
  glCanvas: $("glCanvas"),
  discCanvas: $("discCanvas"),
  stageHint: $("stageHint"),
  flipSideBtn: $("flipSideBtn"),

  playBtn: $("playBtn"),
  stopBtn: $("stopBtn"),
  loopBtn: $("loopBtn"),
  revBtn: $("revBtn"),
  scrubSlider: $("scrubSlider"),
  timeCur: $("timeCur"),
  timeTotal: $("timeTotal"),
  turnReadout: $("turnReadout"),

  scopeCanvas: $("scopeCanvas"),
  spectrumCanvas: $("spectrumCanvas"),
  vuLeftFill: $("vuLeftFill"),
  vuRightFill: $("vuRightFill"),
  phaseVal: $("phaseVal"),
  gainSlider: $("gainSlider"),
  gainVal: $("gainVal"),

  intendedBtn: $("intendedBtn"),
  autoPitchBtn: $("autoPitchBtn"),
  multInput: $("multInput"),
  logSlider: $("logSlider"),
  speedBadge: $("speedBadge"),

  sideSelect: $("sideSelect"),
  layoutSelect: $("layoutSelect"),
  modSelect: $("modSelect"),
  turnsInput: $("turnsInput"),
  turnsAutoBtn: $("turnsAutoBtn"),
  srSelect: $("srSelect"),
  monitorSelect: $("monitorSelect"),
  hpfSelect: $("hpfSelect"),
  pickupSelect: $("pickupSelect"),

  swapBtn: $("swapBtn"),
  invBtn: $("invBtn"),
  mirrorBBtn: $("mirrorBBtn"),
  eccBtn: $("eccBtn"),
  declickBtn: $("declickBtn"),
  mirrorAudioBtn: $("mirrorAudioBtn"),
  status: $("status"),
};

let parsedStl = null;
let currentFileName = "";
let sideAudioCache = { A: null, B: null };
let activeAudio = null;

let swapLR = false;
let invertR = false;
let flipBAngle = true;
let eccentricityFix = true;
let declickSmooth = false;
let mirrorUnmodulated = false;
let autoSuggestedMult = 1;
let turnsOverride = null; // null = auto
let isScrubbing = false;

const audioEngine = new AudioEngine(() => {
  updateTransportButtons();
});

const turntable3D = new Turntable3D(els.glCanvas, (ratio) => {
  if (!activeAudio) return;
  audioEngine.seekNormalized(ratio);
  updateTransportButtons();
});

const visualizer2D = new Visualizer2D({
  discCanvas: els.discCanvas,
  scopeCanvas: els.scopeCanvas,
  spectrumCanvas: els.spectrumCanvas,
  vuLeftFill: els.vuLeftFill,
  vuRightFill: els.vuRightFill,
  phaseValEl: els.phaseVal,
});

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "00:00.0";
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, "0")}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

function getActiveUnitLabel() {
  if (!parsedStl) return "";
  const sel = els.unitSelect.value;
  if (sel === "auto") return parsedStl.inferredUnit.label;
  if (sel === "raw") return "units";
  return sel;
}

function getMultiplier() {
  const v = parseFloat(els.multInput.value);
  return Number.isFinite(v) && v >= 0 ? v : 1;
}

function syncSpeedUI(mult) {
  els.multInput.value =
    mult === 0
      ? "0"
      : mult >= 1e6 || mult < 1e-3
        ? mult.toExponential(4)
        : String(Number(mult.toFixed(6)));
  els.logSlider.value = mult > 0 ? Math.min(9, Math.max(-6, Math.log10(mult))) : -6;
  const rpm = mult * BASE_RPM;
  const fmtMult = mult >= 1e6 || mult < 1e-3 ? mult.toExponential(2) : mult.toFixed(3);
  const fmtRpm = rpm >= 1e6 || rpm < 1e-3 ? rpm.toExponential(2) : rpm.toFixed(3);
  els.speedBadge.textContent = `${audioEngine.reverse ? "−" : ""}${fmtMult}× (${fmtRpm} RPM)`;
}

function updateTelemetry() {
  if (!parsedStl || !activeAudio) return;
  const unit = getActiveUnitLabel();
  const b = parsedStl.bounds;
  els.statDims.textContent = `${formatDim(b.spanX, "")} × ${formatDim(b.spanY, "")} × ${formatDim(b.spanZ, unit)}`;
  els.statGrooveSpan.textContent = `R ${formatDim(activeAudio.info.rMinGroove, "")} → ${formatDim(activeAudio.info.rMaxGroove, unit)}`;
  if (!activeAudio.hasAudioSignal) {
    els.statModulation.textContent = activeAudio.mirroredFrom
      ? `Unmodulated Rings (Mirrored Side ${activeAudio.mirroredFrom})`
      : "Unmodulated Geometry (0 audio)";
  } else {
    els.statModulation.textContent = activeAudio.detectedModLabel;
  }
  els.statTurns.textContent = turnsOverride
    ? `${activeAudio.turns} turns (manual)`
    : `${activeAudio.detectedTurns} turns (auto)`;
  els.statTris.textContent = `${parsedStl.triCount.toLocaleString()} tris`;

  const side = activeAudio.side;
  els.sideBadge.textContent = side === "A" ? "Side A (+Z)" : "Side B (−Z)";
  els.sideBadge.classList.toggle("side-b", side === "B");
}

function updateStatus() {
  if (!parsedStl || !activeAudio) return;
  const unit = getActiveUnitLabel();
  const b = parsedStl.bounds;
  const mult = getMultiplier();
  const dur = audioEngine.getDurationSeconds();
  const engine = !audioEngine.isPlaying
    ? "standby"
    : audioEngine.usesNativeBufferNode()
      ? "Web Audio BufferRate"
      : "Interpolated Phase Accumulator";
  const signalNote = !activeAudio.hasAudioSignal
    ? (activeAudio.mirroredFrom
      ? ` · Notice: Side ${activeAudio.side} geometry is unmodulated; mirroring Side ${activeAudio.mirroredFrom} audio.`
      : ` · Notice: Side ${activeAudio.side} has no groove modulation (flat concentric/geometric paths).`)
    : ` · Pickup: ${activeAudio.pickupMode === "velocity" ? "Phono Velocity (d/dt)" : "Direct Displacement"}`;

  els.status.textContent =
    `File: ${currentFileName}.stl (${parsedStl.header}) · Bounds: [${formatDim(b.minX, "")}..${formatDim(b.maxX, "")}] × [${formatDim(b.minY, "")}..${formatDim(b.maxY, "")}] × [${formatDim(b.minZ, "")}..${formatDim(b.maxZ, unit)}]\n` +
    `Side ${activeAudio.side}: ${activeAudio.triCount.toLocaleString()} tris · Method: ${activeAudio.extractionMethod} · Carrier: ${activeAudio.detectedModLabel}${signalNote}\n` +
    `Max Z Relief: ${formatDim(activeAudio.maxRelief, unit)} · Disc Center: (${formatDim(activeAudio.info.cxSingle, "")}, ${formatDim(activeAudio.info.cySingle, "")})\n` +
    `SR: ${activeAudio.sampleRate} Hz · Track Len @ 1×: ${dur.toFixed(2)}s · Engine: ${engine} @ ${audioEngine.reverse ? "−" : ""}${mult}×`;
}

function updateTransportButtons() {
  const ready = Boolean(activeAudio);
  els.playBtn.disabled = !ready;
  els.stopBtn.disabled = !ready || (!audioEngine.isPlaying && audioEngine.getProgressRatio() === 0);
  els.scrubSlider.disabled = !ready;
  els.wav16Btn.disabled = !ready;
  els.wav24Btn.disabled = !ready;
  els.flipSideBtn.disabled = !ready;
  els.playBtn.textContent = audioEngine.isPlaying ? "Pause" : "Play";
}

function invalidateCache() {
  sideAudioCache = { A: null, B: null };
}

function refreshRouting() {
  if (!activeAudio) return;
  const routed = routeStereo(activeAudio.rawL, activeAudio.rawR, {
    swapLR,
    invertR,
    monitorMode: els.monitorSelect.value,
  });
  activeAudio.left = routed.left;
  activeAudio.right = routed.right;
  audioEngine.setActiveAudio(activeAudio);
  if (audioEngine.isPlaying) audioEngine.start();
  updateStatus();
}

function getExtractionOptions() {
  return {
    layoutPref: els.layoutSelect.value,
    modPref: els.modSelect.value,
    pickupMode: els.pickupSelect.value,
    turnsOverride,
    sampleRate: parseInt(els.srSelect.value, 10) || 44100,
    flipBAngle,
    eccentricityFix,
    declickSmooth,
  };
}

function selectSideAudio(keepRatio = null, isInitialLoad = false) {
  if (!parsedStl) return;
  const side = els.sideSelect.value;
  const prevRatio = keepRatio !== null ? keepRatio : audioEngine.getProgressRatio();
  const opts = getExtractionOptions();

  if (!sideAudioCache[side]) {
    sideAudioCache[side] = extractSideAudio(parsedStl, side, opts);
  }

  const extracted = sideAudioCache[side];
  let sourceWaveObj = extracted;
  let mirroredFrom = null;

  if (!extracted.hasAudioSignal) {
    els.mirrorAudioBtn.style.display = "inline-flex";
    if (mirrorUnmodulated) {
      const otherSide = side === "A" ? "B" : "A";
      if (!sideAudioCache[otherSide]) {
        sideAudioCache[otherSide] = extractSideAudio(parsedStl, otherSide, opts);
      }
      if (sideAudioCache[otherSide].hasAudioSignal) {
        sourceWaveObj = sideAudioCache[otherSide];
        mirroredFrom = otherSide;
      }
    }
  } else {
    els.mirrorAudioBtn.style.display = "none";
  }

  activeAudio = {
    ...extracted,
    rawL: sourceWaveObj.rawL,
    rawR: sourceWaveObj.rawR,
    left: sourceWaveObj.rawL,
    right: sourceWaveObj.rawR,
    mirroredFrom,
    suggestedMult: sourceWaveObj.suggestedMult,
  };

  if (sourceWaveObj.suggestedMult > 1.05) {
    autoSuggestedMult = sourceWaveObj.suggestedMult;
    els.autoPitchBtn.textContent = `Musical Pitch (${autoSuggestedMult}×)`;
    if (isInitialLoad) {
      els.multInput.value = String(autoSuggestedMult);
      audioEngine.multiplier = autoSuggestedMult;
      syncSpeedUI(autoSuggestedMult);
    }
  } else if (isInitialLoad) {
    autoSuggestedMult = 1;
    els.autoPitchBtn.textContent = "Musical Pitch (1×)";
  }

  if (!turnsOverride) {
    els.turnsInput.value = "";
    els.turnsInput.placeholder = String(activeAudio.detectedTurns);
  }

  const routed = routeStereo(activeAudio.rawL, activeAudio.rawR, {
    swapLR,
    invertR,
    monitorMode: els.monitorSelect.value,
  });
  activeAudio.left = routed.left;
  activeAudio.right = routed.right;

  audioEngine.setActiveAudio(activeAudio);
  audioEngine.seekNormalized(prevRatio);
  visualizer2D.buildHeatmap(activeAudio);

  // Sync 3D tonearm groove limits & record flip orientation
  const rScale = 2.0 / Math.max(1e-9, parsedStl.bounds.maxSpanXY);
  turntable3D.grooveRMin = Math.max(0.06, activeAudio.info.rMinGroove * rScale);
  turntable3D.grooveRMax = Math.min(0.97, activeAudio.info.rMaxGroove * rScale);
  turntable3D.setSide(side);

  updateTelemetry();
  updateStatus();
  updateTransportButtons();
}

async function loadStlArrayBuffer(name, buffer) {
  currentFileName = name.replace(/\.[^.]+$/, "");
  els.fileBadge.textContent = `${currentFileName}.stl`;
  els.status.textContent = `Parsing ${name}...`;

  parsedStl = parseStlBuffer(buffer);
  invalidateCache();
  audioEngine.stop();

  const meshData = buildNormalizedWebGLMesh(parsedStl);
  const discHalfZ = Math.max(0.015, parsedStl.bounds.spanZ * meshData.zScale * 0.5);
  turntable3D.setMesh(meshData, 0.25, 0.92, discHalfZ);

  selectSideAudio(0, true);
}

async function handleStlFile(file) {
  const buf = await file.arrayBuffer();
  await loadStlArrayBuffer(file.name, buf);
}

async function loadDemoStl() {
  try {
    els.loadDemoBtn.disabled = true;
    els.loadDemoBtn.textContent = "Loading songs.stl...";
    const res = await fetch("songs.stl");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    await loadStlArrayBuffer("songs.stl", buf);
    els.loadDemoBtn.textContent = "Reload songs.stl";
  } catch (err) {
    els.status.textContent = `Could not auto-fetch songs.stl (${err.message}). Drag & drop songs.stl or click "Open STL File".`;
    els.loadDemoBtn.textContent = "Load songs.stl";
  } finally {
    els.loadDemoBtn.disabled = false;
  }
}

function applySpeedChange() {
  const m = getMultiplier();
  audioEngine.multiplier = m;
  syncSpeedUI(m);
  if (audioEngine.isPlaying) audioEngine.start();
  updateStatus();
}

function setViewMode(mode) {
  els.viewSplitBtn.classList.toggle("active", mode === "split");
  els.view3dBtn.classList.toggle("active", mode === "3d");
  els.view2dBtn.classList.toggle("active", mode === "2d");

  els.stageWrap.classList.toggle("split", mode === "split");
  els.glCanvas.classList.toggle("hidden", mode === "2d");
  els.discCanvas.classList.toggle("hidden", mode === "3d");
  els.stageHint.textContent =
    mode === "2d"
      ? "Click anywhere on the 2D disc to seek the stylus"
      : "Drag to orbit · Scroll to zoom · Click disc to drop needle";
}

// Event Wiring
els.loadDemoBtn.onclick = loadDemoStl;
els.stlInput.onchange = (e) => e.target.files?.[0] && handleStlFile(e.target.files[0]);
els.unitSelect.onchange = () => { updateTelemetry(); updateStatus(); };

els.dropZone.ondragover = (e) => { e.preventDefault(); els.dropZone.classList.add("drag"); };
els.dropZone.ondragleave = () => els.dropZone.classList.remove("drag");
els.dropZone.ondrop = (e) => {
  e.preventDefault();
  els.dropZone.classList.remove("drag");
  e.dataTransfer.files?.[0] && handleStlFile(e.dataTransfer.files[0]);
};

// Also allow dropping anywhere on page
document.body.ondragover = (e) => e.preventDefault();
document.body.ondrop = (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files?.[0];
  if (f && f.name.toLowerCase().endsWith(".stl")) handleStlFile(f);
};

els.viewSplitBtn.onclick = () => setViewMode("split");
els.view3dBtn.onclick = () => setViewMode("3d");
els.view2dBtn.onclick = () => setViewMode("2d");

for (const btn of document.querySelectorAll(".cam-preset")) {
  btn.onclick = () => turntable3D.setCameraPreset(btn.dataset.cam);
}

els.flipSideBtn.onclick = () => {
  els.sideSelect.value = els.sideSelect.value === "A" ? "B" : "A";
  selectSideAudio();
};

// 2D Disc click-to-seek
els.discCanvas.onclick = (e) => {
  if (!parsedStl || !activeAudio) return;
  const rect = els.discCanvas.getBoundingClientRect();
  const b = parsedStl.bounds;
  const pad = 28;
  const scale = Math.min((rect.width - pad * 2) / b.spanX, (rect.height - pad * 2) / b.spanY);
  const ox = (rect.width - b.spanX * scale) * 0.5;
  const oy = (rect.height - b.spanY * scale) * 0.5;
  const mx = b.minX + (e.clientX - rect.left - ox) / scale;
  const my = b.maxY - (e.clientY - rect.top - oy) / scale;
  const r = Math.hypot(mx - activeAudio.info.cxSingle, my - activeAudio.info.cySingle);
  const ratio = (activeAudio.info.rMaxGroove - r) / Math.max(1e-6, activeAudio.info.rMaxGroove - activeAudio.info.rMinGroove);
  audioEngine.seekNormalized(Math.max(0, Math.min(0.999, ratio)));
};

els.playBtn.onclick = () => {
  if (!activeAudio) return;
  if (audioEngine.isPlaying) audioEngine.pause();
  else audioEngine.start();
  updateTransportButtons();
  updateStatus();
};

els.stopBtn.onclick = () => {
  audioEngine.stop();
  updateTransportButtons();
  updateStatus();
};

els.loopBtn.onclick = () => {
  audioEngine.loop = !audioEngine.loop;
  els.loopBtn.textContent = `Loop: ${audioEngine.loop ? "ON" : "OFF"}`;
  els.loopBtn.classList.toggle("active", audioEngine.loop);
  if (audioEngine.sourceNode) audioEngine.sourceNode.loop = audioEngine.loop;
};

els.revBtn.onclick = () => {
  audioEngine.reverse = !audioEngine.reverse;
  els.revBtn.textContent = `Reverse: ${audioEngine.reverse ? "ON" : "OFF"}`;
  els.revBtn.classList.toggle("active", audioEngine.reverse);
  applySpeedChange();
};

els.scrubSlider.oninput = () => {
  isScrubbing = true;
  if (activeAudio) {
    const ratio = parseFloat(els.scrubSlider.value) / 1000;
    els.timeCur.textContent = formatTime(ratio * audioEngine.getDurationSeconds());
  }
};
els.scrubSlider.onchange = () => {
  isScrubbing = false;
  audioEngine.seekNormalized(parseFloat(els.scrubSlider.value) / 1000);
};

els.gainSlider.oninput = () => {
  const g = parseFloat(els.gainSlider.value);
  audioEngine.setGain(g);
  els.gainVal.textContent = g.toFixed(2);
};

els.intendedBtn.onclick = () => {
  audioEngine.reverse = false;
  els.revBtn.textContent = "Reverse: OFF";
  els.revBtn.classList.remove("active");
  els.multInput.value = "1";
  applySpeedChange();
};

els.autoPitchBtn.onclick = () => {
  audioEngine.reverse = false;
  els.revBtn.textContent = "Reverse: OFF";
  els.revBtn.classList.remove("active");
  els.multInput.value = String(autoSuggestedMult || 1);
  applySpeedChange();
};

els.logSlider.oninput = () => {
  els.multInput.value = String(10 ** parseFloat(els.logSlider.value));
  applySpeedChange();
};

els.multInput.oninput = applySpeedChange;

for (const btn of document.querySelectorAll(".preset")) {
  btn.onclick = () => {
    els.multInput.value = btn.dataset.mult;
    applySpeedChange();
  };
}

els.sideSelect.onchange = () => selectSideAudio();
els.monitorSelect.onchange = refreshRouting;
els.hpfSelect.onchange = () => audioEngine.setHpf(parseFloat(els.hpfSelect.value) || 0);

for (const el of [els.layoutSelect, els.modSelect, els.srSelect, els.pickupSelect]) {
  el.onchange = () => { invalidateCache(); selectSideAudio(); };
}

els.turnsInput.onchange = () => {
  const val = parseInt(els.turnsInput.value, 10);
  turnsOverride = Number.isFinite(val) && val >= 4 ? Math.min(512, val) : null;
  invalidateCache();
  selectSideAudio();
};

els.turnsAutoBtn.onclick = () => {
  turnsOverride = null;
  els.turnsInput.value = "";
  invalidateCache();
  selectSideAudio();
};

els.swapBtn.onclick = () => {
  swapLR = !swapLR;
  els.swapBtn.textContent = `Swap L/R: ${swapLR ? "ON" : "OFF"}`;
  els.swapBtn.classList.toggle("active", swapLR);
  refreshRouting();
};

els.invBtn.onclick = () => {
  invertR = !invertR;
  els.invBtn.textContent = `Invert R: ${invertR ? "ON" : "OFF"}`;
  els.invBtn.classList.toggle("active", invertR);
  refreshRouting();
};

els.mirrorBBtn.onclick = () => {
  flipBAngle = !flipBAngle;
  els.mirrorBBtn.textContent = `Flip B Angle: ${flipBAngle ? "ON" : "OFF"}`;
  els.mirrorBBtn.classList.toggle("active", flipBAngle);
  invalidateCache();
  selectSideAudio();
};

els.eccBtn.onclick = () => {
  eccentricityFix = !eccentricityFix;
  els.eccBtn.textContent = `Centering Fix: ${eccentricityFix ? "ON" : "OFF"}`;
  els.eccBtn.classList.toggle("active", eccentricityFix);
  invalidateCache();
  selectSideAudio();
};

els.declickBtn.onclick = () => {
  declickSmooth = !declickSmooth;
  els.declickBtn.textContent = `De-Click: ${declickSmooth ? "ON" : "OFF"}`;
  els.declickBtn.classList.toggle("active", declickSmooth);
  invalidateCache();
  selectSideAudio();
};

els.mirrorAudioBtn.onclick = () => {
  mirrorUnmodulated = !mirrorUnmodulated;
  els.mirrorAudioBtn.textContent = `Mirror Modulated Side: ${mirrorUnmodulated ? "ON" : "OFF"}`;
  els.mirrorAudioBtn.classList.toggle("active", mirrorUnmodulated);
  selectSideAudio();
};

els.wav16Btn.onclick = () => audioEngine.exportWav(currentFileName, 16);
els.wav24Btn.onclick = () => audioEngine.exportWav(currentFileName, 24);

// Keyboard shortcuts (Space: Play/Pause, F: Flip side, R: Reverse)
window.addEventListener("keydown", (e) => {
  if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (e.code === "Space" && activeAudio) {
    e.preventDefault();
    els.playBtn.click();
  } else if (e.key === "f" || e.key === "F") {
    if (activeAudio) els.flipSideBtn.click();
  } else if (e.key === "r" || e.key === "R") {
    els.revBtn.click();
  }
});

// Animation Loop
function tick() {
  const ratio = audioEngine.getProgressRatio();
  const turns = activeAudio ? activeAudio.turns : 48;
  const angleRad = ratio * turns * Math.PI * 2;

  if (activeAudio && !isScrubbing) {
    const dur = audioEngine.getDurationSeconds();
    const mult = Math.max(1e-9, getMultiplier());
    els.scrubSlider.value = String(Math.round(ratio * 1000));
    els.timeCur.textContent = formatTime((ratio * dur) / mult);
    els.timeTotal.textContent = formatTime(dur / mult);
    els.turnReadout.textContent = `Turn ${(ratio * turns).toFixed(1)} / ${turns}`;
  }

  if (!els.glCanvas.classList.contains("hidden")) {
    turntable3D.render(angleRad, ratio, audioEngine.isPlaying);
  }
  if (!els.discCanvas.classList.contains("hidden")) {
    visualizer2D.drawDisc2D(parsedStl, activeAudio, angleRad, ratio);
  }
  visualizer2D.drawScope(activeAudio, ratio, audioEngine);
  visualizer2D.drawSpectrum(audioEngine, audioEngine.isPlaying);

  requestAnimationFrame(tick);
}

syncSpeedUI(1);
audioEngine.setHpf(parseFloat(els.hpfSelect.value) || 0);
requestAnimationFrame(tick);

// Auto-load songs.stl if served over HTTP(S)
if (location.protocol.startsWith("http")) {
  loadDemoStl();
}
