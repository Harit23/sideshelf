import * as spotify from './spotify.js?v=5';
import { demoApi } from './demo.js?v=5';
import * as player from './player.js?v=5';

const $ = id => document.getElementById(id);
const h = (tag, props = {}, ...kids) => {
  const el = Object.assign(document.createElement(tag), props);
  for (const [k, v] of Object.entries(props.data || {})) el.dataset[k] = v;
  el.append(...kids);
  return el;
};

let api, demo = false, me;
let playlists = [];             // [{id, name, total, owner, writable, color}]
const tracks = new Map();       // playlist id -> [{key, uri, name, by, ms, img, fixed}]
const failed = new Map();       // playlist id -> error message
let filter = '', fresh = new Set();  // song search, and keys of songs that just arrived
let open = [];                  // ids of playlists shown as columns, in order
let sel = { pid: null, keys: new Set(), anchor: null };
let copyMode = false, undoStack = [], now = null, drag = null, nextKey = 1;

const pl = id => playlists.find(p => p.id === id);
const count = n => `${n} song${n === 1 ? '' : 's'}`;
const clock = ms => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

/* ---------- one queue, so Spotify sees changes in the order they were made ---------- */
let chain = Promise.resolve(), pending = 0, generation = 0;
function save(job) {
  const gen = generation;
  pending++; setStatus('Saving…');
  chain = chain.then(async () => { if (gen === generation) await job(); }).catch(saveFailed).finally(() => {
    if (--pending === 0) setStatus(demo ? 'Demo: nothing is saved' : 'All changes saved');
  });
}
async function saveFailed(e) {
  generation++; undoStack = [];
  tracks.clear(); failed.clear();
  toast(e.message + ' Reloaded your playlists from Spotify.');
  if (e instanceof spotify.AuthError) return showWelcome(e.message);
  render();
  open.forEach(id => ensureLoaded(id));
}
const setStatus = t => { $('status').textContent = t; };
let toastTimer;
function toast(text) {
  $('toast').textContent = text; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}

/* ---------- loading ---------- */
async function loadPlaylists() {
  const all = [];
  for (let offset = 0; ; offset += 50) {
    const page = await api('GET', `/me/playlists?limit=50&offset=${offset}`);
    all.push(...page.items.filter(Boolean));
    if (offset + 50 >= page.total) break;
  }
  playlists = all.map(toPlaylist);
}
const toPlaylist = (p, i) => ({
  id: p.id, name: p.name || 'Untitled', total: (p.items || p.tracks)?.total ?? 0, owner: p.owner?.display_name || 'someone else',
  writable: p.owner?.id === me.id || p.collaborative, color: i % 8, img: p.images?.[0]?.url,
});
// A calm colour taken from the playlist's own cover, so each column suits its picture.
const tones = new Map();
async function toneOf(url) {
  const img = Object.assign(new Image(), { crossOrigin: 'anonymous', src: url });
  await img.decode();
  const c = Object.assign(document.createElement('canvas'), { width: 24, height: 24 }).getContext('2d', { willReadFrequently: true });
  c.drawImage(img, 0, 0, 24, 24);
  const d = c.getImageData(0, 0, 24, 24).data;
  let x = 0, y = 0, sum = 0, total = 0;
  for (let i = 0; i < d.length; i += 4) {             // average the hue, letting vivid pixels count for more
    const [r, g, b] = [d[i], d[i + 1], d[i + 2]], max = Math.max(r, g, b), span = max - Math.min(r, g, b);
    total += max ? span / max : 0;
    if (!span) continue;
    const hue = (max === r ? (g - b) / span : max === g ? 2 + (b - r) / span : 4 + (r - g) / span) * Math.PI / 3;
    x += Math.cos(hue) * span; y += Math.sin(hue) * span; sum += span;
  }
  const vivid = total / 576;
  return `hsl(${Math.round(Math.atan2(y, x) * 180 / Math.PI)} ${sum ? Math.round(Math.min(55, 12 + vivid * 60)) : 0}% 31%)`;
}
function paint(el, p) {
  if (!p.img) return;
  if (!tones.has(p.id)) tones.set(p.id, toneOf(p.img).catch(() => null));   // not readable: keep the built-in colour
  tones.get(p.id).then(tone => tone && el.style.setProperty('--c', tone));
}
const setCover = (el, p) => { if (p.img) el.style.setProperty('--img', `url(${JSON.stringify(p.img)})`); return el; };
// A steady made-up colour for songs that have no cover picture.
const tint = s => { let n = 0; for (const c of s) n = (n * 31 + c.charCodeAt(0)) % 360; return `linear-gradient(135deg, hsl(${n} 55% 52%), hsl(${n + 50} 60% 26%))`; };
function toTrack({ item, is_local }) {
  const images = item?.album?.images || item?.images || item?.show?.images || [];
  return {
    key: nextKey++, uri: item?.uri, name: item?.name || 'Unavailable song',
    by: item?.artists?.map(a => a.name).join(', ') || item?.show?.name || '', ms: item?.duration_ms || 0,
    img: images.at(-1)?.url, fixed: !item?.uri || is_local,   // Spotify's API can't add local files
  };
}
const loading = new Map();
function ensureLoaded(id) {
  if (tracks.has(id)) return Promise.resolve(true);
  if (loading.has(id)) return loading.get(id);
  failed.delete(id);
  const gen = generation;
  const job = (async () => {
    try {
      await chain;                                   // let earlier changes land first
      const list = [];
      for (let offset = 0; ; offset += 100) {
        const page = await api('GET', `/playlists/${id}/items?limit=100&offset=${offset}&additional_types=track,episode`);
        list.push(...page.items.map(toTrack));
        if (offset + 100 >= page.total) break;
      }
      if (gen !== generation) return false;
      tracks.set(id, list); pl(id).total = list.length;
      return true;
    } catch (e) {
      if (e instanceof spotify.AuthError) showWelcome(e.message);
      failed.set(id, e.message);
      return false;
    }
  })().finally(() => { loading.delete(id); if (gen !== generation && open.includes(id)) ensureLoaded(id); render(); });
  loading.set(id, job);
  return job;
}

/* ---------- changing playlists ---------- */
const chunks = (a, n = 100) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const addRemote = async (id, uris, position) => {
  let at = position;
  for (const part of chunks(uris)) { await api('POST', `/playlists/${id}/items`, { uris: part, position: at }); at += part.length; }
};
const removeRemote = async (id, uris) => {
  for (const part of chunks(uris)) await api('DELETE', `/playlists/${id}/items`, { items: part.map(uri => ({ uri })) });
};
const setTracks = (id, list) => { tracks.set(id, list); pl(id).total = list.length; };
// Removing by address removes every copy of that song, because that is how Spotify's API works.
function takeOut(id, uris) {
  const out = [], keep = [];
  tracks.get(id).forEach((t, index) => (uris.has(t.uri) && !t.fixed ? out.push({ index, t }) : keep.push(t)));
  setTracks(id, keep);
  return out;
}

// to = playlist id, or null to just remove. at = index in the destination, default end.
async function transfer(from, keys, to, at, copy = copyMode) {
  if (!(await ensureLoaded(from)) || (to && !(await ensureLoaded(to)))) return toast("That playlist couldn't be opened, so nothing was changed.");
  const source = tracks.get(from);
  const picked = source.filter(t => keys.has(t.key) && !t.fixed);
  if (!picked.length) return toast("Spotify doesn't let apps move local or unavailable songs.");
  if (from === to) return reorder(from, picked, at);
  if (to && !pl(to).writable) return toast(`${pl(to).name} belongs to ${pl(to).owner}, so you can't add to it.`);
  const taking = pl(from).writable && (!copy || !to);
  if (!to && !taking) return toast(`${pl(from).name} belongs to ${pl(from).owner}, so you can't remove from it.`);

  const uris = new Set(picked.map(t => t.uri));
  const lastIndex = Math.max(...picked.map(t => source.indexOf(t)));
  let added = [];
  if (to) {
    const dest = tracks.get(to), have = new Set(dest.map(t => t.uri)), seen = new Set();
    added = picked.filter(t => !have.has(t.uri) && !seen.has(t.uri) && seen.add(t.uri)).map(t => ({ ...t, key: nextKey++ }));
    at = Math.min(at ?? dest.length, dest.length);
    setTracks(to, dest.toSpliced(at, 0, ...added));
    fresh = new Set(added.map(t => t.key));
  }
  const removed = taking ? takeOut(from, uris) : [];
  const addUris = added.map(t => t.uri);
  if (!addUris.length && !removed.length) return toast(`Already in ${pl(to).name}.`);
  save(async () => {                                  // add first: a failure can never lose a song
    if (addUris.length) await addRemote(to, addUris, at);
    if (removed.length) await removeRemote(from, [...uris]);
  });

  undoStack.push(() => {
    if (removed.length) {
      const list = [...tracks.get(from)];
      removed.forEach(({ index, t }) => list.splice(index, 0, t));
      setTracks(from, list);
    }
    if (addUris.length) takeOut(to, new Set(addUris));
    save(async () => {
      for (let i = 0; i < removed.length;) {          // put back each unbroken run in one request
        let j = i + 1;
        while (j < removed.length && removed[j].index === removed[j - 1].index + 1) j++;
        await addRemote(from, removed.slice(i, j).map(r => r.t.uri), removed[i].index);
        i = j;
      }
      if (addUris.length) await removeRemote(to, addUris);
    });
  });

  if (sel.pid === from && removed.length) {           // line up the next song for quick sorting
    const list = tracks.get(from), next = list[Math.min(lastIndex + 1 - removed.filter(r => r.index <= lastIndex).length, list.length - 1)];
    select(from, next ? [next.key] : []);
    if (now && uris.has(now) && next && !next.fixed && !player.state.paused) play(next);
  }
  const what = picked.length === 1 ? picked[0].name : count(picked.length);
  toast(!to ? `Removed ${what}.` : !addUris.length ? `Already in ${pl(to).name}, so removed from ${pl(from).name}.`
    : `${taking ? 'Moved' : 'Copied'} ${what} to ${pl(to).name}.`);
  render(); reveal();
}

function reorder(id, picked, at) {
  if (at == null) return;
  if (!pl(id).writable) return toast(`${pl(id).name} belongs to ${pl(id).owner}, so you can't reorder it.`);
  if (picked.length > 25) return toast('Reorder up to 25 songs at a time.');
  const list = [...tracks.get(id)], ops = [];
  const anchor = list.slice(at).find(t => !picked.includes(t));
  const shift = (a, i, j) => { const [t] = a.splice(i, 1); a.splice(j > i ? j - 1 : j, 0, t); };
  for (const t of picked) {
    const i = list.indexOf(t), j = anchor ? list.indexOf(anchor) : list.length;
    if (j === i + 1) continue;
    shift(list, i, j); ops.push([i, j]);
  }
  if (!ops.length) return;
  const send = list => save(async () => {
    for (const [i, j] of list) await api('PUT', `/playlists/${id}/items`, { range_start: i, insert_before: j, range_length: 1 });
  });
  setTracks(id, list); send(ops);
  undoStack.push(() => {
    const back = ops.map(([i, j]) => { const p = j > i ? j - 1 : j; return [p, i < p ? i : i + 1]; }).reverse();
    const l = [...tracks.get(id)];
    back.forEach(([i, j]) => shift(l, i, j));
    setTracks(id, l); send(back);
  });
  render();
}

function undo() {
  const step = undoStack.pop();
  if (!step) return;
  step(); sel = { pid: null, keys: new Set(), anchor: null };
  toast('Undone.'); render();
}

async function createPlaylist() {
  const dlg = $('nameDlg'); $('nameInput').value = ''; dlg.returnValue = ''; dlg.showModal();
  await new Promise(r => dlg.addEventListener('close', r, { once: true }));
  const name = $('nameInput').value.trim();
  if (dlg.returnValue !== 'ok' || !name) return null;
  try {
    const raw = await api('POST', '/me/playlists', { name, public: false });
    const p = { ...toPlaylist(raw, playlists.length), writable: true };
    playlists.unshift(p); tracks.set(p.id, []);
    open.push(p.id); remember(); render();
    document.querySelector(`.col[data-id="${CSS.escape(p.id)}"]`)?.scrollIntoView({ inline: 'nearest' });
    return p.id;
  } catch (e) { toast(e.message); return null; }
}
async function sendTo(target, from, keys, at, copy) {
  if (target === 'new') target = await createPlaylist();
  else if (target === 'bin') target = undefined;
  if (target !== null) await transfer(from, keys, target ?? null, at, copy);
}

/* ---------- is the chosen song in the other open playlists? ---------- */
// The same song can have several Spotify addresses (single, album), so title + main artist counts too.
const sameSong = (a, b) => (a.uri && a.uri === b.uri) || (!!a.by && a.name.toLowerCase() === b.name.toLowerCase() && a.by.split(', ')[0].toLowerCase() === b.by.split(', ')[0].toLowerCase());
const chosen = () => (sel.keys.size === 1 && tracks.get(sel.pid)?.find(t => sel.keys.has(t.key))) || null;
let lastChosen = null;
function scrollToTwins() {
  const t = chosen();
  if (t?.key === lastChosen) return;
  lastChosen = t?.key;
  document.querySelectorAll('.songs').forEach(box => {
    const row = box.querySelector('.song.twin');
    if (row) box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
  });
}

/* ---------- drawing ---------- */
function render() {
  const find = $('findPlaylist').value.toLowerCase();
  $('playlists').replaceChildren(...playlists.filter(p => p.name.toLowerCase().includes(find)).map(p => playlistButton(p)));
  $('undo').disabled = !undoStack.length;
  $('modeMove').setAttribute('aria-pressed', !copyMode); $('modeCopy').setAttribute('aria-pressed', copyMode);

  const board = $('board'), left = board.scrollLeft, old = new Map([...board.querySelectorAll('.col')].map(c => [c.dataset.id, c]));
  if (!open.length) return board.replaceChildren(h('p', { className: 'empty', textContent: 'Choose a playlist from the list to open it here. Open a few to sort between them.' }));
  // Keep column shells so lists keep their scroll position.
  const cols = open.map(id => old.get(id) || column(id));
  if (cols.length !== board.children.length || cols.some((c, i) => board.children[i] !== c)) board.replaceChildren(...cols);
  cols.forEach((c, i) => fill(c, i));
  board.scrollLeft = left;
  fresh.clear();
  scrollToTwins();
}
function playlistButton(p) {
  const n = open.indexOf(p.id) + 1;
  const li = h('li', {}, h('button', { className: `pl c${p.color}${n ? ' open' : ''}`, title: p.name, data: { id: p.id, drop: p.id, n: '' } },
    h('span', { textContent: p.name }), ...(n ? [h('i', { textContent: n })] : []), h('small', { textContent: p.total })));
  setCover(li.firstChild, p).setAttribute('aria-pressed', !!n);
  return li;
}
const ICON = { play: 'M4 2.2v11.6L13.5 8z', more: 'M3 6.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zm5 0a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zm5 0a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z', out: 'M3 3h4v1.500H4.500v7h7V9H13v4H3zm6-1h5v5h-1.500V4.600L7.500 9.600 6.400 8.500l5-5H9z', close: 'M3.500 2.400 8 6.900l4.500-4.500 1.100 1.100L9.100 8l4.500 4.500-1.100 1.100L8 9.100l-4.500 4.500-1.100-1.100L6.900 8 2.400 3.500z' };
function iconIn(el, name, label) {
  el.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${ICON[name]}"/></svg>`;
  el.setAttribute('aria-label', label); el.title = label;
  return el;
}
function column(id) {
  const p = pl(id);
  const tools = h('div', { className: 'tools' });
  if (!demo) tools.append(iconIn(h('a', { href: `https://open.spotify.com/playlist/${encodeURIComponent(id)}`, target: '_blank', rel: 'noopener' }), 'out', `Open ${p.name} in Spotify`));
  tools.append(iconIn(h('button', { data: { act: 'close' } }), 'close', `Close ${p.name}`));
  const col = setCover(h('article', { className: `col c${p.color}`, data: { id, drop: id } },
    h('header', {}, h('div', { className: 'cover' }), h('div', { className: 'head' }, h('h2', { textContent: p.name, title: p.name }),
      h('p', {}, h('span', { className: 'num' }), h('span', { className: 'count' }), h('span', { className: 'here' }))), tools),
    h('div', { className: 'songs' })), p);
  paint(col, p);
  return col;
}
function fill(col, i) {
  const id = col.dataset.id, p = pl(id), box = col.querySelector('.songs'), top = box.scrollTop;
  col.querySelector('.num').textContent = i + 1;
  col.querySelector('.count').textContent = count(p.total);
  const list = tracks.get(id), q = filter, t = sel.pid !== id && chosen(), here = col.querySelector('.here');
  const has = t && list?.some(x => sameSong(t, x));
  here.textContent = !t || !list ? (p.writable ? '' : 'Copy only') : has ? '✓ In here' : 'Not in here';
  here.classList.toggle('yes', !!has);
  here.title = p.writable ? '' : `This playlist belongs to ${p.owner}. You can copy songs out of it.`;
  if (!list) {
    if (!failed.has(id)) return box.replaceChildren(...Array.from({ length: 8 }, () => h('div', { className: 'wait' })));
    const msg = h('div', { className: 'msg' }, failed.get(id));
    msg.append(h('br'), h('button', { textContent: 'Try again', data: { act: 'retry' } }));
    return box.replaceChildren(msg);
  }
  const shown = q ? list.filter(t => (t.name + ' ' + t.by).toLowerCase().includes(q)) : list;
  box.replaceChildren(...(shown.length ? shown.map(x => songRow(id, x, has && sameSong(t, x))) : [h('div', { className: 'msg', textContent: q ? 'No songs match.' : 'Empty. Drop songs here.' })]));
  box.scrollTop = top;
}
function songRow(pid, t, twin) {
  const playing = now && now === t.uri;
  const art = h('div', { className: 'art' });
  if (t.img) art.append(h('img', { src: t.img, alt: '', loading: 'lazy', draggable: false }));
  else art.style.background = tint(t.name);
  const acts = h('div', { className: 'acts' },
    iconIn(h('button', { className: 'play', tabIndex: -1, data: { act: 'play' } }), 'play', `Play ${t.name}`),
    iconIn(h('button', { data: { act: 'send' } }), 'more', `Send ${t.name} to a playlist`));
  const on = sel.pid === pid && sel.keys.has(t.key);
  return h('div', { className: 'song' + (on ? ' sel' : '') + (twin ? ' twin' : '') + (fresh.has(t.key) ? ' fresh' : '') + (t.fixed ? ' off' : '') + (playing ? ' now' : ''), draggable: !t.fixed, data: { key: t.key } },
    art, h('div', { className: 'txt' }, h('b', { textContent: t.name, title: t.name }), h('span', { textContent: t.by })), h('time', { textContent: clock(t.ms) }), acts);
}
function select(pid, keys, anchor = keys[0]) { sel = { pid, keys: new Set(keys), anchor }; }
const reveal = () => document.querySelector('.song.sel')?.scrollIntoView({ block: 'nearest' });
const remember = () => { if (!demo) localStorage.setItem('sideshelf.open', JSON.stringify(open)); };

/* ---------- player bar ---------- */
const PLAY = 'M4 2.2v11.6L13.500 8z', PAUSE = 'M3.500 2.500h3v11h-3zm6 0h3v11h-3z';
let playing = null, seeking = false;                     // playing = id of the playlist the music comes from
function play(t) {
  if (!t || t.fixed) return;
  if (demo && !player.state.track) toast('The demo is silent. Connect Spotify to hear your songs.');
  playing = sel.pid;
  player.play(t, tracks.get(sel.pid));
}
function drawPlayer(before) {
  const s = player.state, t = s.track;
  $('dock').className = s.mode + (t ? '' : ' idle');
  $('fullPlayer').hidden = s.mode !== 'embed' || spotify.hasFullPlayer();
  if (t && t !== before) {
    const link = /^spotify:(track|episode):(\w+)$/.exec(t.uri), name = $('nowName');
    name.textContent = name.title = t.name;
    link ? name.href = `https://open.spotify.com/${link[1]}/${link[2]}` : name.removeAttribute('href');
    $('nowBy').textContent = $('nowBy').title = t.by;
    $('nowArt').hidden = false;
    $('nowArt').style.background = t.img ? '' : tint(t.name);
    $('nowArt').replaceChildren(...(t.img ? [h('img', { src: t.img, alt: '' })] : []));
    // When the music moves on by itself, the highlighted song follows it.
    const same = chosen()?.uri === now && sel.pid === playing && tracks.get(playing)?.find(x => x.uri === t.uri);
    now = t.uri;
    if (same && same.uri !== before?.uri) select(playing, [same.key]);
    render(); if (same) reveal();
  }
  $('toggle').querySelector('path').setAttribute('d', s.paused ? PLAY : PAUSE);
  $('toggle').setAttribute('aria-label', s.paused ? 'Play' : 'Pause');
  $('shuffle').setAttribute('aria-pressed', s.shuffle); $('repeat').setAttribute('aria-pressed', s.repeat);
  ['shuffle', 'prev', 'toggle', 'next', 'repeat', 'seek'].forEach(id => { $(id).disabled = !t; });
  $('volume').value = s.volume * 100; $('volume').style.setProperty('--p', s.volume * 100 + '%');
  drawTime();
}
function drawTime() {
  const { duration } = player.state, at = seeking ? $('seek').value / 1000 * duration : player.position();
  if (!seeking) $('seek').value = duration ? at / duration * 1000 : 0;
  $('seek').style.setProperty('--p', $('seek').value / 10 + '%');
  $('seek').setAttribute('aria-valuetext', clock(at));
  $('elapsed').textContent = clock(at); $('total').textContent = clock(duration);
}
setInterval(() => { if (!player.state.paused) drawTime(); }, 500);
$('toggle').onclick = player.toggle; $('next').onclick = player.next; $('prev').onclick = player.previous; $('repeat').onclick = player.repeat;
$('shuffle').onclick = () => player.shuffle(tracks.get(playing) || []);
$('seek').oninput = () => { seeking = true; drawTime(); };
$('seek').onchange = () => { seeking = false; player.seek($('seek').value / 1000 * player.state.duration); $('seek').blur(); };
$('volume').oninput = () => { player.volume($('volume').value / 100); $('volume').style.setProperty('--p', $('volume').value + '%'); };
$('volume').onchange = () => $('volume').blur();
$('fullPlayer').onclick = () => spotify.beginLogin();

/* ---------- mouse and keyboard ---------- */
const at = el => { const row = el.closest('.song'), pid = el.closest('.col')?.dataset.id; return { row, pid, key: row && +row.dataset.key }; };
const trackBy = (pid, key) => tracks.get(pid)?.find(t => t.key === key);
const visible = pid => [...document.querySelectorAll(`.col[data-id="${CSS.escape(pid)}"] .song`)].map(r => +r.dataset.key);

$('board').addEventListener('dblclick', e => {
  const { row, pid, key } = at(e.target);
  if (row && !e.target.closest('button')) { select(pid, [key]); play(trackBy(pid, key)); }
});
$('board').addEventListener('click', e => {
  const { row, pid, key } = at(e.target), act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'close') { open = open.filter(x => x !== pid); if (sel.pid === pid) select(null, []); remember(); return render(); }
  if (act === 'retry') { const p = ensureLoaded(pid); render(); return p; }
  if (!row) return;
  if (act === 'play') { select(pid, [key]); render(); return play(trackBy(pid, key)); }
  if (act === 'send') { if (sel.pid !== pid || !sel.keys.has(key)) select(pid, [key]); render(); return openSend(); }
  if (sel.pid === pid && e.shiftKey && sel.anchor) {
    const keys = visible(pid), [a, b] = [keys.indexOf(sel.anchor), keys.indexOf(key)].sort((x, y) => x - y);
    select(pid, keys.slice(Math.max(a, 0), b + 1), sel.anchor);
  } else if (sel.pid === pid && (e.ctrlKey || e.metaKey)) {
    sel.keys.has(key) ? sel.keys.delete(key) : sel.keys.add(key); sel.anchor = key;
  } else select(pid, [key]);
  render();
});
$('playlists').addEventListener('click', e => {
  const id = e.target.closest('.pl')?.dataset.id;
  if (!id) return;
  if (open.includes(id)) open = open.filter(x => x !== id);
  else { open.push(id); ensureLoaded(id); }
  remember(); render();
  document.querySelector(`.col[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ inline: 'nearest' });
  document.querySelector(`.pl[data-id="${CSS.escape(id)}"]`)?.focus();
});

document.addEventListener('keydown', e => {
  if ($('app').hidden || document.querySelector('dialog[open]') || e.target.matches('input')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); return undo(); }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key.startsWith('Arrow') && open.length) {
    const c = Math.max(open.indexOf(sel.pid), 0);
    e.preventDefault();
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const pid = open[Math.min(Math.max(c + (e.key === 'ArrowRight' ? 1 : -1), 0), open.length - 1)], keys = visible(pid);
      if (keys.length) select(pid, [keys[0]]);
    } else {
      const pid = open[c], keys = visible(pid), i = keys.indexOf(sel.anchor);
      if (keys.length) select(pid, [keys[i < 0 ? 0 : Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), keys.length - 1)]]);
    }
    render(); return reveal();
  }
  if (!sel.keys.size) return;
  if (/^[1-9]$/.test(e.key) && open[e.key - 1] && open[e.key - 1] !== sel.pid) transfer(sel.pid, new Set(sel.keys), open[e.key - 1]);
  else if (e.key === 'Delete' || e.key === 'Backspace') transfer(sel.pid, new Set(sel.keys), null);
  else if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); const t = trackBy(sel.pid, [...sel.keys][0]); t && now === t.uri ? player.toggle() : play(t); }
});

/* ---------- drag and drop ---------- */
const clearMarks = () => document.querySelectorAll('.over,.before,.after').forEach(x => x.classList.remove('over', 'before', 'after'));
document.addEventListener('dragstart', e => {
  const { row, pid, key } = e.target.closest?.('.song') ? at(e.target) : {};
  if (!row) return;
  if (sel.pid !== pid || !sel.keys.has(key)) {
    select(pid, [key]);
    document.querySelectorAll('.song.sel').forEach(x => x.classList.remove('sel'));   // no re-render: it would cancel the drag
    row.classList.add('sel');
  }
  drag = { pid, keys: new Set(sel.keys) };
  e.dataTransfer.effectAllowed = 'copyMove';
  const t = trackBy(pid, key), n = drag.keys.size;
  e.dataTransfer.setData('text/plain', t.name);
  const ghost = h('div', { className: 'ghost' }, row.querySelector('.art').cloneNode(true), h('span', { textContent: n > 1 ? count(n) : t.name }));
  document.body.append(ghost); e.dataTransfer.setDragImage(ghost, 20, 25); setTimeout(() => ghost.remove());
  requestAnimationFrame(() => { document.querySelectorAll('.song.sel').forEach(x => x.classList.add('drag')); if (drag) document.body.classList.add('dragging'); });
});
const isCopy = e => copyMode !== (e.ctrlKey || e.altKey);        // hold Ctrl (Option on Mac) to flip the mode
document.addEventListener('dragover', e => {
  const zone = drag && e.target.closest?.('[data-drop]');
  clearMarks();
  if (!zone) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = isCopy(e) && zone.id !== 'bin' ? 'copy' : 'move';
  const row = e.target.closest('.song');
  if (row) { const r = row.getBoundingClientRect(); row.classList.add(e.clientY < r.top + r.height / 2 ? 'before' : 'after'); }
  if (!row || zone.dataset.drop !== drag.pid) zone.classList.add('over');
});
document.addEventListener('drop', e => {
  const zone = drag && e.target.closest?.('[data-drop]');
  if (!zone) return;
  e.preventDefault();
  const { pid, keys } = drag, row = e.target.closest('.song'), target = zone.dataset.drop;
  let index;
  if (row) { const r = row.getBoundingClientRect(); index = tracks.get(target).findIndex(t => t.key === +row.dataset.key) + (e.clientY < r.top + r.height / 2 ? 0 : 1); }
  else if (target === pid && e.target.closest('.songs')) index = tracks.get(pid).length;
  const copy = isCopy(e);
  endDrag(); sendTo(target, pid, keys, index, copy);
});
const endDrag = () => { drag = null; document.body.classList.remove('dragging'); clearMarks(); document.querySelectorAll('.song.drag').forEach(x => x.classList.remove('drag')); };
document.addEventListener('dragend', endDrag);

/* ---------- "send to" list: works on phones and without a mouse ---------- */
function openSend() {
  const picked = tracks.get(sel.pid).filter(t => sel.keys.has(t.key));
  $('sendTitle').textContent = `${copyMode || !pl(sel.pid).writable ? 'Copy' : 'Move'} ${picked.length === 1 ? picked[0].name : count(picked.length)} to`;
  const link = picked.length === 1 && /^spotify:(track|episode):(\w+)$/.exec(picked[0].uri);
  $('openSong').hidden = !link;
  if (link) $('openSong').href = `https://open.spotify.com/${link[1]}/${link[2]}`;
  $('sendFind').value = ''; fillSend(); $('sendDlg').showModal();
}
function fillSend() {
  const q = $('sendFind').value.toLowerCase(), rank = p => (open.indexOf(p.id) + 1) || 99;
  const extra = (id, text) => h('li', {}, h('button', { className: 'pl', textContent: text, data: { id, n: id === 'new' ? '+' : '–' } }));
  $('sendList').replaceChildren(
    ...playlists.filter(p => p.writable && p.id !== sel.pid && p.name.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b)).map(playlistButton),
    extra('new', 'New playlist'), ...(pl(sel.pid).writable ? [extra('bin', 'Remove from this playlist')] : []));
}
$('sendFind').oninput = fillSend;
$('sendList').addEventListener('click', e => {
  const id = e.target.closest('.pl')?.dataset.id;
  if (!id) return;
  $('sendDlg').close(); sendTo(id, sel.pid, new Set(sel.keys));
});

/* ---------- buttons and start-up ---------- */
$('modeMove').onclick = () => { copyMode = false; render(); };
$('modeCopy').onclick = () => { copyMode = true; render(); };
$('undo').onclick = undo;
$('newPlaylist').onclick = createPlaylist;
$('findPlaylist').oninput = render;
$('findSong').oninput = () => { filter = $('findSong').value.trim().toLowerCase(); render(); };
$('toggleList').onclick = () => $('toggleList').setAttribute('aria-expanded', $('library').classList.toggle('show'));
$('signout').onclick = () => {
  if (pending) return toast('Still saving. Try again in a moment.');
  if (!demo) { spotify.signOut(); localStorage.removeItem('sideshelf.open'); }
  location.href = spotify.redirectUri;
};
$('copyRedirect').onclick = async () => {
  try { await navigator.clipboard.writeText(spotify.redirectUri); $('copyRedirect').textContent = 'Copied'; }
  catch { getSelection().selectAllChildren($('redirect')); }
};
$('connect').onclick = () => {
  const id = $('clientId').value.trim();
  if (!/^[0-9a-f]{32}$/i.test(id)) { $('setup').open = true; $('clientId').focus(); return showError('Add your Spotify Client ID below first. The steps take about two minutes.'); }
  localStorage.setItem('sideshelf.client', id);
  spotify.beginLogin();
};
$('demo').onclick = () => { demo = true; start(); };
addEventListener('beforeunload', e => { if (pending && !demo) e.preventDefault(); });

let playerReady = false;
const showError = t => { $('welcomeError').textContent = t; $('welcomeError').hidden = !t; };
function showWelcome(error = '') { $('app').hidden = true; $('welcome').hidden = false; showError(error); }

async function start() {
  api = demo ? demoApi : spotify.api;
  $('welcome').hidden = true; $('app').hidden = false;
  $('signout').textContent = demo ? 'Leave demo' : 'Sign out';
  setStatus('Loading your playlists…');
  try {
    me = await api('GET', '/me');
    await loadPlaylists();
  } catch (e) { return showWelcome(e.message); }
  const saved = demo ? [] : JSON.parse(localStorage.getItem('sideshelf.open') || '[]').filter(pl);
  open = saved.length ? saved : playlists.slice(0, 4).map(p => p.id);
  setStatus(demo ? 'Demo: nothing is saved' : `${playlists.length} playlists`);
  open.forEach(id => ensureLoaded(id));
  render();
  if (!playerReady) { playerReady = true; player.setup({ demo, onChange: drawPlayer, onWarn: toast }); }
}

$('redirect').textContent = spotify.redirectUri;
$('clientId').value = spotify.getClientId();
if (window.SIDESHELF_CLIENT_ID) $('setup').hidden = true;
try {
  await spotify.finishLogin();
  if (new URLSearchParams(location.search).has('demo')) demo = true;
  if (demo || spotify.signedIn()) start();
} catch (e) { showWelcome(e.message); }
