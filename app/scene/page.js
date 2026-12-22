// Hosts one scene wallpaper: loads it, follows the engine's pause, volume, mouse, audio and property messages.
import { ScenePlayer } from './player.js';

const q = new URLSearchParams(location.search);
const base = q.get('src'); // folder of the scene, ending in a slash
const canvas = document.getElementById('view');
const bd = window.nightpane;
const preview = q.has('preview');
const size = () => [Math.max(1, Math.round(innerWidth * devicePixelRatio)), Math.max(1, Math.round(innerHeight * devicePixelRatio))];

const tell = (state) => { window.sceneState = state; if (parent !== window) parent.postMessage({ sceneState: state }, '*'); };

async function start() {
  const project = JSON.parse((await (await fetch(`${base}project.json`)).text()).replace(/^﻿/, ''));
  const file = (project.file || 'scene.json').replace(/\.json$/i, '.pkg');
  let res = await fetch(base + file);
  if (!res.ok) res = await fetch(`${base}scene.pkg`);
  if (!res.ok) throw new Error('The scene file could not be opened');

  const player = window.player = new ScenePlayer(canvas, { fit: q.get('fit') || 'cover', silent: preview, keep: q.has('keep'), wantAudio: () => bd && bd.audio });
  [canvas.width, canvas.height] = size();
  if (bd) Object.assign(player.user, bd.properties);
  Object.assign(player.user, JSON.parse(q.get('values') || '{}'));
  await player.load(await res.arrayBuffer(), project, q.get('assets'));

  if (bd) {
    bd.on('properties', (v) => player.setUser(v));
    if (player.usesAudio) bd.on('audio', (a) => { player.audio = a; });
  }
  if (bd && player.scripts.some((s) => s.hooks && (s.hooks.mediaPropertiesChanged || s.hooks.mediaPlaybackChanged))) {
    let song = '', state = -1;
    bd.on('media', (m) => {
      const id = `${m.title}|${m.artist}|${m.album}`;
      if (id !== song) { song = id; player.broadcast('mediaPropertiesChanged', { title: m.title || '', artist: m.artist || '', albumTitle: m.album || '', albumArtist: m.artist || '', subTitle: '', genres: '', contentType: 'music' }); }
      if (m.state !== state) { state = m.state; player.broadcast('mediaPlaybackChanged', { state }); }
      if (m.duration) player.broadcast('mediaTimelineChanged', { position: m.position, duration: m.duration });
    });
  }
  // The library shows changes to a wallpaper's settings straight away.
  addEventListener('message', (e) => { if (e.origin === location.origin && e.data && e.data.values) player.setUser(e.data.values); });
  const at = (e) => [e.clientX / innerWidth, e.clientY / innerHeight];
  addEventListener('mousemove', (e) => player.pointerEvent('move', ...at(e)));
  addEventListener('mousedown', (e) => { if (e.button === 0) player.pointerEvent('down', ...at(e)); });
  addEventListener('mouseup', (e) => { if (e.button === 0) player.pointerEvent('up', ...at(e)); });
  canvas.addEventListener('webglcontextlost', () => setTimeout(() => location.reload(), 1500));

  let last = 0, failed = 0;
  const tick = (now) => {
    requestAnimationFrame(tick);
    if (bd) player.volume = bd.volume;
    player.resize(...size());
    try { player.frame(last ? (now - last) / 1000 : 1 / 60); } catch (e) { if (failed++ < 3) console.error(e); }
    last = now;
  };
  player.frame(1 / 60);
  canvas.classList.add('ready');
  tell('playing');
  if (!q.has('manual')) requestAnimationFrame(tick);
}

start().catch(async (e) => {
  console.error(e);
  tell(`failed: ${e.message}`);
  // Show the wallpaper's own still preview instead of a black desktop.
  for (const name of ['preview.jpg', 'preview.gif', 'preview.png']) {
    const img = new Image();
    img.src = base + name;
    try { await img.decode(); canvas.replaceWith(img); return; } catch { /* next */ }
  }
});
