// Serves the toy's page on the slot's port: stream.json's ui.port, else PORT, else 5300.
// `npm run serve:stream` in a slot; Ctrl+C or killing the process stops it.
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const root = import.meta.dirname;
let port = Number(process.env.PORT) || 5300;
const stream = join(root, 'stream.json');
if (existsSync(stream)) port = JSON.parse(readFileSync(stream, 'utf8')).ui?.port || port;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

createServer((req, res) => {
  const want = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^([\\/])+/, '');
  const file = join(root, want === '' ? 'page.html' : want);
  if (!file.startsWith(root) || !existsSync(file) || !types[extname(file)]) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': types[extname(file)] }).end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`The page: http://localhost:${port}/`));
