// Small runtime for the scripts and keyframe animations that scenes attach to layer properties.

class Vec {
  add(o) { return this.map((v, k) => v + part(o, k)); }
  subtract(o) { return this.map((v, k) => v - part(o, k)); }
  multiply(o) { return this.map((v, k) => v * part(o, k)); }
  divide(o) { return this.map((v, k) => v / part(o, k)); }
  min(o) { return this.map((v, k) => Math.min(v, part(o, k))); }
  max(o) { return this.map((v, k) => Math.max(v, part(o, k))); }
  abs() { return this.map(Math.abs); }
  floor() { return this.map(Math.floor); }
  ceil() { return this.map(Math.ceil); }
  round() { return this.map(Math.round); }
  sign() { return this.map(Math.sign); }
  fract() { return this.map((v) => v - Math.floor(v)); }
  mix(o, t) { return this.map((v, k) => v + (part(o, k) - v) * part(t, k)); }
  copy() { return this.map((v) => v); }
  dot(o) { let s = 0; for (const k of this.keys()) s += this[k] * o[k]; return s; }
  lengthSqr() { return this.dot(this); }
  length() { return Math.sqrt(this.lengthSqr()); }
  normalize() { const l = this.length() || 1; return this.map((v) => v / l); }
  equals(o) { return !!o && this.keys().every((k) => this[k] === o[k]); }
  isFinite() { return this.keys().every((k) => Number.isFinite(this[k])); }
  toArray() { return this.keys().map((k) => this[k]); }
  toString() { return this.toArray().join(' '); }
}
const part = (o, k) => (typeof o === 'number' ? o : o[k]);
const fill = (self, keys, args) => {
  const [a, ...rest] = args;
  if (typeof a === 'string') a.trim().split(/\s+/).forEach((v, i) => { if (keys[i]) self[keys[i]] = parseFloat(v) || 0; });
  else if (a && typeof a === 'object') { keys.forEach((k) => { self[k] = a[k] ?? 0; }); if (keys.length === 3 && a.z === undefined && rest.length) [self.z] = rest; } else if (a !== undefined && !rest.length) keys.forEach((k) => { self[k] = a; });
  else keys.forEach((k, i) => { self[k] = args[i] ?? 0; });
};
export class Vec2 extends Vec { constructor(...a) { super(); fill(this, ['x', 'y'], a); } keys() { return ['x', 'y']; } map(f) { return new Vec2(f(this.x, 'x'), f(this.y, 'y')); } perpendicular() { return new Vec2(-this.y, this.x); } reflect(n) { return this.subtract(n.multiply(2 * this.dot(n))); } }
export class Vec3 extends Vec {
  constructor(...a) { super(); fill(this, ['x', 'y', 'z'], a); }
  keys() { return ['x', 'y', 'z']; }
  map(f) { return new Vec3(f(this.x, 'x'), f(this.y, 'y'), f(this.z, 'z')); }
  cross(o) { return new Vec3(this.y * o.z - this.z * o.y, this.z * o.x - this.x * o.z, this.x * o.y - this.y * o.x); }
  reflect(n) { return this.subtract(n.multiply(2 * this.dot(n))); }
}
for (const [a, b] of [['r', 'x'], ['g', 'y'], ['b', 'z']]) Object.defineProperty(Vec3.prototype, a, { get() { return this[b]; }, set(v) { this[b] = v; } });
export class Vec4 extends Vec { constructor(...a) { super(); fill(this, ['x', 'y', 'z', 'w'], a); } keys() { return ['x', 'y', 'z', 'w']; } map(f) { return new Vec4(f(this.x, 'x'), f(this.y, 'y'), f(this.z, 'z'), f(this.w, 'w')); } }

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
const WEMath = {
  deg2rad: Math.PI / 180, rad2deg: 180 / Math.PI, clamp,
  mix: (a, b, t) => (typeof a === 'number' ? a + (b - a) * t : a.mix(b, t)),
  lerp: (a, b, t) => a + (b - a) * t,
  smoothStep: (a, b, v) => { const t = clamp((v - a) / (b - a || 1e-6), 0, 1); return t * t * (3 - 2 * t); },
  smoothstep: (a, b, v) => WEMath.smoothStep(a, b, v),
};
const WEColor = {
  rgb2hsv(c) {
    const max = Math.max(c.x, c.y, c.z), min = Math.min(c.x, c.y, c.z), d = max - min;
    let h = 0;
    if (d) h = max === c.x ? ((c.y - c.z) / d + 6) % 6 : max === c.y ? (c.z - c.x) / d + 2 : (c.x - c.y) / d + 4;
    return new Vec3(h / 6, max ? d / max : 0, max);
  },
  hsv2rgb(c) {
    const f = (n) => { const k = (n + c.x * 6) % 6; return c.z - c.z * c.y * Math.max(0, Math.min(k, 4 - k, 1)); };
    return new Vec3(f(5), f(3), f(1));
  },
  normalizeColor: (c) => c.divide(255),
  expandColor: (c) => c.multiply(255),
};
const WEVector = {
  angleVector2: (a) => new Vec2(Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)),
  vectorAngle2: (v) => (Math.atan2(v.y, v.x) * 180) / Math.PI,
};
export const MODULES = { WEMath, WEColor, WEVector };

const HOOKS = ['init', 'update', 'destroy', 'applyUserProperties', 'applyGeneralSettings', 'resizeScreen', 'cursorEnter', 'cursorLeave', 'cursorClick', 'cursorDown', 'cursorUp', 'cursorMove',
  'mediaPlaybackChanged', 'mediaPropertiesChanged', 'mediaThumbnailChanged', 'mediaTimelineChanged', 'mediaStatusChanged'];

/** Turns a scene script (an ES module) into a set of callable hooks. */
export function compileScript(source, scope, overrides) {
  const body = source
    .replace(/^\s*import\s+\*\s+as\s+(\w+)\s+from\s+['"](\w+)['"];?/gm, (_, n, m) => `const ${n} = __modules[${JSON.stringify(m)}] || {};`)
    .replace(/^\s*import\s+\{([^}]*)\}\s+from\s+['"](\w+)['"];?/gm, (_, n, m) => `const {${n.replace(/\bas\b/g, ':')}} = __modules[${JSON.stringify(m)}] || {};`)
    .replace(/(^|[;}])(\s*)export\s+default\s+/gm, '$1$2')
    .replace(/(^|[;}])(\s*)export\s+(?=(async\s+)?(function|var|let|const|class)\b)/gm, '$1$2')
    .replace(/^\s*export\s*\{[^}]*\};?/gm, '');
  const names = Object.keys(scope);
  const tail = `\n;return {${HOOKS.map((h) => `${h}: typeof ${h} === 'function' ? ${h} : null`).join(', ')}};`;
  const createScriptProperties = () => {
    const values = {};
    const add = (o) => { values[o.name] = overrides && overrides[o.name] !== undefined ? overrides[o.name] : o.value ?? (o.options && o.options[0] && o.options[0].value); return builder; };
    const builder = new Proxy({}, { get: (_, k) => (k === 'finish' ? () => values : add) });
    return builder;
  };
  // eslint-disable-next-line no-new-func
  const fn = new Function(...names, '__modules', 'createScriptProperties', 'Vec2', 'Vec3', 'Vec4', `"use strict";\nreturn (() => {\n${body}${tail}\n})();`);
  return fn(...names.map((n) => scope[n]), MODULES, createScriptProperties, Vec2, Vec3, Vec4);
}

/** Keyframe track exported by the scene editor: channels c0..c3 with bezier handles. */
export class Animation {
  constructor(def) {
    const o = def.options || {};
    this.fps = o.fps || 30; this.length = o.length || 1; this.mode = o.mode || 'loop'; this.name = o.name || '';
    this.relative = !!def.relative;
    this.channels = ['c0', 'c1', 'c2', 'c3'].filter((c) => Array.isArray(def[c])).map((c) => def[c]);
    this.frame = 0; this.rate = 1; this.playing = !o.startpaused;
  }
  play() { if (this.mode === 'single' && this.frame >= this.length) this.frame = 0; this.playing = true; }
  pause() { this.playing = false; }
  stop() { this.playing = false; this.frame = 0; }
  isPlaying() { return this.playing; }
  getFrame() { return this.frame; }
  setFrame(f) { this.frame = f; }
  get frameCount() { return this.length; }
  get duration() { return this.length / this.fps; }
  step(dt) {
    if (!this.playing) return;
    this.frame += dt * this.fps * this.rate;
    if (this.mode === 'single') { if (this.frame >= this.length) { this.frame = this.length; this.playing = false; } } else this.frame %= this.mode === 'mirror' ? this.length * 2 : this.length;
  }
  sample() {
    const f = this.mode === 'mirror' && this.frame > this.length ? this.length * 2 - this.frame : this.frame;
    return this.channels.map((keys) => {
      if (!keys.length) return 0;
      if (f <= keys[0].frame) return keys[0].value;
      for (let i = 0; i < keys.length - 1; i++) {
        const a = keys[i], b = keys[i + 1];
        if (f > b.frame) continue;
        const span = b.frame - a.frame || 1, t = (f - a.frame) / span;
        const h1 = a.front && a.front.enabled, h2 = b.back && b.back.enabled;
        if (!h1 && !h2) return a.value + (b.value - a.value) * t;
        const x1 = h1 ? clamp(a.front.x / span, 0, 1) : 1 / 3, y1 = a.value + (h1 ? a.front.y : (b.value - a.value) / 3);
        const x2 = h2 ? clamp(1 + b.back.x / span, 0, 1) : 2 / 3, y2 = b.value + (h2 ? b.back.y : (a.value - b.value) / 3);
        let lo = 0, hi = 1, u = t;
        for (let n = 0; n < 16; n++) { const x = 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3; if (x < t) lo = u; else hi = u; u = (lo + hi) / 2; }
        return (1 - u) ** 3 * a.value + 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3 * b.value;
      }
      return keys[keys.length - 1].value;
    });
  }
}
