/* signtext.js — browser port of pipeline/common.py (preprocessing) and the
   CNN + Bi-GRU/LSTM + attention model exported by pipeline/train.py.
   Works in browsers and in Node (for the parity test). */
(function (root) {
  const NP = 49, NPOSE = 7, NH = 21, T = 32, MAX_GAP = 8;
  const LH0 = NPOSE, RH0 = NPOSE + NH;
  const POSE_MIRROR = [0, 2, 1, 4, 3, 6, 5];
  const POSE_IDX = [0, 11, 12, 13, 14, 15, 16];

  /* A frame = {p: Float32Array(98) [x0,y0,x1,y1,...], s: [pose, lh, rh] booleans} */
  function frameFromHolistic(res, w, h) {
    const asp = w / h, p = new Float32Array(NP * 2), s = [false, false, false];
    const put = (o, lms) => { for (let i = 0; i < lms.length; i++) { p[(o + i) * 2] = lms[i].x * asp; p[(o + i) * 2 + 1] = lms[i].y; } };
    if (res.poseLandmarks) { put(0, POSE_IDX.map(i => res.poseLandmarks[i])); s[0] = true; }
    if (res.leftHandLandmarks) { put(LH0, res.leftHandLandmarks); s[1] = true; }
    if (res.rightHandLandmarks) { put(RH0, res.rightHandLandmarks); s[2] = true; }
    return { p, s };
  }

  const clone = fr => fr.map(f => ({ p: Float32Array.from(f.p), s: f.s.slice() }));

  function fillGaps(fr, k, o, cnt, maxGap) {
    const n = fr.length, idx = [];
    for (let t = 0; t < n; t++) if (fr[t].s[k]) idx.push(t);
    if (!idx.length) return;
    const src = fr.map(f => f.p.slice(o * 2, (o + cnt) * 2));
    const set = (t, vals) => { fr[t].p.set(vals, o * 2); fr[t].s[k] = true; };
    for (let i = 0; i + 1 < idx.length; i++) {
      const a = idx[i], b = idx[i + 1];
      if (b - a > 1 && b - a <= maxGap + 1)
        for (let t = a + 1; t < b; t++) {
          const w = (t - a) / (b - a), v = new Float32Array(cnt * 2);
          for (let j = 0; j < v.length; j++) v[j] = (1 - w) * src[a][j] + w * src[b][j];
          set(t, v);
        }
    }
    const first = idx[0], last = idx[idx.length - 1];
    for (let t = Math.max(0, first - maxGap); t < first; t++) set(t, src[first]);
    for (let t = last + 1; t < Math.min(n, last + 1 + maxGap); t++) set(t, src[last]);
  }

  function clean(frames) {
    const fr = clone(frames);
    fillGaps(fr, 0, 0, NPOSE, 1e9); fillGaps(fr, 1, LH0, NH, MAX_GAP); fillGaps(fr, 2, RH0, NH, MAX_GAP);
    return fr;
  }

  function median(a) { const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }

  function mirror(fr) {
    return fr.map(f => {
      const p = new Float32Array(NP * 2);
      for (let i = 0; i < NPOSE; i++) { p[i * 2] = -f.p[POSE_MIRROR[i] * 2]; p[i * 2 + 1] = f.p[POSE_MIRROR[i] * 2 + 1]; }
      for (let i = 0; i < NH; i++) {
        p[(LH0 + i) * 2] = -f.p[(RH0 + i) * 2]; p[(LH0 + i) * 2 + 1] = f.p[(RH0 + i) * 2 + 1];
        p[(RH0 + i) * 2] = -f.p[(LH0 + i) * 2]; p[(RH0 + i) * 2 + 1] = f.p[(LH0 + i) * 2 + 1];
      }
      return { p, s: [f.s[0], f.s[2], f.s[1]] };
    });
  }

  function normalize(frames) {
    let fr = clone(frames); const n = fr.length;
    let cx = new Float32Array(n), cy = new Float32Array(n), scale = 0;
    const posed = fr.filter(f => f.s[0]);
    if (posed.length) {
      const ws = [];
      let mx = 0, my = 0;
      fr.forEach((f, t) => {
        cx[t] = (f.p[2] + f.p[4]) / 2; cy[t] = (f.p[3] + f.p[5]) / 2;
        if (f.s[0]) { ws.push(Math.hypot(f.p[2] - f.p[4], f.p[3] - f.p[5])); mx += cx[t]; my += cy[t]; }
      });
      mx /= posed.length; my /= posed.length;
      fr.forEach((f, t) => { if (!f.s[0]) { cx[t] = mx; cy[t] = my; } });
      scale = median(ws);
    } else {
      let sx = 0, sy = 0, c = 0;
      fr.forEach(f => [[1, LH0], [2, RH0]].forEach(([k, o]) => { if (f.s[k]) for (let i = 0; i < NH; i++) { sx += f.p[(o + i) * 2]; sy += f.p[(o + i) * 2 + 1]; c++; } }));
      cx.fill(c ? sx / c : 0); cy.fill(c ? sy / c : 0);
    }
    if (!scale || scale < 1e-3) scale = 0.25;
    fr.forEach((f, t) => {
      for (let i = 0; i < NP; i++) { f.p[i * 2] = (f.p[i * 2] - cx[t]) / scale; f.p[i * 2 + 1] = (f.p[i * 2 + 1] - cy[t]) / scale; }
      if (!f.s[1]) f.p.fill(0, LH0 * 2, (LH0 + NH) * 2);
      if (!f.s[2]) f.p.fill(0, RH0 * 2, (RH0 + NH) * 2);
    });
    const energy = (k, o) => {
      const pres = fr.filter(f => f.s[k]);
      if (pres.length < 2) return pres.length;
      let e = 0, px = 0, py = 0;
      pres.forEach((f, j) => {
        let x = 0, y = 0;
        for (let i = 0; i < NH; i++) { x += f.p[(o + i) * 2]; y += f.p[(o + i) * 2 + 1]; }
        x /= NH; y /= NH;
        if (j) e += Math.abs(x - px) + Math.abs(y - py);
        px = x; py = y;
      });
      return pres.length + 20 * e;
    };
    const mirrored = energy(1, LH0) > 1.15 * energy(2, RH0);
    if (mirrored) fr = mirror(fr);
    return { fr, mirrored };
  }

  const rintEven = x => { const r = Math.round(x); return (Math.abs(x % 1) === 0.5 && r % 2) ? r - 1 : r; };

  function resample(fr, tOut = T) {
    const n = fr.length, out = [];
    for (let k = 0; k < tOut; k++) {
      const pos = n === 1 ? 0 : (tOut === 1 ? 0 : k * (n - 1) / (tOut - 1));
      const i0 = Math.floor(pos), i1 = Math.min(i0 + 1, n - 1), w = pos - i0;
      const p = new Float32Array(NP * 2);
      for (let j = 0; j < p.length; j++) p[j] = (1 - w) * fr[i0].p[j] + w * fr[i1].p[j];
      const s = fr[Math.min(n - 1, rintEven(pos))].s.slice();
      if (!s[1]) p.fill(0, LH0 * 2, (LH0 + NH) * 2);
      if (!s[2]) p.fill(0, RH0 * 2, (RH0 + NH) * 2);
      out.push({ p, s });
    }
    return out;
  }

  const FD = NP * 2 + NH * 4 + 2; // 184
  function features(fr) {
    const t = fr.length, X = new Float32Array(t * FD * 2);
    fr.forEach((f, i) => {
      const row = i * FD * 2;
      X.set(f.p, row);
      [[1, LH0], [2, RH0]].forEach(([k, o], hi) => {
        const off = row + NP * 2 + hi * NH * 2;
        if (!f.s[k]) return;
        const wx = f.p[o * 2], wy = f.p[o * 2 + 1];
        let size = 0;
        for (let j = 0; j < NH; j++) size = Math.max(size, Math.hypot(f.p[(o + j) * 2] - wx, f.p[(o + j) * 2 + 1] - wy));
        size += 1e-6;
        for (let j = 0; j < NH; j++) { X[off + j * 2] = (f.p[(o + j) * 2] - wx) / size; X[off + j * 2 + 1] = (f.p[(o + j) * 2 + 1] - wy) / size; }
      });
      X[row + FD - 2] = f.s[1] ? 1 : 0; X[row + FD - 1] = f.s[2] ? 1 : 0;
    });
    for (let i = 0; i < t; i++) {
      const row = i * FD * 2, prev = Math.max(0, i - 1) * FD * 2;
      for (let j = 0; j < FD; j++) X[row + FD + j] = X[row + j] - X[prev + j];
    }
    return X; // (T, 368) row-major
  }

  function prepare(frames) {
    const { fr, mirrored } = normalize(clean(frames));
    return { X: features(resample(fr)), mirrored };
  }

  /* ---------------------------------------------------------- model */
  function b64(s) {
    if (typeof atob === 'function') { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Float32Array(u.buffer); }
    const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
  }
  const W = l => l.map(w => b64(w.data));

  function Model(json) {
    this.cfg = json; this.labels = json.labels; this.T = json.T; this.F = json.feat_dim; this.cell = json.cell;
    this.mean = b64(json.mean); this.std = b64(json.std);
    const L = json.layers; this.L = {};
    for (const k of ['c1', 'b1', 'c2', 'b2', 'att', 'd1', 'out']) this.L[k] = { w: W(L[k]), shape: L[k].map(x => x.shape) };
    for (const k of ['r1', 'r2']) this.L[k] = { fw: W(L[k].fw), bw: W(L[k].bw), units: L[k].fw[1].shape[0] };
    this.eps = json.bn_eps || 1e-3;
  }
  Model.prototype.conv = function (x, n, cin, name) {
    const [k, wi, cout] = this.L[name].shape[0], [K, B] = this.L[name].w, pad = (k - 1) >> 1, y = new Float32Array(n * cout);
    for (let t = 0; t < n; t++) {
      const yo = t * cout; y.set(B, yo);
      for (let j = 0; j < k; j++) {
        const ts = t + j - pad; if (ts < 0 || ts >= n) continue;
        for (let c = 0; c < cin; c++) {
          const v = x[ts * cin + c]; if (!v) continue;
          const ko = (j * cin + c) * cout;
          for (let o = 0; o < cout; o++) y[yo + o] += v * K[ko + o];
        }
      }
    }
    return y;
  };
  Model.prototype.bnRelu = function (x, c, name) {
    const [g, b, m, v] = this.L[name].w;
    for (let i = 0; i < x.length; i++) { const j = i % c; const r = g[j] * (x[i] - m[j]) / Math.sqrt(v[j] + this.eps) + b[j]; x[i] = r > 0 ? r : 0; }
    return x;
  };
  const sig = z => 1 / (1 + Math.exp(-z));
  Model.prototype.rnnDir = function (x, n, cin, w, u, reverse) {
    const out = new Float32Array(n * u), h = new Float32Array(u), c = new Float32Array(u);
    const [K, R, B] = w, gru = this.cell === 'gru', G = gru ? 3 : 4;
    const xi = new Float32Array(G * u), hr = new Float32Array(G * u);
    for (let s = 0; s < n; s++) {
      const t = reverse ? n - 1 - s : s;
      if (gru) { xi.set(B.subarray(0, 3 * u)); hr.set(B.subarray(3 * u, 6 * u)); } else { xi.set(B); hr.fill(0); }
      for (let i = 0; i < cin; i++) { const v = x[t * cin + i]; if (!v) continue; const ko = i * G * u; for (let o = 0; o < G * u; o++) xi[o] += v * K[ko + o]; }
      for (let i = 0; i < u; i++) { const v = h[i]; if (!v) continue; const ko = i * G * u; for (let o = 0; o < G * u; o++) hr[o] += v * R[ko + o]; }
      if (gru) {
        for (let j = 0; j < u; j++) {
          const z = sig(xi[j] + hr[j]), r = sig(xi[u + j] + hr[u + j]);
          const hh = Math.tanh(xi[2 * u + j] + r * hr[2 * u + j]);
          h[j] = z * h[j] + (1 - z) * hh;
        }
      } else {
        for (let j = 0; j < u; j++) {
          const ig = sig(xi[j] + hr[j]), fg = sig(xi[u + j] + hr[u + j]);
          const cg = Math.tanh(xi[2 * u + j] + hr[2 * u + j]), og = sig(xi[3 * u + j] + hr[3 * u + j]);
          c[j] = fg * c[j] + ig * cg; h[j] = og * Math.tanh(c[j]);
        }
      }
      out.set(h, t * u);
    }
    return out;
  };
  Model.prototype.bi = function (x, n, cin, name) {
    const l = this.L[name], u = l.units, f = this.rnnDir(x, n, cin, l.fw, u, false), b = this.rnnDir(x, n, cin, l.bw, u, true);
    const y = new Float32Array(n * 2 * u);
    for (let t = 0; t < n; t++) { y.set(f.subarray(t * u, t * u + u), t * 2 * u); y.set(b.subarray(t * u, t * u + u), t * 2 * u + u); }
    return [y, 2 * u];
  };
  Model.prototype.dense = function (x, name, relu) {
    const [K, B] = this.L[name].w, [cin, cout] = this.L[name].shape[0], y = Float32Array.from(B);
    for (let i = 0; i < cin; i++) { const v = x[i]; if (!v) continue; for (let o = 0; o < cout; o++) y[o] += v * K[i * cout + o]; }
    if (relu) for (let o = 0; o < cout; o++) if (y[o] < 0) y[o] = 0;
    return y;
  };
  Model.prototype.predict = function (Xraw) {
    const n = this.T, F = this.F, x = new Float32Array(n * F);
    for (let i = 0; i < x.length; i++) x[i] = (Xraw[i] - this.mean[i % F]) / this.std[i % F];
    const c1 = this.L.c1.shape[0][2];
    let h = this.bnRelu(this.conv(x, n, F, 'c1'), c1, 'b1');
    h = this.bnRelu(this.conv(h, n, c1, 'c2'), this.L.c2.shape[0][2], 'b2');
    let [r1, d1] = this.bi(h, n, this.L.c2.shape[0][2], 'r1');
    let [r2, d2] = this.bi(r1, n, d1, 'r2');
    const [v, bb] = this.L.att.w, sc = new Float32Array(n);
    let mx = -1e9;
    for (let t = 0; t < n; t++) { let s = bb[0]; for (let j = 0; j < d2; j++) s += r2[t * d2 + j] * v[j]; sc[t] = s; mx = Math.max(mx, s); }
    let den = 0; for (let t = 0; t < n; t++) { sc[t] = Math.exp(sc[t] - mx); den += sc[t]; }
    const pooled = new Float32Array(2 * d2);
    for (let t = 0; t < n; t++) for (let j = 0; j < d2; j++) { pooled[j] += r2[t * d2 + j] * sc[t] / den; pooled[d2 + j] += r2[t * d2 + j] / n; }
    const logits = this.dense(this.dense(pooled, 'd1', true), 'out', false);
    let m = -1e9; logits.forEach(z => m = Math.max(m, z));
    let s = 0; const p = logits.map(z => { const e = Math.exp(z - m); s += e; return e; });
    return p.map(e => e / s);
  };

  /* few-shot "teach" classifier: nearest neighbours on the same features */
  function knn(examples, X, k = 3) {
    if (!examples.length) return [];
    const norm = a => { let s = 0; for (const v of a) s += v * v; return Math.sqrt(s) + 1e-9; };
    const nx = norm(X);
    const d = examples.map(e => { let s = 0; for (let i = 0; i < X.length; i++) s += X[i] * e.X[i]; return { label: e.label, sim: s / (nx * (e.n || norm(e.X))) }; })
      .sort((a, b) => b.sim - a.sim).slice(0, k);
    const score = {};
    d.forEach(r => score[r.label] = Math.max(score[r.label] || 0, r.sim));
    return Object.entries(score).map(([label, sim]) => ({ label, p: Math.max(0, sim) })).sort((a, b) => b.p - a.p);
  }

  root.SignText = { frameFromHolistic, clean, normalize, resample, features, prepare, Model, knn, T, NP, FEAT: FD * 2 };
})(typeof globalThis !== 'undefined' ? globalThis : this);
