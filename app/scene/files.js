// Reads scene packages (.pkg) and textures (.tex) straight from the user's own Steam library.

const utf8 = new TextDecoder('utf-8');

class Reader {
  constructor(buffer, offset = 0) { this.bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer); this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength); this.o = offset; }
  i32() { const v = this.view.getInt32(this.o, true); this.o += 4; return v; }
  f32() { const v = this.view.getFloat32(this.o, true); this.o += 4; return v; }
  str() { const n = this.i32(); const s = utf8.decode(this.bytes.subarray(this.o, this.o + n)); this.o += n; return s; }
  tag() { const s = utf8.decode(this.bytes.subarray(this.o, this.o + 8)); this.o += 9; return s; } // 8 characters and a zero
  take(n) { const b = this.bytes.subarray(this.o, this.o + n); this.o += n; return b; }
}

export function parsePackage(buffer) {
  const r = new Reader(buffer);
  if (!r.str().startsWith('PKGV')) throw new Error('not a scene package');
  const entries = [];
  for (let n = r.i32(); n > 0; n--) entries.push({ name: r.str(), offset: r.i32(), size: r.i32() });
  const files = new Map();
  for (const e of entries) files.set(e.name.toLowerCase(), r.bytes.subarray(r.o + e.offset, r.o + e.offset + e.size));
  return files;
}

function lz4(src, size) {
  const out = new Uint8Array(size);
  let i = 0, o = 0;
  while (i < src.length) {
    const token = src[i++];
    let n = token >> 4;
    if (n === 15) { let b; do { b = src[i++]; n += b; } while (b === 255); }
    out.set(src.subarray(i, i + n), o); i += n; o += n;
    if (i >= src.length) break;
    const back = src[i] | (src[i + 1] << 8); i += 2;
    n = token & 15;
    if (n === 15) { let b; do { b = src[i++]; n += b; } while (b === 255); }
    n += 4;
    let from = o - back;
    if (from < 0) throw new Error('damaged texture data');
    while (n-- > 0) out[o++] = out[from++];
  }
  return out;
}

export const TEX_FORMAT = { RGBA: 0, DXT5: 4, DXT3: 6, DXT1: 7, RG88: 8, R8: 9 };

/** @returns {{format, width, height, imageWidth, imageHeight, clamp, nearest, images, frames, gifWidth, gifHeight, video}} */
export function parseTexture(bytes) {
  const r = new Reader(bytes);
  r.tag(); r.tag(); // TEXV0005, TEXI0001
  const format = r.i32(), flags = r.i32();
  const t = { format, flags, nearest: !!(flags & 1), clamp: !!(flags & 2), width: r.i32(), height: r.i32(), imageWidth: r.i32(), imageHeight: r.i32(), images: [], frames: null, video: false };
  r.i32();
  const version = +r.tag().slice(4);
  const count = r.i32();
  if (version >= 3) t.encoded = r.i32();
  if (version >= 4) t.video = r.i32() === 1;
  for (let i = 0; i < count; i++) {
    const mips = [];
    const levels = r.i32();
    for (let l = 0; l < levels; l++) {
      if (t.video && version >= 4) { // four extra fields sit in front of video data
        r.i32(); r.i32(); while (r.bytes[r.o++] !== 0); r.i32();
      }
      const width = r.i32(), height = r.i32();
      let packed = 0, size = 0;
      if (version >= 2) { packed = r.i32(); size = r.i32(); }
      const raw = r.take(r.i32());
      mips.push({ width, height, get data() { return packed ? lz4(raw, size) : raw; } });
    }
    t.images.push(mips);
  }
  if (flags & 4 && r.o + 9 < r.bytes.length) {
    const v = +r.tag().slice(4);
    const n = r.i32();
    if (v >= 3) { t.gifWidth = r.i32(); t.gifHeight = r.i32(); }
    t.frames = [];
    const num = () => (v === 1 ? r.i32() : r.f32());
    for (let i = 0; i < n; i++) t.frames.push({ image: r.i32(), time: r.f32(), x: num(), y: num(), w: num(), wy: num(), hx: num(), h: num() });
    if (!t.gifWidth && n) { t.gifWidth = Math.max(Math.abs(t.frames[0].w), Math.abs(t.frames[0].wy)); t.gifHeight = Math.max(Math.abs(t.frames[0].h), Math.abs(t.frames[0].hx)); }
    t.duration = t.frames.reduce((a, f) => a + f.time, 0);
  }
  return t;
}

/** Looks files up in the scene's own package first, then among the assets of the installed Wallpaper Engine. */
export class SceneFiles {
  constructor(files, assetsUrl) { this.files = files; this.assets = assetsUrl; this.cache = new Map(); this.effectDirs = new Set(); }

  async bytes(name) {
    name = name.replace(/\\/g, '/').replace(/^\.?\//, '');
    const own = this.files.get(name.toLowerCase());
    if (own) return own;
    if (!this.cache.has(name)) this.cache.set(name, this.fetchAsset(name));
    return this.cache.get(name);
  }

  async fetchAsset(name) {
    if (!this.assets || name.includes('..')) return null;
    // Stock effects keep their materials and shaders in a folder of their own.
    const guess = [];
    const m = /(?:shaders|materials)\/effects\/([a-z0-9]+)/i.exec(name);
    if (m) { if (this.effectDirs.has(m[1])) guess.push(`effects/${m[1]}/${name}`); for (const d of this.effectDirs) if (d !== m[1] && m[1].startsWith(d)) guess.push(`effects/${d}/${name}`); }
    guess.push(name);
    for (const d of this.effectDirs) { const p = `effects/${d}/${name}`; if (!guess.includes(p) && /\/effects\//.test(name)) guess.push(p); }
    for (const g of guess) {
      try {
        const res = await fetch(this.assets + g.split('/').map(encodeURIComponent).join('/'));
        if (res.ok) return new Uint8Array(await res.arrayBuffer());
      } catch { /* try the next place */ }
    }
    return null;
  }

  async text(name) { const b = await this.bytes(name); return b ? utf8.decode(b).replace(/^﻿/, '') : null; }

  async json(name) {
    const t = await this.text(name);
    if (t === null) return null;
    try { return JSON.parse(t); } catch { /* tolerate comments and trailing commas */ }
    try { return JSON.parse(t.replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1')); } catch { return null; }
  }

  /** Shader source with every #include inlined. */
  async shader(name, seen = new Set()) {
    const t = await this.text(`shaders/${name}`);
    if (t === null) return null;
    const parts = [];
    for (const line of t.split(/\r?\n/)) {
      const m = /^\s*#\s*include\s+"([^"]+)"/.exec(line);
      if (!m) { parts.push(line); continue; }
      if (seen.has(m[1])) continue;
      seen.add(m[1]);
      parts.push((await this.shader(m[1], seen)) ?? `// missing ${m[1]}`);
    }
    return parts.join('\n');
  }
}
