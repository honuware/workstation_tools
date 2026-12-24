// Accessibility (plan 6b.4): axe-core through @axe-core/playwright, loaded from the repo under
// test (ui/node_modules). The kit has no npm packages of its own.
//
// axe looks inside every frame, so a page showing YouTube's player gets the player's own faults
// (Video W3, 12/23), which the site can't change. A finding inside a frame from another site is
// listed as info, naming that site, and doesn't count. Frames from the site itself still count, and
// so does the frame element (its title), which is in the site's own page.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Finding, Severity } from './findings.mts';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export function loadAxeBuilder(uiFolder: string): any {
  const require = createRequire(join(uiFolder, 'package.json'));
  try {
    const module = require('@axe-core/playwright');
    return module.default ?? module.AxeBuilder ?? module;
  } catch (error) {
    throw new Error(`No @axe-core/playwright in ${uiFolder}\\node_modules (npm install --save-dev @axe-core/playwright there): ${(error as Error).message}`);
  }
}

export function axeSeverity(impact: string | null | undefined): Severity {
  return impact === 'critical' || impact === 'serious' ? 'error' : 'warning';
}

const MAX_PER_RULE = 5;

/**
 * axe's violations as findings: one per rule per element, so each one names where to look.
 * `otherSite` says which other site an element's frame is from, if it's in one. The first five
 * elements of a rule are listed, counted apart for the site's own and other sites', so a frame's
 * faults never push the site's own off the list.
 */
export function axeFindings(violations: any[], otherSite: (target: any[]) => string | null = () => null): Finding[] {
  const out: Finding[] = [];
  for (const v of violations) {
    const nodes: any[] = v.nodes?.length ? v.nodes : [{ target: [] }];
    let own = 0;
    let others = 0;
    for (const node of nodes) {
      const target: any[] = node.target ?? [];
      const site = otherSite(target);
      if ((site ? ++others : ++own) > MAX_PER_RULE) continue;
      const detail = `${v.help} (${v.impact ?? 'minor'})`;
      out.push({
        source: 'axe', kind: v.id, severity: site ? 'info' : axeSeverity(v.impact),
        selector: target.join(' '),
        detail: site ? `${detail}, inside a frame from another site (${site})` : detail,
      });
    }
  }
  return out;
}

/**
 * The other site a frame's content is from, or null when it's the page's own. A frame with no
 * address of its own (about:blank, srcdoc, data:) was written by the page around it, so it's that page's.
 */
export function frameFromAnotherSite(frame: any, page: any): string | null {
  let from = frame;
  while (from.parentFrame() && /^(about:|data:|$)/.test(from.url())) from = from.parentFrame();
  if (!from.parentFrame()) return null;
  try {
    const origin = new URL(from.url()).origin;
    return origin === new URL(page.url()).origin ? null : origin;
  } catch {
    return null;
  }
}

/** The frame that axe's selectors lead to, one selector per frame; one inside a shadow root is a list, from the outer host in. */
async function frameAt(page: any, selectors: any[]): Promise<any> {
  let frame = page.mainFrame();
  for (const selector of selectors) {
    const element = await frame.evaluateHandle((path: string[]) => {
      let root: Document | ShadowRoot | null = document;
      let found: Element | null = null;
      for (const s of path) {
        found = root?.querySelector(s) ?? null;
        root = found?.shadowRoot ?? null;
      }
      return found;
    }, [selector].flat());
    frame = await element.asElement()?.contentFrame();
    if (!frame) return null;
  }
  return frame;
}

/** Which other site each frame with a violation in it is from. A frame that can't be found again (it has gone) counts as the site's own. */
async function otherSites(page: any, violations: any[]): Promise<(target: any[]) => string | null> {
  const sites = new Map<string, string | null>();
  // axe's target is a selector per frame on the way in, then the element's own.
  const key = (target: any[]) => JSON.stringify(target.slice(0, -1));
  for (const node of violations.flatMap((v) => v.nodes ?? [])) {
    const target: any[] = node.target ?? [];
    if (target.length < 2 || sites.has(key(target))) continue;
    const frame = await frameAt(page, target.slice(0, -1)).catch(() => null);
    sites.set(key(target), frame ? frameFromAnotherSite(frame, page) : null);
  }
  return (target) => sites.get(key(target)) ?? null;
}

export async function runAxe(page: any, uiFolder: string): Promise<Finding[]> {
  const AxeBuilder = loadAxeBuilder(uiFolder);
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return axeFindings(results.violations, await otherSites(page, results.violations));
}
