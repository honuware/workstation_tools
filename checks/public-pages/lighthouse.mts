// Lighthouse on the public pages (plan N8, 6b.5): speed, accessibility, best practices and SEO
// scores for each public page, against a budget kept in the repo's note (section "Public pages",
// a ```json block). Lighthouse comes from npm through npx (its own pinned version); the browser
// is the repo's own Playwright Chromium.
import { readFileSync } from 'node:fs';

export const LIGHTHOUSE_VERSION = '12.8.2';
export const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Budget {
  /** Lowest allowed score per category, 0 to 100. */
  minimum: Record<Category, number>;
  /** How many pages at most (the sitemap's first ones, home first). */
  maxPages: number;
}

export const DEFAULT_BUDGET: Budget = { minimum: { performance: 60, accessibility: 90, 'best-practices': 80, seo: 90 }, maxPages: 6 };

/** The budget in a repo note's "Public pages" section, or the default when the note has none. */
export function parseBudget(note: string): Budget {
  const start = note.search(/^## Public pages\s*$/m);
  if (start < 0) return DEFAULT_BUDGET;
  const rest = note.slice(start + 1);
  const end = rest.search(/^## /m);
  const block = /```json\r?\n([\s\S]*?)```/.exec(end < 0 ? rest : rest.slice(0, end));
  if (!block) return DEFAULT_BUDGET;
  const parsed = JSON.parse(block[1]) as Partial<Budget>;
  return { minimum: { ...DEFAULT_BUDGET.minimum, ...(parsed.minimum ?? {}) }, maxPages: parsed.maxPages ?? DEFAULT_BUDGET.maxPages };
}

export function loadBudget(noteFile: string): Budget {
  return parseBudget(readFileSync(noteFile, 'utf8'));
}

/** Paths in a sitemap's `<loc>` entries (the host dropped), home first, no repeats. */
export function sitemapPaths(xml: string): string[] {
  const paths = new Set<string>();
  for (const match of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    try { const url = new URL(match[1]); paths.add(url.pathname + url.search); } catch { /* not a URL */ }
  }
  const all = [...paths];
  return all.includes('/') ? ['/', ...all.filter((path) => path !== '/')] : all;
}

export interface PageScores { path: string; scores: Record<Category, number>; lcpMs?: number; failedAudits: string[] }

/** One Lighthouse JSON report as 0 to 100 scores and its failed accessibility audits. */
export function readReport(path: string, json: string): PageScores {
  const report = JSON.parse(json) as { categories: Record<string, { score: number | null; auditRefs?: { id: string; group?: string }[] }>; audits?: Record<string, { score: number | null; title: string; numericValue?: number }> };
  const scores = {} as Record<Category, number>;
  for (const category of CATEGORIES) scores[category] = Math.round((report.categories[category]?.score ?? 0) * 100);
  const failedAudits = (report.categories.accessibility?.auditRefs ?? [])
    .map((ref) => report.audits?.[ref.id])
    .filter((audit): audit is { score: number; title: string } => audit !== undefined && audit.score !== null && audit.score < 1)
    .map((audit) => audit.title).slice(0, 5);
  return { path, scores, lcpMs: report.audits?.['largest-contentful-paint']?.numericValue, failedAudits };
}

export function overBudget(pages: PageScores[], budget: Budget): { path: string; category: Category; score: number; minimum: number }[] {
  const misses: { path: string; category: Category; score: number; minimum: number }[] = [];
  for (const page of pages) {
    for (const category of CATEGORIES) {
      if (page.scores[category] < budget.minimum[category]) misses.push({ path: page.path, category, score: page.scores[category], minimum: budget.minimum[category] });
    }
  }
  return misses;
}

export function describe(pages: PageScores[], misses: { path: string; category: Category; score: number; minimum: number }[]): string {
  const lowest = (category: Category) => pages.length ? Math.min(...pages.map((page) => page.scores[category])) : 0;
  const scores = `lowest scores: performance ${lowest('performance')}, accessibility ${lowest('accessibility')}, best practices ${lowest('best-practices')}, SEO ${lowest('seo')}`;
  return `${pages.length} pages, ${misses.length} scores under the budget (${scores})`;
}
