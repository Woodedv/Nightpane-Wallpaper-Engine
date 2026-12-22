# Nightpane

A personal live-wallpaper engine for Windows 10/11. Wallpapers run behind your desktop icons and can be web pages (HTML, canvas, WebGL), videos or images.

## Using it

1. Unzip the folder anywhere (for example `C:\Users\you\Nightpane`) and run `Nightpane.exe`.
2. The library window opens. Click a wallpaper to apply it. Pick a display at the top to give each monitor its own wallpaper.
3. Closing the window keeps wallpapers running. The tray icon (bottom-right) reopens it, switches wallpapers, pauses, mutes and quits.

Needs the Microsoft Edge WebView2 Runtime, which ships with Windows 11. Nothing else needs installing.

## Features

- Web wallpapers (HTML/JS/WebGL), video wallpapers (mp4, webm, mov, mkv) and images (jpg, png, gif, webp)
- Per-monitor wallpapers, or one wallpaper spanned across all monitors
- Live previews in the library
- Pauses automatically when a game or other app is fullscreen (optionally when maximized), and on battery
- Frame-rate cap (15 / 30 / 60 / max)
- Mouse interaction: wallpapers see your cursor and clicks on the bare desktop
- Audio-reactive wallpapers: a spectrum of whatever your PC is playing
- Per-wallpaper settings (sliders, colours, toggles, lists, text) in the Customize panel (⚙ on a card)
- Playlists: star wallpapers (☆) and rotate through them on a timer, in order or shuffled
- Mute / volume for video wallpapers, start with Windows, survives Explorer restarts and display changes

## Making your own web wallpaper

Create a folder in `wallpapers/` with an `index.html`. Optionally add `wallpaper.json`:

```json
{
  "name": "My wallpaper",
  "description": "Shown in the library",
  "properties": {
    "speed": { "order": 1, "type": "slider", "text": "Speed", "value": 1, "min": 0, "max": 5, "step": 0.1 },
    "tint":  { "order": 2, "type": "color", "text": "Tint", "value": "#ff8800" },
    "stars": { "order": 3, "type": "bool", "text": "Stars", "value": true },
    "mode":  { "order": 4, "type": "combo", "text": "Mode", "value": "a",
               "options": [{ "label": "A", "value": "a" }, { "label": "B", "value": "b" }] },
    "note":  { "order": 5, "type": "textinput", "text": "Caption", "value": "" }
  }
}
```

In the page, `window.nightpane` is available on the desktop (it's absent in library previews, so guard with `if (window.nightpane)`):

```js
nightpane.on('properties', (p) => { /* p.speed, p.tint, ... */ });
nightpane.on('audio', (a) => { /* 128 numbers: 64 left + 64 right bands, low→high, ~0..1 */ });
nightpane.on('mouse', (m) => { /* m.x, m.y, m.kind: move|down|up|wheel */ });
nightpane.on('pause', () => {}); nightpane.on('resume', () => {});
nightpane.color('0.2 0.5 1'); // → "rgb(51, 128, 255)"
```

Normal DOM mouse events (`mousemove`, `click`, `pointerdown`, `wheel`) are also fired on your page. Animations driven by `requestAnimationFrame`, CSS animations and `<video>` pause automatically.

### Wallpaper Engine wallpapers from Steam

If Wallpaper Engine is installed, Nightpane finds the workshop wallpapers you are subscribed to and lists them under "Steam". They play from the Steam folder; nothing there is copied, changed or deleted.

- Videos and web wallpapers play as they are.
- Scenes are drawn by Nightpane's own player (`app/scene/`): layers, effects, particles, puppet animation, text, scripts, music and mouse. The player reads Wallpaper Engine's shared shaders and pictures from its own Steam folder, so scenes need Wallpaper Engine to stay installed. It does not need to be running.
- "Get more from the Workshop" opens Wallpaper Engine's Workshop in the Steam app. Subscribe there and Steam downloads it; Nightpane notices and lists it within a few seconds. "Open in Steam" opens a Steam wallpaper's own Workshop page.
- Not supported: full 3D scenes, album art, and application wallpapers.

### Studio

Choose a picture, start from a preset such as "Rainy night", move the sliders, and paint where water, swaying or closeness should apply. Saving makes a folder in `wallpapers/` with the picture, the painted mask and a `wallpaper.json`. The effects are in `app/effects/`.

`nightpane.on('media', (m) => {})` tells a wallpaper what is playing: `m.title`, `m.artist`, `m.album`, `m.state` (0 stopped, 1 playing, 2 paused), `m.position`, `m.duration`.

### Wallpaper Engine web wallpapers

Nightpane also implements Wallpaper Engine's documented web-wallpaper API, so web wallpapers you wrote for it work too: drop the folder (with its `project.json`) into `wallpapers/`. Supported: `window.wallpaperPropertyListener.applyUserProperties / applyGeneralProperties / setPaused`, `window.wallpaperRegisterAudioListener`, and the `general.properties` block of `project.json`. Application wallpapers are not supported.

## Building from source

```
cd src
dotnet publish -c Release -o ../dist
```

Requires the .NET 8 SDK. It builds a self-contained single `Nightpane.exe`, with `app/` and `wallpapers/` beside it.

## How it sits behind the icons

On Windows 10 up to Windows 11 23H2, Nightpane asks Explorer (message `0x052C` to `Progman`) to split the desktop and parents its window to the `WorkerW` behind the icons. On Windows 11 24H2 and later (the "raised desktop"), it follows Microsoft's guidance: a `WS_EX_LAYERED` child of `Progman`, ordered under `SHELLDLL_DefView` and above Explorer's own `WorkerW`. See `src/Desktop.cs`.
