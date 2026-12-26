/**
 * Scale-invariant STL Parser, Geometry Analyzer & Multi-Mode Audio Extractor.
 * Handles arbitrary STL dimensions (microns to kilometers), off-origin placement,
 * binary/ASCII formats, single- or double-sided discs, dual-disc layouts,
 * concentric rings, lateral-cut (Δr), vertical-cut (Δz), and 45°/45° V-groove records.
 */

export const BASE_RPM = 100 / 3; // 33 1/3 RPM

const UNIT_PRESETS = [
  { id: "auto", label: "Auto", scaleToMm: null },
  { id: "mm", label: "mm", scaleToMm: 1 },
  { id: "cm", label: "cm", scaleToMm: 10 },
  { id: "m", label: "m", scaleToMm: 1000 },
  { id: "in", label: "in", scaleToMm: 25.4 },
  { id: "um", label: "µm", scaleToMm: 0.001 },
  { id: "raw", label: "units", scaleToMm: null },
];

export function getUnitPresets() {
  return UNIT_PRESETS;
}

/**
 * Infer likely physical unit from XY bounding span so dimension readouts stay meaningful.
 */
export function inferUnit(maxSpanXY, spanZ) {
  if (maxSpanXY >= 40 && maxSpanXY <= 2500) return { id: "mm", label: "mm" };
  if (maxSpanXY >= 13 && maxSpanXY < 40) return { id: "cm", label: "cm" };
  if (maxSpanXY >= 2.5 && maxSpanXY < 13 && spanZ < 1.5) return { id: "in", label: "in" };
  if (maxSpanXY >= 0.04 && maxSpanXY < 2.5) return { id: "m", label: "m" };
  if (maxSpanXY > 2500) return { id: "um", label: "µm" };
  return { id: "raw", label: "units" };
}

export function formatDim(val, unitLabel) {
  const abs = Math.abs(val);
  let num;
  if (abs === 0) num = "0";
  else if (abs >= 10000 || abs < 0.001) num = val.toExponential(3);
  else if (abs >= 100) num = val.toFixed(1);
  else if (abs >= 1) num = val.toFixed(2);
  else num = val.toFixed(4);
  return unitLabel ? `${num} ${unitLabel}` : num;
}

function isAsciiStl(buf) {
  if (buf.byteLength < 84) return true;
  const len = Math.min(buf.byteLength, 2048);
  const text = new TextDecoder().decode(new Uint8Array(buf, 0, len));
  if (!text.trimStart().startsWith("solid")) return false;
  const u32 = new Uint32Array(buf, 80, 1);
  const expectedBytes = 84 + (u32[0] || 0) * 50;
  return text.includes("facet normal") && buf.byteLength !== expectedBytes;
}

/**
 * Parse a Binary or ASCII STL ArrayBuffer into compact typed arrays and geometry metadata.
 */
export function parseStlBuffer(arrayBuffer) {
  let header = "Binary STL";
  let triCount = 0;
  let v0, v1, v2;

  if (isAsciiStl(arrayBuffer)) {
    header = "ASCII STL";
    const text = new TextDecoder().decode(arrayBuffer);
    const firstLine = text.split(/\r?\n/, 1)[0] || "";
    const solidName = firstLine.replace(/^solid\s*/i, "").trim();
    if (solidName) header = solidName;

    const vRe = /vertex\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)\s+([+-]?\d*\.?\d+(?:[eE][+-]?\d+)?)/g;
    const allV = [];
    let m;
    while ((m = vRe.exec(text))) {
      allV.push(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
    }
    triCount = Math.floor(allV.length / 9);
    v0 = new Float32Array(triCount * 3);
    v1 = new Float32Array(triCount * 3);
    v2 = new Float32Array(triCount * 3);
    for (let i = 0; i < triCount; i++) {
      const b = i * 9;
      const i3 = i * 3;
      v0[i3] = allV[b]; v0[i3 + 1] = allV[b + 1]; v0[i3 + 2] = allV[b + 2];
      v1[i3] = allV[b + 3]; v1[i3 + 1] = allV[b + 4]; v1[i3 + 2] = allV[b + 5];
      v2[i3] = allV[b + 6]; v2[i3 + 1] = allV[b + 7]; v2[i3 + 2] = allV[b + 8];
    }
  } else {
    const view = new DataView(arrayBuffer);
    header = new TextDecoder().decode(new Uint8Array(arrayBuffer, 0, 80)).replace(/\0+$/, "").trim() || "Binary STL";
    const declared = view.getUint32(80, true);
    const maxPossible = Math.max(0, Math.floor((arrayBuffer.byteLength - 84) / 50));
    triCount = Math.min(declared, maxPossible);
    v0 = new Float32Array(triCount * 3);
    v1 = new Float32Array(triCount * 3);
    v2 = new Float32Array(triCount * 3);
    let off = 84;
    for (let i = 0; i < triCount; i++) {
      const i3 = i * 3;
      v0[i3] = view.getFloat32(off + 12, true);
      v0[i3 + 1] = view.getFloat32(off + 16, true);
      v0[i3 + 2] = view.getFloat32(off + 20, true);
      v1[i3] = view.getFloat32(off + 24, true);
      v1[i3 + 1] = view.getFloat32(off + 28, true);
      v1[i3 + 2] = view.getFloat32(off + 32, true);
      v2[i3] = view.getFloat32(off + 36, true);
      v2[i3 + 1] = view.getFloat32(off + 40, true);
      v2[i3 + 2] = view.getFloat32(off + 44, true);
      off += 50;
    }
  }

  return finalizeStl(header, triCount, v0, v1, v2);
}

function finalizeStl(header, triCount, v0, v1, v2) {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  const cx = new Float32Array(triCount);
  const cy = new Float32Array(triCount);
  const cz = new Float32Array(triCount);
  const nz = new Float32Array(triCount);
  const xyArea = new Float32Array(triCount);

  for (let i = 0; i < triCount; i++) {
    const i3 = i * 3;
    const x0 = v0[i3], y0 = v0[i3 + 1], z0 = v0[i3 + 2];
    const x1 = v1[i3], y1 = v1[i3 + 1], z1 = v1[i3 + 2];
    const x2 = v2[i3], y2 = v2[i3 + 1], z2 = v2[i3 + 2];

    if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
    if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
    if (z0 < minZ) minZ = z0; if (z0 > maxZ) maxZ = z0;
    if (x1 < minX) minX = x1; if (x1 > maxX) maxX = x1;
    if (y1 < minY) minY = y1; if (y1 > maxY) maxY = y1;
    if (z1 < minZ) minZ = z1; if (z1 > maxZ) maxZ = z1;
    if (x2 < minX) minX = x2; if (x2 > maxX) maxX = x2;
    if (y2 < minY) minY = y2; if (y2 > maxY) maxY = y2;
    if (z2 < minZ) minZ = z2; if (z2 > maxZ) maxZ = z2;

    cx[i] = (x0 + x1 + x2) / 3;
    cy[i] = (y0 + y1 + y2) / 3;
    cz[i] = (z0 + z1 + z2) / 3;

    const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
    const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
    const nxv = uy * vz - uz * vy;
    const nyv = uz * vx - ux * vz;
    const nzv = ux * vy - uy * vx;
    const nLen = Math.hypot(nxv, nyv, nzv) || 1;
    nz[i] = nzv / nLen;
    xyArea[i] = 0.5 * Math.abs(nzv);
  }

  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-9, maxY - minY);
  const spanZ = Math.max(1e-9, maxZ - minZ);
  const maxSpanXY = Math.max(spanX, spanY);
  const diagXY = Math.hypot(spanX, spanY);

  // Build XY-area-weighted Z histogram to locate exact top & bottom disc base planes at ANY scale/offset
  const zBins = 256;
  const zHist = new Float64Array(zBins);
  for (let i = 0; i < triCount; i++) {
    if (Math.abs(nz[i]) < 0.25) continue;
    const b = Math.min(zBins - 1, Math.max(0, Math.floor(((cz[i] - minZ) / spanZ) * zBins)));
    zHist[b] += xyArea[i];
  }

  const peakInRange = (bStart, bEnd) => {
    let bestB = Math.floor((bStart + bEnd) * 0.5);
    let bestVal = -1;
    for (let b = bStart; b <= bEnd; b++) {
      if (zHist[b] > bestVal) { bestVal = zHist[b]; bestB = b; }
    }
    return { bin: bestB, val: bestVal, z: minZ + ((bestB + 0.5) / zBins) * spanZ };
  };

  const topPeak = peakInRange(Math.floor(zBins * 0.52), zBins - 1);
  const botPeak = peakInRange(0, Math.floor(zBins * 0.48));

  let zCore;
  if (minZ < 0 && maxZ > 0 && Math.abs(minZ + maxZ) < spanZ * 0.25) {
    zCore = 0;
  } else if (topPeak.val > 0 && botPeak.val > 0) {
    zCore = (topPeak.z + botPeak.z) * 0.5;
  } else {
    zCore = (minZ + maxZ) * 0.5;
  }

  const zBaseA = topPeak.val > 0 ? topPeak.z : maxZ;
  const zBaseB = botPeak.val > 0 ? botPeak.z : minZ;
  const reliefEps = Math.max(spanZ * 0.008, 1e-8);

  const sideAIndices = [];
  const sideBIndices = [];
  for (let i = 0; i < triCount; i++) {
    if (cz[i] >= zCore) sideAIndices.push(i);
    else sideBIndices.push(i);
  }

  const inferredUnit = inferUnit(maxSpanXY, spanZ);

  return {
    header,
    triCount,
    v0, v1, v2,
    cx, cy, cz, nz, xyArea,
    bounds: {
      minX, maxX, minY, maxY, minZ, maxZ,
      spanX, spanY, spanZ, maxSpanXY, diagXY,
      centerX: (minX + maxX) * 0.5,
      centerY: (minY + maxY) * 0.5,
      centerZ: (minZ + maxZ) * 0.5,
    },
    zCore,
    zBaseA,
    zBaseB,
    reliefEps,
    inferredUnit,
    sideAIndices,
    sideBIndices,
  };
}

/**
 * Filter triangles belonging to relief features on a given side (excluding flat base cap & outer rim).
 */
function collectSideRelief(stl, indices, sideKey) {
  const { cz, nz, zBaseA, zBaseB, zCore, reliefEps, bounds } = stl;
  const zBase = sideKey === "A" ? zBaseA : zBaseB;

  // Prefer non-base surfaces with horizontal/sloped cap normals (exclude vertical sidewalls where |nz| is tiny)
  const capRelief = [];
  const allRelief = [];
  const flatTol = Math.max(reliefEps, bounds.spanZ * 0.012);

  for (let k = 0; k < indices.length; k++) {
    const ti = indices[k];
    const dzBase = Math.abs(cz[ti] - zBase);
    const dzCore = Math.abs(cz[ti] - zCore);
    // Exclude flat disc floor/ceiling AND vertical sidewalls right at zCore
    if (dzBase > flatTol && dzCore > flatTol * 0.5) {
      allRelief.push(ti);
      if (Math.abs(nz[ti]) > 0.25) capRelief.push(ti);
    }
  }

  // Fallback if everything sits right on zBase (e.g., shallow V-groove or single-plane relief)
  if (capRelief.length >= 16) return capRelief;
  if (allRelief.length >= 16) return allRelief;

  const nonFlat = [];
  for (let k = 0; k < indices.length; k++) {
    const ti = indices[k];
    if (Math.abs(nz[ti]) > 0.15) nonFlat.push(ti);
  }
  return nonFlat.length > 0 ? nonFlat : indices;
}

/**
 * Detect disc layout (Single vs Dual-Disc X or Y, Concentric Circles vs Spiral, center & radial range).
 * Completely scale-invariant!
 */
export function detectDiscLayout(stl, sideKey) {
  const indices = sideKey === "A" ? stl.sideAIndices : stl.sideBIndices;
  const sign = sideKey === "A" ? 1 : -1;
  const { cx, cy, cz, bounds, zBaseA, zBaseB } = stl;
  const zBase = sideKey === "A" ? zBaseA : zBaseB;
  const reliefIndices = collectSideRelief(stl, indices, sideKey);

  const midX = bounds.centerX;
  const midY = bounds.centerY;
  const spanX = bounds.spanX;
  const spanY = bounds.spanY;

  // Check if bounding box is elongated (2:1 dual-disc) OR if relief splits into two separate side-by-side discs on a round platter
  const aspectXY = spanX / spanY;
  let splitAxis = aspectXY >= 1.35 ? "x" : (aspectXY <= 0.74 ? "y" : null);

  let isDual = false;
  let cxL = midX, cyL = midY, cxR = midX, cyR = midY;

  const evalSplit = (axis) => {
    let w1 = 0, w2 = 0, sx1 = 0, sy1 = 0, sx2 = 0, sy2 = 0, centerGapHits = 0, totalHits = 0;
    const mid = axis === "x" ? midX : midY;
    const span = axis === "x" ? spanX : spanY;
    const step = Math.max(1, Math.floor(reliefIndices.length / 40000));
    for (let k = 0; k < reliefIndices.length; k += step) {
      const ti = reliefIndices[k];
      const w = Math.max(1e-9, Math.abs(cz[ti] - zBase));
      const p = axis === "x" ? cx[ti] : cy[ti];
      totalHits++;
      if (Math.abs(p - mid) < span * 0.022) centerGapHits++;
      if (p < mid) { w1 += w; sx1 += cx[ti] * w; sy1 += cy[ti] * w; }
      else { w2 += w; sx2 += cx[ti] * w; sy2 += cy[ti] * w; }
    }
    if (w1 <= 0 || w2 <= 0) return null;
    const x1 = sx1 / w1, y1 = sy1 / w1;
    const x2 = sx2 / w2, y2 = sy2 / w2;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const gapFrac = centerGapHits / Math.max(1, totalHits);
    return { x1, y1, x2, y2, dist, gapFrac };
  };

  if (splitAxis) {
    const res = evalSplit(splitAxis);
    if (res && res.dist > Math.max(spanX, spanY) * 0.25) {
      isDual = true;
      cxL = res.x1; cyL = res.y1; cxR = res.x2; cyR = res.y2;
    }
  } else {
    // Check X split on a round platter (e.g. dual concentric discs side-by-side)
    const resX = evalSplit("x");
    if (resX && resX.dist > spanX * 0.35 && resX.gapFrac < 0.008) {
      isDual = true;
      splitAxis = "x";
      cxL = resX.x1; cyL = resX.y1; cxR = resX.x2; cyR = resX.y2;
    }
  }

  // Refine single-disc center using relief bounding box (invariant to uneven groove density)
  let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
  const stepB = Math.max(1, Math.floor(reliefIndices.length / 50000));
  for (let k = 0; k < reliefIndices.length; k += stepB) {
    const ti = reliefIndices[k];
    if (cx[ti] < rMinX) rMinX = cx[ti];
    if (cx[ti] > rMaxX) rMaxX = cx[ti];
    if (cy[ti] < rMinY) rMinY = cy[ti];
    if (cy[ti] > rMaxY) rMaxY = cy[ti];
  }

  const cxSingle = Number.isFinite(rMinX) && Math.abs((rMinX + rMaxX) * 0.5 - midX) < spanX * 0.1
    ? midX
    : (Number.isFinite(rMinX) ? (rMinX + rMaxX) * 0.5 : midX);
  const cySingle = Number.isFinite(rMinY) && Math.abs((rMinY + rMaxY) * 0.5 - midY) < spanY * 0.1
    ? midY
    : (Number.isFinite(rMinY) ? (rMinY + rMaxY) * 0.5 : midY);

  const rMaxDisc = isDual
    ? Math.min(Math.hypot(cxR - cxL, cyR - cyL) * 0.48, Math.min(spanX, spanY) * 0.48)
    : Math.min(spanX, spanY) * 0.5;

  // Radial bounds & radial histogram to detect concentric circles
  const rHistBins = 64;
  const rHist = new Float64Array(rHistBins);
  const radii = [];
  for (let k = 0; k < reliefIndices.length; k += stepB) {
    const ti = reliefIndices[k];
    const x = cx[ti], y = cy[ti];
    const refX = isDual ? ((splitAxis === "x" ? x < midX : y < midY) ? cxL : cxR) : cxSingle;
    const refY = isDual ? ((splitAxis === "x" ? x < midX : y < midY) ? cyL : cyR) : cySingle;
    const r = Math.hypot(x - refX, y - refY);
    radii.push(r);
    const rn = Math.min(0.999999, r / Math.max(1e-9, rMaxDisc));
    rHist[Math.floor(rn * rHistBins)] += 1;
  }

  radii.sort((a, b) => a - b);
  const rMinGroove = radii.length ? radii[Math.floor(radii.length * 0.01)] : rMaxDisc * 0.1;
  const rMaxGroove = radii.length ? radii[Math.floor(radii.length * 0.99)] : rMaxDisc * 0.95;

  let peaks = 0, avg = 0;
  for (let i = 0; i < rHistBins; i++) avg += rHist[i];
  avg /= rHistBins;
  for (let i = 1; i < rHistBins - 1; i++) {
    if (rHist[i] > avg * 1.45 && rHist[i] >= rHist[i - 1] && rHist[i] >= rHist[i + 1]) peaks++;
  }

  return {
    side: sideKey,
    sign,
    reliefIndices,
    isDual,
    splitAxis: splitAxis || "x",
    looksLikeCircles: peaks >= 4,
    cxL, cyL, cxR, cyR,
    cxSingle, cySingle,
    rMaxDisc: Math.max(1e-9, rMaxDisc),
    rMinGroove,
    rMaxGroove,
  };
}

function detrendLinear(arr) {
  const n = arr.length;
  if (n < 4) return new Float32Array(n);
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    sx += i; sy += v; sxx += i * i; sxy += i * v;
  }
  const denom = Math.max(1e-12, n * sxx - sx * sx);
  const slope = (n * sxy - sx * sy) / denom;
  const intercept = (sy - slope * sx) / n;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = arr[i] - (intercept + slope * i);
  return out;
}

/**
 * Remove 1×/revolution sinusoidal eccentricity (a*cos(theta) + b*sin(theta))
 * caused by off-center spindle/spiral alignment without touching audio frequencies.
 */
function removeOncePerRevEccentricity(signal, thetas) {
  const n = signal.length;
  if (n < 16) return signal;
  let cc = 0, ss = 0, cs = 0, cy = 0, sy = 0;
  for (let i = 0; i < n; i++) {
    const c = Math.cos(thetas[i]);
    const s = Math.sin(thetas[i]);
    cc += c * c;
    ss += s * s;
    cs += c * s;
    cy += c * signal[i];
    sy += s * signal[i];
  }
  const det = cc * ss - cs * cs;
  if (Math.abs(det) < 1e-9) return signal;
  const a = (cy * ss - sy * cs) / det;
  const b = (sy * cc - cy * cs) / det;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = signal[i] - (a * Math.cos(thetas[i]) + b * Math.sin(thetas[i]));
  }
  return out;
}

function measureAcEnergy(arr) {
  const n = arr.length;
  if (n < 8) return 0;
  let sumSq = 0, diffSq = 0;
  for (let i = 0; i < n; i++) {
    sumSq += arr[i] * arr[i];
    if (i > 0) {
      const d = arr[i] - arr[i - 1];
      diffSq += d * d;
    }
  }
  const rms = Math.sqrt(sumSq / n);
  const hpRms = Math.sqrt(diffSq / (n - 1));
  return rms * 0.35 + hpRms * 0.65;
}

/**
 * Estimate dominant frequency at 1x speed (33 1/3 RPM) and suggest an audible musical
 * speed multiplier when the STL's groove modulation sits in sub-audible bass (< 65 Hz).
 */
function estimateMusicalSpeed(wave, durationSec) {
  const n = wave.length;
  if (n < 256 || durationSec <= 0) return { domHz1x: 0, suggestedMult: 1 };

  // Compute velocity derivative so melodic tones stand out over slow radial drift
  const vel = new Float32Array(n - 1);
  for (let i = 1; i < n; i++) vel[i - 1] = wave[i] - wave[i - 1];

  // Analyze 4 evenly spaced windows via coarse DFT up to ~600 Hz @ 1x
  const stride = Math.max(1, Math.floor(vel.length / 8192));
  const dsLen = Math.floor(vel.length / stride);
  const ds = new Float32Array(dsLen);
  for (let i = 0; i < dsLen; i++) ds[i] = vel[i * stride];

  const effSr = dsLen / durationSec;
  const win = Math.min(1024, dsLen);
  if (win < 64 || effSr <= 0) return { domHz1x: 0, suggestedMult: 1 };

  const minBin = Math.max(2, Math.floor((3 * win) / effSr));
  const maxBin = Math.min(Math.floor(win * 0.45), Math.ceil((250 * win) / effSr));
  const binPow = new Float64Array(maxBin + 1);

  for (let wIdx = 0; wIdx < 4; wIdx++) {
    const start = Math.floor(((wIdx + 0.5) / 4) * Math.max(1, dsLen - win));
    for (let k = minBin; k <= maxBin; k++) {
      let re = 0, im = 0;
      const wStep = (2 * Math.PI * k) / win;
      for (let i = 0; i < win; i++) {
        const hann = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win);
        const s = ds[start + i] * hann;
        re += s * Math.cos(wStep * i);
        im += s * Math.sin(wStep * i);
      }
      binPow[k] += Math.hypot(re, im);
    }
  }

  let bestK = minBin;
  let bestP = -1;
  for (let k = minBin; k <= maxBin; k++) {
    if (binPow[k] > bestP) { bestP = binPow[k]; bestK = k; }
  }
  const domHz1x = (bestK * effSr) / win;
  if (domHz1x > 1 && domHz1x < 65) {
    // Map dominant peak into ~440 Hz musical center, rounded nicely
    const mult = Math.max(1, Math.min(256, 440 / domHz1x));
    return { domHz1x, suggestedMult: Number(mult.toFixed(2)) };
  }
  return { domHz1x, suggestedMult: 1 };
}

function applyVelocityPickup(arr) {
  const n = arr.length;
  if (n < 4) return new Float32Array(n);
  const out = new Float32Array(n);
  // Central difference (velocity) with mild smoothing to suppress facet quantization hiss
  for (let i = 1; i < n - 1; i++) {
    out[i] = (arr[i + 1] - arr[i - 1]) * 0.5;
  }
  out[0] = arr[1] - arr[0];
  out[n - 1] = arr[n - 1] - arr[n - 2];
  return detrendLinear(out);
}

/**
 * Trace sequential ordered groove segments (common in CAD/SVG-generated STLs like songs.stl).
 * Groups adjacent cap triangles into segments, then splits into continuous paths on spatial/radial jumps.
 */
function traceOrderedPaths(stl, indices, refX, refY, rMaxDisc, mirrorAngle) {
  if (indices.length < 24) return [];
  const { cx, cy, cz } = stl;

  // Step 1: Merge paired cap triangles forming a single quad cell (max 2 tris per quad)
  const mergeDist = rMaxDisc * 0.02;
  const zTol = Math.max(stl.bounds.spanZ * 0.015, 1e-7);
  const segs = [];
  for (let k = 0; k < indices.length; k++) {
    const ti = indices[k];
    const x = cx[ti] - refX;
    const y = (cy[ti] - refY) * mirrorAngle;
    const z = cz[ti];
    const prev = segs[segs.length - 1];
    if (
      prev &&
      prev.cnt < 2 &&
      Math.abs(z - prev.z) < zTol &&
      Math.hypot(x - prev.x, y - prev.y) < mergeDist
    ) {
      const cnt = prev.cnt + 1;
      prev.x = (prev.x * prev.cnt + x) / cnt;
      prev.y = (prev.y * prev.cnt + y) / cnt;
      prev.z = (prev.z * prev.cnt + z) / cnt;
      prev.cnt = cnt;
    } else {
      segs.push({ x, y, z, cnt: 1 });
    }
  }

  if (segs.length < 16) return [];

  // Step 2: Split into continuous paths when radial/spatial jumps occur (without splitting modulated spirals)
  const jumpDist = rMaxDisc * 0.065;
  const maxStepDr = rMaxDisc * 0.004;
  const paths = [];
  let cur = [];
  let sumDr = 0;

  const pushPath = () => {
    if (cur.length < 12) { cur = []; sumDr = 0; return; }
    const n = cur.length;
    const rs = new Float64Array(n);
    const zs = new Float64Array(n);
    const thetas = new Float64Array(n);

    for (let i = 0; i < n; i++) {
      const s = cur[i];
      rs[i] = Math.hypot(s.x, s.y);
      zs[i] = s.z;
      const a = Math.atan2(s.y, s.x);
      if (i === 0) {
        thetas[0] = a;
      } else {
        let d = a - (thetas[i - 1] % (Math.PI * 2));
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        thetas[i] = thetas[i - 1] + d;
      }
    }
    const turns = Math.abs(thetas[n - 1] - thetas[0]) / (Math.PI * 2);
    paths.push({ rs, zs, thetas, turns, zMean: zs.reduce((a, b) => a + b, 0) / n });
    cur = [];
    sumDr = 0;
  };

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (cur.length > 0) {
      const p = cur[cur.length - 1];
      const stepDist = Math.hypot(s.x - p.x, s.y - p.y);
      const drStep = Math.abs(Math.hypot(s.x, s.y) - Math.hypot(p.x, p.y));
      const meanDr = cur.length > 1 ? sumDr / (cur.length - 1) : drStep;
      if (
        stepDist > jumpDist ||
        (cur.length >= 16 && drStep > maxStepDr && drStep > Math.max(1e-7, meanDr) * 15) ||
        Math.abs(s.z - p.z) > stl.bounds.spanZ * 0.12
      ) {
        pushPath();
      } else {
        sumDr += drStep;
      }
    }
    cur.push(s);
  }
  pushPath();

  return paths;
}

/**
 * Resample a continuous spiral path onto a uniform unwrapped-angle grid and extract both
 * Lateral (Δr) and Vertical (Δz) modulation waveforms.
 */
function samplePathUniform(path, bins, removeEccentricity) {
  const { rs, zs, thetas } = path;
  const n = rs.length;
  const t0 = thetas[0];
  const t1 = thetas[n - 1];
  const dir = t1 >= t0 ? 1 : -1;

  const uR = new Float32Array(bins);
  const uZ = new Float32Array(bins);
  const uTheta = new Float64Array(bins);

  let j = 0;
  for (let i = 0; i < bins; i++) {
    const fracGlobal = i / Math.max(1, bins - 1);
    const t = t0 + (t1 - t0) * fracGlobal;
    uTheta[i] = t;
    while (j + 1 < n - 1 && (dir > 0 ? thetas[j + 1] < t : thetas[j + 1] > t)) {
      j++;
    }
    const denom = thetas[j + 1] - thetas[j];
    const frac = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, (t - thetas[j]) / denom)) : 0;
    uR[i] = rs[j] + (rs[j + 1] - rs[j]) * frac;
    uZ[i] = zs[j] + (zs[j + 1] - zs[j]) * frac;
  }

  // Fit r(theta) = a + b * theta so variable-arc-length sampling causes zero quadratic drift
  let st = 0, sr = 0, stt = 0, str = 0;
  for (let i = 0; i < bins; i++) {
    const t = uTheta[i] - t0;
    st += t; sr += uR[i]; stt += t * t; str += t * uR[i];
  }
  const denom = Math.max(1e-12, bins * stt - st * st);
  const slope = (bins * str - st * sr) / denom;
  const intercept = (sr - slope * st) / bins;

  let dr = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    dr[i] = uR[i] - (intercept + slope * (uTheta[i] - t0));
  }
  if (removeEccentricity) {
    dr = removeOncePerRevEccentricity(dr, uTheta);
  }
  const dz = detrendLinear(uZ);
  return { dr, dz, drEnergy: measureAcEnergy(dr), dzEnergy: measureAcEnergy(dz) };
}

/**
 * Fallback polar-grid extractor for unordered / remeshed / sculpted STLs or concentric rings.
 * Extracts BOTH vertical Z relief and radial lateral deviation in scale-invariant coordinates.
 */
function samplePolarGrid(stl, indices, sign, cxRef, cyRef, rMin, rMax, turns, bins, isCircles, mirrorAngle) {
  const { cx, cy, cz, zBaseA, zBaseB } = stl;
  const zBase = sign > 0 ? zBaseA : zBaseB;
  const rSpan = Math.max(1e-9, rMax - rMin);

  const zSum = new Float64Array(bins);
  const rSum = new Float64Array(bins);
  const cnt = new Float32Array(bins);
  const thetas = new Float64Array(bins);
  for (let i = 0; i < bins; i++) {
    thetas[i] = (i / bins) * turns * Math.PI * 2;
  }

  const ringBins = Math.max(32, Math.min(512, turns * 4));
  const ringSum = new Float64Array(ringBins);
  const ringCnt = new Float32Array(ringBins);

  for (let k = 0; k < indices.length; k++) {
    const ti = indices[k];
    const x = cx[ti] - cxRef;
    const y = (cy[ti] - cyRef) * mirrorAngle;
    const relief = (cz[ti] - zBase) * sign;

    const r = Math.hypot(x, y);
    const rNorm = Math.max(0, Math.min(0.999999, (r - rMin) / rSpan));
    const theta = (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2);

    const ri = Math.floor(rNorm * ringBins);
    ringSum[ri] += relief;
    ringCnt[ri] += 1;

    const u = isCircles
      ? theta / (Math.PI * 2)
      : Math.min(0.999999, (rNorm * turns + theta / (Math.PI * 2)) / (turns + 1));
    const bi = Math.min(bins - 1, Math.floor(u * bins));
    zSum[bi] += relief;
    rSum[bi] += r;
    cnt[bi] += 1;
  }

  const rawZ = new Float32Array(bins);
  const rawR = new Float32Array(bins);
  let lastZ = 0, lastR = rMax;
  for (let i = 0; i < bins; i++) {
    if (cnt[i] > 0) {
      lastZ = zSum[i] / cnt[i];
      lastR = rSum[i] / cnt[i];
    }
    rawZ[i] = lastZ;
    rawR[i] = lastR;
  }

  if (isCircles) {
    const ringEnv = new Float32Array(ringBins);
    let rLast = 0;
    for (let i = 0; i < ringBins; i++) {
      if (ringCnt[i] > 0) rLast = ringSum[i] / ringCnt[i];
      ringEnv[i] = rLast;
    }
    const detR = detrendLinear(ringEnv);
    for (let i = 0; i < bins; i++) {
      const rIdx = Math.min(ringBins - 1, Math.floor((i / bins) * ringBins));
      rawZ[i] = rawZ[i] * 0.65 + detR[rIdx] * 0.35;
    }
  }

  const dz = detrendLinear(rawZ);
  let dr = detrendLinear(rawR);
  dr = removeOncePerRevEccentricity(dr, thetas);

  return { dr, dz, drEnergy: measureAcEnergy(dr), dzEnergy: measureAcEnergy(dz) };
}

function normalizeStereo(left, right) {
  const n = Math.min(left.length, right.length);
  const L = detrendLinear(left.subarray(0, n));
  const R = detrendLinear(right.subarray(0, n));
  let meanL = 0, meanR = 0;
  for (let i = 0; i < n; i++) { meanL += L[i]; meanR += R[i]; }
  meanL /= Math.max(1, n);
  meanR /= Math.max(1, n);

  let peak = 1e-12;
  for (let i = 0; i < n; i++) {
    L[i] -= meanL;
    R[i] -= meanR;
    const al = Math.abs(L[i]), ar = Math.abs(R[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }
  const gain = 0.92 / peak;
  for (let i = 0; i < n; i++) { L[i] *= gain; R[i] *= gain; }
  return { left: L, right: R, rawPeak: peak };
}

function pickModulationChannels(dr, dz, drEnergy, dzEnergy, modPref, rSpan, zSpan) {
  // Normalize energy by respective spatial spans so lateral & vertical are fairly compared
  const normDrE = drEnergy / Math.max(1e-9, rSpan);
  const normDzE = dzEnergy / Math.max(1e-9, zSpan);

  if (modPref === "lateral") return { wave: dr, activeMode: "Lateral (Δr)" };
  if (modPref === "vertical") return { wave: dz, activeMode: "Vertical (Δz)" };
  if (modPref === "hybrid") {
    const out = new Float32Array(dr.length);
    const scaleZ = normDzE > 1e-9 ? normDrE / normDzE : 1;
    for (let i = 0; i < dr.length; i++) out[i] = dr[i] + dz[i] * scaleZ * 0.5;
    return { wave: out, activeMode: "Hybrid (Δr + Δz)" };
  }
  // Auto
  if (normDrE > normDzE * 1.35 && drEnergy > 1e-9) {
    return { wave: dr, activeMode: "Lateral (Δr)" };
  }
  if (normDzE > 1e-9) {
    return { wave: dz, activeMode: "Vertical (Δz)" };
  }
  return { wave: dr, activeMode: "Lateral (Δr)" };
}

/**
 * Extract full audio waves, heatmap, groove trace points, and rich diagnostics for Side A or Side B.
 */
export function extractSideAudio(stl, sideKey, options = {}) {
  const {
    layoutPref = "auto",
    modPref = "auto",
    pickupMode = "velocity",
    turnsOverride = null, // null = auto detect
    sampleRate = 44100,
    flipBAngle = true,
    eccentricityFix = true,
    declickSmooth = false,
  } = options;

  const indices = sideKey === "A" ? stl.sideAIndices : stl.sideBIndices;
  const sign = sideKey === "A" ? 1 : -1;
  const mirrorAngle = sideKey === "B" && flipBAngle ? -1 : 1;
  const info = detectDiscLayout(stl, sideKey);

  const useDual = layoutPref === "dual" || (layoutPref === "auto" && info.isDual);
  const forceCircles = layoutPref === "circles";
  let isCircles = forceCircles || (layoutPref === "auto" && info.looksLikeCircles);

  let detectedTurns = 48;
  let spiralPaths = [];
  let extractionMethod = "Polar Grid";
  let detectedModLabel = "Vertical (Δz)";
  let waveL, waveR;

  const binsTarget = (t) => Math.max(8192, Math.min(262144, Math.round(t) * 1024));

  if (useDual) {
    const idxL = [], idxR = [];
    const mid = info.splitAxis === "x" ? stl.bounds.centerX : stl.bounds.centerY;
    for (let k = 0; k < info.reliefIndices.length; k++) {
      const ti = info.reliefIndices[k];
      const pos = info.splitAxis === "x" ? stl.cx[ti] : stl.cy[ti];
      if (pos < mid) idxL.push(ti); else idxR.push(ti);
    }

    const pathsL = traceOrderedPaths(stl, idxL, info.cxL, info.cyL, info.rMaxDisc, mirrorAngle)
      .filter((p) => p.turns >= 1.5);
    const pathsR = traceOrderedPaths(stl, idxR, info.cxR, info.cyR, info.rMaxDisc, mirrorAngle)
      .filter((p) => p.turns >= 1.5);

    if (pathsL.length > 0 && pathsR.length > 0 && !forceCircles) {
      isCircles = false;
      detectedTurns = Math.max(4, Math.round(Math.max(pathsL[0].turns, pathsR[0].turns)));
      const turns = turnsOverride ? Math.max(4, Math.min(512, turnsOverride)) : detectedTurns;
      const bins = binsTarget(turns);
      const sL = samplePathUniform(pathsL[0], bins, eccentricityFix);
      const sR = samplePathUniform(pathsR[0], bins, eccentricityFix);
      const pL = pickModulationChannels(sL.dr, sL.dz, sL.drEnergy, sL.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);
      const pR = pickModulationChannels(sR.dr, sR.dz, sR.drEnergy, sR.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);
      waveL = pL.wave;
      waveR = pR.wave;
      detectedModLabel = pL.activeMode;
      extractionMethod = "Dual-Disc Ordered Spiral";
    } else {
      const turns = turnsOverride ? Math.max(4, Math.min(512, turnsOverride)) : detectedTurns;
      const bins = binsTarget(turns);
      const sL = samplePolarGrid(stl, idxL, sign, info.cxL, info.cyL, info.rMinGroove, info.rMaxGroove, turns, bins, isCircles, mirrorAngle);
      const sR = samplePolarGrid(stl, idxR, sign, info.cxR, info.cyR, info.rMinGroove, info.rMaxGroove, turns, bins, isCircles, mirrorAngle);
      const pL = pickModulationChannels(sL.dr, sL.dz, sL.drEnergy, sL.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);
      const pR = pickModulationChannels(sR.dr, sR.dz, sR.drEnergy, sR.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);
      waveL = pL.wave;
      waveR = pR.wave;
      detectedModLabel = isCircles ? "Dual Concentric Rings" : pL.activeMode;
      extractionMethod = isCircles ? "Dual-Disc Concentric Polar" : "Dual-Disc Polar Grid";
    }
  } else {
    const allPaths = traceOrderedPaths(stl, info.reliefIndices, info.cxSingle, info.cySingle, info.rMaxDisc, mirrorAngle);
    spiralPaths = allPaths.filter((p) => p.turns >= 1.5);

    if (spiralPaths.length >= 1 && !forceCircles) {
      isCircles = false;
      // Sort longest/primary tracks first
      spiralPaths.sort((a, b) => b.rs.length - a.rs.length);
      detectedTurns = Math.max(4, Math.round(spiralPaths[0].turns));
      const turns = turnsOverride ? Math.max(4, Math.min(512, turnsOverride)) : detectedTurns;
      const bins = binsTarget(turns);

      const s0 = samplePathUniform(spiralPaths[0], bins, eccentricityFix);
      const p0 = pickModulationChannels(s0.dr, s0.dz, s0.drEnergy, s0.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);

      if (spiralPaths.length >= 2 && modPref !== "vgroove") {
        // Dual-track groove (e.g., ridge + trough tracks like songs.stl Side A!)
        const s1 = samplePathUniform(spiralPaths[1], bins, eccentricityFix);
        const p1 = pickModulationChannels(s1.dr, s1.dz, s1.drEnergy, s1.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);
        waveL = p0.wave;
        waveR = p1.wave;
        detectedModLabel = `${p0.activeMode} · Dual Track (${spiralPaths.length} paths)`;
        extractionMethod = "Ordered Dual-Track Spiral";
      } else if (modPref === "vgroove") {
        // 45°/45° stereo V-groove: L = dr + dz, R = dr - dz
        const zScale = s0.dzEnergy > 1e-9 ? s0.drEnergy / s0.dzEnergy : 1;
        waveL = new Float32Array(bins);
        waveR = new Float32Array(bins);
        for (let i = 0; i < bins; i++) {
          waveL[i] = s0.dr[i] + s0.dz[i] * zScale;
          waveR[i] = s0.dr[i] - s0.dz[i] * zScale;
        }
        detectedModLabel = "45°/45° V-Groove Stereo";
        extractionMethod = "Ordered Spiral V-Groove";
      } else {
        waveL = p0.wave;
        waveR = p0.wave;
        detectedModLabel = p0.activeMode;
        extractionMethod = "Ordered Spiral";
      }
    } else {
      // Polar grid fallback (unordered STLs, concentric rings, or radial artwork like Side B)
      if (allPaths.length >= 4 && info.looksLikeCircles) {
        detectedTurns = Math.min(256, Math.max(8, allPaths.length));
      }
      const turns = turnsOverride ? Math.max(4, Math.min(512, turnsOverride)) : detectedTurns;
      const bins = binsTarget(turns);
      const s = samplePolarGrid(
        stl, info.reliefIndices, sign,
        info.cxSingle, info.cySingle,
        info.rMinGroove, info.rMaxGroove,
        turns, bins, isCircles, mirrorAngle
      );
      if (modPref === "vgroove") {
        const zScale = s.dzEnergy > 1e-9 ? s.drEnergy / s.dzEnergy : 1;
        waveL = new Float32Array(bins);
        waveR = new Float32Array(bins);
        for (let i = 0; i < bins; i++) {
          waveL[i] = s.dr[i] + s.dz[i] * zScale;
          waveR[i] = s.dr[i] - s.dz[i] * zScale;
        }
        detectedModLabel = "45°/45° V-Groove Stereo";
      } else {
        const p = pickModulationChannels(s.dr, s.dz, s.drEnergy, s.dzEnergy, modPref, info.rMaxDisc, stl.bounds.spanZ);
        waveL = p.wave;
        waveR = p.wave;
        detectedModLabel = isCircles ? `Concentric/Radial (${allPaths.length || turns} paths)` : p.activeMode;
      }
      extractionMethod = isCircles ? "Concentric / Radial Polar" : "Polar Grid";
    }
  }

  const turns = turnsOverride ? Math.max(4, Math.min(512, turnsOverride)) : detectedTurns;
  const bins = waveL.length;

  // Measure real groove modulation amplitude before normalization (detects unmodulated geometric rings)
  const rawEnergyL = measureAcEnergy(waveL);
  const rawEnergyR = measureAcEnergy(waveR);
  const rawPeakEst = Math.max(rawEnergyL, rawEnergyR);
  // Compare against scale-relative noise floor (and ignore empty-gap step artifacts on flat concentric rings)
  const noiseFloor = Math.max(info.rMaxDisc * 1.2e-4, stl.bounds.spanZ * 0.002);
  let hasAudioSignal = rawPeakEst > Math.max(1e-7, noiseFloor);
  if (isCircles && !useDual && spiralPaths.length === 0) {
    // Verify at least some rings actually vary in radius or Z along angle
    const ringTest = traceOrderedPaths(stl, info.reliefIndices, info.cxSingle, info.cySingle, info.rMaxDisc, mirrorAngle);
    if (ringTest.length >= 4) {
      let maxRingVar = 0;
      for (const rp of ringTest.slice(0, 8)) {
        const samp = samplePathUniform(rp, Math.min(512, rp.rs.length * 4), eccentricityFix);
        maxRingVar = Math.max(maxRingVar, samp.drEnergy, samp.dzEnergy);
      }
      if (maxRingVar < info.rMaxDisc * 1.5e-4) hasAudioSignal = false;
    }
  } else if (isCircles && useDual) {
    const mid = info.splitAxis === "x" ? stl.bounds.centerX : stl.bounds.centerY;
    const idxL = info.reliefIndices.filter((ti) => (info.splitAxis === "x" ? stl.cx[ti] : stl.cy[ti]) < mid);
    const ringTest = traceOrderedPaths(stl, idxL, info.cxL, info.cyL, info.rMaxDisc, mirrorAngle);
    if (ringTest.length >= 4) {
      let maxRingVar = 0;
      for (const rp of ringTest.slice(0, 8)) {
        const samp = samplePathUniform(rp, Math.min(512, rp.rs.length * 4), eccentricityFix);
        maxRingVar = Math.max(maxRingVar, samp.drEnergy, samp.dzEnergy);
      }
      if (maxRingVar < info.rMaxDisc * 1.5e-4) hasAudioSignal = false;
    }
  }

  // Estimate musical speed from displacement wave before applying velocity pre-emphasis
  const durationSec = Math.max(2, (60 / BASE_RPM) * turns);
  const pitchInfo = hasAudioSignal ? estimateMusicalSpeed(waveL, durationSec) : { domHz1x: 0, suggestedMult: 1 };

  // Apply Velocity (Phono d/dt) pickup or keep direct Displacement
  if (pickupMode === "velocity" && hasAudioSignal) {
    waveL = applyVelocityPickup(waveL);
    waveR = applyVelocityPickup(waveR);
  }

  // Optional gentle 3-tap smoothing to suppress STL facet quantization buzz
  if (declickSmooth) {
    const smooth = (arr) => {
      const out = new Float32Array(arr.length);
      for (let i = 1; i < arr.length - 1; i++) {
        out[i] = arr[i - 1] * 0.22 + arr[i] * 0.56 + arr[i + 1] * 0.22;
      }
      out[0] = arr[0];
      out[arr.length - 1] = arr[arr.length - 1];
      return out;
    };
    waveL = smooth(waveL);
    waveR = smooth(waveR);
  }

  // Build high-res relief heatmap & point cloud (normalized [-1, 1] across bounding box)
  const gridN = 280;
  const heat = new Float32Array(gridN * gridN);
  const heatCnt = new Float32Array(gridN * gridN);
  const points = [];
  const stride = Math.max(1, Math.floor(indices.length / 32000));
  const zBase = sideKey === "A" ? stl.zBaseA : stl.zBaseB;
  let maxRelief = 1e-12;
  const b = stl.bounds;

  for (let k = 0; k < indices.length; k++) {
    const ti = indices[k];
    const x = stl.cx[ti];
    const y = stl.cy[ti];
    const relief = (stl.cz[ti] - stl.zCore) * sign;
    const absR = Math.abs(stl.cz[ti] - zBase);
    if (absR > maxRelief) maxRelief = absR;

    const nx = (x - b.minX) / b.spanX;
    const ny = (y - b.minY) / b.spanY;
    const gx = Math.min(gridN - 1, Math.max(0, Math.floor(nx * gridN)));
    const gy = Math.min(gridN - 1, Math.max(0, Math.floor((1 - ny) * gridN)));
    const gi = gy * gridN + gx;
    heat[gi] += relief;
    heatCnt[gi] += 1;

    if (k % stride === 0) {
      points.push(nx * 2 - 1, (1 - ny) * 2 - 1, relief);
    }
  }

  // Resample extracted wave to real playback sample rate over intended 33 1/3 RPM duration
  const totalSamples = Math.round(durationSec * sampleRate);
  const resL = new Float32Array(totalSamples);
  const resR = new Float32Array(totalSamples);

  if (hasAudioSignal) {
    for (let i = 0; i < totalSamples; i++) {
      const pos = (i / Math.max(1, totalSamples - 1)) * (bins - 1);
      const i0 = Math.floor(pos);
      const i1 = Math.min(bins - 1, i0 + 1);
      const f = pos - i0;
      resL[i] = waveL[i0] * (1 - f) + waveL[i1] * f;
      resR[i] = waveR[i0] * (1 - f) + waveR[i1] * f;
    }
  }

  const norm = hasAudioSignal ? normalizeStereo(resL, resR) : { left: resL, right: resR, rawPeak: 0 };

  return {
    side: sideKey,
    useDual,
    isCircles,
    info,
    hasAudioSignal,
    pickupMode,
    domHz1x: pitchInfo.domHz1x,
    suggestedMult: pitchInfo.suggestedMult,
    rawL: norm.left,
    rawR: norm.right,
    left: norm.left,
    right: norm.right,
    sampleRate,
    turns,
    detectedTurns,
    triCount: indices.length,
    maxRelief,
    modulationPeak: norm.rawPeak,
    detectedModLabel,
    extractionMethod,
    heatGrid: { size: gridN, heat, heatCnt, maxRelief: Math.max(maxRelief, stl.bounds.spanZ * 0.5) },
    points: new Float32Array(points),
  };
}

/**
 * Build scale-normalized 3D mesh buffers for WebGL turntable rendering.
 * Any STL size (0.001 to 1,000,000) is mapped cleanly onto a unit radius R = 1.0 platter.
 */
export function buildNormalizedWebGLMesh(stl, maxTris = 340000) {
  const { triCount, v0, v1, v2, cz, nz, bounds, zCore, zBaseA, zBaseB, reliefEps } = stl;
  const stride = triCount > maxTris ? Math.ceil(triCount / maxTris) : 1;
  const outCount = Math.ceil(triCount / stride);

  const pos = new Float32Array(outCount * 9);
  const norm = new Float32Array(outCount * 9);
  const color = new Float32Array(outCount * 9);

  // Normalize XY by half-major-span so any size fits R <= 1.0 on the virtual platter
  const rScale = 2.0 / Math.max(1e-9, bounds.maxSpanXY);
  // Keep physical Z proportion unless disc is ultra-thin/thick, clamping gently for visual clarity
  const zPhysSpan = bounds.spanZ * rScale;
  const zBoost = zPhysSpan < 0.015 ? (0.025 / Math.max(1e-9, zPhysSpan)) : (zPhysSpan > 0.45 ? 0.35 / zPhysSpan : 1.0);
  const zScale = rScale * zBoost;

  const cx0 = bounds.centerX;
  const cy0 = bounds.centerY;

  let writeIdx = 0;
  for (let i = 0; i < triCount; i += stride) {
    if (writeIdx >= outCount) break;
    const i3 = i * 3;
    const o9 = writeIdx * 9;

    const ax = (v0[i3] - cx0) * rScale, ay = (v0[i3 + 1] - cy0) * rScale, az = (v0[i3 + 2] - zCore) * zScale;
    const bx = (v1[i3] - cx0) * rScale, by = (v1[i3 + 1] - cy0) * rScale, bz = (v1[i3 + 2] - zCore) * zScale;
    const cxv = (v2[i3] - cx0) * rScale, cyv = (v2[i3 + 1] - cy0) * rScale, czv = (v2[i3 + 2] - zCore) * zScale;

    pos[o9] = ax; pos[o9 + 1] = ay; pos[o9 + 2] = az;
    pos[o9 + 3] = bx; pos[o9 + 4] = by; pos[o9 + 5] = bz;
    pos[o9 + 6] = cxv; pos[o9 + 7] = cyv; pos[o9 + 8] = czv;

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cxv - ax, vy = cyv - ay, vz = czv - az;
    let nxv = uy * vz - uz * vy;
    let nyv = uz * vx - ux * vz;
    let nzv = ux * vy - uy * vx;
    const nLen = Math.hypot(nxv, nyv, nzv) || 1;
    nxv /= nLen; nyv /= nLen; nzv /= nLen;

    for (let k = 0; k < 3; k++) {
      norm[o9 + k * 3] = nxv;
      norm[o9 + k * 3 + 1] = nyv;
      norm[o9 + k * 3 + 2] = nzv;
    }

    // Color encode: dark obsidian vinyl core + subtle emerald/cyan relief highlights
    const zMid = cz[i];
    const isSideA = zMid >= zCore;
    const dz = zMid - (isSideA ? zBaseA : zBaseB);
    let r = 0.085, g = 0.095, b = 0.115;

    if (Math.abs(nz[i]) < 0.25) {
      // Sidewalls / rim catch specular edge highlight
      r = 0.14; g = 0.16; b = 0.20;
    } else if (Math.abs(dz) > reliefEps) {
      if (isSideA) {
        if (dz > 0) { r = 0.18; g = 0.72; b = 0.56; } // Raised ridge: emerald
        else { r = 0.16; g = 0.45; b = 0.78; }        // Cut groove: sapphire
      } else {
        if (dz < 0) { r = 0.85; g = 0.55; b = 0.18; } // Side B relief: warm amber
        else { r = 0.25; g = 0.52; b = 0.78; }
      }
    }

    for (let k = 0; k < 3; k++) {
      color[o9 + k * 3] = r;
      color[o9 + k * 3 + 1] = g;
      color[o9 + k * 3 + 2] = b;
    }
    writeIdx++;
  }

  return {
    triCount: writeIdx,
    pos: pos.subarray(0, writeIdx * 9),
    norm: norm.subarray(0, writeIdx * 9),
    color: color.subarray(0, writeIdx * 9),
    rScale,
    zScale,
  };
}
