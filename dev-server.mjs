// Local preview with auto-refresh. Not used by the published site.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = import.meta.dirname;
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
const files = () => fs.readdirSync(root).filter(f => types[path.extname(f)]);
const stamp = () => files().map(f => f + fs.statSync(path.join(root, f)).mtimeMs).join();
const reload = `<script>{let v;setInterval(async()=>{try{const n=await(await fetch('/__stamp')).text();if(v&&v!==n)location.reload();v=n}catch{}},700)}</script>`;

http.createServer((req, res) => {
  const name = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  res.setHeader('Cache-Control', 'no-store');
  if (name === '__stamp') return res.end(stamp());
  if (!files().includes(name)) { res.statusCode = 404; return res.end('Not found'); }
  res.setHeader('Content-Type', types[path.extname(name)] + '; charset=utf-8');
  const body = fs.readFileSync(path.join(root, name), 'utf8');
  res.end(name === 'index.html' ? body.replace('</body>', reload + '</body>') : body);
}).listen(5173, '127.0.0.1', () => console.log('Preview on http://127.0.0.1:5173/'));
