// Plays layered "scene" wallpapers: image, text, particle and sound layers with stacked shader effects.

import { parsePackage, parseTexture, SceneFiles, TEX_FORMAT } from './files.js';
import { translate, readMetadata } from './shader.js';
import { ParticleSystem } from './particles.js';
import { parsePuppet, Puppet } from './puppet.js';
import { compileScript, Animation, Vec2, Vec3, Vec4 } from './script.js';

// ---------- 4x4 matrices, column-major ----------
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[r + 4] * b[c * 4 + 1] + a[r + 8] * b[c * 4 + 2] + a[r + 12] * b[c * 4 + 3]; return o; }
const scaling = (x, y, z) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
const translation = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
function rotation([x, y, z]) {
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  return mul(mul([cz, sz, 0, 0, -sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], [cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]), [1, 0, 0, 0, 0, cx, sx, 0, 0, -sx, cx, 0, 0, 0, 0, 1]);
}
function invert(m) {
  const a = [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => m[c * 4 + r]).concat([0, 1, 2, 3].map((c) => +(c === r))));
  for (let i = 0; i < 4; i++) {
    let p = i; for (let r = i; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    if (Math.abs(a[p][i]) < 1e-12) return identity();
    [a[i], a[p]] = [a[p], a[i]];
    const d = a[i][i]; a[i] = a[i].map((v) => v / d);
    for (let r = 0; r < 4; r++) if (r !== i) { const f = a[r][i]; a[r] = a[r].map((v, k) => v - f * a[i][k]); }
  }
  const o = []; for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o.push(a[r][4 + c]); return o;
}

const numbers = (v) => (Array.isArray(v) ? v : typeof v === 'number' ? [v] : typeof v === 'boolean' ? [+v] : String(v ?? '').trim().split(/[\s,]+/).map((n) => parseFloat(n) || 0));
function uploadMesh(gl, puppet) {
  const index = gl.createBuffer(), vertices = gl.createBuffer();
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, puppet.data.index, gl.STATIC_DRAW);
  return { index, vertices, puppet };
}
const COMPOSITE = {
  vert: `uniform mat4 g_ModelViewProjectionMatrix; attribute vec3 a_Position; attribute vec2 a_TexCoord; varying vec2 v_TexCoord; varying vec3 v_Screen;
void main() { gl_Position = mul(vec4(a_Position, 1.0), g_ModelViewProjectionMatrix); v_TexCoord = a_TexCoord; v_Screen = gl_Position.xyw; }`,
  frag: (blend) => `${blend}
uniform sampler2D g_Texture0; uniform sampler2D g_Texture4; uniform vec4 g_Color4; varying vec2 v_TexCoord; varying vec3 v_Screen;
void main() { vec4 color = texSample2D(g_Texture0, v_TexCoord) * g_Color4;
#if BLENDMODE
 vec4 screen = texSample2D(g_Texture4, v_Screen.xy / v_Screen.z * 0.5 + 0.5);
 gl_FragColor = vec4(ApplyBlending(BLENDMODE, screen.rgb, color.rgb, color.a), 1.0);
#else
 gl_FragColor = color;
#endif
}`,
};
// Copies the part of the screen a layer covers into that layer's own buffer.
const GRAB = {
  vert: 'uniform mat4 g_EffectTextureProjectionMatrix; attribute vec3 a_Position; varying vec3 v_Screen; void main() { gl_Position = vec4(a_Position, 1.0); v_Screen = mul(vec4(a_Position.x, -a_Position.y, 0.0, 1.0), g_EffectTextureProjectionMatrix).xyw; }',
  frag: 'uniform sampler2D g_Texture0; varying vec3 v_Screen; void main() { gl_FragColor = texSample2D(g_Texture0, v_Screen.xy / v_Screen.z * 0.5 + 0.5); }',
};
const PARTICLE_VS = `#version 300 es
layout(location=0) in vec2 p; layout(location=1) in vec4 uv; layout(location=2) in float b; layout(location=3) in vec4 c;
uniform mat4 m; out vec4 vuv; out float vb; out vec4 vc; out vec2 vs;
void main() { gl_Position = m * vec4(p, 0., 1.); vs = gl_Position.xy / gl_Position.w * .5 + .5; vuv = uv; vb = b; vc = c; }`;
const PARTICLE_FS = `#version 300 es
precision highp float; in vec4 vuv; in float vb; in vec4 vc; in vec2 vs; out vec4 o;
uniform sampler2D t, n, s; uniform int f; uniform float bright, refr;
vec4 conv(vec4 x) { return f == 8 ? x.rrrg : f == 9 ? vec4(1., 1., 1., x.r) : x; }
void main() { vec4 x = conv(texture(t, vuv.xy)); if (vb > 0.) x = mix(x, conv(texture(t, vuv.zw)), vb); x *= vc; x.rgb *= bright;
  if (refr != 0.) { vec2 d = texture(n, vuv.xy).xy * 2. - 1.; x.rgb *= texture(s, vs + d * refr * x.a).rgb; } o = x; }`;

export class ScenePlayer {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.options = options;
    const gl = this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', preserveDrawingBuffer: !!options.keep });
    if (!gl) throw new Error('This PC cannot run WebGL 2');
    gl.getExtension('WEBGL_compressed_texture_s3tc');
    this.s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc');
    this.hdrTargets = !!gl.getExtension('EXT_color_buffer_float') || !!gl.getExtension('EXT_color_buffer_half_float');
    this.textures = new Map(); this.programs = new Map(); this.targets = new Map(); this.sizes = new Map();
    this.warnings = new Set();
    this.user = {}; this.audio = new Array(128).fill(0); this.pointer = { x: 0.5, y: 0.5, lx: 0.5, ly: 0.5, down: false };
    this.time = 0; this.dt = 1 / 60; this.parallax = [0, 0]; this.scripts = []; this.animations = []; this.media = []; this.shared = {};
    this.volume = 1;
    this.quad = gl.createBuffer();
    this.particleBuffer = gl.createBuffer();
    this.particleVao = gl.createVertexArray();
    gl.bindVertexArray(this.particleVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
    [[0, 2, 0], [1, 4, 8], [2, 1, 24], [3, 4, 28]].forEach(([l, n, o]) => { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 44, o); });
    gl.bindVertexArray(null);
    this.vao = gl.createVertexArray();
  }

  warn(m) { if (!this.warnings.has(m)) { this.warnings.add(m); console.warn('[scene]', m); } }

  // ---------- loading ----------

  async load(packageBuffer, project, assetsUrl) {
    this.files = new SceneFiles(parsePackage(packageBuffer), assetsUrl);
    this.project = project || {};
    const props = (this.project.general && this.project.general.properties) || {};
    for (const k in props) if (this.user[k] === undefined && 'value' in props[k]) this.user[k] = props[k].value;
    const name = (this.project.file || 'scene.json').toLowerCase();
    const scene = (await this.files.json(name)) || (await this.files.json('scene.json')) || (await this.files.json('gifscene.json'));
    if (!scene) throw new Error('This package has no scene description');
    this.general = scene.general || {};
    const ortho = this.general.orthogonalprojection;
    if (!ortho) throw new Error('3D scenes are not supported yet');
    this.width = ortho.width || 0; this.height = ortho.height || 0;

    this.layers = []; this.byId = new Map();
    for (const o of scene.objects || []) {
      const l = { id: o.id, name: o.name || '', def: o, fx: [], buffers: {}, ready: false };
      l.kind = o.image ? 'image' : o.particle ? 'particle' : o.text !== undefined ? 'text' : o.sound ? 'sound' : 'group';
      this.layers.push(l); this.byId.set(o.id, l);
    }
    for (const l of this.layers) l.parent = this.byId.get(l.def.parent) || null;
    const blending = await this.files.text('shaders/common_blending.h');
    this.blendSource = blending || '';
    this.sceneApi = this.makeSceneApi();
    for (const l of this.layers) {
      this.bindLayer(l);
      try { await this.loadLayer(l); } catch (e) { this.warn(`${l.name || l.kind}: ${e.message}`); l.broken = true; }
    }
    if (!this.width || !this.height) {
      for (const l of this.layers) if (l.size) { this.width = Math.max(this.width, l.size[0]); this.height = Math.max(this.height, l.size[1]); }
      this.width ||= 1920; this.height ||= 1080;
    }
    this.bloom = this.value(this.general.bloom, null, 'number');
    this.bloomPasses = null;
    if (this.general.bloom) {
      try {
        const p = [];
        for (const m of ['downsample_quarter_bloom', 'downsample_eighth_blur_v', 'blur_h_bloom', 'combine_ldr']) p.push(await this.loadPass((await this.files.json(`materials/util/${m}.json`)).passes[0], {}, {}));
        this.bloomPasses = p;
      } catch { this.warn('glow is unavailable'); }
    }
    for (const l of this.layers) for (const f of l.fx) for (const p of f.passes) for (const t of p.textures || []) if (t && t.layer !== undefined && t.layer !== l.id) { const o = this.byId.get(t.layer); if (o) o.keep = true; }
    this.startScripts();
    return this;
  }

  /** Wraps a scene value that may be constant, user-controlled, animated or scripted. */
  value(raw, layer, type, name) {
    const v = { type, raw, current: null };
    const set = (x) => {
      if (type === 'text') v.current = String(x ?? '');
      else if (type === 'bool') v.current = x === true || x === 1 || x === 'true' || (typeof x === 'string' && x !== 'false' && x !== '0' && x !== '');
      else if (type === 'number') v.current = numbers(x)[0] || 0;
      else v.current = numbers(x);
    };
    v.set = set;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      set(raw.value);
      if (raw.user) {
        const key = typeof raw.user === 'string' ? raw.user : raw.user.name, cond = typeof raw.user === 'object' ? raw.user.condition : undefined;
        v.user = key;
        v.refresh = () => { const u = this.user[key]; if (u === undefined) return; set(cond !== undefined ? String(u) === String(cond) : u); };
        v.refresh();
        (this.userValues ||= []).push(v);
      }
      if (raw.animation) { v.animation = new Animation(raw.animation); v.base = v.current; this.animations.push(v); }
      if (typeof raw.script === 'string') {
        const over = {};
        for (const k in raw.scriptproperties || {}) { const p = raw.scriptproperties[k]; over[k] = p && typeof p === 'object' && 'value' in p ? (p.user && this.user[p.user.name || p.user] !== undefined ? this.user[p.user.name || p.user] : p.value) : p; }
        this.scripts.push({ layer, v, name, source: raw.script, over, errors: 0 });
      }
    } else set(raw);
    return v;
  }

  bindLayer(l) {
    const d = l.def, V = (k, t, def) => this.value(d[k] === undefined ? def : d[k], l, t, k);
    l.p = {
      origin: V('origin', 'vec', '0 0 0'), scale: V('scale', 'vec', '1 1 1'), angles: V('angles', 'vec', '0 0 0'),
      visible: V('visible', 'bool', true), alpha: V('alpha', 'number', 1), color: V('color', 'vec', '1 1 1'), brightness: V('brightness', 'number', 1),
      parallax: V('parallaxDepth', 'vec', '0 0'),
    };
    if (l.kind === 'text') { l.p.text = V('text', 'text', ''); l.p.pointsize = V('pointsize', 'number', 32); }
    if (l.kind === 'sound') l.p.volume = V('volume', 'number', 1);
    l.size = d.size ? numbers(d.size.value ?? d.size).slice(0, 2) : null;
    l.api = this.makeLayerApi(l);
  }

  async loadLayer(l) {
    const d = l.def;
    l.blend = +(d.colorBlendMode?.value ?? d.colorBlendMode) || 0;
    if (l.kind === 'image') {
      const model = (await this.files.json(d.image)) || {};
      l.model = model;
      l.special = model.fullscreen ? 'fullscreen' : model.passthrough ? 'grab' : model.solidlayer ? 'solid' : null;
      if (!l.special) {
        const material = await this.files.json(model.material);
        if (!material) throw new Error('its material is missing');
        l.base = await this.loadPass(material.passes[0], {}, {}, l);
        const t = l.base.textures[0];
        if (!t || !t.tex) throw new Error('its picture is missing');
        l.image = t;
        if (model.puppet) {
          const b = await this.files.bytes(model.puppet);
          try { l.puppet = new Puppet(parsePuppet(b), d.animationlayers); l.mesh = uploadMesh(this.gl, l.puppet); } catch (e) { this.warn(`${l.name}: ${e.message}`); }
        }
        if (!l.size) l.size = t.frames ? [t.gifWidth, t.gifHeight] : model.width && model.height ? [model.width, model.height] : [t.imageWidth, t.imageHeight];
      } else if (!l.size) l.size = [this.width || 1920, this.height || 1080];
    } else if (l.kind === 'text') {
      l.canvas = new OffscreenCanvas(2, 2); l.font = await this.loadFont(d.font);
      this.drawText(l);
    } else if (l.kind === 'particle') {
      l.systems = [];
      await this.loadParticles(l, d.particle, d.instanceoverride || {}, [0, 0, 0], 0);
    } else if (l.kind === 'sound') await this.loadSound(l);
    if (l.kind === 'image' || l.kind === 'text') {
      for (const e of d.effects || []) {
        try { l.fx.push(await this.loadEffect(l, e)); } catch (err) { this.warn(`${l.name}: effect ${e.file} skipped (${err.message})`); }
      }
    }
    l.ready = true;
  }

  async loadFont(path) {
    if (!path) return 'sans-serif';
    if (path.startsWith('systemfont_')) return `"${path.slice(11).replace(/_/g, ' ')}", sans-serif`;
    this.fonts ||= new Map();
    if (!this.fonts.has(path)) {
      const b = (await this.files.bytes(path)) || (await this.files.bytes(`materials/${path}`));
      const name = `scene-font-${this.fonts.size}`;
      this.fonts.set(path, 'sans-serif');
      if (b) { try { const f = new FontFace(name, b.slice().buffer); await f.load(); document.fonts.add(f); this.fonts.set(path, `"${name}", sans-serif`); } catch { this.warn(`font ${path} could not be read`); } }
    }
    return this.fonts.get(path);
  }

  async loadSound(l) {
    const files = [].concat(l.def.sound || []);
    l.sounds = [];
    for (const f of files) {
      const b = await this.files.bytes(f);
      if (!b) continue;
      const a = document.createElement('audio');
      a.src = URL.createObjectURL(new Blob([b], { type: /\.ogg$/i.test(f) ? 'audio/ogg' : /\.wav$/i.test(f) ? 'audio/wav' : /\.flac$/i.test(f) ? 'audio/flac' : 'audio/mpeg' }));
      a.preload = 'auto'; a.loop = files.length === 1 && (l.def.playbackmode || 'loop') === 'loop';
      a.muted = !!this.options.silent;
      document.body.appendChild(a);
      l.sounds.push(a);
      if (files.length > 1) a.addEventListener('ended', () => { l.track = l.def.playbackmode === 'random' ? Math.floor(Math.random() * l.sounds.length) : (l.track + 1) % l.sounds.length; l.sounds[l.track].play().catch(() => {}); });
    }
    l.track = 0; l.playing = !(l.def.startsilent === true);
  }

  async loadParticles(l, path, override, offset, depth) {
    const def = await this.files.json(path);
    if (!def || depth > 3) return;
    const over = {};
    for (const k in override) if (k !== 'id') { const v = override[k]; over[k] = v && typeof v === 'object' ? (v.user && this.user[v.user.name || v.user]) ?? v.value : v; }
    const material = def.material ? await this.files.json(def.material) : null;
    if (material && material.passes) {
      const pass = material.passes[0], names = pass.textures || [], k = Object.fromEntries(Object.entries(pass.constantshadervalues || {}).map(([a, b]) => [a.toLowerCase(), b]));
      const tex = names[0] ? await this.texture(names[0]) : await this.texture('util/white');
      const refract = !!(pass.combos && (pass.combos.REFRACT || pass.combos.refract));
      const sys = new ParticleSystem(def, over, tex);
      // Points placed by hand in the scene are stored in scene coordinates.
      const o = l.p.origin.current, sc = l.p.scale.current;
      for (const k in over) { const m = /^controlpoint(\d)$/.exec(k); if (!m || !sys.cps[+m[1]] || typeof over[k] !== 'string') continue; const v = numbers(over[k]); sys.cps[+m[1]].pos = [(v[0] - o[0]) / (sc[0] || 1), (v[1] - o[1]) / (sc[1] || 1), 0]; }
      l.systems.push({ sys, tex, blending: pass.blending || 'translucent', offset,
        bright: numbers(k.ui_editor_properties_overbright ?? k.overbright ?? 1)[0], refract: refract ? numbers(k.ui_editor_properties_refract_amount ?? 0.05)[0] : 0, normal: refract && names[1] ? await this.texture(names[1]) : null });
    }
    for (const c of def.children || []) if (!c.type || c.type === 'static') await this.loadParticles(l, c.name, override, numbers(c.origin || '0 0 0').map((v, i) => v + (offset[i] || 0)), depth + 1);
  }

  async loadEffect(l, e) {
    const file = await this.files.json(e.file);
    if (!file) throw new Error('its description is missing');
    const own = /^effects\/([a-z0-9]+)\/effect\.json$/i.exec(e.file);
    if (own) this.files.effectDirs.add(own[1]);
    const fx = { visible: this.value(e.visible === undefined ? true : e.visible, l, 'bool', 'visible'), passes: [], fbos: new Map(), name: e.name || e.file, own: {} };
    fx.api = { get visible() { return fx.visible.current; }, set visible(v) { fx.visible.set(v); }, getMaterial: () => ({}), name: fx.name };
    for (const f of file.fbos || []) fx.fbos.set(f.name, f);
    const written = new Set();
    let index = 0;
    for (const p of file.passes || []) {
      if (p.command) { fx.passes.push({ command: p.command, source: p.source, target: p.target, textures: [] }); continue; }
      const material = await this.files.json(p.material);
      if (!material) throw new Error(`${p.material} is missing`);
      const over = (e.passes || [])[index++] || {};
      const binds = {};
      for (const b of p.bind || []) { binds[b.index] = b.name; if (fx.fbos.has(b.name) && !written.has(b.name)) fx.feedback = true; }
      if (p.target) written.add(p.target);
      const pass = await this.loadPass(material.passes[0], over, binds, l);
      pass.target = p.target || null;
      fx.passes.push(pass);
    }
    return fx;
  }

  async resolveTexture(name, l) {
    if (!name) return null;
    if (typeof name === 'object') name = name.value ?? name.name;
    const m = /^_rt_imageLayerComposite_(\d+)_/.exec(name);
    if (m) return { layer: +m[1] };
    if (name.startsWith('_rt_') || name.startsWith('_alias') || name === 'previous') return { rt: name };
    return this.texture(name);
  }

  async loadPass(def, over, binds, l) {
    const combos = {}, constants = {};
    for (const src of [def.combos, over.combos]) for (const k in src || {}) combos[k.toUpperCase()] = src[k];
    for (const src of [def.constantshadervalues, over.constantshadervalues]) for (const k in src || {}) constants[k.toLowerCase()] = src[k];
    const textures = [];
    for (const src of [def.textures, over.textures]) for (const [i, n] of (src || []).entries()) if (n) textures[i] = await this.resolveTexture(n, l);
    for (const [i, u] of (over.usertextures || []).entries()) if (u && u.name && this.user[u.name] && !/^\s*$/.test(this.user[u.name])) this.warn('a custom picture chosen in Wallpaper Engine is not applied');
    for (const i in binds) textures[i] = { rt: binds[i] };

    const vert = await this.files.shader(`${def.shader}.vert`), frag = await this.files.shader(`${def.shader}.frag`);
    if (vert === null || frag === null) throw new Error(`shader ${def.shader} is missing`);
    const a = readMetadata(vert), b = readMetadata(frag);
    const defines = {};
    for (const c of [...a.combos, ...b.combos]) defines[c.combo] = c.default ?? 0;
    for (const s of [...b.samplers, ...a.samplers]) if (s.combo) defines[s.combo] = textures[s.unit] ? 1 : 0;
    Object.assign(defines, combos);
    for (const s of [...b.samplers, ...a.samplers]) {
      if (s.components && textures[s.unit]) for (const c of s.components) defines[c.combo] ??= 1;
      if (!textures[s.unit] && s.default) textures[s.unit] = await this.resolveTexture(s.default, l);
    }
    textures.forEach((t, i) => { if (t && t.format) defines[`TEX${i}FORMAT`] = t.format; });
    defines.LIGHTING = 0; defines.REFLECTION = 0; defines.FOG = 0; // only meaningful in lit 3D scenes
    if (textures[0] && textures[0].frames) defines.SPRITESHEET = 1;

    const pass = { shader: def.shader, blending: def.blending || 'normal', textures, values: new Map(), uniforms: [] };
    pass.program = this.program(`${def.shader}|${JSON.stringify(defines)}`, vert, frag, defines);
    const seen = new Set();
    for (const u of [...a.uniforms, ...b.uniforms]) {
      const real = [u.name, `n${u.name}`].map((n) => n.replace(/__+/g, '_')).find((n) => pass.program.uniforms.has(n)); // the translator prefixes custom names
      if (seen.has(u.name) || !real) continue;
      seen.add(u.name);
      const raw = u.material !== undefined ? constants[u.material.toLowerCase()] ?? constants[String(u.label ?? '').toLowerCase()] : undefined;
      if (raw === undefined && u.default === undefined) continue;
      pass.values.set(real, this.value(raw === undefined ? u.default : raw, l, 'vec', u.material));
    }
    return pass;
  }

  program(key, vert, frag, defines) {
    if (this.programs.has(key)) { const p = this.programs.get(key); if (p.error) throw p.error; return p; }
    try { let s = translate(vert, frag, defines), p; try { p = this.link(s.vert, s.frag); } catch (e) { if (!/pack varying/i.test(e.message)) throw e; s = translate(vert, frag, defines, 4); p = this.link(s.vert, s.frag); } this.programs.set(key, p); return p; } catch (e) { const err = new Error(e.message.split('\n').slice(0, 3).join(' ')); this.programs.set(key, { error: err }); throw err; }
  }

  link(vs, fs) {
    const gl = this.gl, prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s) || '', line = +(/ERROR: \d+:(\d+)/.exec(log) || [])[1];
        throw new Error(`${log.trim().split('\n')[0]} ${line ? `>> ${src.split('\n')[line - 1]}` : ''}`);
      }
      gl.attachShader(prog, s);
    }
    gl.bindAttribLocation(prog, 0, 'a_Position'); gl.bindAttribLocation(prog, 1, 'a_TexCoord');
    gl.bindAttribLocation(prog, 0, 'in_a_Position'); gl.bindAttribLocation(prog, 1, 'in_a_TexCoord');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    const uniforms = new Map();
    for (let i = 0; i < gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i++) {
      const u = gl.getActiveUniform(prog, i), name = u.name.replace(/\[0\]$/, '');
      uniforms.set(name, { type: u.type, size: u.size, loc: gl.getUniformLocation(prog, u.name) });
    }
    return { prog, uniforms };
  }

  // ---------- textures and buffers ----------

  texture(name) {
    const key = name.toLowerCase();
    if (!this.textures.has(key)) this.textures.set(key, this.loadTexture(name).catch((e) => { this.warn(`texture ${name}: ${e.message}`); return null; }));
    return this.textures.get(key);
  }

  async loadTexture(name) {
    const bytes = await this.files.bytes(`materials/${name}.tex`);
    if (!bytes) throw new Error('not found');
    const gl = this.gl, t = parseTexture(bytes);
    if (t.video) throw new Error('video layers are not supported');
    const out = { format: t.format, frames: t.frames, duration: t.duration, gifWidth: t.gifWidth, gifHeight: t.gifHeight, imageWidth: t.imageWidth, imageHeight: t.imageHeight, pages: [] };
    const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    for (const mips of t.images) {
      const m = mips[0], tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      // Animated sprite sheets are drawn without mipmaps (see TEXTURE_MIN_FILTER below), so building them
      // only wastes a third more graphics memory, which is about 440 MB on large sheets.
      let width = m.width, height = m.height, mipmapped = !t.frames;
      const encoded = t.encoded !== undefined && t.encoded !== -1 && mips.length;
      if (encoded) {
        const bmp = await createImageBitmap(new Blob([m.data]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
        width = bmp.width; height = bmp.height;
        if (Math.max(width, height) > limit) throw new Error('too large for this graphics card');
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp); bmp.close(); if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
        // The header's picture size may describe the texture before it was scaled.
        if (out.imageWidth > width || out.imageHeight > height) { out.imageWidth = Math.min(out.imageWidth, width); out.imageHeight = Math.min(out.imageHeight, height); }
      } else if (t.format === TEX_FORMAT.RGBA || t.format === TEX_FORMAT.RG88 || t.format === TEX_FORMAT.R8) {
        const [i, f] = t.format === TEX_FORMAT.RGBA ? [gl.RGBA8, gl.RGBA] : t.format === TEX_FORMAT.RG88 ? [gl.RG8, gl.RG] : [gl.R8, gl.RED];
        gl.texImage2D(gl.TEXTURE_2D, 0, i, width, height, 0, f, gl.UNSIGNED_BYTE, m.data); if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
      } else {
        const f = this.s3tc && { [TEX_FORMAT.DXT1]: this.s3tc.COMPRESSED_RGBA_S3TC_DXT1_EXT, [TEX_FORMAT.DXT3]: this.s3tc.COMPRESSED_RGBA_S3TC_DXT3_EXT, [TEX_FORMAT.DXT5]: this.s3tc.COMPRESSED_RGBA_S3TC_DXT5_EXT }[t.format];
        if (!f) throw new Error(`unsupported picture format ${t.format}`);
        gl.compressedTexImage2D(gl.TEXTURE_2D, 0, f, width, height, 0, m.data); mipmapped = false;
        out.format = TEX_FORMAT.RGBA;
      }
      const wrap = t.clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, t.nearest ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, t.nearest ? gl.NEAREST : mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      out.pages.push(tex);
      (out.sizes ||= []).push([width, height]);
      if (out.pages.length === 1) { out.width = width; out.height = height; }
    }
    out.tex = out.pages[0];
    return out;
  }

  /** Current frame of an animated picture. */
  frameOf(t, time) {
    if (!t.frames) return null;
    if (!t.duration) return t.frames[Math.floor(time * 10) % t.frames.length]; // no timing stored
    let x = time % t.duration;
    for (const f of t.frames) { x -= f.time; if (x <= 0) return f; }
    return t.frames[0];
  }

  target(key, w, h, format) {
    w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
    const k = `${key}:${w}x${h}`;
    let t = this.targets.get(k);
    if (t) return t;
    const gl = this.gl, hdr = this.hdrTargets && /16f|1616/i.test(format || '');
    t = { tex: gl.createTexture(), fbo: gl.createFramebuffer(), width: w, height: h, imageWidth: w, imageHeight: h };
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, hdr ? gl.RGBA16F : gl.RGBA8, w, h, 0, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    this.targets.set(k, t);
    return t;
  }

  // ---------- drawing ----------

  blending(mode) {
    const gl = this.gl;
    if (mode === 'normal' || mode === 'disabled') { gl.disable(gl.BLEND); return; }
    gl.enable(gl.BLEND);
    if (mode === 'additive') gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
    else gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  bindTarget(t) { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fbo : null); gl.viewport(0, 0, t ? t.width : this.canvas.width, t ? t.height : this.canvas.height); }

  /** Draws one quad. box = [left, bottom, right, top, uMax, vMax]; v runs down the picture. */
  draw(program, values, textures, ctx, box, target, blend) {
    const gl = this.gl;
    this.bindTarget(target); this.blending(blend);
    gl.useProgram(program.prog);
    gl.bindVertexArray(this.vao);
    const mesh = box.puppet ? box : null;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh ? mesh.vertices : this.quad);
    if (mesh) { gl.bufferData(gl.ARRAY_BUFFER, mesh.puppet.vertices, gl.STREAM_DRAW); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index); } else {
      const [l, b, r, t, u, v, v0 = 0] = box;
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([l, b, 0, 0, v, r, b, 0, u, v, l, t, 0, 0, v0, r, t, 0, u, v0]), gl.STREAM_DRAW);
    }
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
    let unit = 0;
    for (const [name, info] of program.uniforms) {
      if (info.type === gl.SAMPLER_2D) {
        const t2 = textures[+(/(\d+)$/.exec(name) || [0, 0])[1]];
        gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, (t2 && (t2.page || t2.tex)) || this.blank());
        gl.uniform1i(info.loc, unit++); continue;
      }
      const x = values && values.has(name) ? values.get(name).current : this.builtin(name, textures, ctx);
      if (x === undefined) continue;
      this.setUniform(info, x);
    }
    if (mesh) gl.drawElements(gl.TRIANGLES, mesh.puppet.data.index.length, gl.UNSIGNED_SHORT, 0); else gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  blank() {
    if (!this._blank) { const gl = this.gl; this._blank = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this._blank); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0])); }
    return this._blank;
  }

  setUniform(u, x) {
    const gl = this.gl, a = Array.isArray(x) || ArrayBuffer.isView(x) ? x : [x];
    const pad = (n) => { const o = new Array(n); for (let i = 0; i < n; i++) o[i] = a[i] ?? (a.length === 1 ? a[0] : 0); return o; };
    switch (u.type) {
      case gl.FLOAT: if (u.size > 1) gl.uniform1fv(u.loc, pad(u.size)); else gl.uniform1f(u.loc, a[0] || 0); break;
      case gl.FLOAT_VEC2: gl.uniform2fv(u.loc, pad(2 * u.size)); break;
      case gl.FLOAT_VEC3: gl.uniform3fv(u.loc, pad(3 * u.size)); break;
      case gl.FLOAT_VEC4: gl.uniform4fv(u.loc, pad(4 * u.size)); break;
      case gl.INT: case gl.BOOL: gl.uniform1i(u.loc, a[0] | 0); break;
      case gl.UNSIGNED_INT: gl.uniform1ui(u.loc, a[0] >>> 0); break;
      case gl.FLOAT_MAT4: if (a.length >= 16) gl.uniformMatrix4fv(u.loc, false, a.slice(0, 16)); break;
      case gl.FLOAT_MAT3: if (a.length >= 16) gl.uniformMatrix3fv(u.loc, false, [a[0], a[1], a[2], a[4], a[5], a[6], a[8], a[9], a[10]]); break;
      default: break;
    }
  }

  builtin(name, textures, ctx) {
    let m = /^g_Texture(\d)Resolution$/.exec(name);
    if (m) { const t = textures[+m[1]]; return t ? [t.width, t.height, t.imageWidth, t.imageHeight] : [1, 1, 1, 1]; }
    m = /^g_Texture(\d)Texel$/.exec(name);
    if (m) { const t = textures[+m[1]]; return t ? [1 / t.width, 1 / t.height, t.width, t.height] : [1, 1, 1, 1]; }
    m = /^g_AudioSpectrum(16|32|64)(Left|Right)$/.exec(name);
    if (m) return this.spectrum(+m[1], m[2] === 'Right');
    switch (name) {
      case 'g_ModelViewProjectionMatrix': return ctx.mvp || identity();
      case 'g_ModelViewProjectionMatrixInverse': return invert(ctx.mvp || identity());
      case 'g_EffectTextureProjectionMatrix': case 'g_EffectModelViewProjectionMatrix': return ctx.effect || identity();
      case 'g_EffectTextureProjectionMatrixInverse': case 'g_EffectModelViewProjectionMatrixInverse': return invert(ctx.effect || identity());
      case 'g_ModelMatrix': case 'g_LayerModelMatrix': return ctx.model || identity();
      case 'g_ModelMatrixInverse': return invert(ctx.model || identity());
      case 'g_ViewProjectionMatrix': return this.projection;
      case 'g_Time': return this.time;
      case 'g_Frametime': case 'g_FrameTime': return this.dt;
      case 'g_Daytime': case 'g_DayTime': { const d = new Date(); return (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400; }
      case 'g_PointerPosition': return [this.pointer.x, this.pointer.y];
      case 'g_PointerPositionLast': return [this.pointer.lx, this.pointer.ly];
      case 'g_PointerState': return [0, 0, this.pointer.down ? 1 : 0, 0];
      case 'g_ParallaxPosition': return [this.parallax[0] + 0.5, this.parallax[1] + 0.5];
      case 'g_TexelSize': return [1 / this.canvas.width, 1 / this.canvas.height];
      case 'g_TexelSizeHalf': return [0.5 / this.canvas.width, 0.5 / this.canvas.height];
      case 'g_Screen': return [this.canvas.width, this.canvas.height, this.canvas.width / this.canvas.height];
      case 'g_TextureReductionScale': return 1;
      case 'g_Color4': return ctx.color || [1, 1, 1, 1];
      case 'g_Color': return (ctx.color || [1, 1, 1]).slice(0, 3);
      case 'g_Alpha': case 'g_UserAlpha': return ctx.color ? ctx.color[3] : 1;
      case 'g_Brightness': return 1;
      case 'g_Texture0Rotation': return ctx.sheet ? ctx.sheet.slice(0, 4) : [1, 0, 0, 1];
      case 'g_Texture0Translation': return ctx.sheet ? ctx.sheet.slice(4) : [0, 0];
      case 'g_EyePosition': return [0, 0, 1000];
      case 'g_ViewUp': return [0, 1, 0];
      case 'g_ViewRight': return [1, 0, 0];
      case 'g_BloomStrength': return 1;
      default: return undefined;
    }
  }

  spectrum(n, right) {
    const k = `${n}${right}`;
    this._spec ||= {};
    if (!this._spec[k]) {
      const o = new Array(n), s = 64 / n, off = right ? 64 : 0;
      for (let i = 0; i < n; i++) { let v = 0; for (let j = 0; j < s; j++) v = Math.max(v, this.audio[off + i * s + j] || 0); o[i] = v; }
      this._spec[k] = o;
    }
    return this._spec[k];
  }

  matrix(l) {
    if (l.frameId === this.frameId) return l.world;
    const o = l.p.origin.current, s = l.p.scale.current;
    let m = mul(mul(translation(o[0] || 0, o[1] || 0, 0), rotation(l.p.angles.current.map((v) => v || 0))), scaling(s[0] ?? 1, s[1] ?? 1, s[2] ?? 1));
    if (l.parent) m = mul(this.matrix(l.parent), m);
    l.world = m; l.frameId = this.frameId;
    return m;
  }

  shown(l) { for (let p = l; p; p = p.parent) if (!p.p.visible.current) return false; return !l.hidden && !l.broken; }

  box(l) {
    const [w, h] = l.size, a = `${l.def.alignment || 'center'}`;
    let x = -w / 2, y = -h / 2;
    if (l.kind === 'text') { if (l.def.horizontalalign === 'left') x = 0; else if (l.def.horizontalalign === 'right') x = -w; if (l.def.verticalalign === 'top') y = -h; else if (l.def.verticalalign === 'bottom') y = 0; } else {
      if (/left/.test(a)) x = 0; else if (/right/.test(a)) x = -w;
      if (/top/.test(a)) y = -h; else if (/bottom/.test(a)) y = 0;
    }
    return [x, y, x + w, y + h];
  }

  layerMvp(l) {
    let m = this.matrix(l);
    if (this.parallaxOn) { const d = l.p.parallax.current, k = this.value2(this.general.cameraparallaxamount, 0.5); m = mul(translation(-this.parallax[0] * (d[0] || 0) * k * this.width, -this.parallax[1] * (d[1] || 0) * k * this.height, 0), m); }
    return mul(this.projection, m);
  }

  value2(raw, def) { const v = raw && typeof raw === 'object' ? (raw.user && this.user[raw.user.name || raw.user]) ?? raw.value : raw; const n = typeof v === 'boolean' ? +v : parseFloat(v); return Number.isFinite(n) ? n : def; }

  snapshot() { // copy of what has been drawn so far, for layers that read the screen
    const gl = this.gl, s = this.scene, c = this.target('screencopy', s.width, s.height);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, c.fbo);
    gl.blitFramebuffer(0, 0, s.width, s.height, 0, 0, s.width, s.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    return c;
  }

  renderLayer(l, offscreen) {
    const gl = this.gl;
    const c = l.p.color.current, br = l.p.brightness.current, color = [(c[0] ?? 1) * br, (c[1] ?? c[0] ?? 1) * br, (c[2] ?? c[0] ?? 1) * br, l.p.alpha.current];
    const full = l.special === 'fullscreen';
    const box = full ? [-1, -1, 1, 1] : this.box(l);
    const mvp = full ? identity() : this.layerMvp(l);
    const effects = l.fx.filter((f) => f.visible.current);
    if (color[3] <= 0.002 && !offscreen && !l.keep) return;
    if (!effects.length && (l.special === 'grab' || full) && !offscreen && !l.keep) return; // an untouched copy changes nothing
    const effect = mul(mvp, mul(translation((box[0] + box[2]) / 2, (box[1] + box[3]) / 2, 0), scaling((box[2] - box[0]) / 2, (box[3] - box[1]) / 2, 1)));
    const ctx = { mvp, effect, model: this.matrix(l), color };

    let sheet = null, img = l.image;
    if (img && img.frames) { const f = this.frameOf(img, l.sheetTime ?? this.time), [pw, ph] = img.sizes[f.image] || img.sizes[0]; sheet = [f.w / pw, f.wy / ph, f.hx / pw, f.h / ph, f.x / pw, f.y / ph]; img = { ...img, page: img.pages[f.image] || img.tex }; }
    const uv = img && !sheet ? [img.imageWidth / img.width, img.imageHeight / img.height] : [1, 1];
    const baseTextures = l.base ? l.base.textures.map((t, i) => (i === 0 ? img : t && t.tex ? t : null)) : [];

    // Simple layers go straight to the screen.
    if (!effects.length && !l.blend && !offscreen && !l.keep && l.base && !l.mesh) {
      this.draw(l.base.program, l.base.values, baseTextures, { ...ctx, sheet }, [...box, ...uv], this.scene, l.base.blending === 'normal' ? 'translucent' : l.base.blending);
      return;
    }

    let [w, h] = full ? [this.canvas.width, this.canvas.height] : l.size;
    const limit = Math.max(this.canvas.width, this.canvas.height) * 1.25, k = Math.min(1, limit / Math.max(w, h));
    w = Math.max(2, Math.round(w * k)); h = Math.max(2, Math.round(h * k));
    const tag = l.keep ? `layer${l.id}` : 'work';
    let cur = this.target(`${tag}a`, w, h), alt = this.target(`${tag}b`, w, h);
    const unit = [-1, 1, 1, -1]; // top of the picture is the first row of the buffer
    const flat = { ...ctx, mvp: identity() };
    if (l.base) {
      this.bindTarget(cur); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      this.draw(l.base.program, l.base.values, baseTextures, { ...flat, color: [color[0], color[1], color[2], 1], sheet }, [...unit, ...uv], cur, 'normal');
    } else if (l.special === 'solid' || (l.special && l.def.copybackground === false)) {
      this.bindTarget(cur); gl.disable(gl.BLEND);
      if (l.special === 'solid') gl.clearColor(color[0], color[1], color[2], 1); else gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    } else if (l.special) this.draw(this.grab ||= this.program('grab', GRAB.vert, GRAB.frag, {}), null, [this.snapshot()], flat, [-1, -1, 1, 1, 1, 1], cur, 'normal');
    else if (l.kind === 'text') this.draw(this.plain(), null, [l.texture], { ...flat, color: [color[0], color[1], color[2], 1] }, [...unit, 1, 1], cur, 'normal');

    for (const f of effects) {
      const named = (name) => {
        const d = f.fbos.get(name);
        if (!d) return null;
        let s = 1 / (d.scale || 1);
        if (d.fit) s = Math.min(1, d.fit / Math.max(w, h));
        return this.target(`${f.feedback ? `own${l.id}-${l.fx.indexOf(f)}` : 'fx'}${name}${d.format || ''}`, w * s, h * s, d.format);
      };
      const find = (t) => {
        if (!t) return null;
        if (t.tex) return t;
        if (t.layer !== undefined) { if (t.layer === l.id) return cur; const o = this.byId.get(t.layer); if (!o || !o.ready) return null; if (o.resultFrame !== this.frameId) { if (o.busy) return o.result || null; o.busy = true; this.renderLayer(o, true); o.busy = false; } return o.result || null; }
        if (t.rt === 'previous') return cur;
        if (/FullFrameBuffer|MipMapped/.test(t.rt)) return this.snapshot();
        return named(t.rt);
      };
      for (const p of f.passes) {
        if (p.command) {
          const a = p.source === 'previous' ? cur : named(p.source), b = p.target ? named(p.target) : null;
          if (p.command === 'copy' && a && b) this.draw(this.plain(), null, [a], { mvp: identity() }, [-1, -1, 1, 1, 1, 0, 1], b, 'normal');
          continue;
        }
        const tex = p.textures.map(find);
        if (!tex[0]) tex[0] = cur;
        const out = p.target ? named(p.target) : alt;
        if (!out) continue;
        // Texture row 0 sits at the bottom of the buffer, so v grows upwards here.
        this.draw(p.program, p.values, tex, flat, [-1, -1, 1, 1, 1, 0, 1], out, 'normal');
        if (!p.target) [cur, alt] = [alt, cur];
      }
    }
    if (l.keep) { l.result = cur; l.resultFrame = this.frameId; }
    if (offscreen) return;
    if (l.puppet) l.puppet.step(this.dt);
    const blend = l.blend && this.blendSource ? l.blend : 0;
    const screen = blend ? this.snapshot() : null;
    this.draw(this.plain(blend), null, [cur, null, null, null, screen], { ...ctx, color: [1, 1, 1, color[3]] }, l.mesh || [...box, 1, 1], this.scene, l.base && l.base.blending === 'additive' && !blend ? 'additive' : 'translucent');
  }

  plain(blend = 0) {
    try { return this.program(`composite${blend}`, COMPOSITE.vert, COMPOSITE.frag(blend ? this.blendSource : ''), { BLENDMODE: blend }); } catch (e) { this.warn(`blend mode ${blend}: ${e.message}`); return this.program('composite0', COMPOSITE.vert, COMPOSITE.frag(''), { BLENDMODE: 0 }); }
  }

  drawText(l) {
    const d = l.def, text = l.p.text.current, px = Math.max(1, l.p.pointsize.current * (300 / 72)), k = Math.min(1, 4096 / Math.max(px * 12, 1), 1);
    const key = `${text}|${px}`;
    if (l.textKey === key) return;
    l.textKey = key;
    let g = l.canvas.getContext('2d');
    const font = `${px * k}px ${l.font}`;
    g.font = font;
    let lines = text.split(/\r?\n/);
    if (d.limitwidth && d.maxwidth) {
      const max = (d.maxwidth.value ?? d.maxwidth) * k, wrapped = [];
      for (const line of lines) { let cur = ''; for (const word of line.split(' ')) { const next = cur ? `${cur} ${word}` : word; if (cur && g.measureText(next).width > max) { wrapped.push(cur); cur = word; } else cur = next; } wrapped.push(cur); }
      lines = d.limitrows ? wrapped.slice(0, d.maxrows || 1) : wrapped;
    }
    const pad = numbers(d.padding ?? 32)[0] * k, m = g.measureText('Mg'), up = m.fontBoundingBoxAscent, line = (up + m.fontBoundingBoxDescent);
    const w = Math.ceil(Math.max(1, ...lines.map((t) => g.measureText(t).width)) + pad * 2), h = Math.ceil(lines.length * line + pad * 2);
    l.canvas.width = Math.min(8192, w); l.canvas.height = Math.min(8192, h);
    g = l.canvas.getContext('2d');
    g.font = font; g.fillStyle = '#fff'; g.textBaseline = 'alphabetic';
    const al = d.horizontalalign || 'center'; g.textAlign = al;
    const x = al === 'left' ? pad : al === 'right' ? w - pad : w / 2;
    lines.forEach((t, i) => g.fillText(t, x, pad + up + i * line));
    const gl = this.gl;
    l.texture ||= { tex: gl.createTexture() };
    Object.assign(l.texture, { width: w, height: h, imageWidth: w, imageHeight: h });
    gl.bindTexture(gl.TEXTURE_2D, l.texture.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, l.canvas);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    l.size = [w / k, h / k];
  }

  drawParticles(l) {
    const gl = this.gl, world = this.matrix(l), inv = invert(world), pw = this.pointerWorld();
    const env = { pointer: [inv[0] * pw.x + inv[4] * pw.y + inv[12], inv[1] * pw.x + inv[5] * pw.y + inv[13]], audio: (a, b) => { const s = this.spectrum(16, false); let v = 0; for (let i = a; i <= b; i++) v += s[i] || 0; return v / (b - a + 1); } };
    const mvp = this.layerMvp(l);
    this.particleProgram ||= this.link(PARTICLE_VS, PARTICLE_FS);
    const P = this.particleProgram, U = (n) => P.uniforms.get(n)?.loc ?? null;
    for (const s of l.systems) {
      s.sys.step(this.dt, env);
      const count = s.sys.build();
      if (!count || !s.tex) continue;
      const screen = s.refract ? this.snapshot() : null;
      this.bindTarget(this.scene); this.blending(s.blending === 'additive' ? 'additive' : 'translucent');
      gl.useProgram(P.prog); gl.bindVertexArray(this.particleVao); gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, s.sys.data.subarray(0, count * 11), gl.STREAM_DRAW);
      gl.uniformMatrix4fv(U('m'), false, mul(mvp, translation(s.offset[0] || 0, s.offset[1] || 0, 0)));
      [s.tex, s.normal, screen].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t ? t.tex : this.blank()); gl.uniform1i(U('tns'[i]), i); });
      gl.uniform1i(U('f'), s.tex.format); gl.uniform1f(U('bright'), s.bright); gl.uniform1f(U('refr'), s.normal ? s.refract : 0);
      gl.drawArrays(gl.TRIANGLES, 0, count);
    }
  }

  /** Advances and draws one frame. */
  frame(dt) {
    const gl = this.gl;
    this.dt = Math.min(dt, 0.1); this.time += this.dt; this.frameId = (this.frameId || 0) + 1; this._spec = null;
    const cw = this.canvas.width, ch = this.canvas.height;
    const fit = this.options.fit || 'cover', zoom = this.value2(this.general.zoom, 1) || 1;
    let sx = cw / this.width, sy = ch / this.height;
    if (fit === 'cover') sx = sy = Math.max(sx, sy); else if (fit === 'contain') sx = sy = Math.min(sx, sy);
    sx *= zoom; sy *= zoom;
    this.view = { sx, sy };
    let ox = 0, oy = 0;
    if (this.value2(this.general.camerashake, 0)) { const t = this.time * this.value2(this.general.camerashakespeed, 3), a = this.value2(this.general.camerashakeamplitude, 0.5) * this.height * 0.01; ox = (Math.sin(t) + Math.sin(t * 2.3) * 0.5) * a; oy = (Math.cos(t * 0.9) + Math.sin(t * 1.7) * 0.5) * a; }
    this.projection = mul(scaling((2 * sx) / cw, (2 * sy) / ch, 0.0001), translation(-this.width / 2 + ox, -this.height / 2 + oy, 0));
    this.parallaxOn = !!this.value2(this.general.cameraparallax, 0);
    if (this.parallaxOn) {
      const inf = this.value2(this.general.cameraparallaxmouseinfluence, 0.5), delay = Math.max(0.001, this.value2(this.general.cameraparallaxdelay, 0.1)), f = 1 - Math.exp(-this.dt / delay);
      this.parallax[0] += ((this.pointer.x - 0.5) * inf - this.parallax[0]) * f; this.parallax[1] += ((0.5 - this.pointer.y) * inf - this.parallax[1]) * f;
    }

    for (const v of this.animations) { v.animation.step(this.dt); const s = v.animation.sample(), b = numbers(v.base); v.set(v.type === 'number' || v.type === 'bool' ? (v.animation.relative ? b[0] : 0) + (s[0] ?? 0) : s.map((x, i) => (v.animation.relative ? b[i] || 0 : 0) + x)); }
    this.runScripts('update');

    this.scene = this.target('scene', cw, ch);
    this.bindTarget(this.scene);
    const cc = numbers(this.general.clearcolor?.value ?? this.general.clearcolor ?? '0 0 0');
    gl.clearColor(cc[0] || 0, cc[1] || 0, cc[2] || 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    for (const l of this.layers) {
      if (!l.ready) continue;
      if (l.kind === 'sound') { this.playSound(l); continue; }
      if (!this.shown(l)) continue;
      if (l.kind === 'text') this.drawText(l);
      if (l.kind === 'particle') this.drawParticles(l); else if (l.kind !== 'group') this.renderLayer(l, false);
    }
    let final = this.scene;
    if (this.bloomPasses && this.bloom.current) {
      const hdr = this.value2(this.general.hdr, 0), g = this.general, strength = this.value2(hdr ? g.bloomhdrstrength : g.bloomstrength, hdr ? 2 : 2), threshold = this.value2(hdr ? g.bloomhdrthreshold : g.bloomthreshold, 0.65);
      if (strength > 0) {
        const [a, b, c, d] = this.bloomPasses, q = this.target('bloom4', cw / 4, ch / 4), e = this.target('bloom8', cw / 8, ch / 8), f = this.target('bloom', cw / 8, ch / 8), o = this.target('final', cw, ch);
        const full = [-1, -1, 1, 1, 1, 0, 1], set = (k, v) => a.values.has(k) && a.values.get(k).set(v);
        set('g_BloomStrength', strength); set('g_BloomThreshold', Math.min(0.999, threshold));
        this.draw(a.program, a.values, [this.scene], {}, full, q, 'normal'); this.draw(b.program, b.values, [q], {}, full, e, 'normal');
        this.draw(c.program, c.values, [e], {}, full, f, 'normal'); this.draw(d.program, d.values, [this.scene, f], {}, full, o, 'normal');
        final = o;
      }
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, final.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, cw, ch, 0, 0, cw, ch, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    this.pointer.lx = this.pointer.x; this.pointer.ly = this.pointer.y;
  }

  resize(w, h) {
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w; this.canvas.height = h;
    for (const t of this.targets.values()) { this.gl.deleteTexture(t.tex); this.gl.deleteFramebuffer(t.fbo); }
    this.targets.clear();
    for (const l of this.layers || []) l.result = null;
  }

  playSound(l) {
    const a = l.sounds[l.track]; if (!a) return;
    const on = l.playing && l.p.visible.current;
    for (const s of l.sounds) { const v = Math.min(1, Math.max(0, l.p.volume.current * this.volume)); if (Math.abs(s.volume - v) > 0.005) s.volume = v; }
    if (on && a.paused && !l.trying) { l.trying = true; a.play().then(() => { l.trying = false; }, () => { setTimeout(() => { l.trying = false; }, 2000); }); } else if (!on && !a.paused) a.pause();
  }

  // ---------- input ----------

  pointerWorld() { const v = this.view || { sx: 1, sy: 1 }; return new Vec3(this.width / 2 + ((this.pointer.x - 0.5) * this.canvas.width) / v.sx, this.height / 2 + ((0.5 - this.pointer.y) * this.canvas.height) / v.sy, 0); }

  hit(l) {
    if (!l.size || !this.shown(l) || !l.world) return false;
    const i = invert(l.world), p = this.pointerWorld(), x = i[0] * p.x + i[4] * p.y + i[12], y = i[1] * p.x + i[5] * p.y + i[13], b = this.box(l);
    return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
  }

  pointerEvent(kind, x, y) {
    this.pointer.x = x; this.pointer.y = y;
    if (kind === 'down') this.pointer.down = true; else if (kind === 'up') this.pointer.down = false;
    if (!this.view) return;
    const ev = { worldPosition: this.pointerWorld(), localPosition: this.pointerWorld() };
    const over = new Map();
    for (const s of this.scripts) {
      if (!s.hooks || !s.layer) continue;
      const h = s.hooks;
      if (!h.cursorEnter && !h.cursorLeave && !h.cursorClick && !h.cursorDown && !h.cursorUp && !h.cursorMove) continue;
      if (!over.has(s.layer)) over.set(s.layer, this.hit(s.layer));
      const inside = over.get(s.layer);
      if (inside && !s.inside) this.call(s, 'cursorEnter', ev); else if (!inside && s.inside) this.call(s, 'cursorLeave', ev);
      s.inside = inside;
      if (!inside && kind !== 'up') continue;
      if (kind === 'move') this.call(s, 'cursorMove', ev);
      if (kind === 'down') { s.pressed = true; this.call(s, 'cursorDown', ev); }
      if (kind === 'up') { if (inside || s.pressed) this.call(s, 'cursorUp', ev); if (inside && s.pressed) this.call(s, 'cursorClick', ev); s.pressed = false; }
    }
  }

  setUser(values) {
    const changed = {};
    for (const k in values) { const v = values[k] && typeof values[k] === 'object' && 'value' in values[k] ? values[k].value : values[k]; if (JSON.stringify(this.user[k]) !== JSON.stringify(v)) { this.user[k] = v; changed[k] = v; } }
    if (!this.layers || !Object.keys(changed).length) return;
    for (const v of this.userValues || []) if (v.user in changed) v.refresh();
    for (const s of this.scripts) this.call(s, 'applyUserProperties', this.userForScripts(changed));
  }

  userForScripts(values) {
    const o = {}, defs = (this.project.general && this.project.general.properties) || {};
    for (const k in values) o[k] = defs[k] && defs[k].type === 'color' ? new Vec3(values[k]) : values[k];
    return o;
  }

  // ---------- scripts ----------

  wrap(v) { if (v.type === 'vec') { const a = v.current; return a.length === 1 ? a[0] : a.length === 2 ? new Vec2(...a) : a.length === 4 ? new Vec4(...a) : new Vec3(...a); } return v.current; }
  store(v, x) { if (x === undefined || x === null) return; v.set(x instanceof Object && x.toArray ? x.toArray() : x); }

  makeLayerApi(l) {
    const self = this, api = {
      name: l.name, id: l.id,
      getParent: () => l.parent && l.parent.api, getChildren: () => self.layers.filter((x) => x.parent === l).map((x) => x.api),
      getAnimation: (n) => self.findAnimation(l, n), getTextureAnimation: () => ({ rate: 1, play() {}, pause() {}, stop() {}, isPlaying: () => true, getFrame: () => 0, setFrame() {}, frameCount: l.image?.frames?.length || 1 }),
      getEffect: (n) => { const f = l.fx.find((x) => x.name === n) || l.fx[n]; return f ? f.api : { visible: false }; }, getEffectCount: () => l.fx.length,
      getTransformMatrix: () => ({ m: self.matrix(l) }), getAnimationLayer: (n) => (l.puppet && (l.puppet.layers[n] || l.puppet.layers.find((x) => x.name === n))) || { play() {}, pause() {}, stop() {}, rate: 1, blend: 1, visible: true }, getAnimationLayerCount: () => (l.puppet ? l.puppet.layers.length : 0),
      play: () => { l.playing = true; }, pause: () => { l.playing = false; }, stop: () => { l.playing = false; (l.sounds || []).forEach((s) => { s.currentTime = 0; }); }, isPlaying: () => !!l.playing,
      rotateObjectSpace() {}, setParent: (p) => { l.parent = (p && self.layers.find((x) => x.api === p)) || null; },
    };
    Object.defineProperty(api, 'size', { get: () => new Vec2(...(l.size || [0, 0])), set(v) { l.size = [v.x, v.y]; }, enumerable: true });
    for (const [k, t] of [['parallaxDepth', 'parallax'], ...['origin', 'scale', 'angles', 'visible', 'alpha', 'color', 'brightness', 'text', 'pointsize', 'volume'].map((x) => [x, x])]) {
      Object.defineProperty(api, k, { enumerable: true, get: () => (l.p[t] ? (t === 'angles' ? self.wrap(l.p[t]).multiply(180 / Math.PI) : self.wrap(l.p[t])) : undefined), set: (v) => { if (l.p[t]) self.store(l.p[t], t === 'angles' && v && v.multiply ? v.multiply(Math.PI / 180) : v); } });
    }
    for (const k of ['horizontalalign', 'verticalalign', 'alignment', 'maxwidth']) Object.defineProperty(api, k, { get: () => l.def[k], set: (v) => { l.def[k] = v; l.textKey = null; } });
    return api;
  }

  findAnimation(l, name) {
    const v = this.animations.find((a) => (name ? a.animation.name === name : true) && l && Object.values(l.p).includes(a)) || this.animations.find((a) => a.animation.name === name);
    return v ? v.animation : { play() {}, pause() {}, stop() {}, isPlaying: () => false, getFrame: () => 0, setFrame() {}, rate: 1 };
  }

  makeSceneApi() {
    const self = this, dummy = () => ({ visible: false, origin: new Vec3(0, 0, 0), scale: new Vec3(1, 1, 1), angles: new Vec3(0, 0, 0), alpha: 0, text: '', getParent: () => null, getChildren: () => [], play() {}, stop() {}, pause() {}, isPlaying: () => false });
    return {
      getLayer: (n) => { const l = typeof n === 'number' ? self.layers[n] : self.layers.find((x) => x.name === n); return l ? l.api : undefined; },
      getLayerByID: (n) => self.byId.get(+n)?.api, getLayerCount: () => self.layers.length, enumerateLayers: () => self.layers.map((l) => l.api),
      getLayerIndex: (n) => self.layers.findIndex((l) => l.api === n || l.name === n), sortLayer() {}, destroyLayer() {}, createLayer: dummy, getInitialLayerConfig: (l) => ({ ...(self.layers.find((x) => x.api === l)?.def || {}) }),
      get cameraparallax() { return self.parallaxOn; }, get bloom() { return !!self.bloom?.current; }, set bloom(v) { self.bloom?.set(v); }, getCameraTransforms: () => ({ zoom: 1 }), setCameraTransforms() {},
    };
  }

  startScripts() {
    const self = this, store = new Map(), timers = this.timers = [];
    const buffers = new Map();
    this.audioBuffers = buffers;
    const engine = {
      get frametime() { return self.dt; }, get runtime() { return self.time; }, get timeOfDay() { const d = new Date(); return (d.getHours() * 60 + d.getMinutes()) / 1440; },
      getTimeOfDay() { return this.timeOfDay; }, get canvasSize() { return new Vec2(self.width, self.height); }, get screenResolution() { return new Vec2(self.canvas.width, self.canvas.height); },
      get userProperties() { return self.userForScripts(self.user); }, AUDIO_RESOLUTION_16: 16, AUDIO_RESOLUTION_32: 32, AUDIO_RESOLUTION_64: 64,
      registerAudioBuffers(n) { n = n || 64; if (!buffers.has(n)) buffers.set(n, { left: new Float32Array(n), right: new Float32Array(n), average: new Float32Array(n) }); self.options.wantAudio?.(); return buffers.get(n); },
      setTimeout(f, ms) { const t = { f, at: self.time + (ms || 0) / 1000 }; timers.push(t); return () => { t.dead = true; }; },
      setInterval(f, ms) { const t = { f, at: self.time + (ms || 0) / 1000, every: Math.max(0.016, (ms || 0) / 1000) }; timers.push(t); return () => { t.dead = true; }; },
      registerAsset: (n) => n, openUserShortcut() {}, isDesktopDevice: () => true, isMobileDevice: () => false, isWallpaper: () => true, isScreensaver: () => false, isRunningInEditor: () => false, isPortrait: () => self.canvas.height > self.canvas.width, isLandscape: () => self.canvas.width >= self.canvas.height,
    };
    const input = { get cursorWorldPosition() { return self.pointerWorld(); }, get cursorScreenPosition() { return new Vec2(self.pointer.x * self.canvas.width, self.pointer.y * self.canvas.height); }, get cursorLeftDown() { return self.pointer.down; } };
    const localStorage = { LOCATION_GLOBAL: 0, LOCATION_SCREEN: 1, get: (k) => store.get(k), set: (k, v) => { store.set(k, v); }, remove: (k) => store.delete(k), delete: (k) => store.delete(k), clear: () => store.clear() };
    const MediaPlaybackEvent = { PLAYBACK_STOPPED: 0, PLAYBACK_PLAYING: 1, PLAYBACK_PAUSED: 2 };
    const quiet = { log() {}, warn() {}, error() {}, info() {} };
    for (const s of this.scripts) {
      try {
        const thisObject = { getAnimation: (n) => (s.v.animation && (!n || s.v.animation.name === n) ? s.v.animation : self.findAnimation(s.layer, n)) };
        if (s.layer) for (const k of ['visible', 'color', 'alpha', 'origin', 'scale', 'angles', 'text']) Object.defineProperty(thisObject, k, { get: () => s.layer.api[k], set: (v) => { s.layer.api[k] = v; } });
        // Names a scene script must not reach are shadowed with undefined.
        s.hooks = compileScript(s.source, { engine, input, shared: this.shared, thisScene: this.sceneApi, thisLayer: s.layer ? s.layer.api : {}, thisObject, localStorage, MediaPlaybackEvent, console: quiet,
          window: undefined, document: undefined, chrome: undefined, globalThis: undefined, self: undefined, fetch: undefined, XMLHttpRequest: undefined, WebSocket: undefined, nightpane: undefined, backdrop: undefined, parent: undefined, top: undefined, location: undefined, navigator: undefined }, s.over);
      } catch (e) { this.warn(`script on ${s.layer ? s.layer.name : 'scene'}: ${e.message}`); s.hooks = null; }
    }
    this.frameId = 0; this.projection = identity();
    this.runScripts('init');
    for (const s of this.scripts) this.call(s, 'applyUserProperties', this.userForScripts(this.user));
    for (const s of this.scripts) this.call(s, 'mediaPlaybackChanged', { state: 0 });
  }

  call(s, hook, arg) {
    if (!s.hooks || !s.hooks[hook]) return undefined;
    try { return s.hooks[hook](arg); } catch (e) { if (++s.errors > 20) { this.warn(`script on ${s.layer ? s.layer.name : 'scene'} stopped: ${e.message}`); s.hooks = null; } return undefined; }
  }

  runScripts(hook) {
    if (hook === 'update') {
      for (const [n, b] of this.audioBuffers || []) { const l = this.spectrum(n, false), r = this.spectrum(n, true); for (let i = 0; i < n; i++) { b.left[i] = l[i]; b.right[i] = r[i]; b.average[i] = (l[i] + r[i]) / 2; } }
      for (const t of [...(this.timers || [])]) { if (t.dead || this.time < t.at) continue; if (t.every) t.at = this.time + t.every; else t.dead = true; try { t.f(); } catch { t.dead = true; } }
      this.timers = (this.timers || []).filter((t) => !t.dead);
    }
    for (const s of this.scripts) { if (!s.hooks || !s.hooks[hook]) continue; const angles = s.name === 'angles', k = 180 / Math.PI; const v = this.wrap(s.v), r = this.call(s, hook, angles && v.multiply ? v.multiply(k) : v); this.store(s.v, angles && r && r.multiply ? r.multiply(1 / k) : r); }
  }

  broadcast(hook, event) { for (const s of this.scripts) this.call(s, hook, event); }

  get usesAudio() { if (this.audioBuffers && this.audioBuffers.size) return true; for (const p of this.programs.values()) if (p.uniforms) for (const n of p.uniforms.keys()) if (n.startsWith('g_AudioSpectrum')) return true; return this.layers.some((l) => (l.systems || []).some((s) => s.sys.emitters.some((e) => e.audioprocessingmode))); }
}
