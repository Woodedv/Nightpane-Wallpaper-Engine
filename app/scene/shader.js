// Translates the GLSL/HLSL-flavoured shader dialect used by scene wallpapers into GLSL ES 3.00.
//
// Scene shaders are written against a lenient compiler: ints mix with floats, vectors are silently truncated,
// scalars are promoted to vectors. WebGL allows none of that, so this is a small typed compiler front end:
// preprocess -> tokenize -> parse -> infer types, inserting explicit conversions -> print.

const TYPE_ALIASES = {
  float2: 'vec2', float3: 'vec3', float4: 'vec4', half: 'float', half2: 'vec2', half3: 'vec3', half4: 'vec4',
  int2: 'ivec2', int3: 'ivec3', int4: 'ivec4', uint2: 'uvec2', uint3: 'uvec3', uint4: 'uvec4',
  bool2: 'bvec2', bool3: 'bvec3', bool4: 'bvec4', double: 'float',
  float2x2: 'mat2', float3x3: 'mat3', float4x4: 'mat4', mat2x2: 'mat2', mat3x3: 'mat3', mat4x4: 'mat4',
};
const TYPES = new Set(['void', 'float', 'int', 'uint', 'bool', 'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4',
  'uvec2', 'uvec3', 'uvec4', 'bvec2', 'bvec3', 'bvec4', 'mat2', 'mat3', 'mat4', 'mat4x3', 'mat3x4', 'mat2x3', 'mat3x2', 'mat2x4', 'mat4x2',
  'sampler2D', 'sampler2DComparison', ...Object.keys(TYPE_ALIASES)]);
const QUALIFIERS = new Set(['const', 'uniform', 'varying', 'attribute', 'in', 'out', 'inout', 'static', 'highp', 'mediump', 'lowp', 'flat', 'precise']);

const isFloatBase = (t) => t === 'float' || /^vec/.test(t);
const dims = (t) => (/vec(\d)$/.test(t) ? +t.slice(-1) : /^(float|int|uint|bool)$/.test(t) ? 1 : 0);
const base = (t) => (t === 'float' || /^vec/.test(t) ? 'float' : t === 'int' || /^ivec/.test(t) ? 'int' : t === 'uint' || /^uvec/.test(t) ? 'uint' : t === 'bool' || /^bvec/.test(t) ? 'bool' : null);
const make = (b, n) => (n === 1 ? b : ({ float: 'vec', int: 'ivec', uint: 'uvec', bool: 'bvec' })[b] + n);
const isMat = (t) => typeof t === 'string' && t.startsWith('mat');
const matShape = (t) => { const m = /^mat(\d)(?:x(\d))?$/.exec(t); return [+m[1], +(m[2] || m[1])]; }; // [columns, rows]

// ---------- preprocessor ----------

const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|0[xX][0-9a-fA-F]+[uU]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fFuUhH]?|[A-Za-z_]\w*|<<=|>>=|\+\+|--|&&|\|\||\^\^|[<>=!+\-*\/%&|^]=|<<|>>|##|[^\s]/g;

function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(TOKEN)) {
    const s = m[0];
    if (/^\s/.test(s) || s.startsWith('//') || s.startsWith('/*')) continue;
    out.push(s);
  }
  return out;
}

const isIdent = (t) => /^[A-Za-z_]\w*$/.test(t);

class Preprocessor {
  constructor(defines) {
    this.macros = new Map();
    for (const k in defines) this.macros.set(k, { body: tokenize(String(defines[k])) });
  }

  expand(tokens, hidden = new Set(), inCondition = false) {
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (inCondition && t === 'defined') {
        let name;
        if (tokens[i + 1] === '(') { name = tokens[i + 2]; i += 3; } else { name = tokens[i + 1]; i += 1; }
        out.push(this.macros.has(name) ? '1' : '0');
        continue;
      }
      const m = isIdent(t) && !hidden.has(t) ? this.macros.get(t) : null;
      if (!m) { out.push(t); continue; }
      const inner = new Set(hidden).add(t);
      if (!m.params) { out.push(...this.expand(m.body, inner, inCondition)); continue; }
      if (tokens[i + 1] !== '(') { out.push(t); continue; }
      const args = [[]];
      let depth = 0, j = i + 1;
      for (; j < tokens.length; j++) {
        const a = tokens[j];
        if (a === '(' || a === '[') { if (depth++ === 0) continue; }
        if (a === ')' || a === ']') { if (--depth === 0) break; }
        if (a === ',' && depth === 1) args.push([]); else args[args.length - 1].push(a);
      }
      i = j;
      const expanded = args.map((a) => this.expand(a, hidden, inCondition));
      const body = [];
      for (const b of m.body) {
        const p = m.params.indexOf(b);
        if (p >= 0) body.push(...(expanded[p] || [])); else body.push(b);
      }
      for (let k = 1; k < body.length - 1; k++) if (body[k] === '##') body.splice(k - 1, 3, body[k - 1] + body[k + 1]);
      out.push(...this.expand(body, inner, inCondition));
    }
    return out;
  }

  condition(text) {
    const tokens = this.expand(tokenize(text), new Set(), true);
    let p = 0;
    const peek = () => tokens[p];
    const PREC = [['||'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
    const unary = () => {
      const t = tokens[p++];
      if (t === '!') return unary() ? 0 : 1;
      if (t === '-') return -unary();
      if (t === '+') return unary();
      if (t === '(') { const v = level(0); p++; return v; }
      if (t === undefined) return 0;
      const n = parseFloat(t);
      return Number.isNaN(n) ? 0 : n; // unknown names are 0
    };
    const level = (l) => {
      if (l === PREC.length) return unary();
      let a = level(l + 1);
      while (PREC[l].includes(peek())) {
        const op = tokens[p++], b = level(l + 1);
        a = { '||': () => +(a || b ? 1 : 0), '&&': () => (a && b ? 1 : 0), '|': () => a | b, '^': () => a ^ b, '&': () => a & b,
          '==': () => +(a === b), '!=': () => +(a !== b), '<': () => +(a < b), '>': () => +(a > b), '<=': () => +(a <= b), '>=': () => +(a >= b),
          '<<': () => a << b, '>>': () => a >> b, '+': () => a + b, '-': () => a - b, '*': () => a * b, '/': () => (b ? Math.trunc(a / b) : 0), '%': () => (b ? a % b : 0) }[op]();
      }
      return a;
    };
    return !!level(0);
  }

  run(source) {
    const lines = source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\\\r?\n/g, ' ').split(/\r?\n/);
    const stack = []; // {active, taken, parent}
    let active = true;
    let pending = [];
    const out = [];
    const flush = () => { if (pending.length) { out.push(...this.expand(tokenize(pending.join('\n')))); pending = []; } };
    for (const line of lines) {
      const d = /^\s*#\s*(\w+)\s*(.*)$/.exec(line);
      if (!d) { if (active) pending.push(line); continue; }
      const rest = d[2].replace(/\/\/.*$/, '').trim();
      switch (d[1]) {
        case 'if': case 'ifdef': case 'ifndef': {
          flush();
          const v = active && (d[1] === 'if' ? this.condition(rest) : this.macros.has(rest.split(/\s/)[0]) === (d[1] === 'ifdef'));
          stack.push({ parent: active, taken: v });
          active = v;
          break;
        }
        case 'elif': {
          flush();
          const s = stack[stack.length - 1];
          if (!s) break;
          active = s.parent && !s.taken && this.condition(rest);
          s.taken = s.taken || active;
          break;
        }
        case 'else': { flush(); const s = stack[stack.length - 1]; if (s) { active = s.parent && !s.taken; s.taken = true; } break; }
        case 'endif': { flush(); const s = stack.pop(); if (s) active = s.parent; break; }
        case 'define': {
          if (!active) break;
          flush();
          const m = /^(\w+)(\(([^)]*)\))?\s*([\s\S]*)$/.exec(rest);
          if (m) this.macros.set(m[1], { params: m[2] ? m[3].split(',').map((s) => s.trim()).filter(Boolean) : null, body: tokenize(m[4]) });
          break;
        }
        case 'undef': if (active) { flush(); this.macros.delete(rest); } break;
        default: break; // #require, #extension, #version, #pragma
      }
    }
    flush();
    return out;
  }
}

// ---------- parser ----------

class Parser {
  constructor(tokens) { this.t = tokens; this.p = 0; this.structs = new Set(); }
  peek(o = 0) { return this.t[this.p + o]; }
  next() { return this.t[this.p++]; }
  eat(x) { if (this.t[this.p] === x) { this.p++; return true; } return false; }
  expect(x) { if (!this.eat(x)) throw new Error(`expected "${x}" but found "${this.t.slice(this.p - 4, this.p + 4).join(' ')}"`); }
  isType(t) { return TYPES.has(t) || this.structs.has(t); }
  type() { const t = this.next(); return TYPE_ALIASES[t] || t; }

  program() {
    const out = [];
    while (this.p < this.t.length) {
      if (this.eat(';')) continue;
      if (this.peek() === 'precision') { while (this.next() !== ';'); continue; }
      if (this.peek() === 'struct') { out.push(this.struct()); continue; }
      const quals = this.quals();
      if (!this.isType(this.peek())) throw new Error(`unexpected "${this.t.slice(this.p, this.p + 5).join(' ')}"`);
      const type = this.type();
      const name = this.next();
      if (this.peek() === '(') { const f = this.func(type, name); if (f) out.push(f); } else out.push(this.declRest(quals, type, name));
    }
    return out;
  }

  quals() { const q = []; while (QUALIFIERS.has(this.peek())) q.push(this.next()); return q; }

  struct() {
    this.next();
    const name = this.next();
    this.structs.add(name);
    this.expect('{');
    const fields = [];
    while (!this.eat('}')) {
      this.quals();
      const type = this.type();
      do { const n = this.next(); let arr = null; if (this.eat('[')) { arr = this.expr(); this.expect(']'); } fields.push({ type, name: n, arr }); } while (this.eat(','));
      this.expect(';');
    }
    this.eat(';');
    return { k: 'struct', name, fields };
  }

  func(type, name) {
    this.expect('(');
    const params = [];
    if (!this.eat(')')) {
      do {
        const quals = this.quals();
        if (this.peek() === 'void') { this.next(); break; }
        const t = this.type();
        const n = isIdent(this.peek()) ? this.next() : `unused${params.length}`;
        let arr = null;
        if (this.eat('[')) { arr = this.expr(); this.expect(']'); }
        params.push({ quals, type: t, name: n, arr });
      } while (this.eat(','));
      this.expect(')');
    }
    if (this.eat(';')) return null; // prototype: definitions are sorted out when printing
    return { k: 'func', type, name, params, body: this.block() };
  }

  declRest(quals, type, first) {
    const vars = [];
    let name = first;
    for (;;) {
      let arr = null, init = null;
      if (quals.includes('varying') && this.eat('.')) this.next(); // stray swizzle after the name
      if (this.eat('[')) { arr = this.peek() === ']' ? { k: 'auto' } : this.expr(); this.expect(']'); }
      if (this.eat('=')) init = this.peek() === '{' ? this.initList() : this.assign();
      vars.push({ name, arr, init });
      if (!this.eat(',')) break;
      name = this.next();
    }
    this.expect(';');
    return { k: 'decl', quals, type, vars };
  }

  initList() {
    this.expect('{');
    const items = [];
    while (!this.eat('}')) { items.push(this.peek() === '{' ? this.initList() : this.assign()); this.eat(','); }
    return { k: 'list', items };
  }

  block() { this.expect('{'); const body = []; while (!this.eat('}')) { if (this.p >= this.t.length) throw new Error('unexpected end of shader'); body.push(this.stmt()); } return { k: 'block', body }; }

  isDecl() {
    let o = 0;
    while (QUALIFIERS.has(this.peek(o))) o++;
    return this.isType(this.peek(o)) && isIdent(this.peek(o + 1) || '');
  }

  decl() { const quals = this.quals(); const type = this.type(); return this.declRest(quals, type, this.next()); }

  stmt() {
    const t = this.peek();
    if (t === '{') return this.block();
    if (this.eat(';')) return { k: 'block', body: [] };
    // HLSL attributes such as [loop] or [unroll]
    if (t === '[') { while (this.next() !== ']'); return this.stmt(); }
    if (t === 'if') {
      this.next(); this.expect('('); const c = this.expr(); this.expect(')');
      const a = this.stmt(); const b = this.eat('else') ? this.stmt() : null;
      return { k: 'if', c, a, b };
    }
    if (t === 'for') {
      this.next(); this.expect('(');
      const init = this.eat(';') ? null : this.isDecl() ? this.decl() : this.exprStmt();
      const c = this.peek() === ';' ? null : this.expr(); this.expect(';');
      const step = this.peek() === ')' ? null : this.expr(); this.expect(')');
      return { k: 'for', init, c, step, body: this.stmt() };
    }
    if (t === 'while') { this.next(); this.expect('('); const c = this.expr(); this.expect(')'); return { k: 'while', c, body: this.stmt() }; }
    if (t === 'do') { this.next(); const body = this.stmt(); this.expect('while'); this.expect('('); const c = this.expr(); this.expect(')'); this.expect(';'); return { k: 'do', c, body }; }
    if (t === 'return') { this.next(); const e = this.peek() === ';' ? null : this.expr(); this.expect(';'); return { k: 'return', e }; }
    if (t === 'break' || t === 'continue' || t === 'discard') { this.next(); this.expect(';'); return { k: 'jump', t }; }
    if (this.isDecl()) return this.decl();
    return this.exprStmt();
  }

  exprStmt() { const e = this.expr(); this.expect(';'); return { k: 'expr', e }; }
  expr() { let e = this.assign(); while (this.eat(',')) e = { k: 'comma', a: e, b: this.assign() }; return e; }

  assign() {
    const a = this.ternary();
    const op = this.peek();
    if (['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='].includes(op)) { this.next(); return { k: 'assign', op, a, b: this.assign() }; }
    return a;
  }

  ternary() {
    const c = this.binary(0);
    if (!this.eat('?')) return c;
    const a = this.assign(); this.expect(':');
    return { k: 'cond', c, a, b: this.assign() };
  }

  binary(l) {
    const L = [['||'], ['^^'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
    if (l === L.length) return this.unary();
    let a = this.binary(l + 1);
    while (L[l].includes(this.peek())) { const op = this.next(); a = { k: 'bin', op, a, b: this.binary(l + 1) }; }
    return a;
  }

  unary() {
    const t = this.peek();
    if (['-', '+', '!', '~', '++', '--'].includes(t)) { this.next(); return { k: 'un', op: t, e: this.unary() }; }
    if (t === '(' && this.isType(this.peek(1)) && this.peek(2) === ')') { // C-style cast
      this.next(); const type = this.type(); this.next();
      return { k: 'cast', type, e: this.unary() };
    }
    return this.postfix();
  }

  postfix() {
    let e = this.primary();
    for (;;) {
      if (this.eat('.')) e = { k: 'member', e, name: this.next() };
      else if (this.eat('[')) { const i = this.expr(); this.expect(']'); e = { k: 'index', e, i }; } else if (this.peek() === '++' || this.peek() === '--') e = { k: 'post', op: this.next(), e };
      else return e;
    }
  }

  primary() {
    const t = this.next();
    if (t === undefined) throw new Error('unexpected end of shader');
    if (t === '(') { const e = this.expr(); this.expect(')'); return { k: 'paren', e }; }
    if (/^[\d.]/.test(t)) return { k: 'num', v: t };
    if (t === 'true' || t === 'false') return { k: 'bool', v: t };
    if (!isIdent(t)) throw new Error(`unexpected "${t}" near "${this.t.slice(Math.max(0, this.p - 6), this.p + 4).join(' ')}"`);
    if (this.peek() === '[' && this.isType(t) && this.peek(2) === ']') { this.p += 3; return { k: 'arrayctor', type: TYPE_ALIASES[t] || t, args: this.args() }; }
    if (this.peek() === '(') return { k: 'call', name: TYPE_ALIASES[t] || t, args: this.args() };
    return { k: 'id', name: t };
  }

  args() { this.expect('('); const a = []; if (this.eat(')')) return a; do a.push(this.assign()); while (this.eat(',')); this.expect(')'); return a; }
}

// ---------- typed printer ----------

const RENAME = { saturate: 'saturate', lerp: 'mix', frac: 'fract', atan2: 'atan', ddx: 'dFdx', ddy: 'dFdy', rsqrt: 'inversesqrt', texture2D: 'texSample2D', texture2DLod: 'texSample2DLod', textureLod: 'texSample2DLod', texture: 'texSample2D', tex2D: 'texSample2D' };
const COMPONENTWISE = new Set(['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'pow', 'exp', 'log', 'exp2', 'log2', 'sqrt', 'inversesqrt', 'abs', 'sign', 'floor', 'ceil', 'round', 'trunc', 'fract', 'mod', 'fmod', 'min', 'max', 'clamp', 'mix', 'step', 'smoothstep', 'radians', 'degrees', 'dFdx', 'dFdy', 'fwidth', 'saturate', 'log10', 'roundEven']);
const KEEP_INT = new Set(['abs', 'sign', 'min', 'max', 'clamp']);

class Printer {
  constructor(ast, stage, shared) {
    this.ast = ast; this.stage = stage; this.shared = shared;
    this.globals = new Map(); this.funcs = new Map(); this.structs = new Map();
    this.scopes = []; this.locals = new Map(); this.lateInit = []; this.written = new Set();
    this.varyings = new Map(); this.uniforms = new Map(); this.attributes = new Map();
    this.ret = 'void';
  }

  lookup(n) {
    for (let i = this.scopes.length - 1; i >= 0; i--) if (this.scopes[i].has(n)) return this.scopes[i].get(n);
    return this.globals.get(n);
  }

  name(n) { return /^(g_|a_|v_|gl_)/.test(n) ? (n.startsWith('gl_') ? n : n.replace(/__+/g, '_')) : 'n' + n.replace(/__+/g, '_'); }

  collect() {
    for (const n of this.ast) {
      if (n.k === 'struct') this.structs.set(n.name, new Map(n.fields.map((f) => [f.name, { type: f.type, arr: !!f.arr }])));
      if (n.k === 'func') { if (!this.funcs.has(n.name)) this.funcs.set(n.name, []); this.funcs.get(n.name).push(n); }
      if (n.k === 'decl') {
        for (const v of n.vars) {
          const kind = ['uniform', 'varying', 'attribute'].find((q) => n.quals.includes(q));
          const info = { type: n.type, arr: !!v.arr, size: v.arr, kind };
          this.globals.set(v.name, info);
          if (kind === 'varying') this.varyings.set(v.name, info);
          if (kind === 'uniform') this.uniforms.set(v.name, info);
          if (kind === 'attribute') this.attributes.set(v.name, info);
        }
      }
    }
    this.globals.set('gl_Position', { type: 'vec4' });
    this.globals.set('gl_FragColor', { type: 'vec4' });
    this.globals.set('gl_FragCoord', { type: 'vec4' });
    this.globals.set('gl_FrontFacing', { type: 'bool' });
    this.globals.set('gl_VertexID', { type: 'int' });
    // Which inputs does the shader write to? Those need a local copy.
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      if (x.k === 'assign' || x.k === 'post' || (x.k === 'un' && (x.op === '++' || x.op === '--'))) {
        let r = x.k === 'assign' ? x.a : x.e;
        while (r && (r.k === 'member' || r.k === 'index' || r.k === 'paren')) r = r.e;
        if (r && r.k === 'id') this.written.add(r.name);
      }
      if (x.k === 'call' && this.funcs.has(x.name)) {
        const f = this.funcs.get(x.name).find((g) => g.params.length === x.args.length);
        if (f) f.params.forEach((p, i) => { if (p.quals.includes('out') || p.quals.includes('inout')) { let r = x.args[i]; while (r && (r.k === 'member' || r.k === 'index' || r.k === 'paren')) r = r.e; if (r && r.k === 'id') this.written.add(r.name); } });
      }
      for (const key in x) if (key !== 'k') walk(x[key]);
    };
    walk(this.ast);
  }

  // Convert printed code of type `from` to type `to`.
  to(e, to) {
    const { s, t } = e;
    if (t === to || !t || !to || e.arr) return s;
    const bf = base(t), bt = base(to), nf = dims(t), nt = dims(to);
    if (!bf || !bt) {
      if (isMat(t) && isMat(to)) return `${to}(${s})`;
      return s;
    }
    if (nf === nt) {
      if (bt === 'float' && e.lit !== undefined) return /[.eE]/.test(e.lit) ? e.lit : e.lit + '.0';
      return `${to}(${s})`;
    }
    if (nf === 1) return bf === bt ? `${to}(${s})` : `${to}(${s})`;
    if (nt === 1) return this.to({ s: `${this.wrap(s)}.x`, t: bf }, to);
    if (nf > nt) return this.to({ s: `${this.wrap(s)}.${'xyzw'.slice(0, nt)}`, t: make(bf, nt) }, to);
    return `${to}(${s}${', 0.0'.repeat(nt - nf)})`;
  }

  wrap(s) { return /^[\w.]+$|^[\w]+\([^()]*\)$|^\(.*\)$/.test(s) && !/^\(.*\).*\(.*\)$/.test(s) ? s : `(${s})`; }

  unify(list, forceFloat) {
    let b = 'int', n = 1, vec = [];
    for (const e of list) {
      const eb = base(e.t);
      if (!eb) return null;
      if (eb === 'float') b = 'float'; else if (eb === 'uint' && b === 'int') b = 'uint';
      if (dims(e.t) > 1) vec.push(dims(e.t));
    }
    if (vec.length) n = Math.min(...vec);
    if (forceFloat) b = 'float';
    // plain int literals next to a uint stay valid through conversion
    return make(b, n);
  }

  bool(e) {
    const r = this.expr(e);
    if (r.t === 'bool') return r.s;
    const b = base(r.t);
    const s = dims(r.t) > 1 ? this.wrap(r.s) + '.x' : r.s;
    return `(${s} != ${b === 'float' ? '0.0' : b === 'uint' ? '0u' : '0'})`;
  }

  numeric(r) { return base(r.t) === 'bool' ? { s: this.to(r, make('float', dims(r.t))), t: make('float', dims(r.t)) } : r; }

  expr(e) {
    switch (e.k) {
      case 'num': {
        let v = e.v;
        if (/^0x/i.test(v)) return { s: v, t: /u$/i.test(v) ? 'uint' : 'int' };
        if (/u$/i.test(v)) return { s: v.toLowerCase(), t: 'uint' };
        const f = /[.eEfFhH]/.test(v);
        v = v.replace(/[fFhH]$/, '');
        if (f) { if (!/[.eE]/.test(v)) v += '.0'; return { s: v, t: 'float', lit: v }; }
        return { s: String(parseInt(v, 10)), t: 'int', lit: String(parseInt(v, 10)) };
      }
      case 'bool': return { s: e.v, t: 'bool' };
      case 'paren': { const r = this.expr(e.e); return r.lit !== undefined ? r : { ...r, s: `(${r.s})` }; }
      case 'id': {
        const v = this.lookup(e.name);
        if (!v) throw new Error(`unknown name "${e.name}"`);
        return { s: this.name(e.name), t: v.type, arr: v.arr };
      }
      case 'comma': { const a = this.expr(e.a), b = this.expr(e.b); return { s: `${a.s}, ${b.s}`, t: b.t }; }
      case 'cast': { const r = this.expr(e.e); return { s: `${e.type}(${r.t === e.type ? r.s : this.to(r, e.type)})`, t: e.type }; }
      case 'member': return this.member(e);
      case 'index': {
        const a = this.expr(e.e), i = this.expr(e.i);
        const idx = base(i.t) === 'int' || base(i.t) === 'uint' ? this.to(i, make(base(i.t), 1)) : `int(${this.to(i, 'float')})`;
        const t = a.arr ? a.t : isMat(a.t) ? make('float', matShape(a.t)[1]) : base(a.t);
        return { s: `${a.s}[${idx}]`, t };
      }
      case 'post': { const r = this.expr(e.e); return { s: `${r.s}${e.op}`, t: r.t }; }
      case 'un': {
        if (e.op === '!') return { s: `!${this.wrap(this.bool(e.e))}`, t: 'bool' };
        const r = e.op === '~' ? this.expr(e.e) : this.numeric(this.expr(e.e));
        if (r.lit !== undefined && e.op === '-') { const lit = r.lit.startsWith('-') ? r.lit.slice(1) : `-${r.lit}`; return { s: lit.startsWith('-') ? `(${lit})` : lit, t: r.t, lit }; }
        return { s: `${e.op}${e.op === '-' && r.s.startsWith('-') ? `(${r.s})` : this.wrapUnary(r.s)}`, t: r.t };
      }
      case 'cond': {
        const c = this.bool(e.c); let a = this.expr(e.a), b = this.expr(e.b);
        if (a.t === b.t) return { s: `(${c} ? ${a.s} : ${b.s})`, t: a.t };
        a = this.numeric(a); b = this.numeric(b);
        const t = this.unify([a, b]);
        if (!t) return { s: `(${c} ? ${a.s} : ${b.s})`, t: a.t };
        return { s: `(${c} ? ${this.to(a, t)} : ${this.to(b, t)})`, t };
      }
      case 'bin': return this.binary(e);
      case 'assign': return this.assignment(e);
      case 'call': return this.call(e);
      case 'arrayctor': return { s: `${e.type}[](${e.args.map((a) => this.to(this.expr(a), e.type)).join(', ')})`, t: e.type, arr: true };
      default: throw new Error(`cannot print ${e.k}`);
    }
  }

  wrapUnary(s) { return /^[\w.\[\]]+$/.test(s) || /^\w+\(.*\)$/.test(s) ? s : `(${s})`; }

  member(e) {
    const r = this.expr(e.e);
    if (this.structs.has(r.t)) { const f = this.structs.get(r.t).get(e.name); return { s: `${r.s}.${this.name(e.name)}`, t: f.type, arr: f.arr }; }
    const n = e.name.length;
    if (dims(r.t) === 1) return { s: n === 1 ? r.s : `${make(base(r.t), n)}(${r.s})`, t: make(base(r.t), n) };
    return { s: `${this.wrapUnary(r.s)}.${e.name}`, t: make(base(r.t), n) };
  }

  binary(e) {
    const { op } = e;
    if (op === '&&' || op === '||' || op === '^^') return { s: `(${this.bool(e.a)} ${op} ${this.bool(e.b)})`, t: 'bool' };
    const ra = this.expr(e.a), rb = this.expr(e.b);
    if ((op === '==' || op === '!=') && ra.t === rb.t) {
      return { s: `(${ra.s} ${op} ${rb.s})`, t: 'bool' };
    }
    const a = this.numeric(ra), b = this.numeric(rb);
    if (isMat(a.t) || isMat(b.t)) {
      if (isMat(a.t) && isMat(b.t)) return { s: op === '*' ? `matrixCompMult(${a.s}, ${b.s})` : `(${a.s} ${op} ${b.s})`, t: a.t };
      const m = isMat(a.t) ? a : b, o = isMat(a.t) ? b : a;
      if (dims(o.t) === 1) return { s: `(${m === a ? a.s : this.to(a, 'float')} ${op} ${m === b ? b.s : this.to(b, 'float')})`, t: m.t };
      const [c, r] = matShape(m.t);
      return m === a ? { s: `(${a.s} * ${this.to(b, make('float', c))})`, t: make('float', r) } : { s: `(${this.to(a, make('float', r))} * ${b.s})`, t: make('float', c) };
    }
    let t = this.unify([a, b]);
    if (!t) throw new Error(`cannot combine ${a.t} ${op} ${b.t}`);
    if (['<', '>', '<=', '>=', '==', '!='].includes(op)) {
      if (dims(t) > 1) {
        const fn = { '<': 'lessThan', '>': 'greaterThan', '<=': 'lessThanEqual', '>=': 'greaterThanEqual', '==': 'equal', '!=': 'notEqual' }[op];
        return { s: `${fn}(${this.to(a, t)}, ${this.to(b, t)})`, t: make('bool', dims(t)) };
      }
      return { s: `(${this.to(a, t)} ${op} ${this.to(b, t)})`, t: 'bool' };
    }
    if (op === '%' && base(t) === 'float') return { s: `n_fmod(${this.to(a, t)}, ${this.to(b, t)})`, t };
    // Keep scalar operands scalar: cheaper and shorter than widening them.
    const bt = base(t);
    const side = (r) => (dims(r.t) === 1 ? this.to(r, bt) : this.to(r, t));
    if (['&', '|', '^', '<<', '>>'].includes(op)) return { s: `(${side(a)} ${op} ${side(b)})`, t };
    return { s: `(${side(a)} ${op} ${side(b)})`, t };
  }

  assignment(e) {
    const a = this.expr(e.a), b = this.expr(e.b);
    if (a.arr) return { s: `${a.s} = ${b.s}`, t: a.t, arr: true };
    if (e.op === '=') return { s: `${a.s} = ${this.to(b, a.t)}`, t: a.t };
    const op = e.op.slice(0, -1);
    if (isMat(a.t)) return { s: `${a.s} ${e.op} ${isMat(b.t) ? b.s : this.to(b, 'float')}`, t: a.t };
    if (op === '%' && base(a.t) === 'float') return { s: `${a.s} = n_fmod(${a.s}, ${this.to(b, a.t)})`, t: a.t };
    // int *= float has to go through float
    if (base(a.t) !== 'float' && base(b.t) === 'float') return { s: `${a.s} = ${a.t}(${this.to(a, make('float', dims(a.t)))} ${op} ${this.to(b, make('float', dims(a.t)))})`, t: a.t };
    return { s: `${a.s} ${e.op} ${dims(b.t) === 1 ? this.to(b, base(a.t)) : this.to(b, a.t)}`, t: a.t };
  }

  call(e) {
    let name = e.name;
    const args = e.args.map((a) => this.expr(a));
    if (this.funcs.has(name)) return this.userCall(name, args);
    name = RENAME[name] || name;

    if (TYPES.has(name)) {
      if (args.length === 1 && dims(name) && dims(args[0].t)) return { s: args[0].t === name ? args[0].s : this.to(args[0], name), t: name };
      if (isMat(name) && args.length === 1 && isMat(args[0].t)) return { s: `${name}(${args[0].s})`, t: name };
      if (dims(name)) {
        // Drop components beyond what the vector holds.
        let left = dims(name); const out = [];
        for (const a of args) { if (left <= 0) break; const n = dims(a.t); if (n > left) { out.push(this.to(a, make(base(a.t), left))); left = 0; } else { out.push(a.s); left -= n; } }
        while (left-- > 0) out.push('0');
        return { s: `${name}(${out.join(', ')})`, t: name };
      }
      return { s: `${name}(${args.map((a) => a.s).join(', ')})`, t: name };
    }
    if (this.structs.has(name)) return { s: `${this.name(name)}(${args.map((a) => a.s).join(', ')})`, t: name };

    switch (name) {
      case 'CAST2': return { s: this.to(this.numeric(args[0]), 'vec2'), t: 'vec2' };
      case 'CAST3': return { s: this.to(this.numeric(args[0]), 'vec3'), t: 'vec3' };
      case 'CAST4': return { s: this.to(this.numeric(args[0]), 'vec4'), t: 'vec4' };
      case 'CASTF': return { s: this.to(args[0], 'float'), t: 'float' };
      case 'CASTI': return { s: `int(${args[0].s})`, t: 'int' };
      case 'CASTU': return { s: `uint(${args[0].s})`, t: 'uint' };
      case 'CAST2X2': return { s: `mat2(${args[0].s})`, t: 'mat2' };
      case 'CAST3X3': return { s: `mat3(${args[0].s})`, t: 'mat3' };
      case 'CAST4X4': return { s: `mat4(${args[0].s})`, t: 'mat4' };
      case 'mul': {
        const [a, b] = args;
        if (isMat(a.t) && isMat(b.t)) { const [, r] = matShape(b.t), [c] = matShape(a.t); return { s: `(${b.s} * ${a.s})`, t: r === c ? `mat${r}` : `mat${c}x${r}` }; }
        if (isMat(b.t)) { const [c, r] = matShape(b.t); return { s: `(${b.s} * ${this.to(a, make('float', c))})`, t: make('float', r) }; }
        if (isMat(a.t)) { const [c, r] = matShape(a.t); return { s: `(${this.to(b, make('float', r))} * ${a.s})`, t: make('float', c) }; }
        const t = this.unify([a, b], true);
        return { s: `(${this.to(a, t)} * ${this.to(b, t)})`, t };
      }
      case 'texSample2D': return { s: args.length > 2 ? `texture(${args[0].s}, ${this.to(args[1], 'vec2')}, ${this.to(args[2], 'float')})` : `texture(${args[0].s}, ${this.to(args[1], 'vec2')})`, t: 'vec4' };
      case 'texSample2DLod': return { s: `textureLod(${args[0].s}, ${this.to(args[1], 'vec2')}, ${this.to(args[2], 'float')})`, t: 'vec4' };
      case 'texLoad2D': case 'texelFetch': return { s: `texelFetch(${args[0].s}, ${this.to(args[1], 'ivec2')}, ${args[2] ? this.to(args[2], 'int') : '0'})`, t: 'vec4' };
      case 'textureSize': return { s: `textureSize(${args[0].s}, ${args[1] ? this.to(args[1], 'int') : '0'})`, t: 'ivec2' };
      case 'length': return { s: `length(${this.to(args[0], make('float', dims(args[0].t)))})`, t: 'float' };
      case 'normalize': { const t = make('float', dims(args[0].t)); return { s: `normalize(${this.to(args[0], t)})`, t }; }
      case 'dot': case 'distance': { const t = this.unify(args, true); return { s: `${name}(${this.to(args[0], t)}, ${this.to(args[1], t)})`, t: 'float' }; }
      case 'cross': return { s: `cross(${this.to(args[0], 'vec3')}, ${this.to(args[1], 'vec3')})`, t: 'vec3' };
      case 'reflect': { const t = this.unify(args, true); return { s: `reflect(${this.to(args[0], t)}, ${this.to(args[1], t)})`, t }; }
      case 'refract': { const t = this.unify(args.slice(0, 2), true); return { s: `refract(${this.to(args[0], t)}, ${this.to(args[1], t)}, ${this.to(args[2], 'float')})`, t }; }
      case 'transpose': case 'inverse': return { s: `${name}(${args[0].s})`, t: args[0].t };
      case 'determinant': return { s: `determinant(${args[0].s})`, t: 'float' };
      case 'any': case 'all':
        if (dims(args[0].t) === 1) return { s: `(${this.to(args[0], 'bool')})`, t: 'bool' };
        return { s: `${name}(${this.to(args[0], make('bool', dims(args[0].t)))})`, t: 'bool' };
      case 'not': return { s: `not(${args[0].s})`, t: args[0].t };
      case 'lessThan': case 'greaterThan': case 'lessThanEqual': case 'greaterThanEqual': case 'equal': case 'notEqual': {
        const t = this.unify(args); return { s: `${name}(${this.to(args[0], t)}, ${this.to(args[1], t)})`, t: make('bool', dims(t)) };
      }
      case 'clip': return { s: `n_clip(${this.to(args[0], 'float')})`, t: 'void' };
      case 'sincos': return { s: `${args[1].s} = sin(${args[0].s}), ${args[2].s} = cos(${args[0].s})`, t: 'void' };
      case 'mad': { const t = this.unify(args, true); return { s: `(${this.to(args[0], t)} * ${this.to(args[1], t)} + ${this.to(args[2], t)})`, t }; }
      default: break;
    }
    if (COMPONENTWISE.has(name)) {
      const list = args.map((a) => this.numeric(a));
      const t = this.unify(list, !KEEP_INT.has(name));
      if (!t) throw new Error(`bad arguments for ${name}`);
      const c = list.map((a) => this.to(a, t)).join(', ');
      const fn = { saturate: 'n_sat', fmod: 'n_fmod', log10: 'n_log10' }[name] || name;
      return { s: `${fn}(${c})`, t };
    }
    throw new Error(`unknown function "${name}"`);
  }

  userCall(name, args) {
    const score = (f) => {
      let s = 0;
      f.params.forEach((p, i) => {
        const a = args[i];
        if (a.t === p.type) s += 10; else if (base(a.t) && base(p.type) && dims(a.t) === dims(p.type)) s += 6; else if (dims(a.t) > dims(p.type)) s += 2; else if (dims(a.t) === 1) s += 1;
      });
      return s;
    };
    const options = this.funcs.get(name).filter((f) => f.params.length === args.length);
    if (!options.length) throw new Error(`no version of ${name} takes ${args.length} values`);
    const f = options.sort((x, y) => score(y) - score(x))[0];
    const c = f.params.map((p, i) => (p.arr || p.quals.includes('out') || p.quals.includes('inout') ? args[i].s : this.to(args[i], p.type)));
    return { s: `${this.name(name)}(${c.join(', ')})`, t: f.type };
  }

  // ---- statements ----
  decl(n, global) {
    const quals = n.quals.includes('const') ? 'const ' : '';
    const type = this.structs.has(n.type) ? this.name(n.type) : n.type;
    const out = [];
    for (const v of n.vars) {
      let init = null;
      if (v.init) {
        if (v.init.k === 'list') {
          const flat = (l) => l.items.flatMap((i) => (i.k === 'list' ? flat(i) : [i]));
          const items = flat(v.init).map((i) => this.expr(i));
          if (v.arr) init = `${type}[](${items.map((i) => this.to(i, n.type)).join(', ')})`;
          else init = `${type}(${items.map((i) => i.s).join(', ')})`;
        } else { const r = this.expr(v.init); init = v.arr ? r.s : this.to(r, n.type); }
      }
      const size = v.arr ? (v.arr.k === 'auto' ? '[]' : `[${this.to(this.expr(v.arr), 'int')}]`) : '';
      (this.scopes[this.scopes.length - 1] || this.globals).set(v.name, { type: n.type, arr: !!v.arr });
      const nm = this.name(v.name);
      if (global && init && !quals) { out.push(`${type} ${nm}${size};`); this.lateInit.push(`${nm} = ${init};`); } else if (quals && !init) out.push(`${type} ${nm}${size};`);
      else {
        // A "const" local initialised from a non-constant is fine in HLSL, not here.
        out.push(`${global ? quals : ''}${type} ${nm}${size}${init ? ` = ${init}` : ''};`);
      }
    }
    return out.join(' ');
  }

  stmt(s, ind) {
    const pad = '  '.repeat(ind);
    switch (s.k) {
      case 'block': {
        this.scopes.push(new Map());
        const b = s.body.map((x) => this.stmt(x, ind + 1)).join('\n');
        this.scopes.pop();
        return `${pad}{\n${b}\n${pad}}`;
      }
      case 'decl': return pad + this.decl(s, false);
      case 'expr': return `${pad}${this.expr(s.e).s};`;
      case 'if': return `${pad}if (${this.bool(s.c)})\n${this.sub(s.a, ind)}${s.b ? `\n${pad}else\n${this.sub(s.b, ind)}` : ''}`;
      case 'for': {
        this.scopes.push(new Map());
        const i = s.init ? this.stmt(s.init, 0) : ';';
        const r = `${pad}for (${i} ${s.c ? this.bool(s.c) : ''}; ${s.step ? this.expr(s.step).s : ''})\n${this.sub(s.body, ind)}`;
        this.scopes.pop();
        return r;
      }
      case 'while': return `${pad}while (${this.bool(s.c)})\n${this.sub(s.body, ind)}`;
      case 'do': return `${pad}do\n${this.sub(s.body, ind)}\n${pad}while (${this.bool(s.c)});`;
      case 'return': return `${pad}return${s.e ? ' ' + this.to(this.expr(s.e), this.ret) : ''};`;
      case 'jump': return `${pad}${s.t};`;
      default: throw new Error(`cannot print statement ${s.k}`);
    }
  }

  sub(s, ind) { return this.stmt(s.k === 'block' ? s : { k: 'block', body: [s] }, ind); }

  print() {
    const frag = this.stage === 'frag';
    const body = [];
    const used = this.reachable();
    for (const n of this.ast) {
      if (n.k === 'struct') body.push(`struct ${this.name(n.name)} { ${n.fields.map((f) => `${f.type} ${this.name(f.name)}${f.arr ? `[${this.expr(f.arr).s}]` : ''};`).join(' ')} };`);
      else if (n.k === 'decl') {
        if (['uniform', 'varying', 'attribute'].some((q) => n.quals.includes(q))) continue;
        body.push(this.decl(n, true));
      } else if (n.k === 'func' && used.has(n.name)) {
        const params = n.params.map((p) => {
          const q = p.quals.includes('inout') ? 'inout ' : p.quals.includes('out') ? 'out ' : '';
          return `${q}${this.structs.has(p.type) ? this.name(p.type) : p.type} ${this.name(p.name)}${p.arr ? `[${this.to(this.expr(p.arr), 'int')}]` : ''}`;
        });
        this.ret = n.type;
        this.scopes = [new Map(n.params.map((p) => [p.name, { type: p.type, arr: !!p.arr }]))];
        const isMain = n.name === 'main';
        let code = this.stmt(n.body, 0);
        if (isMain) code = code.replace(/^\{/, () => `{\n${this.prologue().join('\n')}`);
        body.push(`${this.structs.has(n.type) ? this.name(n.type) : n.type} ${isMain ? 'main' : this.name(n.name)}(${isMain ? '' : params.join(', ')})\n${code}`);
        this.scopes = [];
      }
    }

    const head = ['#version 300 es', 'precision highp float;', 'precision highp int;', 'precision highp sampler2D;', HELPERS];
    for (const [name, u] of this.uniforms) {
      if (u.type === 'sampler2DComparison') continue;
      head.push(`uniform ${u.type} ${this.name(name)}${this.size(u)};`);
    }
    for (const [name, v] of this.shared.varyings) {
      const local = this.varyings.has(name);
      const flat = base(v.type) === 'int' || base(v.type) === 'uint' ? 'flat ' : '';
      const io = `io_${this.name(name)}`;
      if (!frag) head.push(`${flat}out ${v.type} ${io}${v.sizeText};`, `#define ${this.name(name)} ${io}`);
      else if (local) {
        const copy = this.written.has(name);
        head.push(`${flat}in ${v.type} ${io}${v.sizeText};`);
        if (!copy) head.push(`#define ${this.name(name)} ${io}`);
        if (copy) head.push(`${v.type} ${this.name(name)}${v.sizeText};`);
      }
    }
    if (frag) head.push('out vec4 outColor;', 'vec4 gl_FragColor_;');
    else {
      for (const [name, a] of this.attributes) {
        const copy = this.written.has(name);
        head.push(`in ${a.type} ${copy ? 'in_' : ''}${this.name(name)};`);
        if (copy) head.push(`${a.type} ${this.name(name)};`);
      }
    }
    let text = `${head.join('\n')}\n${body.join('\n')}`;
    if (frag) {
      text = text.replace(/\bgl_FragColor\b/g, 'gl_FragColor_').replace(/gl_FragColor_/g, 'fragColor_');
      text = text.replace(/void main\(\)/, 'void shaderMain()') + '\nvoid main() { fragColor_ = vec4(0.0); shaderMain(); outColor = fragColor_; }';
    }
    return text;
  }

  size(u) { return u.arr ? `[${this.to(this.expr(u.size), 'int')}]` : ''; }

  prologue() {
    const out = [];
    if (this.stage === 'frag') { for (const n of this.varyings.keys()) if (this.written.has(n)) out.push(`  ${this.name(n)} = io_${this.name(n)};`); } else {
      for (const n of this.attributes.keys()) if (this.written.has(n)) out.push(`  ${this.name(n)} = in_${this.name(n)};`);
      for (const [n, v] of this.shared.varyings) if (!this.written.has(n) && !v.sizeText && dims(v.type)) out.push(`  ${this.name(n)} = ${v.type}(0);`);
    }
    return [...out, ...this.lateInit.map((l) => '  ' + l)];
  }

  reachable() {
    const seen = new Set(), todo = ['main'];
    const visit = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) { x.forEach(visit); return; } if (x.k === 'call' && this.funcs.has(x.name)) todo.push(x.name); for (const k in x) if (k !== 'k') visit(x[k]); };
    while (todo.length) { const n = todo.pop(); if (seen.has(n)) continue; seen.add(n); (this.funcs.get(n) || []).forEach((f) => visit(f.body)); }
    return seen;
  }
}

const HELPERS = ['float', 'vec2', 'vec3', 'vec4'].map((t) => `${t} n_sat(${t} x) { return clamp(x, 0.0, 1.0); } ${t} n_fmod(${t} a, ${t} b) { return a - b * trunc(a / b); } ${t} n_log10(${t} x) { return log(x) * 0.4342944819; }`).join('\n');

// ---------- public API ----------

/** Reads the JSON notes scene shaders keep in comments: combos, uniform names and defaults, sampler defaults. */
export function readMetadata(source) {
  const combos = [], uniforms = [], samplers = [];
  const json = (s) => { const i = s.indexOf('{'), j = s.lastIndexOf('}'); if (i < 0 || j < i) return null; try { return JSON.parse(s.slice(i, j + 1)); } catch { return null; } };
  for (const line of source.split(/\r?\n/)) {
    let m = /^\s*\/\/\s*\[COMBO\]\s*(\{.*)/.exec(line);
    if (m) { const j = json(m[1]); if (j && j.combo) combos.push(j); continue; }
    m = /^\s*uniform\s+(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;\s*(?:\/\/\s*(.*))?$/.exec(line);
    if (!m) continue;
    const meta = m[3] ? json(m[3]) : null;
    if (m[1].startsWith('sampler')) samplers.push({ name: m[2], unit: +(/(\d+)$/.exec(m[2]) || [0, 0])[1], ...(meta || {}) });
    else if (meta) uniforms.push({ name: m[2], type: TYPE_ALIASES[m[1]] || m[1], ...meta });
  }
  return { combos, uniforms, samplers };
}

/** Compiles a vertex + fragment pair to GLSL ES 3.00. `defines` holds combos; includes must already be inlined. */
export function translate(vertSource, fragSource, defines, arrayDivisor = 1) {
  const stage = (src) => { const p = new Parser(new Preprocessor({ GLSL: 1, SHADERVERSION: 50, ...defines }).run(src)); return p.program(); };
  const va = stage(vertSource), fa = stage(fragSource);
  const shared = { varyings: new Map() };
  const vp = new Printer(va, 'vert', shared), fp = new Printer(fa, 'frag', shared);
  vp.collect(); fp.collect();
  // The two stages may disagree on a varying's width; use the wider one on both sides.
  for (const [p, other] of [[vp, fp], [fp, vp]]) {
    for (const [name, v] of p.varyings) {
      const o = other.varyings.get(name);
      const type = o && dims(o.type) > dims(v.type) ? o.type : v.type;
      if (!shared.varyings.has(name)) shared.varyings.set(name, { type, sizeText: !v.arr ? '' : arrayDivisor > 1 ? `[(${p.size(v).slice(1, -1)} + ${arrayDivisor - 1}) / ${arrayDivisor}]` : p.size(v) });
      p.globals.set(name, { ...v, type: shared.varyings.get(name).type });
    }
  }
  for (const [name, u] of vp.uniforms) { // the same goes for uniforms
    const o = fp.uniforms.get(name);
    if (!o || o.type === u.type || !dims(o.type) || !dims(u.type)) continue;
    const type = dims(o.type) > dims(u.type) ? o.type : u.type;
    for (const p of [vp, fp]) { const info = { ...p.uniforms.get(name), type }; p.uniforms.set(name, info); p.globals.set(name, info); }
  }
  return { vert: vp.print(), frag: fp.print() };
}
