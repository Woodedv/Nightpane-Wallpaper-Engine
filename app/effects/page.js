// Brings a still picture to life. One shader does everything, so it stays light on the graphics card.
// mask.png is optional: red marks water, green marks things that sway, blue marks what is close to the viewer.
import { defaults } from './settings.js';

const VS = '#version 300 es\nin vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }';
const FS = `#version 300 es
precision highp float;
uniform sampler2D pic, mask;
uniform vec2 size, picSize, mouse;
uniform vec3 painted; // 1 when that part of the mask has been painted
uniform float t, beat, fit;
uniform float ripple, rippleSpeed, sway, swaySpeed, depth, drift, rain, snow, mist, slant, glow, breathe, fireflies, music, bright, colour, vignette;
out vec4 o;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 hash2(vec2 p) { float n = hash(p); return vec2(n, hash(p + n + 7.1)); }
float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float a = .5, v = 0.; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.; a *= .5; } return v; }

float rainLayer(vec2 uv, float scale, float speed, float seed) {
  uv.x += uv.y * slant * .45;
  uv *= vec2(scale, scale * .09);
  uv.y += t * speed + hash(vec2(floor(uv.x), seed)) * 30.;
  vec2 id = floor(uv), f = fract(uv);
  float on = step(1. - rain * .75, hash(id + seed));
  float x = hash(id + seed + 3.3) * .7 + .15;
  return on * smoothstep(.07, .0, abs(f.x - x)) * smoothstep(0., .25, f.y) * smoothstep(.75, .3, f.y);
}
float snowLayer(vec2 uv, float scale, float speed, float seed) {
  uv.y += t * speed; uv.x -= t * speed * slant * .8; uv *= scale;
  uv.x += sin(uv.y * .7 + t * .6 + seed) * .35;
  vec2 id = floor(uv), f = fract(uv) - .5, r = hash2(id + seed);
  return step(1. - snow, r.x) * smoothstep(.14 * (.4 + r.y), 0., length(f - (r - .5) * .6));
}

void main() {
  vec2 uv = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / size, s = uv; // y runs down
  float screen = size.x / size.y, shape = picSize.x / picSize.y;
  vec2 k = vec2(1.);
  if (fit < .5) k = screen > shape ? vec2(1., shape / screen) : vec2(screen / shape, 1.);
  else if (fit < 1.5) k = screen > shape ? vec2(screen / shape, 1.) : vec2(1., shape / screen);
  // Leave a little room at the edges for anything that moves the picture.
  float room = 1. - .05 * depth - .05 * drift - .012 * sway;
  vec2 c = (uv - .5) * k * room;
  c *= 1. - drift * .02 * (1. + sin(t * .07));
  c += drift * .018 * vec2(sin(t * .11), cos(t * .083));
  vec2 q = c + .5;
  vec3 m = texture(mask, q).rgb;
  float water = mix(1., m.r, painted.r), leaf = mix(1., m.g, painted.g);
  float near = mix(smoothstep(.1, 1., q.y) * .8, m.b, painted.b);

  q += mouse * depth * .04 * (near - .35);
  if (sway > 0.) {
    float w = t * (.3 + swaySpeed * 3.);
    float gust = .6 + .4 * noise(vec2(t * .25, q.x * 2.));
    q.x += leaf * sway * .006 * gust * (sin(w + q.y * 9. + q.x * 4.) + .5 * sin(w * 1.7 + q.y * 23. + q.x * 11.));
    q.y += leaf * sway * .002 * gust * sin(w * 1.3 + q.x * 17.);
  }
  float shine = 0.;
  if (ripple > 0.) {
    float w = t * (.15 + rippleSpeed * 1.6);
    vec2 a = q * vec2(shape, 1.) * 14.;
    float n1 = noise(a * vec2(1., 2.6) + vec2(w, w * .6)), n2 = noise(a * vec2(1.7, 4.1) - vec2(w * .8, -w * .5));
    vec2 d = vec2(n1 - .5, n2 - .5);
    q += water * ripple * d * vec2(.02, .012);
    shine = water * ripple * pow(smoothstep(.55, 1., n1 * .5 + n2 * .6), 2.) * .35;
  }

  vec3 col = texture(pic, q).rgb;
  if (fit > .5 && fit < 1.5) { vec2 e = step(vec2(0.), q) * step(q, vec2(1.)); col *= e.x * e.y; }
  col += shine * (col + .15);

  float pulse = 1. - breathe * .5 * (.5 + .5 * sin(t * .9)) ;
  float lights = glow * pulse + music * beat * 1.4;
  if (lights > 0.) {
    vec3 b = vec3(0.);
    for (int i = 3; i < 8; i++) { vec3 x = textureLod(pic, q, float(i)).rgb; b += x * smoothstep(.35, .95, max(x.r, max(x.g, x.b))); }
    col = 1. - (1. - min(col, 1.)) * (1. - clamp(b * .16 * lights, 0., .8)); // screen, so bright skies keep their detail
  }
  float g = dot(col, vec3(.299, .587, .114));
  col = mix(vec3(g), col, colour) * bright;

  vec2 a = vec2(s.x * screen, s.y);
  if (mist > 0.) {
    float f = fbm(a * vec2(1.6, 3.) + vec2(t * .03 * (1. + slant), t * .008)) * fbm(a * vec2(2.3, 4.) - vec2(t * .021, 0.) + 9.);
    col = mix(col, mix(vec3(g), vec3(.78, .82, .88), .75), clamp(f * 2.6 * mist * (.35 + .65 * s.y), 0., .85));
  }
  if (rain > 0.) {
    vec2 r = vec2(a.x, -a.y);
    float d = rainLayer(r, 26., 1.9, 1.) * .5 + rainLayer(r, 45., 2.3, 5.) * .35 + rainLayer(r, 80., 2.7, 9.) * .22;
    col = mix(col, col * .9, rain * .3) + d * vec3(.62, .7, .8) * (.35 + .65 * g);
  }
  if (snow > 0.) {
    vec2 r = vec2(a.x, -a.y);
    float d = snowLayer(r, 5., .11, 2.) * .95 + snowLayer(r, 9., .09, 4.) * .75 + snowLayer(r, 16., .065, 6.) * .5 + snowLayer(r, 28., .045, 8.) * .35;
    col = mix(col, vec3(1.), min(d, 1.) * .9);
  }
  if (fireflies > 0.) {
    for (int i = 0; i < 3; i++) {
      float fi = float(i); vec2 u = a * (4. + fi * 2.5) + vec2(fi * 7., fi * 3.);
      vec2 id = floor(u), r = hash2(id + fi * 13.);
      vec2 at = .5 + .33 * vec2(sin(t * (.3 + r.x * .5) + r.y * 40.), cos(t * (.25 + r.y * .5) + r.x * 40.));
      float l = length(fract(u) - at), blink = pow(.5 + .5 * sin(t * (.7 + r.x) + r.y * 60.), 3.);
      col += step(1. - fireflies * .6, r.x) * blink * (smoothstep(.06, 0., l) + .25 * smoothstep(.3, 0., l)) * vec3(1., .82, .42) / (1. + fi * .6);
    }
  }
  col *= 1. - vignette * smoothstep(.35, 1.05, length((s - .5) * vec2(1.15, 1.))) * 1.1;
  o = vec4(col, 1.);
}`;

const q = new URLSearchParams(location.search), bd = window.nightpane;
const canvas = document.getElementById('view');
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: q.has('studio') });
const values = Object.assign(defaults(), JSON.parse(q.get('values') || '{}'));
const fit = { cover: 0, contain: 1, fill: 2 }[q.get('fit')] ?? 0;
const painted = [0, 0, 0];
let picture = [1, 1], ready = false;

function shader(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
const prog = gl.createProgram();
gl.attachShader(prog, shader(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FS));
gl.linkProgram(prog); gl.useProgram(prog);
const at = {}; const loc = (n) => (n in at ? at[n] : (at[n] = gl.getUniformLocation(prog, n)));
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const p = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);

function texture(unit, source, mips) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture[unit] ||= gl.createTexture());
  if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source); else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, w, gl.CLAMP_TO_EDGE);
  if (mips) gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
}

export function setMask(source) {
  const c = new OffscreenCanvas(64, 64), g = c.getContext('2d', { willReadFrequently: true });
  painted.fill(0);
  if (source) {
    g.drawImage(source, 0, 0, 64, 64);
    const d = g.getImageData(0, 0, 64, 64).data;
    for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) if (d[i + k] > 24) painted[k] = 1;
  }
  texture(1, source);
}

export async function setPicture(url) {
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url; await img.decode();
  const max = Math.min(4096, gl.getParameter(gl.MAX_TEXTURE_SIZE)), k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  picture = [img.naturalWidth, img.naturalHeight];
  const bmp = await createImageBitmap(img, { resizeWidth: Math.round(picture[0] * k), resizeHeight: Math.round(picture[1] * k), resizeQuality: 'high' });
  texture(0, bmp, true); bmp.close(); ready = true;
  return picture;
}
const setValues = (v) => { for (const k in v) if (k in values) values[k] = +v[k]; };

const mouse = [0, 0], follow = [0, 0];
let beat = 0, heard = 0;
addEventListener('mousemove', (e) => { mouse[0] = (e.clientX / innerWidth - 0.5) * 2; mouse[1] = (e.clientY / innerHeight - 0.5) * 2; });
if (bd) bd.on('properties', setValues);
let listening = false;
function listen() { if (listening || !bd || !values.music) return; listening = true; bd.on('audio', (a) => { let s = 0; for (let i = 0; i < 8; i++) s += a[i] + a[64 + i]; heard = Math.min(1, s / 10); }); }

let last = 0, time = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000); last = now; time += dt;
  if (!ready) return;
  listen();
  const w = Math.round(innerWidth * devicePixelRatio), h = Math.round(innerHeight * devicePixelRatio);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; gl.viewport(0, 0, w, h); }
  const f = 1 - Math.exp(-dt * 5);
  follow[0] += (mouse[0] - follow[0]) * f; follow[1] += (mouse[1] - follow[1]) * f;
  beat += (heard - beat) * (heard > beat ? 0.5 : 0.12);
  gl.uniform1i(loc('pic'), 0); gl.uniform1i(loc('mask'), 1);
  gl.uniform2f(loc('size'), w, h); gl.uniform2f(loc('picSize'), ...picture); gl.uniform2f(loc('mouse'), ...follow);
  gl.uniform3f(loc('painted'), ...painted); gl.uniform1f(loc('t'), time); gl.uniform1f(loc('beat'), beat); gl.uniform1f(loc('fit'), fit);
  for (const k in values) gl.uniform1f(loc(k), values[k] / 100);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

// The studio and the library preview drive this page directly; they share its address.
window.effects = { setValues, setMask, setPicture, canvas };
addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.values) setValues(e.data.values); });
canvas.addEventListener('webglcontextlost', () => setTimeout(() => location.reload(), 1500));

setMask(null);
const src = q.get('src');
if (src) {
  await setPicture(src);
  if (q.get('mask')) { const m = new Image(); m.crossOrigin = 'anonymous'; m.src = q.get('mask'); try { await m.decode(); setMask(m); } catch { /* no mask: effects cover the whole picture */ } }
}
requestAnimationFrame(frame);
