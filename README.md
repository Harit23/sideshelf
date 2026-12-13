<div align="center">

# Sideshelf

**Sort your Spotify playlists side by side. Play a song, then drag it where it belongs.**

[<img src="docs/open.svg" alt="Open Sideshelf" height="52">](https://harit23.github.io/sideshelf/)

**https://harit23.github.io/sideshelf/**

Just looking? [Try the demo](https://harit23.github.io/sideshelf/?demo=1). It needs no account and uses made-up songs.

[![Four playlists open side by side, with the chosen song highlighted in two of them](docs/board.png)](https://harit23.github.io/sideshelf/?demo=1)

</div>

## Why

Sorting playlists in Spotify means opening them one at a time, listening, and remembering what belongs where. Sideshelf opens as many as you like on one page, so you can listen, compare and move songs in one go.

## What it does

### Drag songs between playlists

Drop a song at any spot in another playlist, on a playlist in the left-hand list, or on **New playlist**. Switch between **Move** and **Copy** at the top. Drop it in the bottom corner to remove it.

![Dragging a song into the Gym playlist](docs/drag.png)

### See where a song already is

Click or play a song, and every open playlist shows **✓ In here** or offers **+ Move here**. If it's there, the list scrolls to it and highlights it.

### Add one song to several playlists

Right-click a song, or press **⋯**. In Copy mode the box stays open, so you can tick off several playlists in a row.

![The box for sending a song to other playlists](docs/send.png)

### Merge playlists

Press **Merge**, choose two or more playlists, and pick where the songs should go: one of them, another playlist, or a new one. Songs they share are added only once.

Afterwards you can delete the playlists you no longer need. Sideshelf first checks with Spotify that every song is in the merged playlist, and won't delete anything if one is missing. You can undo it on the spot.

![Choosing two playlists to merge](docs/merge.png)

### Listen while you sort

The player has shuffle, previous, next, repeat, a seek bar and volume. If you move the song that's playing, the next one starts by itself. Full songs need Spotify Premium and a desktop browser such as Chrome or Edge; otherwise Spotify's small embedded player is used.

### Works on phones

<img src="docs/phone.png" alt="Sideshelf on a phone" width="280">

## Shortcuts

| Key | What it does |
| --- | --- |
| <kbd>1</kbd> to <kbd>9</kbd> | Send the chosen song to that playlist |
| <kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd> | Choose a song or playlist |
| <kbd>Space</kbd> or double-click | Play |
| <kbd>Delete</kbd> | Remove from the playlist |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> | Undo |
| <kbd>Ctrl</kbd> while dragging | Copy instead of move, or the reverse |
| <kbd>Ctrl</kbd> or <kbd>Shift</kbd> + click | Choose several songs |

## Who can use it

- **The demo** is open to everyone.
- **Your own playlists:** Spotify limits apps like this to the owner and five people the owner adds by hand. If you aren't on that list, run your own copy. It takes a few minutes.

## Run your own copy

1. Fork this repository. In **Settings → Pages**, deploy from the `main` branch.
2. In the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create an app. This needs Spotify Premium.
3. Add your page's address as the Redirect URI, for example `https://YOUR-NAME.github.io/sideshelf/`. It must match exactly, including the last slash.
4. Put your app's **Client ID** in [`config.js`](config.js). It is safe to publish. Never add the Client Secret.
5. To let friends in, add their Spotify accounts under **User Management** in the dashboard.

To try it on your computer, run `node dev-server.mjs` and open http://127.0.0.1:5173/?demo=1.

## How it works

Sideshelf is plain HTML, CSS and JavaScript, with no build step and no server.

```mermaid
flowchart LR
  You([You]) -->|drag, click, keys| App[Sideshelf in your browser]
  App -->|sign in| Login[Spotify sign-in]
  App -->|read and change playlists| API[Spotify Web API]
  App -->|play songs| Player[Spotify player]
```

| File | Job |
| --- | --- |
| `app.js` | The board: drawing, dragging, shortcuts, undo |
| `merge.js` | Combining playlists and checking nothing is lost |
| `player.js` | Playback and the queue |
| `spotify.js` | Sign-in (PKCE) and Spotify requests |
| `demo.js` | The pretend Spotify behind the demo |
| `config.js` | Your Client ID |

**Your songs are safe.** When you move a song, it's added to the new playlist before it's removed from the old one, so a failed request can't lose it.

## Privacy

Your sign-in is kept in your own browser, and your playlists go only between your browser and Spotify. Sideshelf has no server, tracking or ads. **Sign out** removes the sign-in from your browser, and you can withdraw access at any time in your [Spotify account settings](https://www.spotify.com/account/apps/).

## Good to know

- If a playlist has the same song twice, moving or removing it takes out both copies. Spotify's API works that way.
- Playlists owned by other people can only be copied from.
- Liked Songs and local files aren't supported. A playlist with local files can't be deleted from here after a merge, because those files couldn't be copied.
- The same title by the same main artist counts as one song when merging, even if it comes from a different album.

---

Sideshelf is an independent project and isn't made or endorsed by Spotify. Playlists, artwork and music come from Spotify.
