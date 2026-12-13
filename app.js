import * as spotify from './spotify.js?v=8';
import { demoApi } from './demo.js?v=10';
import { planMerge, missingFrom } from './merge.js?v=10';
import * as player from './player.js?v=8';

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
function toast(text, canUndo) {
  (document.querySelector('dialog[open]') || document.body).append($('toast'));      // stay above an open box
  $('toast').replaceChildren(text, ...(canUndo ? [h('button', { textContent: 'Undo', onclick: undo })] : [])); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

/* ---------- loading ---------- */
async function allPages(path, size) {
  const get = offset => api('GET', `${path}${path.includes('?') ? '&' : '?'}limit=${size}&offset=${offset}`);
  const first = await get(0), pages = [first.items], offsets = [];
  for (let o = size; o < first.total; o += size) offsets.push(o);
  await Promise.all([1, 2, 3, 4].map(async () => { while (offsets.length) { const o = offsets.shift(); pages[o / size] = (await get(o)).items; } }));
  return pages.flat();
}
async function loadPlaylists() {
  const [user, all] = await Promise.all([api('GET', '/me'), allPages('/me/playlists', 50)]);
  me = user;
  playlists = all.filter(Boolean).map(toPlaylist);
}
const toPlaylist = (p, i) => ({
  id: p.id, name: p.name || 'Untitled', total: (p.items || p.tracks)?.total ?? 0, owner: p.owner?.display_name || 'someone else',
  mine: p.owner?.id === me.id, writable: p.owner?.id === me.id || p.collaborative, color: i % 8, img: p.images?.[0]?.url,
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
  return `hsl(${Math.round(Math.atan2(y, x) * 180 / Math.PI)} ${sum ? Math.round(Math.min(55, 12 + vivid * 60)) : 0}% 25%)`;
}
function paint(el, p) {
  if (!p.img) return;
  if (!tones.has(p.id)) tones.set(p.id, toneOf(p.img).catch(() => null));   // not readable: keep the built-in colour
  tones.get(p.id).then(tone => tone && el.style.setProperty('--c', tone));
}
const setCover = (el, p) => { if (p.img) el.style.setProperty('--img', `url(${JSON.stringify(p.img)})`); return el; };
// A steady made-up colour for songs that have no cover picture.
const tint = s => { let n = 0; for (const c of s) n = (n * 31 + c.charCodeAt(0)) % 360; return `linear-gradient(135deg, hsl(${n} 60% 50%), hsl(${n + 50} 65% 24%))`; };
function toTrack({ item, is_local }) {
  const images = item?.album?.images || item?.images || item?.show?.images || [];
  const name = item?.name || 'Unavailable song', by = item?.artists?.map(a => a.name).join(', ') || item?.show?.name || '';
  return {
    key: nextKey++, uri: item?.uri, name, by, ms: item?.duration_ms || 0,
    find: (name + ' ' + by).toLowerCase(), same: by && (name + '|' + by.split(', ')[0]).toLowerCase(),
    img: images.at(-1)?.url, fixed: !item?.uri || is_local,   // Spotify's API can't add local files
  };
}
const FIELDS = encodeURIComponent('total,items(is_local,item(uri,name,duration_ms,artists(name),album(images),images,show(name,images)))');
const fetchTracks = async id => (await allPages(`/playlists/${id}/items?additional_types=track,episode&fields=${FIELDS}`, 100)).map(toTrack);
const loading = new Map();
function ensureLoaded(id) {
  if (tracks.has(id)) return Promise.resolve(true);
  if (loading.has(id)) return loading.get(id);
  failed.delete(id);
  const gen = generation;
  const job = (async () => {
    try {
      await chain;                                   // let earlier changes land first
      const list = await fetchTracks(id);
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
    : `${taking ? 'Moved' : 'Copied'} ${what} to ${pl(to).name}.`, true);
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
  if ($('sendDlg').open) $('sendDlg').close();
  step(); sel = { pid: null, keys: new Set(), anchor: null };
  toast('Undone.'); render();
}

function addPlaylist(raw) {
  const p = { ...toPlaylist(raw, playlists.length), mine: true, writable: true };
  playlists.unshift(p); tracks.set(p.id, []); open.push(p.id); remember(); render();
  return p;
}
async function createPlaylist() {
  const dlg = $('nameDlg'); $('nameInput').value = ''; dlg.returnValue = ''; dlg.showModal();
  await new Promise(r => dlg.addEventListener('close', r, { once: true }));
  const name = $('nameInput').value.trim();
  if (dlg.returnValue !== 'ok' || !name) return null;
  try {
    const raw = await api('POST', '/me/playlists', { name, public: false });
    const p = addPlaylist(raw);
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
const sameSong = (a, b) => (a.uri && a.uri === b.uri) || (!!a.same && a.same === b.same);
const chosen = () => (sel.keys.size === 1 && tracks.get(sel.pid)?.find(t => sel.keys.has(t.key))) || null;
let lastChosen = null;
function scrollToTwins() {
  const t = chosen();
  if (t?.key === lastChosen) return;
  lastChosen = t?.key;
  document.querySelectorAll('.songs').forEach(box => {
    const row = box.querySelector('.song.twin');
    if (!row) return;
    const gap = row.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 3;
    box.scrollBy({ top: gap, behavior: Math.abs(gap) < 1500 ? 'smooth' : 'instant' });
  });
}

/* ---------- drawing ---------- */
let drawnList = '';
function render() {
  const find = $('findPlaylist').value.toLowerCase();
  const listKey = JSON.stringify([find, open, playlists.map(p => [p.id, p.total])]);
  if (listKey !== drawnList) { drawnList = listKey; $('playlists').replaceChildren(...playlists.filter(p => p.name.toLowerCase().includes(find)).map(p => playlistButton(p))); }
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
      h('p', {}, h('span', { className: 'num' }), h('span', { className: 'count' }), h('button', { className: 'here', data: { act: 'take' } }))), tools),
    h('div', { className: 'songs' })), p);
  paint(col, p);
  return col;
}
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
function fill(col, i) {
  const id = col.dataset.id, p = pl(id), box = col.querySelector('.songs'), here = col.querySelector('.here'), list = tracks.get(id);
  setText(col.querySelector('.num'), String(i + 1)); setText(col.querySelector('.count'), count(p.total));

  // With a song chosen, every other column says whether it has it, or offers to take it.
  const other = list && sel.pid && sel.pid !== id, t = other && chosen(), n = other ? sel.keys.size : 0;
  const has = !!t && list.some(x => sameSong(t, x)), takes = n > 0 && !has && p.writable && !t?.fixed;
  const verb = copyMode || !pl(sel.pid)?.writable ? 'Copy' : 'Move';
  setText(here, has ? '✓ In here' : takes ? `+ ${verb} ${n > 1 ? n + ' ' : ''}here` : p.writable ? '' : 'Copy only');
  here.className = 'here' + (has ? ' yes' : takes ? ' take' : '');
  here.disabled = !takes;
  here.title = has ? 'This playlist already has the song' : takes ? `${verb} to ${p.name} (press ${i + 1})` : p.writable ? '' : `This playlist belongs to ${p.owner}. You can copy songs out of it.`;

  if (!list) {
    box.list = null;
    if (!failed.has(id)) return box.querySelector('.wait') || box.replaceChildren(...Array.from({ length: 8 }, () => h('div', { className: 'wait' })));
    const msg = h('div', { className: 'msg' }, failed.get(id));
    msg.append(h('br'), h('button', { textContent: 'Try again', data: { act: 'retry' } }));
    return box.replaceChildren(msg);
  }
  if (box.list !== list || box.filter !== filter) {
    const old = box.rows || new Map(), rows = new Map();
    const shown = filter ? list.filter(x => x.find.includes(filter)) : list;
    for (const x of shown) rows.set(x.key, old.get(x.key) || songRow(x));
    for (const el of [...box.children]) if (rows.get(+el.dataset.key) !== el) el.remove();
    let next = box.firstChild;
    for (const row of rows.values()) row === next ? next = next.nextSibling : box.insertBefore(row, next);
    if (!rows.size) box.append(h('div', { className: 'msg', textContent: filter ? 'No songs match.' : 'Empty. Drop songs here.' }));
    Object.assign(box, { list, filter, rows });
  }
  for (const [key, row] of box.rows) {
    const c = row.classList;
    c.toggle('sel', sel.pid === id && sel.keys.has(key));
    c.toggle('twin', has && sameSong(t, row.track));
    c.toggle('now', !!now && now === row.track.uri);
    if (fresh.has(key)) { c.add('fresh'); setTimeout(() => c.remove('fresh'), 1500); }
  }
}
const rowShape = document.createElement('template');
rowShape.innerHTML = `<div class="song"><div class="art"></div><div class="txt"><b></b><span></span></div><time></time><div class="acts">
  <button class="play" tabindex="-1" data-act="play" title="Play"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${ICON.play}"/></svg></button>
  <button data-act="send" title="Send to a playlist"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${ICON.more}"/></svg></button></div></div>`;
function songRow(t) {
  const row = rowShape.content.firstChild.cloneNode(true), [art, txt, time, acts] = row.children;
  row.track = t; row.dataset.key = t.key; row.draggable = !t.fixed; row.classList.toggle('off', t.fixed);
  if (t.img) art.append(h('img', { alt: '', loading: 'lazy', decoding: 'async', draggable: false, src: t.img }));
  else art.style.background = tint(t.name);
  txt.firstChild.textContent = txt.firstChild.title = t.name; txt.lastChild.textContent = t.by;
  time.textContent = clock(t.ms);
  acts.children[0].setAttribute('aria-label', `Play ${t.name}`); acts.children[1].setAttribute('aria-label', `Send ${t.name} to a playlist`);
  return row;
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
  $('toggle').classList.toggle('busy', s.loading);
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

$('board').addEventListener('contextmenu', e => {             // right-click a song to send it somewhere
  const { row, pid, key } = at(e.target);
  if (!row) return;
  e.preventDefault();
  if (sel.pid !== pid || !sel.keys.has(key)) select(pid, [key]);
  render(); openSend();
});
$('board').addEventListener('dblclick', e => {
  const { row, pid, key } = at(e.target);
  if (row && !e.target.closest('button')) { select(pid, [key]); play(trackBy(pid, key)); }
});
$('board').addEventListener('click', e => {
  const { row, pid, key } = at(e.target), act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'close') { open = open.filter(x => x !== pid); if (sel.pid === pid) select(null, []); remember(); return render(); }
  if (act === 'take') return transfer(sel.pid, new Set(sel.keys), pid);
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
let sendCopies = false;
const sending = new Set();                               // playlists being added to right now
const pickedSongs = () => (tracks.get(sel.pid) || []).filter(t => sel.keys.has(t.key) && !t.fixed);
function openSend() {
  const songs = pickedSongs(), t = songs[0], from = pl(sel.pid);
  if (!t) return toast("Spotify doesn't let apps move local or unavailable songs.");
  sendCopies = copyMode || !from.writable;
  $('sendTitle').textContent = songs.length === 1 ? t.name : count(songs.length);
  $('sendBy').textContent = songs.length === 1 ? t.by : `From ${from.name}`;
  $('sendArt').style.background = t.img ? '' : tint(t.name);
  $('sendArt').replaceChildren(...(t.img ? [h('img', { src: t.img, alt: '' })] : []));
  const link = songs.length === 1 && /^spotify:(track|episode):(\w+)$/.exec(t.uri);
  $('openSong').hidden = !link;
  if (link) $('openSong').href = `https://open.spotify.com/${link[1]}/${link[2]}`;
  $('sendRemove').hidden = !from.writable; $('sendRemove').textContent = `Remove from ${from.name}`;
  $('sendMove').disabled = !from.writable;
  $('sendFind').value = ''; fillSend(); $('sendList').scrollTop = 0; $('sendDlg').showModal();
}
function fillSend() {
  const q = $('sendFind').value.trim().toLowerCase(), rank = p => (open.indexOf(p.id) + 1) || 99, songs = pickedSongs();
  $('sendMove').setAttribute('aria-pressed', !sendCopies); $('sendCopy').setAttribute('aria-pressed', sendCopies);
  const row = p => {
    const n = open.indexOf(p.id) + 1, list = tracks.get(p.id), has = list && songs.every(t => list.some(x => sameSong(t, x)));
    const mark = sending.has(p.id) ? 'Adding…' : has ? '✓ In here' : sendCopies ? '+ Copy' : 'Move';
    return h('li', {}, setCover(h('button', { className: `pick c${p.color}${has ? ' has' : ''}`, disabled: sending.has(p.id), data: { id: p.id } },
      h('div', { className: 'cover' }), h('div', { className: 'txt' }, h('b', { textContent: p.name }), h('span', { textContent: count(p.total) + (n ? ` · Open as ${n}` : '') })),
      h('em', { textContent: mark })), p));
  };
  const top = $('sendList').scrollTop;
  $('sendList').replaceChildren(
    h('li', {}, h('button', { className: 'pick new', data: { id: 'new' } }, h('div', { className: 'cover', textContent: '+' }), h('div', { className: 'txt' }, h('b', { textContent: 'New playlist' })))),
    ...playlists.filter(p => p.writable && p.id !== sel.pid && p.name.toLowerCase().includes(q)).sort((a, b) => rank(a) - rank(b)).map(row));
  $('sendList').scrollTop = top;
}
async function pick(id) {
  const from = sel.pid, keys = new Set(sel.keys);
  if (id === 'new' || !sendCopies) { $('sendDlg').close(); return sendTo(id, from, keys, undefined, sendCopies); }
  sending.add(id); fillSend();                           // copying keeps the box open, to add to several
  try { await transfer(from, keys, id, undefined, true); } finally { sending.delete(id); fillSend(); }
}
$('sendFind').oninput = fillSend;
$('sendFind').onkeydown = e => {                         // type a name, press Enter
  const first = e.key === 'Enter' && $('sendFind').value && $('sendList').querySelectorAll('.pick')[1];
  if (first) pick(first.dataset.id);
};
$('sendList').onclick = e => { const id = e.target.closest('.pick')?.dataset.id; if (id) pick(id); };
$('sendMove').onclick = () => { sendCopies = false; fillSend(); };
$('sendCopy').onclick = () => { sendCopies = true; fillSend(); };
$('sendRemove').onclick = () => { $('sendDlg').close(); transfer(sel.pid, new Set(sel.keys), null); };
$('sendClose').onclick = $('sendDone').onclick = () => $('sendDlg').close();
$('sendDlg').onclick = e => { if (e.target === $('sendDlg')) $('sendDlg').close(); };   // click outside
$('sendDlg').onclose = () => document.body.append($('toast'));

/* ---------- merging playlists ---------- */
let mergePick = [], mergeTarget = '', merging = false;   // mergePick = chosen playlist ids, in order
$('openMerge').onclick = () => {
  mergePick = sel.pid ? [sel.pid] : []; mergeTarget = '';
  $('mergeFind').value = $('mergeName').value = '';
  $('mergeForm').hidden = false; $('mergeLeft').hidden = true; $('mergeGo').textContent = 'Merge';
  $('mergeTitle').textContent = 'Merge playlists';
  $('mergeSub').textContent = 'Choose two or more. A song they share is added only once.';
  drawMerge(); $('mergeDlg').showModal(); $('mergeList').scrollTop = 0;
};
const mergeSources = () => mergePick.filter(id => id !== mergeTarget);
function drawMerge() {
  const q = $('mergeFind').value.trim().toLowerCase(), top = $('mergeList').scrollTop;
  const focused = document.activeElement?.closest?.('#mergeList .pick')?.dataset.id;
  $('mergeList').replaceChildren(...playlists.filter(p => p.name.toLowerCase().includes(q)).map(p => {
    const on = mergePick.includes(p.id);
    const b = setCover(h('button', { className: `pick c${p.color}${on ? ' on' : ''}`, disabled: merging, data: { id: p.id } },
      h('div', { className: 'cover' }), h('div', { className: 'txt' }, h('b', { textContent: p.name }), h('span', { textContent: count(p.total) + (p.mine ? '' : ` · by ${p.owner}`) })),
      h('i', { className: 'tick', textContent: on ? '✓' : '' })), p);
    b.setAttribute('role', 'checkbox'); b.setAttribute('aria-checked', on);
    return h('li', {}, b);
  }));
  $('mergeList').scrollTop = top;
  if (focused) $('mergeList').querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();

  const chosen = mergePick.map(pl).filter(p => p?.writable), others = playlists.filter(p => p.writable && !mergePick.includes(p.id));
  if (mergeTarget !== 'new' && !pl(mergeTarget)?.writable) mergeTarget = '';
  mergeTarget ||= chosen[0]?.id || 'new';
  const group = (label, list) => list.length ? [Object.assign(document.createElement('optgroup'), { label })].map(g => { g.append(...list.map(p => new Option(p.name, p.id))); return g; }) : [];
  $('mergeInto').replaceChildren(new Option('A new playlist', 'new'), ...group('Chosen playlists', chosen), ...group('Your other playlists', others));
  $('mergeInto').value = mergeTarget; $('mergeInto').disabled = $('mergeName').disabled = merging;
  $('mergeName').hidden = mergeTarget !== 'new';

  const ids = mergeTarget === 'new' ? mergePick : [...new Set([mergeTarget, ...mergePick])];
  const waiting = ids.filter(id => !tracks.has(id)), broken = waiting.find(id => failed.has(id));
  let text = '', ready = false;
  if (ids.length < 2) text = mergePick.length ? 'Choose one more playlist.' : '';
  else if (broken) text = `${pl(broken).name} couldn't be opened, so it can't be merged.`;
  else if (waiting.length) { text = 'Comparing songs…'; waiting.forEach(id => ensureLoaded(id).then(() => { if ($('mergeDlg').open && !$('mergeForm').hidden && !merging) drawMerge(); })); }
  else {
    const base = tracks.get(mergeTarget) || [], plan = planMerge(base, mergeSources().map(id => tracks.get(id)));
    text = `${count(base.length + plan.add.length)} in total. Adds ${plan.add.length}${plan.skipped ? `, skips ${plan.skipped} repeated` : ''}.` + (plan.stuck ? ` ${count(plan.stuck)} can't be copied by apps.` : '');
    ready = mergeTarget !== 'new' || !!$('mergeName').value.trim();
    if (!ready) text += ' Name the new playlist to continue.';
  }
  if (!merging) { $('mergeSum').textContent = text; $('mergeGo').disabled = !ready; }
}
async function runMerge() {
  const sources = mergeSources();
  merging = true; $('mergeGo').disabled = true; drawMerge();
  const say = t => { $('mergeSum').textContent = t; };
  say('Merging…');
  let done = false, to = mergeTarget, plan;
  try {
    await chain;                                         // let earlier changes land first
    if (to === 'new') to = addPlaylist(await api('POST', '/me/playlists', { name: $('mergeName').value.trim(), public: false })).id;
    mergeTarget = to;                                    // a second try reuses the playlist it made
    const base = tracks.get(to);
    plan = planMerge(base, sources.map(id => tracks.get(id)));
    const added = plan.add.map(t => ({ ...t, key: nextKey++ })), uris = added.map(t => t.uri);
    setTracks(to, [...base, ...added]); fresh = new Set(added.slice(0, 40).map(t => t.key)); render();
    if (uris.length) {
      save(async () => {
        let at = base.length;
        for (const part of chunks(uris)) { await addRemote(to, part, at); at += part.length; say(`Merging… ${at - base.length} of ${uris.length}`); }
        done = true;
      });
      await chain;
      if (done) undoStack.push(() => { takeOut(to, new Set(uris)); save(() => removeRemote(to, uris)); });
    } else done = true;
  } catch (e) { toast(e.message); }
  merging = false;
  if (!done) { say("The merge didn't finish. Nothing was deleted, and it's safe to try again."); $('mergeGo').disabled = false; return drawMergeSoon(); }
  if (!open.includes(to)) { open.push(to); remember(); }
  render(); showLeftovers(to, sources, plan);
}
const drawMergeSoon = () => setTimeout(() => { if ($('mergeDlg').open && !merging) drawMerge(); }, 4000);

// After a merge: offer to delete the playlists that are no longer needed.
function showLeftovers(to, sources, plan) {
  const left = sources.map(pl).filter(p => p?.mine);
  $('mergeForm').hidden = true; $('mergeLeft').hidden = !left.length;
  $('mergeTitle').textContent = `Merged into ${pl(to).name}`;
  $('mergeSub').textContent = `${count(tracks.get(to).length)} in total: ${plan.add.length} added${plan.skipped ? `, ${plan.skipped} repeated and skipped` : ''}.`;
  $('mergeSum').textContent = left.length ? 'Still need the old ones? Keep them, or delete them here.' : '';
  $('mergeGo').textContent = 'Done'; $('mergeGo').disabled = false;
  $('mergeLeft').replaceChildren(...left.map(p => {
    const note = h('span', { textContent: count(p.total) }), button = h('button', { className: 'danger', textContent: 'Delete playlist' });
    button.setAttribute('aria-label', `Delete ${p.name}`);
    const stuck = tracks.get(p.id).filter(t => t.fixed).length;
    if (stuck) { button.disabled = true; note.textContent = `Has ${count(stuck)} that apps can't copy. Delete it in Spotify if you don't need them.`; }
    button.onclick = async () => {
      button.disabled = true; button.textContent = 'Checking…';
      try {
        const undoDelete = await deletePlaylist(p, to);
        note.textContent = 'Deleted'; button.textContent = 'Undo'; button.className = ''; button.disabled = false;
        button.onclick = async () => { button.disabled = true; if (await undoDelete()) { note.textContent = 'Restored'; button.remove(); } else button.disabled = false; };
      } catch (e) { note.textContent = e.message; button.textContent = 'Try again'; button.disabled = false; }
    };
    return h('li', { className: 'left' }, setCover(h('div', { className: `cover c${p.color}` }), p), h('div', { className: 'txt' }, h('b', { textContent: p.name }), note), button);
  }));
}
const libraryPath = p => `/me/library?uris=${encodeURIComponent('spotify:playlist:' + p.id)}`;
async function deletePlaylist(p, to) {
  await chain;
  // Ask Spotify for both playlists as they are now, in case something changed elsewhere.
  const [target, source] = await Promise.all([fetchTracks(to), fetchTracks(p.id)]);
  const lost = missingFrom(target, source);
  if (lost) throw new Error(`Not deleted: ${count(lost)} ${lost === 1 ? "isn't" : "aren't"} in ${pl(to).name} yet.`);
  try { await api('DELETE', libraryPath(p)); }
  catch (e) { console.warn(e); throw new Error(`Spotify didn't let Sideshelf delete it. Its songs are all in ${pl(to).name}, so you can delete it in Spotify.`); }
  const at = playlists.indexOf(p), column = open.indexOf(p.id), list = tracks.get(p.id);
  playlists = playlists.filter(x => x !== p); open = open.filter(id => id !== p.id); tracks.delete(p.id);
  if (sel.pid === p.id) select(null, []);
  undoStack = [];                                        // earlier steps may involve the deleted playlist
  remember(); render();
  return async () => {
    try { await api('PUT', libraryPath(p)); }
    catch { toast("Couldn't restore it here. You can restore it at spotify.com/account/recover-playlists."); return false; }
    playlists.splice(at, 0, p); tracks.set(p.id, list || source);
    if (column >= 0) open.splice(column, 0, p.id);
    remember(); render();
    return true;
  };
}
$('mergeList').onclick = e => {
  const id = e.target.closest('.pick')?.dataset.id;
  if (!id || merging) return;
  mergePick = mergePick.includes(id) ? mergePick.filter(x => x !== id) : [...mergePick, id];
  if (mergeTarget !== 'new' && !mergePick.includes(mergeTarget)) mergeTarget = '';
  if (mergePick.length === 1) mergeTarget = '';
  drawMerge();
};
$('mergeFind').oninput = $('mergeName').oninput = drawMerge;
$('mergeInto').onchange = () => { mergeTarget = $('mergeInto').value; drawMerge(); if (mergeTarget === 'new') $('mergeName').focus(); };
$('mergeGo').onclick = () => $('mergeForm').hidden ? $('mergeDlg').close() : runMerge();
$('mergeClose').onclick = () => { if (!merging) $('mergeDlg').close(); };
$('mergeDlg').oncancel = e => { if (merging) e.preventDefault(); };
$('mergeDlg').onclick = e => { if (e.target === $('mergeDlg') && !merging) $('mergeDlg').close(); };
$('mergeDlg').onclose = () => document.body.append($('toast'));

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
    await loadPlaylists();
  } catch (e) { return showWelcome(e.message); }
  const saved = demo ? [] : JSON.parse(localStorage.getItem('sideshelf.open') || '[]').filter(pl);
  open = saved.length ? saved : playlists.slice(0, 4).map(p => p.id);
  setStatus(demo ? 'Demo: nothing is saved' : `${playlists.length} playlists`);
  render();
  open.forEach(id => ensureLoaded(id).then(() => player.warm(tracks.get(open[0])?.find(t => !t.fixed)?.uri)));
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
