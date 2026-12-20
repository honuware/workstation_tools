// The slot's UI as a visitor gets it, for the checks that need pages (monkey crawl, Lighthouse):
// the production build of the slot's ui folder, served from a folder with the single-page app's
// fallback, and every address the server answers (`/api/...`, `/sitemap.xml`, `/robots.txt`,
// photos) passed through to the slot's own server. A production build, not `ng serve`: Lighthouse
// scores the optimised bundle, and the crawl clicks what visitors get.
import { spawnSync } from 'node:child_process';
import { createGzip } from 'node:zlib';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import type { Server } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { listenLocal } from './listen.mts';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.txt': 'text/plain', '.map': 'application/json', '.webmanifest': 'application/manifest+json',
};

/** The folder `ng build` writes the browser files to. */
export function distFolder(uiFolder: string): string {
  return join(uiFolder, 'dist', 'ui', 'browser');
}

/** `ng build` (production) in the slot's ui folder; throws with the tail of its output when it fails. */
export function buildUi(uiFolder: string): string {
  const result = spawnSync('npx', ['ng', 'build'], { cwd: uiFolder, encoding: 'utf8', shell: true, maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`ng build failed (exit ${result.status}): ${(result.stdout + result.stderr).split('\n').slice(-15).join('\n')}`);
  if (!existsSync(join(distFolder(uiFolder), 'index.html'))) throw new Error(`ng build wrote no index.html in ${distFolder(uiFolder)}`);
  return distFolder(uiFolder);
}

/** Text a CDN compresses: markup, scripts, styles, data. */
export function isCompressible(file: string): boolean {
  return ['.html', '.js', '.mjs', '.css', '.json', '.svg', '.xml', '.txt', '.map'].includes(extname(file).toLowerCase());
}

/** True for the addresses that belong to the server, not to the single-page app. */
export function isServerAddress(path: string): boolean {
  return /^\/(api\/|sitemap\.xml|robots\.txt)/.test(path);
}

/** A request path inside `root`, or undefined when it climbs out (`..`). */
export function resolveInside(root: string, urlPath: string): string | undefined {
  const decoded = decodeURIComponent(urlPath.split('?')[0]);
  const target = normalize(join(root, decoded));
  return target.startsWith(normalize(root)) ? target : undefined;
}

export interface UiServer { server: Server; url: string; close: () => Promise<void> }

/** `port` 0 (none given) is a free port from 20000 up, never one the browser refuses as unsafe (4045, 6669). */
export function serveUi(root: string, apiBase: string, port = 0, pick?: () => number): Promise<UiServer> {
  const api = new URL(apiBase);
  return new Promise((resolve, reject) => {
    const server = createServer((request, response) => {
      const path = request.url ?? '/';
      if (isServerAddress(path)) {
        const upstream = httpRequest({ host: api.hostname, port: api.port, method: request.method, path, headers: { ...request.headers, host: api.host } }, (reply) => {
          response.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(response);
        });
        upstream.on('error', (error) => { response.statusCode = 502; response.end(`the slot's server did not answer: ${error.message}`); });
        request.pipe(upstream);
        return;
      }
      const wanted = resolveInside(root, path);
      if (!wanted) { response.statusCode = 400; response.end('bad path'); return; }
      const file = existsSync(wanted) && statSync(wanted).isFile() ? wanted : join(root, 'index.html');
      response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
      response.setHeader('Cache-Control', 'no-cache');
      // The way CloudFront serves text: compressed. Without it a score here would blame the app for this server.
      const compress = isCompressible(file) && String(request.headers['accept-encoding'] ?? '').includes('gzip');
      if (compress) { response.setHeader('Content-Encoding', 'gzip'); response.setHeader('Vary', 'Accept-Encoding'); } else response.setHeader('Content-Length', String(statSync(file).size));
      if (request.method === 'HEAD') { response.end(); return; }
      if (compress) createReadStream(file).pipe(createGzip()).pipe(response); else createReadStream(file).pipe(response);
    });
    const ready = (): void => {
      const address = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${address.port}`, close: () => new Promise((done) => { server.close(() => done()); server.closeAllConnections(); }) });
    };
    // `listenLocal` catches the errors of the ports it steps past, so ours is attached only once it has one.
    if (port) { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); server.on('error', () => undefined); ready(); }); }
    else listenLocal(server, pick).then(() => { server.on('error', () => undefined); ready(); }, reject);
  });
}
