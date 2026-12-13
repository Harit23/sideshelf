// A small in-memory stand-in for Spotify, with invented songs. Nothing leaves the page.
const names = `Paper Lanterns|Slow Orbit|Salt and Neon|Kitchen Radio|Glass Harbour|Two Trains Home|Marigold|Static Bloom|Low Tide FM|Velvet Engine|Northbound|Sugar Math|Ghost Elevator|Copper Sun|Half Past Never|Tiny Thunder|Monsoon Letters|Blue Scooter|Rooftop Gravity|Echo Park Bench|Night Laundry|Cardamom|Runaway Kite|Concrete Garden|Soft Machines|Last Bus Out`.split('|');
const bands = ['Ivory Lane', 'Mira & the Tides', 'Oslo Parade', 'Juno Kapoor', 'The Quiet Arcade', 'Dev Rao'];
const song = i => ({ uri: 'demo:track:' + i, name: names[i], type: 'track', duration_ms: 150000 + (i * 37 % 120) * 1000, artists: [{ name: bands[i % bands.length] }] });
const make = (id, name, owner, ids) => ({ id, name, owner: { id: owner, display_name: owner }, collaborative: false, list: ids.map(song) });
export const db = [
  make('d1', 'Everything, unsorted', 'me', [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 5]),
  make('d2', 'Morning coffee', 'me', [14, 3, 15, 16]),
  make('d3', 'Gym, no skips', 'me', [17, 9, 18, 19, 20]),
  make('d4', 'Late drive home', 'me', [21, 22, 1]),
  make('d5', 'Rainy Sunday', 'me', [23, 24]),
  make('d6', "Priya's party mix", 'Priya', [25, 11, 13, 20]),
];
const gone = [];
const view = p => ({ id: p.id, name: p.name, owner: p.owner, collaborative: p.collaborative, items: { total: p.list.length } });

export async function demoApi(method, path, body) {
  await new Promise(r => setTimeout(r, 60));
  const [route, query] = path.split('?'), q = new URLSearchParams(query);
  if (route === '/me') return { id: 'me', display_name: 'Demo' };
  if (route === '/me/playlists' && method === 'POST') { const p = make('n' + Date.now(), body.name, 'me', []); db.unshift(p); return view(p); }
  if (route === '/me/playlists') return { items: db.map(view), total: db.length, next: null };
  if (route === '/me/library') {                          // delete or restore a playlist
    const id = q.get('uris').split(':')[2];
    if (method === 'DELETE') gone.push(...db.splice(db.findIndex(x => x.id === id), 1)); else db.push(...gone.splice(gone.findIndex(x => x.id === id), 1));
    return {};
  }
  const p = db.find(x => route === `/playlists/${x.id}/items`);
  if (!p) throw new Error('Not found');
  if (method === 'GET') { const o = +q.get('offset'); return { items: p.list.slice(o, o + 100).map(item => ({ is_local: false, item })), total: p.list.length }; }
  if (p.owner.id !== 'me') throw new Error('Read only');
  if (method === 'POST') p.list.splice(body.position ?? p.list.length, 0, ...body.uris.map(u => song(+u.split(':')[2])));
  if (method === 'DELETE') p.list = p.list.filter(s => !body.items.some(x => x.uri === s.uri));
  if (method === 'PUT') { const [s] = p.list.splice(body.range_start, 1); p.list.splice(body.insert_before - (body.insert_before > body.range_start), 0, s); }
  return { snapshot_id: 'demo' };
}
