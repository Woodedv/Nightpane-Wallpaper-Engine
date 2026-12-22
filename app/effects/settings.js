// Every effect the studio offers. These are also the wallpaper's settings in the Customize panel.
const pct = (order, text, value, group) => ({ order, type: 'slider', text, value, min: 0, max: 100, step: 1, group });
export const EFFECTS = {
  ripple: pct(1, 'Ripples', 0, 'Water'),
  rippleSpeed: pct(2, 'Ripple speed', 40, 'Water'),
  sway: pct(3, 'Sway', 0, 'Wind'),
  swaySpeed: pct(4, 'Sway speed', 35, 'Wind'),
  depth: pct(5, 'Follow the mouse', 0, 'Depth'),
  drift: pct(6, 'Slow drift', 0, 'Depth'),
  rain: pct(7, 'Rain', 0, 'Weather'),
  snow: pct(8, 'Snow', 0, 'Weather'),
  mist: pct(9, 'Mist', 0, 'Weather'),
  slant: { order: 10, type: 'slider', text: 'Wind direction', value: 15, min: -100, max: 100, step: 1, group: 'Weather' },
  glow: pct(11, 'Glow', 0, 'Light'),
  breathe: pct(12, 'Breathing', 30, 'Light'),
  fireflies: pct(13, 'Fireflies', 0, 'Light'),
  music: pct(14, 'React to music', 0, 'Light'),
  bright: { order: 15, type: 'slider', text: 'Brightness', value: 100, min: 40, max: 160, step: 1, group: 'Colour' },
  colour: { order: 16, type: 'slider', text: 'Colour strength', value: 100, min: 0, max: 200, step: 1, group: 'Colour' },
  vignette: pct(17, 'Dark edges', 0, 'Colour'),
};
export const defaults = () => Object.fromEntries(Object.entries(EFFECTS).map(([k, p]) => [k, p.value]));

/** Starting points: a name and the settings that differ from the defaults. */
export const PRESETS = [
  { name: 'Rainy night', values: { rain: 55, mist: 25, glow: 35, bright: 88, vignette: 35, depth: 25 } },
  { name: 'First snow', values: { snow: 60, mist: 15, bright: 104, depth: 30, slant: 20 } },
  { name: 'Still water', values: { ripple: 35, rippleSpeed: 30, glow: 20, drift: 20 } },
  { name: 'Summer dusk', values: { fireflies: 60, glow: 45, sway: 20, vignette: 30, colour: 115 } },
  { name: 'Window view', values: { depth: 60, drift: 30 } },
  { name: 'Night drive', values: { music: 70, glow: 50, vignette: 45, drift: 25 } },
];
