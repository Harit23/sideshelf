// Playback. One queue, with three ways to make sound:
//   full  - Spotify's Web Playback SDK (Premium, full songs)
//   embed - Spotify's small embedded player, when the full one can't run
//   demo  - a silent clock, so the demo behaves like the real thing
import * as spotify from './spotify.js?v=5';

export const state = { track: null, paused: true, position: 0, duration: 0, stamp: 0, shuffle: false, repeat: false, volume: 0.8, mode: 'demo' };
let queue = [], index = 0, driver, changed = () => {}, warn = () => {};
export const position = () => Math.min(state.duration, state.position + (state.paused ? 0 : performance.now() - state.stamp));

function update(values) {
  const before = state.track;
  Object.assign(state, values, { stamp: performance.now() });
  changed(before);
}
const mix = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

async function begin(from = 0) {
  const track = queue[index];
  update({ track, paused: false, position: from, duration: track.ms });
  try { await driver.start(queue.slice(index, index + 50).map(t => t.uri), from); }
  catch (e) { update({ paused: true, position: from }); warn(e.message); }
}
export function play(track, list) {
  const others = list.filter(t => !t.fixed);
  queue = state.shuffle ? [track, ...mix(others.filter(t => t !== track))] : others;
  index = queue.indexOf(track);
  return begin();
}
export function next() { if (index + 1 < queue.length) { index++; return begin(); } }
export function previous() {
  if (position() > 3000 || index === 0) return seek(0);
  index--; return begin();
}
export function toggle() {
  if (!state.track) return;
  if (state.mode !== 'embed') update({ paused: !state.paused, position: position() });
  driver.toggle(state.paused);
}
export function seek(ms) { if (!state.track) return; update({ position: ms }); driver.seek?.(Math.round(ms)); }
export function volume(v) { state.volume = v; localStorage.setItem('sideshelf.volume', v); driver?.volume?.(v); }
export function shuffle(list) {
  const on = !state.shuffle;
  if (state.track) {
    const rest = list.filter(t => !t.fixed);
    const here = rest.findIndex(t => t.uri === state.track.uri);
    queue = on ? [state.track, ...mix(rest.filter((_, i) => i !== here))] : here < 0 ? [state.track, ...rest] : rest;
    index = on || here < 0 ? 0 : here;
  }
  update({ shuffle: on, position: position() });
  if (state.track && !state.paused && state.mode === 'full') begin(position());   // hand Spotify the new order
}
export async function repeat() {
  update({ repeat: !state.repeat, position: position() });
  try { await driver.repeat?.(state.repeat); } catch (e) { warn(e.message); }
}

/* ---------- silent demo ---------- */
function demoDriver() {
  setInterval(() => {
    if (!state.track || state.paused || position() < state.duration) return;
    if (state.repeat) seek(0); else if (index + 1 < queue.length) next(); else update({ paused: true, position: 0 });
  }, 400);
  return { start() {}, toggle() {} };
}

/* ---------- Spotify Web Playback SDK ---------- */
const addScript = src => document.body.append(Object.assign(document.createElement('script'), { src, async: true, onerror: () => useEmbed() }));
function fullDriver() {
  let sdk, device, ready, gaveUp;
  const connected = new Promise((resolve, reject) => { ready = resolve; gaveUp = reject; });
  connected.catch(() => {});
  const fail = () => { gaveUp(new Error('Press play again to use the small player.')); sdk?.disconnect(); useEmbed(); };
  window.onSpotifyWebPlaybackSDKReady = () => {
    sdk = new Spotify.Player({ name: 'Sideshelf', volume: state.volume, getOAuthToken: cb => spotify.accessToken().then(cb, e => warn(e.message)) });
    sdk.addListener('ready', e => { device = e.device_id; ready(); });
    sdk.addListener('not_ready', () => update({ paused: true, position: position() }));
    ['initialization_error', 'authentication_error', 'account_error'].forEach(name => sdk.addListener(name, fail));
    sdk.addListener('playback_error', () => warn("Spotify couldn't play that song."));
    sdk.addListener('autoplay_failed', () => { update({ paused: true }); warn('Your browser blocked the sound. Press play again.'); });
    sdk.addListener('player_state_changed', s => {
      const c = s?.track_window?.current_track;
      if (!c) return;
      // Spotify may swap in another copy of a song, so fall back to matching by title.
      let i = queue.findIndex(t => t.uri === c.uri || t.uri === c.linked_from?.uri);
      if (i < 0) i = queue.findIndex((t, n) => n >= index && t.name === c.name);
      if (i < 0) return;
      index = i;
      update({ track: queue[i], paused: s.paused, position: s.position, duration: s.duration || queue[i].ms, repeat: s.repeat_mode === 2 });
    });
    sdk.connect();
  };
  addScript('https://sdk.scdn.co/spotify-player.js');
  return {
    async start(uris, from) {
      sdk?.activateElement();                       // must happen during the click
      const slow = new Promise((_, no) => setTimeout(() => no(new Error('The Spotify player is still starting. Try again in a moment.')), 12000));
      await Promise.race([connected, slow]);
      await spotify.api('PUT', `/me/player/play?device_id=${encodeURIComponent(device)}`, { uris, position_ms: Math.round(from) });
    },
    toggle(paused) { paused ? sdk.pause() : sdk.resume(); },
    seek(ms) { sdk.seek(ms); },
    volume(v) { sdk?.setVolume(v); },
    repeat(on) { return device && spotify.api('PUT', `/me/player/repeat?state=${on ? 'track' : 'off'}&device_id=${encodeURIComponent(device)}`); },
  };
}

/* ---------- small embedded player ---------- */
function embedDriver() {
  let make, controller;
  const loaded = new Promise(resolve => { make = resolve; });
  window.onSpotifyIframeApiReady = make;
  document.body.append(Object.assign(document.createElement('script'), { src: 'https://open.spotify.com/embed/iframe-api/v1', async: true }));
  return {
    async start([uri]) {
      if (controller) { controller.loadEntity(uri); return controller.play(); }
      const frames = await loaded;
      frames.createController(document.getElementById('embed'), { uri, width: '100%', height: 80 }, c => { controller = c; c.addListener('ready', () => c.play()); });
    },
    toggle() { controller?.togglePlay(); },
  };
}
function useEmbed() {
  if (state.mode === 'embed') return;
  driver = embedDriver();
  update({ mode: 'embed', paused: true });
}

export function setup({ demo, onChange, onWarn }) {
  changed = onChange; warn = onWarn;
  state.volume = Number(localStorage.getItem('sideshelf.volume') ?? 0.8);
  if (demo) { state.mode = 'demo'; driver = demoDriver(); }
  else if (spotify.hasFullPlayer()) { state.mode = 'full'; driver = fullDriver(); }
  else useEmbed();
  changed(null);
}
