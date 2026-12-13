// Spotify sign-in (PKCE, no server, no secret) and Web API calls.
const SCOPES = 'playlist-read-private playlist-read-collaborative playlist-modify-public playlist-modify-private streaming user-read-email user-read-private user-modify-playback-state';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const KEY = 'sideshelf.token';
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const redirectUri = location.origin + location.pathname.replace(/index\.html$/, '');
export const getClientId = () => window.SIDESHELF_CLIENT_ID || localStorage.getItem('sideshelf.client') || '';
export const signedIn = () => !!localStorage.getItem(KEY);
// People who connected before the full player existed need to agree once more.
export const hasFullPlayer = () => (JSON.parse(localStorage.getItem(KEY) || '{}').scope || '').includes('streaming');
export const signOut = () => localStorage.removeItem(KEY);
export class AuthError extends Error {}

const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64(crypto.getRandomValues(new Uint8Array(48)));

export async function beginLogin() {
  const verifier = random(), state = random();
  sessionStorage.setItem('sideshelf.pkce', JSON.stringify({ verifier, state }));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  location.href = 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: getClientId(), response_type: 'code', redirect_uri: redirectUri, scope: SCOPES, state,
    code_challenge_method: 'S256', code_challenge: b64(new Uint8Array(hash)),
  });
}

async function tokenRequest(params) {
  const res = await fetch(TOKEN_URL, { method: 'POST', body: new URLSearchParams({ client_id: getClientId(), ...params }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status >= 500 || res.status === 429) throw new Error('Spotify sign-in is busy. Try again in a minute.');
    throw new AuthError('Spotify sign-in expired or was refused. Connect again.');
  }
  const old = JSON.parse(localStorage.getItem(KEY) || '{}');
  localStorage.setItem(KEY, JSON.stringify({
    access: data.access_token, refresh: data.refresh_token || old.refresh, scope: data.scope || old.scope, expires: Date.now() + (data.expires_in - 60) * 1000,
  }));
}

// Handles the trip back from Spotify's sign-in page.
export async function finishLogin() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', redirectUri);
  const saved = JSON.parse(sessionStorage.getItem('sideshelf.pkce') || 'null');
  sessionStorage.removeItem('sideshelf.pkce');
  if (q.has('error')) throw new AuthError('Spotify was not connected. You can try again.');
  if (!saved || saved.state !== q.get('state')) throw new AuthError('That sign-in link was not valid. Connect again.');
  localStorage.removeItem(KEY);
  await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: redirectUri, code_verifier: saved.verifier });
}

let refreshing;
export async function accessToken(force) {
  const t = JSON.parse(localStorage.getItem(KEY) || 'null');
  if (!t) throw new AuthError('Connect Spotify to continue.');
  if (!force && t.expires > Date.now()) return t.access;
  refreshing ||= tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh }).finally(() => { refreshing = null; });
  await refreshing;
  return JSON.parse(localStorage.getItem(KEY)).access;
}

export async function api(method, path, body) {
  let renew = false, renewed = false;
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(renew);
    renew = false;
    const res = await fetch('https://api.spotify.com/v1' + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (res.ok) return res.json().catch(() => ({}));
    const err = (await res.json().catch(() => ({}))).error || {};
    if (res.status === 401 && !renewed) { renew = renewed = true; continue; }
    if (res.status === 401) throw new AuthError('Spotify sign-in expired. Connect again.');
    if (res.status === 429) {
      if (err.reason === 'QUOTA_EXCEEDED') throw new Error("You've reached Spotify's usage limit for now. Try again later.");
      const wait = Number(res.headers.get('Retry-After')) || 2 ** (attempt + 1);
      if (attempt < 3 && wait <= 30) { await sleep(wait * 1000); continue; }
      throw new Error('Spotify is asking us to slow down. Try again in a few minutes.');
    }
    if (path.startsWith('/me/player') && (res.status === 403 || res.status === 404)) throw new Error("Spotify couldn't start that here. Reload the page and try again. Full songs need Premium.");
    if (res.status === 403) throw new Error("Spotify didn't allow that. The app's owner may need to add your account in Spotify's User Management.");
    if (res.status === 404) throw new Error("Spotify doesn't let apps open this playlist.");
    throw new Error(`Spotify couldn't do that (${res.status}${err.message ? ': ' + err.message : ''}).`);
  }
}
