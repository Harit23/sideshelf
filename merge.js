// Merging playlists: what to add, and whether a playlist is safe to delete afterwards.

// Songs from the sources that the target doesn't have yet. The same song from a
// single and an album has two addresses, so title + main artist counts as a match too.
export function planMerge(target, sources) {
  const uris = new Set(), same = new Set(), add = [];
  const note = t => { if (t.uri) uris.add(t.uri); if (t.same) same.add(t.same); };
  target.forEach(note);
  let skipped = 0, stuck = 0;                            // stuck = songs Spotify won't let apps copy
  for (const t of sources.flat()) {
    if (t.fixed) stuck++;
    else if (uris.has(t.uri) || (t.same && same.has(t.same))) skipped++;
    else { add.push(t); note(t); }
  }
  return { add, skipped, stuck };
}

// Songs that would be lost if the source were deleted now.
export function missingFrom(target, source) {
  const { add, stuck } = planMerge(target, [source]);
  return add.length + stuck;
}
