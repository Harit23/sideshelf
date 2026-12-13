# Sideshelf

See your Spotify playlists side by side and drag songs to where they belong. It is a static page: no server, and your sign-in stays in your browser.

## Set up

1. In the [Spotify developer dashboard](https://developer.spotify.com/dashboard), create an app with **Web API** (needs Spotify Premium).
2. Add the page's address as a Redirect URI, exactly as shown under "First-time setup" on the page.
3. Paste the app's Client ID on the page, or put it in `config.js` so people you share with don't have to. Never add the Client Secret.

To let someone else use your Client ID, add their Spotify account under **User Management** in the dashboard. Spotify allows you plus five others.

## Preview locally

`node dev-server.mjs`, then open http://127.0.0.1:5173/. Add `?demo=1` for made-up songs.
