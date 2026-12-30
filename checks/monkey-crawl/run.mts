// Night check "monkey crawl" (plan N2, 6b.5): the production build of the slot's UI, served next
// to the slot's server, crawled signed out, as a member and as an admin, clicking everything and
// filling forms with bad input while some /api answers are slowed or made to fail.
//
//   node --experimental-strip-types run.mts --slot <slot folder> [--seed N] [--pages 25] [--minutes 4] [--no-build] [--reuse] [--keep]
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { withSite } from '../shared/bootstrap.mts';
import { finishNight } from '../shared/night.mts';
import { flag, option } from '../shared/slot.mts';
import { buildUi, distFolder, serveUi } from '../shared/ui-server.mts';
import { crawl, describeReport } from './crawl.mts';
import type { CrawlReport } from './crawl.mts';
import { requirePack } from '../../core/src/packs.ts';

requirePack('studio-checks', 'checks\\monkey-crawl');
const args = process.argv.slice(2);
const slotFolder = option(args, 'slot');
const ui = join(slotFolder, 'ui');
const seed = Number(option(args, 'seed', String(Date.now() % 100000)));
const maxPages = Number(option(args, 'pages', '25'));
const minutes = Number(option(args, 'minutes', '4'));
const playwright = createRequire(join(ui, 'package.json'))('playwright');

if (!flag(args, 'no-build')) { console.log('ng build ...'); buildUi(ui); }
const reports: CrawlReport[] = [];

await withSite(args, { check: 'monkey-crawl', members: 2 }, async ({ slot, world }) => {
  const site = await serveUi(distFolder(ui), slot.baseUrl, slot.uiPort ? slot.uiPort + 110 : 0);
  try {
    const personas = [
      { persona: 'signed out', client: undefined },
      { persona: 'member', client: world.member },
      { persona: 'admin', client: world.admin },
    ];
    for (const { persona, client } of personas) {
      const cookies = client ? client.cookieHeader().split('; ').filter(Boolean).map((pair) => ({ name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1), url: site.url })) : undefined;
      console.log(`Crawling as ${persona} (seed ${seed}) ...`);
      const report = await crawl(playwright, { persona, baseUrl: site.url, cookies, seed, maxPages, maxClicksPerPage: 15, budgetMs: minutes * 60_000, chaos: true, start: persona === 'admin' ? ['/', '/manage', '/admin'] : persona === 'member' ? ['/', '/my', '/shop'] : ['/', '/calendar', '/shop'] });
      reports.push(report);
      console.log(`  ${report.pages.length} pages, ${report.actions} actions, ${report.chaosInjected} answers broken, ${report.findings.length} findings`);
    }
  } finally { await site.close(); }
});

for (const report of reports) for (const finding of report.findings) console.log(`FINDING [${report.persona}] ${finding.kind} on ${finding.page}: ${finding.detail}`);
const total = reports.reduce((sum, report) => sum + report.findings.length, 0);
finishNight(total ? 'failed' : 'passed', `${describeReport(reports)}, seed ${seed}`);
