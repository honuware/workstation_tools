import '../../../core/src/testing/use-first-owner.mts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_BUDGET, describe, overBudget, parseBudget, readReport, sitemapPaths } from '../lighthouse.mts';

test('the budget comes from the note, the rest from the default', () => {
  const note = '# R\n## Public pages\nText\n```json\n{"minimum": {"performance": 75}, "maxPages": 3}\n```\n## Git\n';
  const budget = parseBudget(note);
  assert.equal(budget.minimum.performance, 75);
  assert.equal(budget.minimum.accessibility, DEFAULT_BUDGET.minimum.accessibility);
  assert.equal(budget.maxPages, 3);
  assert.deepEqual(parseBudget('# nothing'), DEFAULT_BUDGET);
});

test('sitemap paths drop the host, put home first and have no repeats', () => {
  const xml = '<urlset><url><loc>https://studio.example/calendar</loc></url><url><loc>https://studio.example/</loc></url><url><loc>https://studio.example/calendar</loc></url></urlset>';
  assert.deepEqual(sitemapPaths(xml), ['/', '/calendar']);
});

const report = JSON.stringify({
  categories: {
    performance: { score: 0.55 }, accessibility: { score: 0.93, auditRefs: [{ id: 'color-contrast' }, { id: 'image-alt' }] },
    'best-practices': { score: 1 }, seo: { score: 0.89 },
  },
  audits: { 'color-contrast': { score: 0, title: 'Contrast is too low' }, 'image-alt': { score: 1, title: 'Images have alt' }, 'largest-contentful-paint': { score: 0.4, title: 'LCP', numericValue: 3100 } },
});

test('a report becomes scores out of 100, the LCP and the failed accessibility audits', () => {
  const page = readReport('/', report);
  assert.deepEqual(page.scores, { performance: 55, accessibility: 93, 'best-practices': 100, seo: 89 });
  assert.equal(page.lcpMs, 3100);
  assert.deepEqual(page.failedAudits, ['Contrast is too low']);
});

test('a score under its minimum is a miss that names the page and the category', () => {
  const misses = overBudget([readReport('/', report)], DEFAULT_BUDGET);
  assert.deepEqual(misses.map((miss) => `${miss.path} ${miss.category} ${miss.score}<${miss.minimum}`), ['/ performance 55<60', '/ seo 89<90']);
  assert.equal(describe([readReport('/', report)], misses), '1 pages, 2 scores under the budget (lowest scores: performance 55, accessibility 93, best practices 100, SEO 89)');
  assert.deepEqual(overBudget([readReport('/', report)], { ...DEFAULT_BUDGET, minimum: { performance: 0, accessibility: 0, 'best-practices': 0, seo: 0 } }), []);
});
