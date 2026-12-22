// CPU particle systems: emitters, initializers and operators, drawn as one batch of quads per system.

const nums = (v, d) => (v === undefined || v === null ? d : typeof v === 'number' ? [v, v, v] : String(v).trim().split(/\s+/).map(Number));
const num = (v, d) => (v === undefined || v === null ? d : typeof v === 'object' && 'value' in v ? num(v.value, d) : Number(v));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (o, dMin, dMax) => { const e = num(o.exponent, 1); const t = e === 1 ? Math.random() : Math.random() ** e; const a = num(o.min, dMin), b = num(o.max, dMax); return a + (b - a) * t; };
const pick3 = (o, dMin, dMax) => { const a = nums(o.min, dMin), b = nums(o.max, dMax); return [0, 1, 2].map((i) => rnd(a[i] || 0, b[i] || 0)); };
const ramp = (t, a, b) => (b <= a ? (t >= b ? 1 : 0) : Math.min(Math.max((t - a) / (b - a), 0), 1));

// Smooth pseudo-random flow field for turbulence.
function flow(x, y, t) {
  return [Math.sin(y * 1.7 + t * 1.1) + Math.sin(y * 3.1 - x * 1.3 + t * 0.7) * 0.6, Math.cos(x * 1.5 - t * 0.9) + Math.cos(x * 2.7 + y * 1.9 + t * 0.8) * 0.6];
}

export class ParticleSystem {
  constructor(def, override = {}, texture = null) {
    this.def = def; this.o = override; this.texture = texture;
    this.items = []; this.carry = []; this.time = 0; this.burst = new Set(); this.mouse = null;
    this.emitters = def.emitter || []; this.init = def.initializer || []; this.ops = def.operator || [];
    this.renderer = (def.renderer || [{ name: 'sprite' }])[0] || { name: 'sprite' };
    this.cps = (def.controlpoint || []).map((c) => ({ ...c, pos: nums(c.offset, [0, 0, 0]) }));
    this.sequence = 0; this.period = [];
    this.bolt = this.renderer.name === 'rope' && this.init.some((i) => i.name === 'mapsequencebetweencontrolpoints');
    this.data = new Float32Array(0);
    this.started = false;
  }

  get max() { return Math.min(6000, Math.ceil(num(this.def.maxcount, 100) * num(this.o.count, 1))); }

  spawn(e) {
    const origin = nums(e.origin, [0, 0, 0]), dir = nums(e.directions, [1, 1, 0]);
    let d, p;
    if (e.name === 'boxrandom') {
      const max = nums(e.distancemax, [256, 256, 0]), min = nums(e.distancemin, [0, 0, 0]);
      p = [0, 1, 2].map((i) => (Math.random() < 0.5 ? -1 : 1) * rnd(min[i] || 0, max[i] || 0) * (dir[i] ?? 0));
      d = p;
    } else {
      const a = Math.random() * Math.PI * 2, z = rnd(-1, 1), r = Math.sqrt(1 - z * z);
      d = dir[2] ? [r * Math.cos(a), r * Math.sin(a), z] : [Math.cos(a), Math.sin(a), 0];
      const s = nums(e.sign, [0, 0, 0]);
      d = d.map((v, i) => (s[i] ? Math.abs(v) * Math.sign(s[i]) : v));
      const dist = rnd(num(e.distancemin, 0), num(e.distancemax, 256));
      p = d.map((v, i) => v * dist * (dir[i] ?? 0));
    }
    const len = Math.hypot(...d) || 1, speed = rnd(num(e.speedmin, 0), num(e.speedmax, 0));
    const cp = this.cps[num(e.controlpoint, 0)];
    const q = {
      p: p.map((v, i) => v + origin[i] + (cp ? cp.pos[i] || 0 : 0)), v: d.map((v, i) => (v / len) * speed * (dir[i] ? 1 : 0)),
      life: 1, age: 0, size: 20, color: [1, 1, 1], alpha: 1, rot: [0, 0, 0], av: [0, 0, 0], seed: Math.random(), trail: null,
    };
    for (const i of this.init) this.initialize(q, i);
    q.life = Math.max(0.02, q.life * num(this.o.lifetime, 1));
    q.size *= num(this.o.size, 1);
    q.alpha *= num(this.o.alpha, 1);
    const c = this.o.colorn !== undefined ? nums(this.o.colorn) : this.o.color !== undefined ? nums(this.o.color).map((v) => v / 255) : null;
    if (c) q.color = q.color.map((v, i) => v * c[i]);
    const b = num(this.o.brightness, 1);
    if (b !== 1) q.color = q.color.map((v) => v * b);
    q.frame = Math.floor(Math.random() * 1e6);
    return q;
  }

  initialize(q, i) {
    switch (i.name) {
      case 'lifetimerandom': q.life = pick(i, 0, 1); break;
      case 'sizerandom': q.size = pick(i, 0, 20); break;
      case 'alpharandom': q.alpha = pick(i, 0.05, 1); break;
      case 'colorrandom': { const a = nums(i.min, [0, 0, 0]), b = nums(i.max, [255, 255, 255]), t = Math.random(); q.color = a.map((v, k) => (v + (b[k] - v) * t) / 255); break; }
      case 'velocityrandom': { const v = pick3(i, [-32, -32, 0], [32, 32, 0]); q.v = q.v.map((x, k) => x + v[k]); break; }
      case 'rotationrandom': q.rot = pick3(i, [0, 0, 0], [0, 0, Math.PI * 2]); break;
      case 'angularvelocityrandom': q.av = pick3(i, [0, 0, -5], [0, 0, 5]); break;
      case 'turbulentvelocityrandom': {
        const s = rnd(num(i.speedmin, 100), num(i.speedmax, 250)), t = this.time * num(i.timescale, 1) + q.seed * num(i.scale, 1) * 10 + rnd(num(i.phasemin, 0), num(i.phasemax, 0.1));
        const a = Math.PI / 2 + num(i.offset, 0) + Math.sin(t) * Math.PI * Math.min(1, num(i.scale, 1));
        q.v[0] += Math.cos(a) * s; q.v[1] += Math.sin(a) * s; break;
      }
      case 'positionoffsetrandom': { const d = num(i.distance, 0) * (this.bolt ? 0.22 : 1); q.p[0] += rnd(-d, d); q.p[1] += rnd(-d, d); break; }
      case 'mapsequencebetweencontrolpoints': {
        const n = Math.max(2, num(i.count, num((this.emitters[0] || {}).maxtoemitperperiod, 32))), a = this.cps[num(i.controlpointstart, 0)], b = this.cps[num(i.controlpointend, 1)];
        if (a && b) { q.first = this.sequence % n === 0; const t = (this.sequence++ % n) / (n - 1); q.p = q.p.map((v, k) => v + (a.pos[k] || 0) + ((b.pos[k] || 0) - (a.pos[k] || 0)) * t); }
        break;
      }
      case 'mapsequencearoundcontrolpoint': { const n = num(i.count, 1), a = ((this.sequence++ % n) / n) * Math.PI * 2, v = pick3({ min: i.speedmin, max: i.speedmax }, [0, 0, 0], [0, 0, 0]); q.v[0] += Math.cos(a) * v[0] - Math.sin(a) * v[1]; q.v[1] += Math.sin(a) * v[0] + Math.cos(a) * v[1]; break; }
      default: break;
    }
  }

  step(dt, env) {
    if (!this.started) {
      this.started = true;
      const pre = Math.min(num(this.def.starttime, 0), 20);
      for (let t = 0; t < pre; t += 1 / 15) this.simulate(1 / 15, env);
    }
    this.simulate(dt, env);
  }

  simulate(dt, env) {
    dt *= num(this.o.speed, 1);
    this.time += dt;
    this.cps.forEach((c) => { if (num(c.flags, 0) & 1 && env.pointer) c.pos = [env.pointer[0], env.pointer[1], 0]; });
    const rate = num(this.o.rate, 1);
    this.emitters.forEach((e, n) => {
      let add = 0;
      if (num(e.duration, 0) > 0 && this.time > num(e.duration, 0)) return;
      if (this.time < num(e.delay, 0)) return;
      if (e.instantaneous && !this.burst.has(n)) { this.burst.add(n); add += num(e.instantaneous, 0); }
      const per = (this.period[n] ||= { left: 0, wait: 0, count: 0 });
      const periodic = num(e.maxperiodicduration, 0) > 0 && num(e.maxtoemitperperiod, 0) > 0;
      if (periodic) { // short bursts with pauses in between
        if (per.wait > 0) { per.wait -= dt; return; }
        if (per.left <= 0) { per.left = rnd(num(e.minperiodicduration, 0), num(e.maxperiodicduration, 1)); per.count = 0; }
        per.left -= dt;
      }
      let r = num(e.rate, 5) * rate;
      if (num(e.audioprocessingmode, 0) && env.audio) r *= env.audio(num(e.audioprocessingfrequencystart, 0), num(e.audioprocessingfrequencyend, 15)) ** num(e.audioprocessingexponent, 1);
      this.carry[n] = Math.min((this.carry[n] || 0) + r * dt, this.max);
      add += Math.floor(this.carry[n]); this.carry[n] %= 1;
      if (periodic) { add = Math.min(add, num(e.maxtoemitperperiod, 1) - per.count); per.count += Math.max(0, add); if (per.left <= 0 || per.count >= num(e.maxtoemitperperiod, 1)) { per.left = 0; per.wait = rnd(num(e.minperiodicdelay, 0), num(e.maxperiodicdelay, 1)); } }
      while (add-- > 0 && this.items.length < this.max) this.items.push(this.spawn(e));
    });
    let w = 0;
    for (const q of this.items) {
      q.age += dt;
      if (q.age >= q.life) continue;
      this.operate(q, dt);
      if (!q.dead) this.items[w++] = q;
    }
    this.items.length = w;
  }

  operate(q, dt) {
    const t = q.age / q.life;
    q.a = q.alpha; q.s = q.size; q.c = q.color; q.off = null;
    for (const o of this.ops) {
      switch (o.name) {
        case 'movement': {
          const g = nums(o.gravity, [0, 0, 0]), drag = Math.max(0, 1 - num(o.drag, 0) * dt);
          for (let k = 0; k < 3; k++) { q.v[k] = (q.v[k] + (g[k] || 0) * dt) * drag; q.p[k] += q.v[k] * dt; }
          break;
        }
        case 'angularmovement': {
          const f = nums(o.force, [0, 0, 0]), drag = Math.max(0, 1 - num(o.drag, 0) * dt);
          for (let k = 0; k < 3; k++) { q.av[k] = (q.av[k] + (f[k] || 0) * dt) * drag; q.rot[k] += q.av[k] * dt; }
          break;
        }
        case 'alphafade': {
          const i = num(o.fadeintime, 0.5), e = num(o.fadeouttime, 0.5);
          if (t < i) q.a *= t / i; else if (t > e) q.a *= Math.max(0, 1 - (t - e) / (1 - e || 1));
          break;
        }
        case 'sizechange': q.s *= num(o.startvalue, 1) + (num(o.endvalue, 0) - num(o.startvalue, 1)) * ramp(t, num(o.starttime, 0), num(o.endtime, 1)); break;
        case 'alphachange': q.a *= num(o.startvalue, 1) + (num(o.endvalue, 0) - num(o.startvalue, 1)) * ramp(t, num(o.starttime, 0), num(o.endtime, 1)); break;
        case 'colorchange': { const a = nums(o.startvalue, [1, 1, 1]), b = nums(o.endvalue, [1, 1, 1]), k = ramp(t, num(o.starttime, 0), num(o.endtime, 1)); q.c = q.c.map((v, i) => v * (a[i] + (b[i] - a[i]) * k)); break; }
        case 'oscillatealpha': case 'oscillatesize': {
          const f = num(o.frequencymin, 0) + (num(o.frequencymax, 10) - num(o.frequencymin, 0)) * q.seed;
          const lo = num(o.scalemin, o.name === 'oscillatesize' ? 0.8 : 0), hi = num(o.scalemax, o.name === 'oscillatesize' ? 1.2 : 1);
          const k = lo + (hi - lo) * (Math.sin(q.age * f + q.seed * 6.283) * 0.5 + 0.5);
          if (o.name === 'oscillatealpha') q.a *= k; else q.s *= k;
          break;
        }
        case 'oscillateposition': {
          const m = nums(o.mask, [1, 1, 0]), f = num(o.frequencymin, 0) + (num(o.frequencymax, 5) - num(o.frequencymin, 0)) * q.seed, s = num(o.scalemin, 0) + (num(o.scalemax, 10) - num(o.scalemin, 0)) * ((q.seed * 7.13) % 1);
          q.off = q.off || [0, 0, 0];
          for (let k = 0; k < 3; k++) q.off[k] += Math.sin(q.age * f + (q.seed * 17 + k * 2.1)) * s * (m[k] || 0);
          break;
        }
        case 'turbulence': {
          const s = num(o.scale, 0.01), m = nums(o.mask, [1, 1, 0]), v = num(o.speedmin, 500) + (num(o.speedmax, 1000) - num(o.speedmin, 500)) * q.seed;
          const f = flow(q.p[0] * s * 2, q.p[1] * s * 2, this.time * num(o.timescale, 1) * 0.1 + q.seed * num(o.phasemax, 0));
          q.v[0] += f[0] * v * dt * (m[0] || 0); q.v[1] += f[1] * v * dt * (m[1] || 0);
          break;
        }
        case 'controlpointattract': {
          const c = this.cps[num(o.controlpoint, 0)]; if (!c) break;
          const org = nums(o.origin, [0, 0, 0]), d = [0, 1].map((k) => c.pos[k] + org[k] - q.p[k]), l = Math.hypot(...d);
          if (l > 0.01 && l < num(o.threshold, 512)) { const f = (num(o.scale, 512) * dt) / l; q.v[0] += d[0] * f; q.v[1] += d[1] * f; }
          break;
        }
        case 'vortex': {
          const c = this.cps[num(o.controlpoint, 0)], org = nums(o.offset, [0, 0, 0]), x = q.p[0] - org[0] - (c ? c.pos[0] : 0), y = q.p[1] - org[1] - (c ? c.pos[1] : 0), l = Math.hypot(x, y) || 1;
          const a = num(o.distanceinner, 500), b = num(o.distanceouter, 650), v = num(o.speedinner, 2500) + (num(o.speedouter, 0) - num(o.speedinner, 2500)) * ramp(l, a, b);
          q.v[0] += (-y / l) * v * dt; q.v[1] += (x / l) * v * dt;
          break;
        }
        case 'reducemovementnearcontrolpoint': { const c = this.cps[num(o.controlpoint, 0)]; if (!c) break; const l = Math.hypot(q.p[0] - c.pos[0], q.p[1] - c.pos[1]); const r = num(o.reductioninner, 100) * (1 - ramp(l, num(o.distanceinner, 0), num(o.distanceouter, 100))); const k = Math.max(0, 1 - r * dt); q.v[0] *= k; q.v[1] *= k; break; }
        case 'capvelocity': { const l = Math.hypot(q.v[0], q.v[1]), m = num(o.maxspeed, 1000); if (l > m) { q.v[0] *= m / l; q.v[1] *= m / l; } break; }
        case 'collisionplane': { const n = nums(o.plane, [0, 1, 0]); if (o.collisionbehavior === 'delete' && n[0] * q.p[0] + n[1] * q.p[1] + (n[2] || 0) * q.p[2] < num(o.distance, 0)) q.dead = true; break; }
        default: break;
      }
    }
    if (this.renderer.name === 'ropetrail') {
      q.trail = q.trail || [];
      q.trail.unshift([q.p[0], q.p[1], q.age]);
      const keep = num(this.renderer.length, 0.05);
      while (q.trail.length > 2 && q.age - q.trail[q.trail.length - 1][2] > keep) q.trail.pop();
    }
  }

  /** Writes quads as x,y,u,v,u2,v2,blend,r,g,b,a (11 floats a vertex, 6 vertices a quad). */
  build() {
    const r = this.renderer.name, tex = this.texture;
    let quads = this.items.length;
    if (r === 'ropetrail') quads = this.items.reduce((n, q) => n + Math.max(0, (q.trail ? q.trail.length : 0) - 1), 0);
    if (r === 'rope') quads = Math.max(0, this.items.length - 1);
    const size = quads * 66;
    if (this.data.length < size) this.data = new Float32Array(Math.max(size, this.data.length * 2));
    const d = this.data; let o = 0;
    const put = (x, y, u, v, u2, v2, b, c, a) => { d[o++] = x; d[o++] = y; d[o++] = u; d[o++] = v; d[o++] = u2; d[o++] = v2; d[o++] = b; d[o++] = c[0]; d[o++] = c[1]; d[o++] = c[2]; d[o++] = a; };
    const quad = (p, uv, uv2, b, c, a0, a1 = a0) => {
      for (const i of [0, 1, 2, 0, 2, 3]) { const u = i === 1 || i === 2 ? uv[2] : uv[0], v = i > 1 ? uv[3] : uv[1], u2 = i === 1 || i === 2 ? uv2[2] : uv2[0], v2 = i > 1 ? uv2[3] : uv2[1]; put(p[i][0], p[i][1], u, v, u2, v2, b, c, i > 1 ? a1 : a0); }
    };
    const full = tex ? [0, 0, tex.imageWidth / tex.width, tex.imageHeight / tex.height] : [0, 0, 1, 1];
    const frames = tex && tex.frames && tex.frames.length > 1 ? tex.frames : null;
    const rect = (i) => { const f = frames[i]; return [f.x / tex.width, f.y / tex.height, (f.x + f.w) / tex.width, (f.y + f.h) / tex.height]; };
    const ratio = frames ? Math.abs(frames[0].h / frames[0].w) : tex ? tex.imageHeight / tex.imageWidth : 1;

    if (r === 'rope') {
      for (let i = 0; i + 1 < this.items.length; i++) {
        if (this.items[i + 1].first) continue;
        const a = this.items[i], b = this.items[i + 1], dx = b.p[0] - a.p[0], dy = b.p[1] - a.p[1], l = Math.hypot(dx, dy) || 1, nx = (-dy / l) * 0.5, ny = (dx / l) * 0.5;
        const v0 = i / (this.items.length - 1), v1 = (i + 1) / (this.items.length - 1);
        quad([[a.p[0] - nx * a.s, a.p[1] - ny * a.s], [a.p[0] + nx * a.s, a.p[1] + ny * a.s], [b.p[0] + nx * b.s, b.p[1] + ny * b.s], [b.p[0] - nx * b.s, b.p[1] - ny * b.s]], [0, v0, full[2], v1 * full[3]], [0, 0, 0, 0], 0, a.c, a.a, b.a);
      }
      return o / 11;
    }
    for (const q of this.items) {
      if (r === 'ropetrail') {
        const t = q.trail; if (!t) continue;
        for (let i = 0; i + 1 < t.length; i++) {
          const a = t[i], b = t[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, h = q.s / 2, nx = (-dy / l) * h, ny = (dx / l) * h, f = 1 - i / (t.length - 1), g = 1 - (i + 1) / (t.length - 1);
          quad([[a[0] - nx, a[1] - ny], [a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny]], [0, (1 - f) * full[3], full[2], (1 - g) * full[3]], [0, 0, 0, 0], 0, q.c, q.a * f, q.a * g);
        }
        continue;
      }
      let uv = full, uv2 = full, blend = 0;
      if (frames) {
        if (this.def.animationmode === 'randomframe') uv = uv2 = rect(q.frame % frames.length);
        else { const x = (q.age / q.life) * frames.length * num(this.def.sequencemultiplier, 1), i = Math.floor(x); uv = rect(i % frames.length); uv2 = rect((i + 1) % frames.length); blend = x - i; }
      }
      const x = q.p[0] + (q.off ? q.off[0] : 0), y = q.p[1] + (q.off ? q.off[1] : 0);
      let rx, ry, ux, uy;
      if (r === 'spritetrail') {
        const l = Math.hypot(q.v[0], q.v[1]) || 1, len = Math.max(num(this.renderer.minlength, 0), Math.min(l * num(this.renderer.length, 0.05), num(this.renderer.maxlength, 10)));
        ux = (q.v[0] / l) * q.s * len * 0.5 * ratio; uy = (q.v[1] / l) * q.s * len * 0.5 * ratio; rx = (q.v[1] / l) * q.s * 0.5; ry = (-q.v[0] / l) * q.s * 0.5;
      } else {
        const c = Math.cos(q.rot[2]), s = Math.sin(q.rot[2]), h = q.s / 2, fx = Math.cos(q.rot[1]), fy = Math.cos(q.rot[0]);
        rx = c * h * fx; ry = s * h * fx; ux = -s * h * ratio * fy; uy = c * h * ratio * fy;
      }
      quad([[x - rx + ux, y - ry + uy], [x + rx + ux, y + ry + uy], [x + rx - ux, y + ry - uy], [x - rx - ux, y - ry - uy]], uv, uv2, blend, q.c, q.a);
    }
    return o / 11;
  }
}
