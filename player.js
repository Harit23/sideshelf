// Playback. One queue, with three ways to make sound:
//   full  - Spotify's Web Playback SDK (Premium, full songs)
//   embed - Spotify's small embedded player, when the full one can't run
//   demo  - a silent clock, so the demo behaves like the real thing
import * as spotify from './spotify.js?v=8';

export const state = { track: null, paused: true, position: 0, duration: 0, stamp: 0, shuffle: false, repeat: false, volume: 0.8, mode: 'demo', loading: false };
let queue = [], index = 0, driver, changed = () => {}, warn = () => {};
export const position = () => Math.min(state.duration, state.position + (state.paused || state.loading ? 0 : performance.now() - state.stamp));

function update(values) {
  const before = state.track;
  Object.assign(state, values, { stamp: performance.now() });
  changed(before);
}
const mix = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

let turn = 0, sent = null;                          // sent = the stretch of the queue Spotify already has
async function begin(from = 0) {
  const track = queue[index], mine = ++turn;
  update({ track, paused: false, position: from, duration: track.ms, loading: state.mode !== 'demo' });
  setTimeout(() => { if (mine === turn && state.loading) update({ loading: false, position: from }); }, 8000);
  try {
    // The next song is already buffered, so stepping to it is near instant.
    if (from === 0 && sent?.queue === queue && sent.at === index - 1 && index < sent.end && driver.step) { sent.at = index; await driver.step(); return; }
    const uris = queue.slice(index, index + 50).map(t => t.uri);
    sent = { queue, at: index, end: index + uris.length };
    await driver.start(uris, from);
  } catch (e) { if (mine === turn) { sent = null; update({ paused: true, position: from, loading: false }); warn(e.message); } }
}
export function play(track, list) {
  const others = list.filter(t => !t.fixed);
  // Moving a song on and carrying down the list keeps the same queue, so the next one starts at once.
  if (!state.shuffle && track === queue[index + 1] && others[others.indexOf(track) + 1] === queue[index + 2]) { index++; return begin(); }
  queue = state.shuffle ? [track, ...mix(others.filter(t => t !== track))] : others;
  index = queue.indexOf(track);
  return begin();
}
export const warm = uri => { if (uri && !state.track) driver?.warm?.(uri); };   // get ready before the first click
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
      if (s.paused && s.position === 0 && !state.paused && !state.loading && sent?.at === sent?.end - 1 && position() > state.duration - 3000 && index + 1 < queue.length) return next();   // past the 50 songs Spotify was given
      const hit = t => t && (t.uri === c.uri || t.uri === c.linked_from?.uri || t.name === c.name);
      let i = hit(queue[index]) ? index : hit(queue[index + 1]) ? index + 1 : queue.findIndex(hit);
      if (i < 0 || (state.loading && i !== index)) return;       // still hearing about the previous song
      index = i; if (sent) sent.at = i;
      update({ track: queue[i], paused: s.paused, position: s.position, duration: s.duration || queue[i].ms, repeat: s.repeat_mode === 2, loading: state.loading && s.paused });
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
    step() { return sdk.nextTrack(); },
    toggle(paused) { paused ? sdk.pause() : sdk.resume(); },
    seek(ms) { sdk.seek(ms); },
    volume(v) { sdk?.setVolume(v); },
    repeat(on) { return device && spotify.api('PUT', `/me/player/repeat?state=${on ? 'track' : 'off'}&device_id=${encodeURIComponent(device)}`); },
  };
}

/* ---------- small embedded player ---------- */
function embedDriver() {
  let make, controller, awake = false, wanted;
  const loaded = new Promise(resolve => { make = resolve; });
  window.onSpotifyIframeApiReady = make;
  document.body.append(Object.assign(document.createElement('script'), { src: 'https://open.spotify.com/embed/iframe-api/v1', async: true }));
  const build = async uri => {
    if (controller === undefined) {
      controller = null;
      (await loaded).createController(document.getElementById('embed'), { uri, width: '100%', height: 80 }, c => {
        controller = c;
        c.addListener('ready', () => { if (awake) return; awake = true; if (wanted) { if (wanted !== uri) c.loadEntity(wanted); c.play(); } });
        c.addListener('playback_update', e => { if (state.track && !e.data.isBuffering) update({ paused: e.data.isPaused, position: e.data.position, duration: e.data.duration || state.duration, loading: false }); });
      });
    }
  };
  return {
    warm: build,
    async start([uri]) {
      wanted = uri;
      if (awake) { controller.loadEntity(uri); controller.play(); } else await build(uri);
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
