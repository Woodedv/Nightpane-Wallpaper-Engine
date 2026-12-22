// Nightpane runtime: injected into every wallpaper page on the desktop.
// It gives wallpapers a small API (window.nightpane), passes mouse and audio from the engine,
// and lets the engine pause and frame-limit them. It also speaks the public web-wallpaper API that
// Wallpaper Engine documents (wallpaperPropertyListener, wallpaperRegisterAudioListener), so your own
// web wallpapers written for it keep working.
(() => {
  if (window.nightpane) return;

  const listeners = {};
  const nativeRaf = window.requestAnimationFrame.bind(window);
  const nativeCancel = window.cancelAnimationFrame.bind(window);
  const queued = new Map();
  let nextQueued = -1;
  let paused = false;
  let volume = 0.5;
  let fps = 60;
  let lastAllowed = 0, nextFrame = 0;
  let properties = {};
  let audio = new Array(128).fill(0);
  let media_ = null; // what is playing on this PC
  const pausedAnimations = new Set();
  const mouse = { x: -1, y: -1, buttons: 0, inside: false };
  const host = window.chrome && window.chrome.webview;

  function emit(name, detail) {
    (listeners[name] || []).forEach((fn) => { try { fn(detail); } catch (e) { console.error(e); } });
    window.dispatchEvent(new CustomEvent('nightpane:' + name, { detail }));
  }

  // ---- frame pacing and pause ----
  function allowFrame(ts) {
    if (!fps || fps >= 120) return true;
    if (ts === lastAllowed) return true; // several callbacks in the same frame
    // Keep to a schedule instead of measuring from the last frame, so 60 on a 75 Hz screen is 60 and not 37.
    if (ts < nextFrame - 1) return false;
    const step = 1000 / fps;
    nextFrame = ts - nextFrame > step * 2 ? ts + step : nextFrame + step;
    lastAllowed = ts;
    return true;
  }
  window.requestAnimationFrame = (cb) => {
    if (paused) {
      const id = nextQueued--;
      queued.set(id, cb);
      return id;
    }
    const wrap = (ts) => (allowFrame(ts) ? cb(ts) : nativeRaf(wrap));
    return nativeRaf(wrap);
  };
  window.cancelAnimationFrame = (id) => { if (id < 0) queued.delete(id); else nativeCancel(id); };

  function media() { return document.querySelectorAll('video, audio'); }

  function setPaused(p) {
    if (p === paused) return;
    paused = p;
    media().forEach((m) => {
      if (p) { m.__bdWasPlaying = !m.paused; m.pause(); }
      else if (m.__bdWasPlaying) m.play().catch(() => {});
    });
    if (document.getAnimations) {
      if (p) document.getAnimations().forEach((a) => { if (a.playState === 'running') { a.pause(); pausedAnimations.add(a); } });
      else { pausedAnimations.forEach((a) => a.play()); pausedAnimations.clear(); }
    }
    if (!p) {
      const cbs = [...queued.values()];
      queued.clear();
      cbs.forEach((cb) => nativeRaf(cb));
    }
    const l = window.wallpaperPropertyListener;
    if (l && typeof l.setPaused === 'function') { try { l.setPaused(p); } catch (e) { console.error(e); } }
    emit(p ? 'pause' : 'resume');
  }

  function setVolume(v) {
    volume = v;
    media().forEach((m) => { m.volume = v; });
    emit('volume', v);
  }
  new MutationObserver(() => media().forEach((m) => { if (m.volume !== volume) m.volume = volume; }))
    .observe(document, { childList: true, subtree: true });

  // ---- user properties ----
  function setProperties(values) {
    properties = Object.assign({}, properties, values);
    const l = window.wallpaperPropertyListener;
    if (l && typeof l.applyUserProperties === 'function') { try { l.applyUserProperties(values); } catch (e) { console.error(e); } }
    const flat = {};
    for (const k in properties) flat[k] = properties[k] && properties[k].value;
    emit('properties', flat);
  }
  function setFps(v) {
    fps = v;
    const l = window.wallpaperPropertyListener;
    if (l && typeof l.applyGeneralProperties === 'function') { try { l.applyGeneralProperties({ fps: v }); } catch (e) { console.error(e); } }
    emit('fps', v);
  }

  // ---- audio ----
  const audioCallbacks = [];
  let audioRequested = false;
  function wantAudio() {
    if (audioRequested || !host) return;
    audioRequested = true;
    host.postMessage({ cmd: 'audio', on: true });
  }
  function onAudio(data) {
    audio = data;
    audioCallbacks.forEach((cb) => { try { cb(data); } catch (e) { console.error(e); } });
    (listeners.audio || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });
  }
  window.wallpaperRegisterAudioListener = (cb) => { audioCallbacks.push(cb); wantAudio(); };

  // ---- mouse (synthetic events, since the wallpaper sits behind the icons) ----
  let downAt = null;
  function onMouse(m) {
    const sx = innerWidth / m.w, sy = innerHeight / m.h;
    const x = m.x * sx, y = m.y * sy;
    mouse.x = x; mouse.y = y; mouse.inside = true;
    const target = document.elementFromPoint(x, y) || document.body || document.documentElement;
    const base = { clientX: x, clientY: y, screenX: x, screenY: y, bubbles: true, cancelable: true, view: window, button: m.button || 0 };
    const fire = (type, Ctor, extra) => {
      try { target.dispatchEvent(new Ctor(type, Object.assign({}, base, extra))); } catch (e) { /* ignore */ }
    };
    const bit = [1, 4, 2][m.button] || 1;
    if (m.kind === 'move') {
      fire('pointermove', PointerEvent, { buttons: mouse.buttons, pointerType: 'mouse', isPrimary: true });
      fire('mousemove', MouseEvent, { buttons: mouse.buttons });
    } else if (m.kind === 'down') {
      mouse.buttons |= bit;
      downAt = { x, y };
      fire('pointerdown', PointerEvent, { buttons: mouse.buttons, pointerType: 'mouse', isPrimary: true });
      fire('mousedown', MouseEvent, { buttons: mouse.buttons });
    } else if (m.kind === 'up') {
      mouse.buttons &= ~bit;
      fire('pointerup', PointerEvent, { buttons: mouse.buttons, pointerType: 'mouse', isPrimary: true });
      fire('mouseup', MouseEvent, { buttons: mouse.buttons });
      if (downAt && Math.hypot(downAt.x - x, downAt.y - y) < 6) fire(m.button === 2 ? 'contextmenu' : 'click', MouseEvent, {});
      downAt = null;
    } else if (m.kind === 'wheel') {
      fire('wheel', WheelEvent, { deltaY: -m.delta, deltaMode: 0 });
    }
    emit('mouse', Object.assign({ kind: m.kind }, mouse));
  }

  if (host) {
    host.addEventListener('message', (e) => {
      const m = e.data || {};
      switch (m.type) {
        case 'pause': setPaused(true); break;
        case 'resume': setPaused(false); break;
        case 'volume': setVolume(m.value); break;
        case 'fps': setFps(m.value); break;
        case 'properties': setProperties(m.values || {}); break;
        case 'audio': onAudio(m.data); break;
        case 'mouse': onMouse(m); break;
        case 'screen': emit('screen', m); break;
        case 'media': media_ = m; emit('media', m); break;
      }
    });
  }

  window.nightpane = {
    get paused() { return paused; },
    get volume() { return volume; },
    get fps() { return fps; },
    get mouse() { return mouse; },
    /** Latest spectrum: 128 values (64 left + 64 right, low to high), about 0..1. */
    get audio() { wantAudio(); return audio; },
    /** Current property values as {key: value}. */
    get properties() { const o = {}; for (const k in properties) o[k] = properties[k] && properties[k].value; return o; },
    /** nightpane.on('pause' | 'resume' | 'volume' | 'fps' | 'properties' | 'audio' | 'mouse' | 'screen' | 'media', fn) */
    on(name, fn) {
      (listeners[name] = listeners[name] || []).push(fn);
      if (name === 'audio') wantAudio();
      if (name === 'media') { if (host) host.postMessage({ cmd: 'media', on: true }); if (media_) fn(media_); }
    },
    /** Parses a colour property ("r g b" floats 0..1, or #hex) into a CSS colour string. */
    color(v) {
      if (typeof v !== 'string') return '#ffffff';
      if (v.startsWith('#')) return v;
      const [r, g, b] = v.trim().split(/\s+/).map(Number);
      return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
    },
  };
  window.backdrop = window.nightpane; // the name this app had before
})();
