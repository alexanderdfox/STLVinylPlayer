/**
 * Pure WebGL Interactive 3D STL Turntable Renderer.
 * Renders ANY scale-normalized STL mesh on a brushed-aluminum strobe platter
 * with an articulated tonearm, glowing stylus, animated Side A/B flip,
 * orbit/zoom camera, and click-to-seek needle drop.
 */

function mat4Identity() {
  return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}

function mat4Multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

function mat4Perspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  const out = new Float32Array(16);
  out[0] = f / Math.max(0.01, aspect);
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function mat4LookAt(eye, target, up) {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
  let len = Math.hypot(zx, zy, zz) || 1;
  zx /= len; zy /= len; zz /= len;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  len = Math.hypot(xx, xy, xz) || 1;
  xx /= len; xy /= len; xz /= len;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  const out = mat4Identity();
  out[0] = xx; out[4] = xy; out[8] = xz; out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
  out[1] = yx; out[5] = yy; out[9] = yz; out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
  out[2] = zx; out[6] = zy; out[10] = zz; out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
  return out;
}

function mat4Translate(x, y, z) {
  const m = mat4Identity();
  m[12] = x; m[13] = y; m[14] = z;
  return m;
}

function mat4RotateX(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  const m = mat4Identity();
  m[5] = c; m[6] = s; m[9] = -s; m[10] = c;
  return m;
}

function mat4RotateZ(rad) {
  const c = Math.cos(rad), s = Math.sin(rad);
  const m = mat4Identity();
  m[0] = c; m[1] = s; m[4] = -s; m[5] = c;
  return m;
}

function buildCylinder(rTop, rBot, zMin, zMax, segs, colTop, colSide) {
  const pos = [], norm = [], col = [];
  const pushTri = (a, b, c, n, clr) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let k = 0; k < 3; k++) {
      norm.push(n[0], n[1], n[2]);
      col.push(clr[0], clr[1], clr[2]);
    }
  };
  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    // Top cap
    pushTri([0, 0, zMax], [c0 * rTop, s0 * rTop, zMax], [c1 * rTop, s1 * rTop, zMax], [0, 0, 1], colTop);
    // Side quad
    const nx = Math.cos((a0 + a1) * 0.5), ny = Math.sin((a0 + a1) * 0.5);
    pushTri([c0 * rBot, s0 * rBot, zMin], [c1 * rBot, s1 * rBot, zMin], [c1 * rTop, s1 * rTop, zMax], [nx, ny, 0.25], colSide);
    pushTri([c0 * rBot, s0 * rBot, zMin], [c1 * rTop, s1 * rTop, zMax], [c0 * rTop, s0 * rTop, zMax], [nx, ny, 0.25], colSide);
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), col: new Float32Array(col), count: pos.length / 3 };
}

function buildBox(x0, y0, z0, x1, y1, z1, clr) {
  const pos = [], norm = [], col = [];
  const faces = [
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0]],
    [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [0, -1, 0]],
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0]],
    [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0]],
  ];
  for (const [a, b, c, d, n] of faces) {
    for (const tri of [[a, b, c], [a, c, d]]) {
      for (const v of tri) {
        pos.push(v[0], v[1], v[2]);
        norm.push(n[0], n[1], n[2]);
        col.push(clr[0], clr[1], clr[2]);
      }
    }
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), col: new Float32Array(col), count: pos.length / 3 };
}

function buildStrobeRing(r, z, dots = 72) {
  const pos = [], norm = [], col = [];
  const w = 0.014, h = 0.012;
  for (let i = 0; i < dots; i++) {
    const a = (i / dots) * Math.PI * 2;
    const ca = Math.cos(a), sa = Math.sin(a);
    const tx = -sa * w, ty = ca * w;
    const x = ca * r, y = sa * r;
    const v0 = [x - tx, y - ty, z - h];
    const v1 = [x + tx, y + ty, z - h];
    const v2 = [x + tx, y + ty, z + h];
    const v3 = [x - tx, y - ty, z + h];
    const c = i % 2 === 0 ? [0.96, 0.72, 0.22] : [0.35, 0.72, 0.95];
    for (const tri of [[v0, v1, v2], [v0, v2, v3]]) {
      for (const v of tri) {
        pos.push(v[0], v[1], v[2]);
        norm.push(ca, sa, 0.2);
        col.push(c[0], c[1], c[2]);
      }
    }
  }
  return { pos: new Float32Array(pos), norm: new Float32Array(norm), col: new Float32Array(col), count: pos.length / 3 };
}

export class Turntable3D {
  constructor(canvas, onSeekNormalized) {
    this.canvas = canvas;
    this.onSeekNormalized = onSeekNormalized;
    this.gl = canvas.getContext("webgl", { antialias: true, alpha: false, powerPreference: "high-performance" });
    this.supported = Boolean(this.gl);

    // Camera spherical coords (Z-up turntable)
    this.yaw = -0.58;
    this.pitch = 0.78; // 0 = top-down, PI/2 = edge-on
    this.dist = 2.75;
    this.targetYaw = this.yaw;
    this.targetPitch = this.pitch;
    this.targetDist = this.dist;

    this.flipTarget = 0;
    this.flipCurrent = 0;
    this.stylusLift = 1; // 1 = lifted, 0 = on groove
    this.discMesh = null;
    this.discHalfZ = 0.025;
    this.grooveRMin = 0.25;
    this.grooveRMax = 0.92;

    if (!this.supported) return;
    this.initProgram();
    this.initStaticGeometry();
    this.bindInput();
  }

  initProgram() {
    const gl = this.gl;
    const vsSrc = `
      attribute vec3 aPos;
      attribute vec3 aNorm;
      attribute vec3 aCol;
      uniform mat4 uMVP;
      uniform mat4 uModel;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying vec3 vCol;
      void main() {
        vec4 wp = uModel * vec4(aPos, 1.0);
        vWorldPos = wp.xyz;
        vWorldNorm = normalize((uModel * vec4(aNorm, 0.0)).xyz);
        vCol = aCol;
        gl_Position = uMVP * vec4(aPos, 1.0);
      }
    `;
    const fsSrc = `
      precision mediump float;
      varying vec3 vWorldPos;
      varying vec3 vWorldNorm;
      varying vec3 vCol;
      uniform vec3 uCamPos;
      uniform float uHighlight;
      void main() {
        vec3 N = normalize(vWorldNorm);
        if (!gl_FrontFacing) N = -N;
        vec3 V = normalize(uCamPos - vWorldPos);

        // Warm key light + cool rim light + soft fill
        vec3 L1 = normalize(vec3(1.4, -1.6, 2.2));
        vec3 L2 = normalize(vec3(-1.8, 1.3, 1.1));
        vec3 L3 = normalize(vec3(0.0, 0.2, -1.5));

        float d1 = max(dot(N, L1), 0.0);
        float d2 = max(dot(N, L2), 0.0);
        float d3 = max(dot(N, L3), 0.0);

        vec3 H1 = normalize(L1 + V);
        vec3 H2 = normalize(L2 + V);
        float spec1 = pow(max(dot(N, H1), 0.0), 42.0);
        float spec2 = pow(max(dot(N, H2), 0.0), 28.0);
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

        vec3 ambient = vCol * 0.26;
        vec3 diffuse = vCol * (d1 * 0.78 * vec3(1.0, 0.97, 0.92) + d2 * 0.42 * vec3(0.65, 0.85, 1.0) + d3 * 0.14);
        vec3 spec = vec3(1.0, 0.96, 0.88) * spec1 * 0.38 + vec3(0.42, 0.82, 1.0) * spec2 * 0.22 + vec3(0.35, 0.85, 0.72) * fresnel * 0.12;
        vec3 finalCol = ambient + diffuse + spec + vCol * uHighlight;
        gl_FragColor = vec4(pow(clamp(finalCol, 0.0, 1.0), vec3(0.92)), 1.0);
      }
    `;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    this.prog = prog;

    this.loc = {
      aPos: gl.getAttribLocation(prog, "aPos"),
      aNorm: gl.getAttribLocation(prog, "aNorm"),
      aCol: gl.getAttribLocation(prog, "aCol"),
      uMVP: gl.getUniformLocation(prog, "uMVP"),
      uModel: gl.getUniformLocation(prog, "uModel"),
      uCamPos: gl.getUniformLocation(prog, "uCamPos"),
      uHighlight: gl.getUniformLocation(prog, "uHighlight"),
    };
  }

  uploadPart(geo) {
    const gl = this.gl;
    const mk = (data) => {
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      return buf;
    };
    return {
      posBuf: mk(geo.pos),
      normBuf: mk(geo.norm),
      colBuf: mk(geo.col),
      count: geo.count,
    };
  }

  initStaticGeometry() {
    this.platter = this.uploadPart(buildCylinder(1.06, 1.09, -0.09, -0.005, 96, [0.11, 0.12, 0.14], [0.22, 0.24, 0.28]));
    this.strobe = this.uploadPart(buildStrobeRing(1.076, -0.048, 72));
    this.spindle = this.uploadPart(buildCylinder(0.032, 0.034, -0.01, 0.10, 32, [0.78, 0.80, 0.84], [0.62, 0.65, 0.70]));
    this.base = this.uploadPart(buildBox(-1.26, -1.26, -0.18, 1.48, 1.26, -0.09, [0.055, 0.062, 0.075]));
    this.pivotTower = this.uploadPart(buildCylinder(0.11, 0.13, -0.09, 0.14, 36, [0.18, 0.20, 0.24], [0.14, 0.16, 0.19]));
    // Tonearm wand extending along -Y from pivot (0,0,0) in local tonearm space
    this.armTube = this.uploadPart(buildBox(-0.018, -1.04, 0.05, 0.018, 0.22, 0.085, [0.72, 0.75, 0.80]));
    this.counterweight = this.uploadPart(buildBox(-0.055, 0.13, 0.02, 0.055, 0.25, 0.11, [0.22, 0.24, 0.28]));
    this.headshell = this.uploadPart(buildBox(-0.036, -1.13, 0.035, 0.036, -1.00, 0.078, [0.16, 0.18, 0.22]));
    this.stylusGlow = this.uploadPart(buildCylinder(0.014, 0.004, -0.015, 0.038, 16, [0.98, 0.75, 0.22], [0.98, 0.65, 0.15]));
  }

  setMesh(meshData, grooveRMinNorm = 0.26, grooveRMaxNorm = 0.92, discHalfZ = 0.025) {
    if (!this.supported) return;
    const gl = this.gl;
    if (this.discMesh) {
      gl.deleteBuffer(this.discMesh.posBuf);
      gl.deleteBuffer(this.discMesh.normBuf);
      gl.deleteBuffer(this.discMesh.colBuf);
    }
    this.discMesh = this.uploadPart({
      pos: meshData.pos,
      norm: meshData.norm,
      col: meshData.color,
      count: meshData.triCount * 3,
    });
    this.grooveRMin = Math.max(0.08, Math.min(0.95, grooveRMinNorm));
    this.grooveRMax = Math.max(this.grooveRMin + 0.05, Math.min(0.98, grooveRMaxNorm));
    this.discHalfZ = Math.max(0.01, discHalfZ);
  }

  setSide(side) {
    this.flipTarget = side === "B" ? Math.PI : 0;
  }

  setCameraPreset(preset) {
    if (preset === "top") { this.targetYaw = 0; this.targetPitch = 0.06; this.targetDist = 2.65; }
    else if (preset === "macro") { this.targetYaw = -0.75; this.targetPitch = 1.12; this.targetDist = 1.65; }
    else if (preset === "edge") { this.targetYaw = -0.35; this.targetPitch = 1.42; this.targetDist = 2.45; }
    else { this.targetYaw = -0.58; this.targetPitch = 0.78; this.targetDist = 2.75; }
  }

  bindInput() {
    let dragging = false, moved = false, lx = 0, ly = 0;
    this.canvas.addEventListener("pointerdown", (e) => {
      dragging = true; moved = false; lx = e.clientX; ly = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      if (Math.hypot(dx, dy) > 3) moved = true;
      lx = e.clientX; ly = e.clientY;
      this.targetYaw -= dx * 0.008;
      this.targetPitch = Math.max(0.04, Math.min(1.48, this.targetPitch - dy * 0.008));
    });
    this.canvas.addEventListener("pointerup", (e) => {
      if (dragging && !moved && this.onSeekNormalized) {
        this.trySeekAtPointer(e);
      }
      dragging = false;
    });
    this.canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.targetDist = Math.max(1.15, Math.min(5.2, this.targetDist * (1 + e.deltaY * 0.0012)));
    }, { passive: false });
    this.canvas.addEventListener("dblclick", () => this.setCameraPreset("default"));
  }

  getEyePos() {
    const sp = Math.sin(this.pitch), cp = Math.cos(this.pitch);
    return [
      this.dist * sp * Math.sin(this.yaw),
      this.dist * sp * Math.cos(this.yaw) * -1,
      this.dist * cp,
    ];
  }

  trySeekAtPointer(e) {
    const rect = this.canvas.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = 1 - ((e.clientY - rect.top) / rect.height) * 2;
    const aspect = rect.width / Math.max(1, rect.height);
    const fov = 0.72;
    const eye = this.getEyePos();
    const target = [0.08, 0, 0];

    // Forward, right, up basis
    let fx = target[0] - eye[0], fy = target[1] - eye[1], fz = target[2] - eye[2];
    const fl = Math.hypot(fx, fy, fz) || 1;
    fx /= fl; fy /= fl; fz /= fl;

    const up0 = [0, 0, 1];
    let rx = fy * up0[2] - fz * up0[1], ry = fz * up0[0] - fx * up0[2], rz = fx * up0[1] - fy * up0[0];
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;

    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx;

    const tanHalf = Math.tan(fov * 0.5);
    const dx = fx + rx * (nx * aspect * tanHalf) + ux * (ny * tanHalf);
    const dy = fy + ry * (nx * aspect * tanHalf) + uy * (ny * tanHalf);
    const dz = fz + rz * (nx * aspect * tanHalf) + uz * (ny * tanHalf);

    const zPlane = this.discHalfZ;
    if (Math.abs(dz) < 1e-5) return;
    const t = (zPlane - eye[2]) / dz;
    if (t <= 0) return;
    const hx = eye[0] + dx * t;
    const hy = eye[1] + dy * t;
    const r = Math.hypot(hx, hy);
    if (r <= 1.03 && r >= 0.04) {
      const ratio = (this.grooveRMax - r) / Math.max(0.05, this.grooveRMax - this.grooveRMin);
      this.onSeekNormalized(Math.max(0, Math.min(0.999, ratio)));
    }
  }

  drawPart(part, modelMat, viewProjMat, highlight = 0) {
    const gl = this.gl;
    const mvp = mat4Multiply(viewProjMat, modelMat);
    gl.uniformMatrix4fv(this.loc.uModel, false, modelMat);
    gl.uniformMatrix4fv(this.loc.uMVP, false, mvp);
    gl.uniform1f(this.loc.uHighlight, highlight);

    const bindAttr = (buf, loc) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    };
    bindAttr(part.posBuf, this.loc.aPos);
    bindAttr(part.normBuf, this.loc.aNorm);
    bindAttr(part.colBuf, this.loc.aCol);
    gl.drawArrays(gl.TRIANGLES, 0, part.count);
  }

  render(spinAngleRad, progressRatio, isPlaying) {
    if (!this.supported) return;
    const gl = this.gl;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(2, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(2, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    // Smooth camera & flip damping
    this.yaw += (this.targetYaw - this.yaw) * 0.16;
    this.pitch += (this.targetPitch - this.pitch) * 0.16;
    this.dist += (this.targetDist - this.dist) * 0.16;
    this.flipCurrent += (this.flipTarget - this.flipCurrent) * 0.12;
    const targetLift = isPlaying ? 0 : 1;
    this.stylusLift += (targetLift - this.stylusLift) * 0.15;

    gl.viewport(0, 0, w, h);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(0.035, 0.042, 0.055, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.prog);
    const eye = this.getEyePos();
    gl.uniform3fv(this.loc.uCamPos, new Float32Array(eye));

    const proj = mat4Perspective(0.72, w / Math.max(1, h), 0.1, 30);
    const view = mat4LookAt(eye, [0.08, 0, 0], [0, 0, 1]);
    const viewProj = mat4Multiply(proj, view);

    // Base plinth
    this.drawPart(this.base, mat4Identity(), viewProj);

    // Spinning platter & strobe ring
    const spinMat = mat4RotateZ(-spinAngleRad);
    this.drawPart(this.platter, spinMat, viewProj);
    this.drawPart(this.strobe, spinMat, viewProj, isPlaying ? 0.28 : 0.06);
    this.drawPart(this.spindle, mat4Identity(), viewProj);

    // Record STL disc (elevated slightly during flip animation so it clears platter)
    if (this.discMesh) {
      const flipSin = Math.abs(Math.sin(this.flipCurrent));
      const discMat = mat4Multiply(
        mat4Translate(0, 0, this.discHalfZ + flipSin * 0.36),
        mat4Multiply(mat4RotateX(this.flipCurrent), spinMat)
      );
      this.drawPart(this.discMesh, discMat, viewProj);
    }

    // Articulated Tonearm tracking groove radius
    const pivot = [1.14, 0.78, 0.03];
    const rTarget = this.grooveRMax - Math.max(0, Math.min(1, progressRatio)) * (this.grooveRMax - this.grooveRMin);
    const armLen = 1.08;
    // Solve intersection of circle (pivot, armLen) with groove circle (0, rTarget) on right-front quadrant
    const dPivot = Math.hypot(pivot[0], pivot[1]);
    const clampedR = Math.max(0.05, Math.min(armLen + dPivot - 0.05, rTarget));
    const cosAlpha = Math.max(-1, Math.min(1, (dPivot * dPivot + armLen * armLen - clampedR * clampedR) / (2 * dPivot * armLen)));
    const baseAng = Math.atan2(-pivot[1], -pivot[0]);
    const tipAng = baseAng - Math.acos(cosAlpha);
    const tipX = pivot[0] + Math.cos(tipAng) * armLen;
    const tipY = pivot[1] + Math.sin(tipAng) * armLen;

    // Local tonearm points along -Y, so rotate by (tipAng + PI/2)
    const armYaw = tipAng + Math.PI * 0.5;
    const armPitch = this.stylusLift * 0.085;
    const pivotMat = mat4Translate(pivot[0], pivot[1], pivot[2]);
    this.drawPart(this.pivotTower, mat4Translate(pivot[0], pivot[1], 0), viewProj);

    const armMat = mat4Multiply(
      pivotMat,
      mat4Multiply(mat4RotateZ(armYaw), mat4RotateX(armPitch))
    );
    this.drawPart(this.armTube, armMat, viewProj);
    this.drawPart(this.counterweight, armMat, viewProj);
    this.drawPart(this.headshell, armMat, viewProj);

    // Glowing stylus tip at cartridge contact point
    const stylusMat = mat4Translate(tipX, tipY, this.discHalfZ * 2.0 + this.stylusLift * 0.09);
    this.drawPart(this.stylusGlow, stylusMat, viewProj, isPlaying ? 0.55 : 0.15);
  }
}
