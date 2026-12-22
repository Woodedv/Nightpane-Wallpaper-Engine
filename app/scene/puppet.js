// Bends a flat picture with a skeleton: reads the mesh, bones and movements stored in .mdl files.

const utf8 = new TextDecoder('utf-8');

export function parsePuppet(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const i32 = () => { const v = view.getInt32(o, true); o += 4; return v; };
  const str = () => { const s = o; while (bytes[o]) o++; const t = utf8.decode(bytes.subarray(s, o)); o++; return t; };
  const floats = (n) => { const a = new Array(n); for (let i = 0; i < n; i++, o += 4) a[i] = view.getFloat32(o, true); return a; };
  const find = (tag, from) => { for (let i = from; i < bytes.length - 8; i++) if (bytes[i] === 77 && bytes[i + 1] === 68 && bytes[i + 2] === 76 && bytes[i + 3] === tag) return i; return -1; };

  // The vertex block: a layout marker followed by a byte count.
  const STRIDE = 80;
  let count = 0;
  for (o = 9; o < 4096; o++) {
    if (view.getUint32(o, true) !== 0x0180000f) continue;
    const size = view.getInt32(o + 4, true);
    if (size > 0 && size % STRIDE === 0 && o + 8 + size < bytes.length) { count = size / STRIDE; o += 8; break; }
  }
  if (!count) throw new Error('this character file has an unknown layout');
  const p = { count, position: new Float32Array(count * 2), uv: new Float32Array(count * 2), bone: new Uint16Array(count * 4), weight: new Float32Array(count * 4), bones: [], animations: new Map() };
  for (let i = 0; i < count; i++, o += STRIDE) {
    p.position[i * 2] = view.getFloat32(o, true); p.position[i * 2 + 1] = view.getFloat32(o + 4, true);
    for (let k = 0; k < 4; k++) { p.bone[i * 4 + k] = view.getUint32(o + 40 + k * 4, true); p.weight[i * 4 + k] = view.getFloat32(o + 56 + k * 4, true); }
    p.uv[i * 2] = view.getFloat32(o + 72, true); p.uv[i * 2 + 1] = view.getFloat32(o + 76, true);
  }
  const n = i32() / 2;
  p.index = new Uint16Array(n);
  for (let i = 0; i < n; i++, o += 2) p.index[i] = view.getUint16(o, true);

  const bones = find(83, o); // MDLS
  if (bones < 0) return p;
  o = bones + 9; i32();
  for (let left = i32(); left > 0; left--) { str(); i32(); const parent = i32(); i32(); const m = floats(16); str(); p.bones.push({ parent, bind: [m[0], m[1], m[4], m[5], m[12], m[13]] }); }
  world(p.bones, p.bones.map((b) => b.bind)).forEach((m, i) => { p.bones[i].inverse = inverse(m); });

  const moves = find(65, o); // MDLA
  if (moves < 0) return p;
  o = moves + 9; const end = Math.min(i32(), bytes.length);
  for (let left = i32(); left > 0 && o < end; left--) {
    const a = { id: i32() }; i32(); a.name = str(); a.mode = str(); a.fps = floats(1)[0]; a.length = i32(); i32();
    const tracks = i32();
    if (tracks !== p.bones.length) break;
    a.tracks = [];
    for (let t = 0; t < tracks; t++) { i32(); const size = i32(); a.tracks.push(floats(size / 4)); }
    p.animations.set(a.id, a);
    if (left > 1) { // skip over details that are not needed, to the next movement
      let q = o; const ok = () => { const s = view.getInt32(q, true); if (s <= 0 || s > 1e6 || view.getInt32(q + 4, true) !== 0) return false; let e = q + 8; while (e < end && bytes[e]) e++; const mode = utf8.decode(bytes.subarray(e + 1, e + 8)); return /^(loop|mirror|single)/.test(mode); };
      while (q < end - 16 && !ok()) q++;
      o = q;
    }
  }
  return p;
}

// 2D affine matrices [a, b, c, d, x, y]
const times = (p, q) => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3], p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]];
const inverse = (m) => { const d = m[0] * m[3] - m[1] * m[2] || 1e-9; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
function world(bones, local) { const out = []; bones.forEach((b, i) => { out[i] = b.parent >= 0 && out[b.parent] ? times(out[b.parent], local[i]) : local[i]; }); return out; }

export class Puppet {
  constructor(data, layers) {
    this.data = data;
    this.layers = (layers || []).map((l) => ({ name: l.name, anim: data.animations.get(+l.animation), additive: !!l.additive, rate: l.rate?.value ?? l.rate ?? 1, blend: l.blend?.value ?? l.blend ?? 1, visible: (l.visible?.value ?? l.visible) !== false, time: 0, playing: true, play() { this.playing = true; }, pause() { this.playing = false; }, stop() { this.playing = false; this.time = 0; } })).filter((l) => l.anim);
    this.vertices = new Float32Array(data.count * 5); // x, y, 0, u, v
    for (let i = 0; i < data.count; i++) { this.vertices[i * 5] = data.position[i * 2]; this.vertices[i * 5 + 1] = data.position[i * 2 + 1]; this.vertices[i * 5 + 3] = data.uv[i * 2]; this.vertices[i * 5 + 4] = data.uv[i * 2 + 1]; }
    this.rest = data.bones.map(({ bind: m }) => [m[4], m[5], Math.atan2(m[1], m[0]), Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])]);
  }

  sample(a, time, b) {
    const t = a.tracks[b], frames = Math.floor(t.length / 9);
    if (!frames) return this.rest[b];
    let f = time * a.fps;
    if (a.mode === 'mirror') { f %= a.length * 2; if (f > a.length) f = a.length * 2 - f; } else if (a.mode === 'single') f = Math.min(f, a.length); else f %= a.length || 1;
    const i = Math.min(Math.floor(f), frames - 1), j = Math.min(i + 1, frames - 1), k = f - Math.floor(f), g = (c) => t[i * 9 + c] + (t[j * 9 + c] - t[i * 9 + c]) * k;
    let r = t[j * 9 + 5] - t[i * 9 + 5]; r -= Math.round(r / (2 * Math.PI)) * 2 * Math.PI;
    return [g(0), g(1), t[i * 9 + 5] + r * k, g(6), g(7)];
  }

  step(dt) {
    const { bones, position, bone, weight, count } = this.data;
    const active = this.layers.filter((l) => l.visible);
    if (!bones.length || !active.length) return;
    for (const l of active) if (l.playing) l.time += dt * l.rate;
    const local = bones.map((_, b) => {
      let p = this.rest[b].slice();
      for (const l of active) {
        const s = this.sample(l.anim, l.time, b);
        if (l.additive) { const z = this.sample(l.anim, 0, b); p = p.map((v, i) => (i < 3 ? v + (s[i] - z[i]) * l.blend : v * (1 + (s[i] / (z[i] || 1) - 1) * l.blend))); } else p = p.map((v, i) => v + (s[i] - v) * l.blend);
      }
      const c = Math.cos(p[2]), n = Math.sin(p[2]);
      return [c * p[3], n * p[3], -n * p[4], c * p[4], p[0], p[1]];
    });
    const pose = world(bones, local).map((m, i) => times(m, bones[i].inverse));
    for (let i = 0; i < count; i++) {
      const x = position[i * 2], y = position[i * 2 + 1];
      let ox = 0, oy = 0, total = 0;
      for (let k = 0; k < 4; k++) {
        const w = weight[i * 4 + k], m = pose[bone[i * 4 + k]];
        if (!w || !m) continue;
        ox += (m[0] * x + m[2] * y + m[4]) * w; oy += (m[1] * x + m[3] * y + m[5]) * w; total += w;
      }
      if (total > 0) { this.vertices[i * 5] = ox / total; this.vertices[i * 5 + 1] = oy / total; }
    }
  }
}
