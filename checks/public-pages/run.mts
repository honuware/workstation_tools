// Night check "public pages" (plan N8, 6b.5): Lighthouse on the public pages the sitemap lists,
// against the budget in the repo's note.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--note <repo note>] [--no-build] [--reuse] [--keep]
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withSite } from '../shared/bootstrap.mts';
import { finishNight } from '../shared/night.mts';
import { flag, option } from '../shared/slot.mts';
import { buildUi, distFolder, serveUi } from '../shared/ui-server.mts';
import { describe, LIGHTHOUSE_VERSION, loadBudget, overBudget, readReport, sitemapPaths } from './lighthouse.mts';
import type { PageScores } from './lighthouse.mts';
import { requirePack } from '../../core/src/packs.ts';

const lastLines = (text: string, count: number): string => text.split(/\r?\n/).filter(Boolean).slice(-count).join(' | ');
requirePack('studio-checks', 'checks\\public-pages');
const args = process.argv.slice(2);
const slotFolder = option(args, 'slot');
const ui = join(slotFolder, 'ui');
const budget = loadBudget(option(args, 'note', 'C:\\Users\\mason\\Documents\\Obsidian\\Agent Work\\Repos\\knottyyoga.md'));
// The headless shell: the full chrome.exe under Lighthouse's flags stalls on this machine.
const chrome = join(process.env.LOCALAPPDATA ?? '', 'ms-playwright', readdirSync(join(process.env.LOCALAPPDATA ?? '', 'ms-playwright')).filter((name) => name.startsWith('chromium_headless_shell-')).sort().pop() ?? '', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');

if (!flag(args, 'no-build')) { console.log('ng build ...'); buildUi(ui); }
const pages: PageScores[] = [];
const work = mkdtempSync(join(tmpdir(), 'lighthouse-'));

await withSite(args, { check: 'public-pages', members: 1 }, async ({ slot }) => {
  const site = await serveUi(distFolder(ui), slot.baseUrl, slot.uiPort ? slot.uiPort + 110 : 0);
  try {
    const sitemap = await (await fetch(`${site.url}/sitemap.xml`)).text();
    const paths = sitemapPaths(sitemap).slice(0, budget.maxPages);
    if (!paths.length) throw new Error('The sitemap lists no pages.');
    for (const path of paths) {
      const out = join(work, `${pages.length}.json`);
      console.log(`Lighthouse ${path} ...`);
      // Asynchronous: this process serves the site Lighthouse is loading, so it must not block while it runs.
      const run = await new Promise<{ status: number | null; output: string }>((resolve) => {
        const child = spawn('npx', ['--yes', `lighthouse@${LIGHTHOUSE_VERSION}`, `${site.url}${path}`, '--output=json', `--output-path=${out}`, '--quiet',
          '--only-categories=performance,accessibility,best-practices,seo', '--chrome-flags=--no-sandbox'], { shell: true, env: { ...process.env, CHROME_PATH: chrome } });
        let output = '';
        child.stdout.on('data', (chunk) => { output += chunk; });
        child.stderr.on('data', (chunk) => { output += chunk; });
        const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
        child.on('close', (status) => { clearTimeout(timer); resolve({ status, output }); });
      });
      if (run.status !== 0) throw new Error(`Lighthouse failed on ${path} (exit ${run.status}): ${lastLines(run.output, 3)}`);
      pages.push(readReport(path, readFileSync(out, 'utf8')));
    }
  } finally { await site.close(); }
});
rmSync(work, { recursive: true, force: true });

const misses = overBudget(pages, budget);
for (const page of pages) console.log(`${page.path}: performance ${page.scores.performance}, accessibility ${page.scores.accessibility}, best practices ${page.scores['best-practices']}, SEO ${page.scores.seo}${page.lcpMs ? `, LCP ${(page.lcpMs / 1000).toFixed(1)} s` : ''}${page.failedAudits.length ? `; accessibility: ${page.failedAudits.join('; ')}` : ''}`);
for (const miss of misses) console.log(`UNDER BUDGET ${miss.path} ${miss.category} ${miss.score} < ${miss.minimum}`);
finishNight(misses.length ? 'failed' : 'passed', describe(pages, misses));
